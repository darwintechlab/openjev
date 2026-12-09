/**
 * Decider — one typed-decision interface over three backends.
 *
 *  native  — OpenCode's own decisions API (ctx.experimental.generate.decisions).
 *            Decision models are hosted on the `opencode` provider (jev-1.14,
 *            gemini-decision-1, …), so auth and billing ride the already
 *            connected OpenCode account. No separate API key. This is the
 *            default.
 *  custom  — any System One HTTP endpoint: self-hosted OpenJev, TypeSafe,
 *            OpenRouter, Vercel AI Gateway, or the OpenCode Console endpoint
 *            directly (`backend: "console"`).
 *  mock    — deterministic offline answers. CI and tests.
 *
 * The public question vocabulary stays the plugin's own (noul / choice /
 * score). The `native` backend maps it onto OpenCode's (predicate / choice /
 * score) in both directions, so callers never see the difference.
 */

import {
  decide as decideSystemOne,
  mockAnswer,
  validateQuestions,
  MAX_STATE_CHARS,
  type Answer,
  type JevResponse,
  type NoulAnswer,
  type Questions,
} from "./client.js";
import { smartTruncate } from "./state.js";

export type BackendMode = "native" | "custom" | "mock";
export type BackendRequest = BackendMode | "console";

// ---- environment (kept local; shell vars always beat .env) ----
function env(name: string): string | undefined {
  return (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[name];
}

// ---- native (OpenCode decisions API) shapes ----
export type NativePredicateQuestion = {
  type: "predicate";
  name: string;
  instructions: string;
  criteria?: { true?: string; false?: string };
};
export type NativeChoiceQuestion = {
  type: "choice";
  name: string;
  instructions: string;
  choices: ReadonlyArray<{ value: string; description?: string }>;
};
export type NativeScoreQuestion = {
  type: "score";
  name: string;
  instructions: string;
  levels: ReadonlyArray<{ label: string; description?: string }>;
};
export type NativeQuestion = NativePredicateQuestion | NativeChoiceQuestion | NativeScoreQuestion;

export type NativeAnswer =
  | { type: "predicate"; name: string; probability: number }
  | { type: "choice"; name: string; choice: string | boolean; probabilities: ReadonlyArray<{ value: string | boolean; probability: number }>; confidence: number }
  | { type: "score"; name: string; score: number; probabilities: ReadonlyArray<{ value: number; label: string; probability: number }>; confidence: number }
  | { type: "error"; name: string; reason: string; message?: string };

export type NativeDecisionInput = {
  model: { id: string; providerID: string; variant?: string };
  /** Text part(s) carrying the state; JSON/file parts are valid on the real API but unused here. */
  input: ReadonlyArray<{ type: "text"; text: string }>;
  questions: ReadonlyArray<NativeQuestion>;
};
export type NativeDecisions = (
  input: NativeDecisionInput
) => Promise<{ answers: ReadonlyArray<NativeAnswer>; cost?: number; tokens?: { input?: number; output?: number } }>;

// ---- mapping: plugin questions -> native questions ----
export function toNativeQuestions(questions: Questions): NativeQuestion[] {
  return Object.entries(questions).map(([id, q]) => {
    if (q.type === "noul") {
      const nq: NativePredicateQuestion = { type: "predicate", name: id, instructions: q.instructions };
      if (q.criteria) nq.criteria = { true: q.criteria.true, false: q.criteria.false };
      return nq;
    }
    if (q.type === "choice") {
      const nq: NativeChoiceQuestion = {
        type: "choice",
        name: id,
        instructions: q.instructions,
        choices: Object.entries(q.criteria).map(([value, desc]) => ({
          value,
          ...(desc ? { description: desc } : {}),
        })),
      };
      return nq;
    }
    const nq: NativeScoreQuestion = {
      type: "score",
      name: id,
      instructions: q.instructions,
      levels: q.criteria.map((label) => ({ label })),
    };
    return nq;
  });
}

// ---- mapping: native answers -> plugin answers ----
export function fromNativeAnswers(answers: ReadonlyArray<NativeAnswer>): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const a of answers) {
    if (a.type === "error") {
      throw new Error(`decision question "${a.name}" failed: ${a.reason}${a.message ? ` (${a.message})` : ""}`);
    }
    if (a.type === "predicate") {
      out[a.name] = { type: "noul", noul: a.probability };
    } else if (a.type === "choice") {
      const probabilities: Record<string, number> = {};
      for (const p of a.probabilities) probabilities[String(p.value)] = p.probability;
      out[a.name] = { type: "choice", choice: String(a.choice), probabilities, confidence: a.confidence };
    } else {
      const legend: Record<string, string> = {};
      const probabilities: Record<string, number> = {};
      for (const p of a.probabilities) {
        legend[String(p.value)] = p.label;
        probabilities[String(p.value)] = p.probability;
      }
      out[a.name] = { type: "score", score: a.score, legend, probabilities, confidence: a.confidence };
    }
  }
  return out;
}

