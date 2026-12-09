/**
 * Model-tier routing — wired into OpenCode's experimental `model.resolve`
 * hook. When a session runs on the configured default model, each primary
 * request is classified: confident-simple goes to the fast model,
 * confident-complex goes to the capable one, everything else stays put.
 * Only model IDs on the same provider are allowed by the hook contract.
 */

import type { Decider } from "./decide.js";
import { withTimeout } from "./decide.js";
import type { NoulAnswer, Questions } from "./client.js";
import { toAuditEntry, type AuditSink } from "./audit.js";
import { lastUserText, type SessionReader } from "./harness.js";

export interface RoutingConfig {
  enabled: boolean;
  /** Route only when the session is running this model id (e.g. your default). */
  default: string;
  /** Cheap model id, same provider. */
  fast: string;
  /** Powerful model id, same provider. */
  capable: string;
  /** Confidence gate for either direction. */
  threshold: number;
  timeoutMs: number;
}

export const DEFAULT_ROUTING: RoutingConfig = {
  enabled: false,
  default: "",
  fast: "",
  capable: "",
  threshold: 0.75,
  timeoutMs: 2500,
};

export const ROUTING_QUESTIONS: Questions = {
  needs_full: {
    type: "noul",
    instructions: "Does this request need the most capable coding model rather than a fast, cheap one?",
    criteria: {
      true: "Multi-step architecture, tricky debugging, security-sensitive review, or a large refactor that needs deep reasoning",
      false: "Lookups, small edits, formatting, simple questions, boilerplate, or mechanical changes a fast model handles well",
    },
  },
};

export type RouteTarget = "fast" | "capable";

/** Pure: given P(needs full-capability model), pick a tier or stay put. */
export function routingPolicy(pNeedsFull: number, cfg: RoutingConfig): RouteTarget | null {
  if (pNeedsFull >= cfg.threshold) return "capable";
  if (1 - pNeedsFull >= cfg.threshold) return "fast";
  return null;
}

export interface RoutingEvent {
  readonly sessionID: string;
  readonly agent?: string;
  readonly kind: "primary" | "compaction" | "title" | "generate";
  model: { providerID: string; id: string; variant?: string };
}

export interface RoutingHost {
  session: {
    hook(
      name: "experimental.model.resolve",
      callback: (event: RoutingEvent) => Promise<void> | void
    ): Promise<{ dispose(): Promise<void> }>;
  } & SessionReader;
}

export async function registerRouting(host: RoutingHost, decider: Decider, cfg: RoutingConfig, audit: AuditSink) {
  return host.session.hook("experimental.model.resolve", async (event) => {
    if (event.kind !== "primary") return;
    if (event.model.id !== cfg.default) return; // respect explicit non-default picks

    const text = await lastUserText(host.session, event.sessionID).catch(() => undefined);
    if (!text || !text.trim()) return;

    const state = { request: text.slice(0, 8000) };
    const t0 = Date.now();
    let p: number;
    try {
      const res = await withTimeout(decider.decide(state, ROUTING_QUESTIONS), cfg.timeoutMs, "routing decision");
      p = (res.answers.needs_full as NoulAnswer).noul;
    } catch (e) {
      console.warn(`[openjev] routing: decision failed, keeping ${event.model.id} — ${((e as Error).message ?? "").slice(0, 200)}`);
      return;
    }
    if (typeof p !== "number") return;

    const target = routingPolicy(p, cfg);
    if (!target) return;

    const modelId = target === "fast" ? cfg.fast : cfg.capable;
    event.model = { ...event.model, id: modelId };
    await audit.record(
      toAuditEntry({
        tool: `route:${target}`,
        model: decider.model,
        backend: decider.backend,
        state,
        questions: ROUTING_QUESTIONS,
        answers: { needs_full: { type: "noul", noul: p } },
        latencyMs: Date.now() - t0,
        gated: { decision: { action: "auto", reason: `P(needs_full) ${p.toFixed(2)} -> ${modelId}` } },
      })
    );
    console.log(`[openjev] route: ${event.model.providerID}/${cfg.default} -> ${modelId} (P(needs_full) ${p.toFixed(2)})`);
  });
}
