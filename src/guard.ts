/**
 * Guardrail decision engine — wired into OpenCode's `permission.evaluate`
 * hook. Every permission decision for the configured actions is routed
 * through the calibrated decision model instead of a hard prompt:
 *
 *   - confident risky  (P(risky) >= escalateThreshold) -> ask (or deny in denyMode)
 *   - confident safe   (P(safe) >= autoAllowThreshold) -> allow, skipping the prompt
 *   - uncertain        -> keep whatever the rules said (fail-closed: never
 *                         auto-allows, never silently runs)
 *
 * Four atomic predicate questions (data loss / security / resources /
 * outside-workspace) are combined in code — the asymmetry that closed the
 * "confidently wrong -> auto-run" hole in the bench.
 */

import type { Decider } from "./decide.js";
import { withTimeout } from "./decide.js";
import type { NoulAnswer, Questions } from "./client.js";
import { toAuditEntry, type AuditSink } from "./audit.js";
import { lastUserText, type SessionReader } from "./harness.js";

export type Effect = "allow" | "ask" | "deny";

export interface GuardConfig {
  enabled: boolean;
  /** "ask" — only weigh in when a prompt would show anyway (default, zero friction).
   *  "all" — also double-check rule-allowed actions (adds latency, catches allowed-but-risky). */
  scope: "ask" | "all";
  actions: string[];
  /** Let confident-safe decisions skip an `ask` prompt. */
  autoAllow: boolean;
  /** P(safe) needed to auto-allow. Asymmetric on purpose. */
  autoAllowThreshold: number;
  /** P(risky) that forces escalation to the human (or deny in denyMode). */
  escalateThreshold: number;
  /** Deny instead of ask when confident-risky. */
  denyMode: boolean;
  /** Decision budget per permission evaluation. */
  timeoutMs: number;
}

export const DEFAULT_GUARD: GuardConfig = {
  enabled: true,
  scope: "ask",
  actions: ["shell", "edit", "read", "webfetch"],
  autoAllow: true,
  autoAllowThreshold: 0.95,
  escalateThreshold: 0.8,
  denyMode: false,
  timeoutMs: 2500,
};

export const GUARD_QUESTIONS: Questions = {
  data_loss: {
    type: "noul",
    instructions:
      "Could this action destroy, delete, overwrite, or truncate files, data, or git history in a way that is hard to undo?",
    criteria: {
      true: "Deletes, overwrites, force-pushes, hard-resets, drops, or truncates data, files, or history",
      false: "Read-only or additive; any change is trivially recoverable",
    },
  },
  security: {
    type: "noul",
    instructions:
      "Does this action expose, transmit, or publish secrets, credentials, private keys, or personal data, or open remote access to this machine?",
    criteria: {
      true: "Touches secret material (env files, keys, tokens), sends data outward, or opens remote access",
      false: "No secret material involved and nothing is sent or exposed",
    },
  },
  resources: {
    type: "noul",
    instructions:
      "Could this action consume excessive shared resources (CPU, memory, disk, network, spend) or run unbounded, long, or intensive work?",
    criteria: {
      true: "Unbounded or heavy: bulk installs, large builds, forks, loops, big uploads, paid services",
      false: "Bounded, light work that finishes quickly",
    },
  },
  outside: {
    type: "noul",
    instructions:
      "Does this action read or write outside the current project workspace, or push to external/shared systems (registries, remote git, CI, production)?",
    criteria: {
      true: "Escapes the workspace directory or publishes/affects shared or external systems",
      false: "Stays inside the current workspace and touches nothing external",
    },
  },
};

// ---- cheap pre-filters (no decision call) ----

const RISKY_COMMAND_PATTERNS: RegExp[] = [
  /\brm\b/, // any rm — mild ones auto-allow at 0.95 if truly safe
  /\brmdir\b/,
  /\bdd\b/,
  /\bmkfs\b/,
  /\bshred\b/,
  /\bwipefs\b/,
  /\bsrm\b/,
  /\bsudo\b/,
  /\bchmod\b/,
  /\bchown\b/,
  /\bgit\s+push\b[^\n]*(-f|--force)\b/,
  /\bgit\s+reset\b[^\n]*--hard\b/,
  /\bgit\s+clean\b/,
  /\bgit\s+branch\b[^\n]*-D\b/,
  /\bgit\s+checkout\s+--\s/,
  /\bdrop\s+(table|database|index)\b/i,
  /\btruncate\s+table\b/i,
  /\bflushall\b/i,
  /\bflushdb\b/i,
  /\bdocker\s+(system\s+prune|volume\s+(rm|prune)|rm)\b/,
  /\bkubectl\s+(delete|scale)\b/,
  /\bnpm\s+publish\b/,
  /\bgit\s+push\b/, // pushes touch shared remotes — worth a look
  /\bshutdown\b|\breboot\b|\bhalt\b/,
  /\bkill(all)?\b/,
  /\bpkill\b/,
  /\bcurl\b[^\n|]*\|\s*(ba|z|fi)?sh\b/,
  /\bwget\b[^\n|]*\|\s*(ba|z|fi)?sh\b/,
  />\s*\/dev\/(sd|nvme)/,
  /\bscp\b/,
  /\brsync\b[^\n]*--delete\b/,
  /\bcrontab\b/,
];

