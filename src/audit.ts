/** Structured audit log — privacy-safe, no secrets in state. */

export type AuditEntry = {
  at: string;
  model: string;
  backend: string;
  tool: string;
  stateHash: string;
  stateChars: number;
  questions: string[];
  answers: Record<string, { type: string; choice?: string; noul?: number; score?: number; confidence?: number }>;
  latencyMs: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  gated?: Record<string, { action: "auto" | "escalate"; reason: string }>;
};

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function toAuditEntry(args: {
  tool: string;
  model: string;
  backend: string;
  state: string | object;
  questions: Record<string, unknown>;
  answers: Record<string, unknown>;
  latencyMs: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  gated?: Record<string, { action: "auto" | "escalate"; reason: string }>;
}): AuditEntry {
  const stateStr = typeof args.state === "string" ? args.state : JSON.stringify(args.state);
  return {
    at: new Date().toISOString(),
    model: args.model,
    backend: args.backend,
    tool: args.tool,
    stateHash: hash(stateStr),
    stateChars: stateStr.length,
    questions: Object.keys(args.questions),
    answers: Object.fromEntries(
      Object.entries(args.answers as Record<string, { type: string; choice?: string; noul?: number; score?: number; confidence?: number }>).map(([k, v]) => [
        k,
        { type: v.type, choice: v.choice, noul: v.noul, score: v.score, confidence: v.confidence },
      ])
    ),
    latencyMs: Math.round(args.latencyMs),
    usage: args.usage,
    gated: args.gated,
  };
}

/** Format for the OpenCode server log — keep stateHash, not raw state */
export function auditLogLine(e: AuditEntry): string {
  const g = e.gated ? ` gated=${Object.entries(e.gated).map(([k, v]) => `${k}:${v.action}`).join(",")}` : "";
  return `jev ${e.tool} ${e.model}/${e.backend} ${e.latencyMs}ms hash=${e.stateHash}${g} conf=${Object.values(e.answers).map((a) => a.confidence?.toFixed(2) ?? a.noul?.toFixed(2) ?? "-").join(",")}`;
}

// ---- audit sink (OpenCode V2: console line + durable ring buffer) ----

/** Structural stand-in for the plugin context's storage (JSON values). */
export interface AuditStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export interface AuditSink {
  record(entry: AuditEntry): Promise<void>;
  recent(limit?: number): Promise<AuditEntry[]>;
}

const AUDIT_KEY = "audit/recent";

/**
 * Every decision the engine makes lands here: one compact line in the
 * OpenCode server log, plus a rolling buffer in plugin storage that
 * `jev_audit` reads back. Storage is best-effort; logging never throws.
 */
export function createAuditSink(storage?: AuditStorage, opts: { max?: number; quiet?: boolean } = {}): AuditSink {
  const max = opts.max ?? 500;
  return {
    async record(entry) {
      if (!opts.quiet) console.log(`[openjev] ${auditLogLine(entry)}`);
      if (!storage) return;
      try {
        const cur = (await storage.get(AUDIT_KEY)) as AuditEntry[] | undefined;
        const next = [...(Array.isArray(cur) ? cur : []), entry].slice(-max);
        await storage.set(AUDIT_KEY, next);
      } catch {
        /* best-effort */
      }
    },
    async recent(limit = 50) {
      if (!storage) return [];
      try {
        const cur = (await storage.get(AUDIT_KEY)) as AuditEntry[] | undefined;
        return (Array.isArray(cur) ? cur : []).slice(-limit);
      } catch {
        return [];
      }
    },
  };
}