// ---- state clipping shared by every backend ----
export function clipState(state: string | object, max = MAX_STATE_CHARS): string {
  const asString = typeof state === "string" ? state : JSON.stringify(state);
  if (!asString.trim()) throw new Error("state must be a non-empty string or object");
  const { text } = smartTruncate(asString, max);
  return text;
}

/** Reject a promise after `ms`. Used to fail decisions fast inside hooks. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label = "decision"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

// ---- decider ----
export const DEFAULT_NATIVE_MODEL = "jev-1.14";
export const CONSOLE_SYSTEMONE_URL = "https://opencode.ai/inference/systemone/v1/systemone";

export interface DeciderConfig {
  backend?: BackendRequest;
  model?: string;
  providerID?: string; // native only, default "opencode"
  baseURL?: string; // custom only
  apiKey?: string; // custom only
  timeoutMs?: number;
  maxRetries?: number;
}

export interface Decider {
  readonly backend: BackendMode;
  readonly model: string;
  readonly providerID?: string;
  decide(state: string | object, questions: Questions, opts?: { model?: string }): Promise<JevResponse>;
}

export function resolveDeciderConfig(cfg: DeciderConfig = {}): Required<Pick<DeciderConfig, "backend" | "model">> & DeciderConfig {
  const requested = (cfg.backend ?? (env("JEV_BACKEND") as BackendRequest | undefined) ?? "native").trim() as BackendRequest;
  const backend: BackendMode = requested === "console" ? "custom" : requested === "native" ? "native" : requested === "custom" ? "custom" : "mock";

  let baseURL = cfg.baseURL ?? env("JEV_BASE_URL");
  let apiKey = cfg.apiKey ?? env("JEV_API_KEY");
  let model = (cfg.model ?? env("JEV_MODEL") ?? "").trim();
  if (requested === "console") {
    baseURL = baseURL ?? CONSOLE_SYSTEMONE_URL;
    apiKey = apiKey ?? env("OPENCODE_API_KEY");
    model = model || DEFAULT_NATIVE_MODEL;
  }
  if (backend === "native") model = model || DEFAULT_NATIVE_MODEL;
  if (backend === "custom") model = model || "jev-latest";
  if (backend === "mock") model = "mock";
  if (backend === "custom" && !baseURL) {
    throw new Error("custom backend requires JEV_BASE_URL (or options.baseURL) pointing at a System One endpoint");
  }
  return { backend, model, providerID: cfg.providerID, baseURL, apiKey, timeoutMs: cfg.timeoutMs, maxRetries: cfg.maxRetries };
}

/**
 * Build the Decider. `nativeDecisions` is the plugin context's
 * `ctx.experimental.generate.decisions`; omit it for library/CI use where
 * only `mock`/`custom` make sense.
 */
export function createDecider(nativeDecisions: NativeDecisions | undefined, cfg: DeciderConfig = {}): Decider {
  const resolved = resolveDeciderConfig(cfg);

  if (resolved.backend === "native") {
    if (!nativeDecisions) throw new Error("native backend requires the OpenCode plugin context (ctx.experimental.generate.decisions)");
    const providerID = resolved.providerID ?? "opencode";
    return {
      backend: "native",
      model: resolved.model,
      providerID,
      async decide(state, questions, opts) {
        validateQuestions(questions);
        const stateStr = clipState(state);
        const model = opts?.model?.trim() || resolved.model;
        const res = await nativeDecisions({
          model: { providerID, id: model },
          input: [{ type: "text", text: stateStr }],
          questions: toNativeQuestions(questions),
        });
        return {
          model,
          answers: fromNativeAnswers(res.answers),
          usage: { input_tokens: res.tokens?.input, output_tokens: res.tokens?.output },
        };
      },
    };
  }

  if (resolved.backend === "custom") {
    return {
      backend: "custom",
      model: resolved.model,
      async decide(state, questions, opts) {
        return decideSystemOne(state, questions, {
          backend: "custom",
          baseURL: resolved.baseURL,
          apiKey: resolved.apiKey,
          model: opts?.model?.trim() || resolved.model,
          timeoutMs: resolved.timeoutMs,
          maxRetries: resolved.maxRetries,
        });
      },
    };
  }

  return {
    backend: "mock",
    model: "mock",
    async decide(state, questions) {
      validateQuestions(questions);
      const stateStr = clipState(state);
      return {
        model: "mock",
        answers: mockAnswer(stateStr, questions),
        usage: { input_tokens: stateStr.length, output_tokens: 0 },
      };
    },
  };
}

/** Confidence of a noul answer: distance from the 0.5 coin-flip. */
export function noulConfidence(answer: NoulAnswer): number {
  return Math.max(answer.noul, 1 - answer.noul);
}