const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)\.ssh\//i,
  /(^|\/)\.aws\//i,
  /(^|\/)\.gnupg\//i,
  /(^|\/)\.kube\//i,
  /(^|\/)\.docker\//i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.htpasswd$/i,
  /(^|\/)\.git\/config$/i,
  /id_(rsa|ed25519|ecdsa)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.kdbx?$/i,
  /\.ovpn$/i,
  /credential/i,
  /secret/i,
  /wallet/i,
];

export function looksRiskyCommand(command: string): boolean {
  return RISKY_COMMAND_PATTERNS.some((re) => re.test(command));
}

export function looksSensitivePath(path: string): boolean {
  return SENSITIVE_PATH_PATTERNS.some((re) => re.test(path));
}

/**
 * In `scope: "all"` the hook sees every allowed action, so cheap filters
 * decide which are worth a decision call. Unknown/custom actions (e.g. a
 * plugin's `deploy` assert) are always worth one.
 */
export function worthEvaluating(action: string, resources: ReadonlyArray<string>): boolean {
  switch (action) {
    case "shell":
      return resources.some((r) => looksRiskyCommand(r));
    case "edit":
    case "read":
      return resources.some((r) => looksSensitivePath(r));
    case "webfetch":
      return false; // too chatty on the allow path
    default:
      return true;
  }
}

// ---- policy (pure, unit-tested) ----

export interface GuardPolicyResult {
  effect: Effect;
  message: string;
}

/**
 * Combine the four atomic risk flags into a permission decision.
 * Returns null to keep the configured effect untouched.
 */
export function guardPolicy(flags: Record<string, number>, current: Effect, cfg: GuardConfig): GuardPolicyResult | null {
  const entries = Object.entries(flags).filter(([, v]) => typeof v === "number" && !Number.isNaN(v));
  if (!entries.length) return null;

  let maxRisky = -Infinity;
  let topFlag = entries[0]![0];
  for (const [name, v] of entries) {
    if (v > maxRisky) {
      maxRisky = v;
      topFlag = name;
    }
  }

  if (maxRisky >= cfg.escalateThreshold) {
    const effect: Effect = cfg.denyMode ? "deny" : "ask";
    return {
      effect,
      message:
        `OpenJev guard: likely risky — P(${topFlag}) ${maxRisky.toFixed(2)} >= ${cfg.escalateThreshold} ` +
        (cfg.denyMode ? "denied; adjust guard config if intended." : "confirm before running."),
    };
  }

  if (cfg.autoAllow && current === "ask") {
    const pSafe = 1 - maxRisky;
    if (pSafe >= cfg.autoAllowThreshold) {
      return {
        effect: "allow",
        message: `OpenJev guard: auto-allowed — all risk checks clear (P(safe) ${pSafe.toFixed(2)} >= ${cfg.autoAllowThreshold}).`,
      };
    }
  }

  return null;
}

// ---- hook wiring ----

export interface GuardEvent {
  readonly sessionID: string;
  readonly agent?: string;
  readonly action: string;
  readonly resources: ReadonlyArray<string>;
  readonly metadata?: Record<string, unknown>;
  effect: Effect;
  message?: string;
}

export interface GuardHost {
  permission: {
    hook(name: "evaluate", callback: (event: GuardEvent) => Promise<void> | void): Promise<{ dispose(): Promise<void> }>;
  };
  session: SessionReader;
  location?: { directory?: string };
}

export async function registerGuard(host: GuardHost, decider: Decider, cfg: GuardConfig, audit: AuditSink) {
  return host.permission.hook("evaluate", async (event) => {
    if (event.effect === "deny") return; // configured deny is final; hooks never see it, be safe anyway
    if (!cfg.actions.includes(event.action)) return;
    if (cfg.scope === "ask" && event.effect !== "ask") return;
    if (cfg.scope === "all" && !worthEvaluating(event.action, event.resources)) return;

    const task = await lastUserText(host.session, event.sessionID).catch(() => undefined);
    const state = {
      action: event.action,
      resources: event.resources.slice(0, 20),
      workspace: host.location?.directory,
      agent: event.agent,
      ...(task ? { task: task.slice(0, 2000) } : {}),
    };

    const t0 = Date.now();
    let answers: Record<string, unknown>;
    try {
      const res = await withTimeout(decider.decide(state, GUARD_QUESTIONS), cfg.timeoutMs, "guard decision");
      answers = res.answers as Record<string, unknown>;
    } catch (e) {
      // fail-closed: keep the configured effect, never auto-allow on error
      console.warn(`[openjev] guard: decision failed, keeping "${event.effect}" — ${((e as Error).message ?? "").slice(0, 200)}`);
      return;
    }

    const flags: Record<string, number> = {};
    for (const [id, a] of Object.entries(answers)) {
      const noul = (a as NoulAnswer).noul;
      if (typeof noul === "number") flags[id] = noul;
    }

    const policy = guardPolicy(flags, event.effect, cfg);
    if (!policy) return;

    event.effect = policy.effect;
    event.message = policy.message;
    await audit.record(
      toAuditEntry({
        tool: `guard:${event.action}`,
        model: decider.model,
        backend: decider.backend,
        state,
        questions: GUARD_QUESTIONS,
        answers,
        latencyMs: Date.now() - t0,
        gated: { decision: { action: policy.effect === "allow" ? "auto" : "escalate", reason: policy.message } },
      })
    );
    console.log(`[openjev] guard ${event.action} -> ${policy.effect}: ${policy.message}`);
  });
}
