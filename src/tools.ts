/**
 * The `jev_*` tools — agent-initiated typed decisions, registered through
 * the V2 tool transform. Same JSON contracts as v0.1 (choice/noul/score/ask
 * + doctor) plus `jev_audit` to read the engine's decision log.
 */

import type { Info as ToolInfo } from "@opencode/plugin/promise/tool";
import type { Decider } from "./decide.js";
import { type AuditSink, toAuditEntry } from "./audit.js";
import { gateAnswer, gateChoice, gateNoul, gateScore } from "./gate.js";
import { lintChoiceCriteria, lintScoreLevels } from "./state.js";
import type { Answer, ChoiceAnswer, ChoiceQuestion, NoulAnswer, Questions, ScoreAnswer } from "./client.js";

const MAX_STATE_CHARS = 60_000;
const MAX_CRITERIA_OPTION_DESC = 2000;

// ---- input parsing (kept from v0.1) ----

function parseChoiceCriteria(input: unknown): Record<string, string | null> {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) throw new Error("criteria: must be a JSON object string mapping option -> description");
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (v !== null && typeof v !== "string") throw new Error(`criteria["${k}"]: value must be string or null`);
          if (typeof v === "string" && v.length > MAX_CRITERIA_OPTION_DESC) throw new Error(`criteria["${k}"]: description too long (max ${MAX_CRITERIA_OPTION_DESC})`);
        }
        return parsed as Record<string, string | null>;
      }
    } catch (e) {
      if ((e as Error).message.includes("description too long") || (e as Error).message.includes("value must")) throw e;
    }
    throw new Error('criteria must be a JSON object string, e.g. \'{"billing":"payments","technical":"bugs"}\'');
  }
  throw new Error("criteria must be a JSON object string");
}

function parseState(input: unknown): string | object {
  if (typeof input !== "string" || !input.trim()) throw new Error("state must be a non-empty string (or JSON string)");
  const trimmed = input.trim();
  if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < MAX_STATE_CHARS) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return input;
    }
  }
  return input;
}

const out = (value: unknown) => JSON.stringify(value, null, 2);

// ---- tool builder ----

export interface ToolEngines {
  guardEnabled: boolean;
  routingEnabled: boolean;
}

export function buildTools(decider: Decider, audit: AuditSink, engines: ToolEngines): ToolInfo[] {
  /** Run one decision, audit it, return the JSON-string payload. */
  async function run(
    tool: string,
    state: string | object,
    questions: Questions,
    model: string | undefined,
    finish: (answers: Record<string, Answer>) => Record<string, unknown>
  ): Promise<{ content: string }> {
    const t0 = Date.now();
    try {
      const res = await decider.decide(state, questions, { model: model?.trim() || undefined });
      const gated: Record<string, { action: "auto" | "escalate"; reason: string }> = {};
      for (const [id, ans] of Object.entries(res.answers)) gated[id] = gateAnswer(ans as Answer);
      await audit.record(
        toAuditEntry({
          tool,
          model: res.model,
          backend: decider.backend,
          state,
          questions,
          answers: res.answers,
          latencyMs: Date.now() - t0,
          usage: res.usage,
          gated,
        })
      );
      return { content: out({ ...finish(res.answers), gated, usage: res.usage }) };
    } catch (e) {
      console.warn(`[openjev] ${tool} failed: ${((e as Error).message ?? "").slice(0, 300)}`);
      throw e;
    }
  }

  const stateSchema = (extra: Record<string, unknown> = {}) => ({
    type: "object",
    properties: {
      state: { type: "string", description: "Application state to decide on — ticket, transcript, file diff, command, or JSON. Can be a string or a JSON string." },
      ...extra,
    },
    required: ["state"],
    additionalProperties: false,
  });
  const modelSchema = { type: "string", description: "Override the decision model id (default: the plugin's configured model)" };

  const jev_choice: ToolInfo = {
    name: "jev_choice",
    description:
      "Typed Choice decision via Jev (System One). Use instead of LLM text generation when the answer is one of a bounded set. Returns {choice, probabilities, confidence, gated} with calibrated probabilities — no hallucination possible. Gate: auto if conf>=0.75 else escalate to LLM/human for rationale. Use for routing, classification, triage, verdicts.",
    input: stateSchema({
      instructions: { type: "string", description: "What to decide. One well-scoped question, e.g. 'Route this ticket to the correct team'" },
      criteria: { type: "string", description: 'JSON object mapping option -> rubric sentence. Example: \'{"billing":"payments","technical":"bugs","spam":"irrelevant"}\'' },
      model: modelSchema,
    }),
    async execute(args) {
      const criteria = parseChoiceCriteria((args as { criteria: unknown }).criteria);
      if (Object.keys(criteria).length < 2) throw new Error("choice criteria requires at least 2 options");
      const warnings = lintChoiceCriteria(criteria);
      if (warnings.length) console.warn(`[openjev] jev_choice criteria lint: ${warnings.join(" | ")}`);
      const instructions = String((args as { instructions?: string }).instructions ?? "").trim();
      if (!instructions) throw new Error("instructions must be a non-empty string");
      const state = parseState((args as { state: unknown }).state);
      const questions: Questions = { q: { type: "choice", instructions, criteria } };
      return run("jev_choice", state, questions, (args as { model?: string }).model, (answers) => {
        const ans = answers.q as ChoiceAnswer;
        return { model: decider.model, choice: ans.choice, probabilities: ans.probabilities, confidence: ans.confidence, ...(warnings.length ? { warnings } : {}) };
      });
    },
  };
  // required field for choice
  (jev_choice.input as Record<string, unknown>).required = ["state", "instructions", "criteria"];

  const jev_noul: ToolInfo = {
    name: "jev_noul",
    description:
      "Typed Noul (yes/no) decision via Jev. Returns probability 0..1 (noul) plus is_yes and confidence. Use instead of LLM text for guardrails, approvals, escalation checks. Calibrated: higher confidence corresponds to higher accuracy. Gate: auto if max(noul,1-noul)>=0.75 else escalate.",
    input: stateSchema({
      instructions: { type: "string", description: "Yes/no question, e.g. 'Does this diff introduce a breaking change?' or 'Is this request urgent?'" },
      true_desc: { type: "string", description: "What yes (noul near 1) means" },
      false_desc: { type: "string", description: "What no (noul near 0) means" },
      model: modelSchema,
    }),
    async execute(args) {
      const instructions = String((args as { instructions?: string }).instructions ?? "").trim();
      if (!instructions) throw new Error("instructions must be a non-empty string");
      const state = parseState((args as { state: unknown }).state);
      const t = (args as { true_desc?: string }).true_desc;
      const f = (args as { false_desc?: string }).false_desc;
      const questions: Questions = {
        q: { type: "noul", instructions, ...(t || f ? { criteria: { true: t, false: f } } : {}) },
      };
      return run("jev_noul", state, questions, (args as { model?: string }).model, (answers) => {
        const ans = answers.q as NoulAnswer;
        const confidence = Math.max(ans.noul, 1 - ans.noul);
        return { model: decider.model, noul: ans.noul, is_yes: ans.noul > 0.5, confidence };
      });
    },
  };
  (jev_noul.input as Record<string, unknown>).required = ["state", "instructions"];

  const jev_score: ToolInfo = {
    name: "jev_score",
    description:
      "Typed Score via Jev. Rates state on an ordered rubric. Returns {score (weighted avg across levels), probabilities, confidence, legend, gated}. Use for urgency, quality, risk scoring. Gate: auto if conf>=0.65 else escalate.",
    input: stateSchema({
      instructions: { type: "string", description: "What to rate, e.g. 'Score urgency from low to critical'" },
      criteria: { type: "string", description: 'JSON array of ordered level descriptions, lowest first. Example: \'["low","medium","high","critical"]\'' },
      model: modelSchema,
    }),
    async execute(args) {
      let levels: unknown;
      try {
        levels = JSON.parse(String((args as { criteria: unknown }).criteria));
      } catch {
        throw new Error('criteria must be a JSON array string, e.g. \'["low","medium","high"]\'');
      }
      if (!Array.isArray(levels) || levels.length < 2) throw new Error("criteria must be an array with at least 2 levels");
      if (levels.length > 16) throw new Error("score supports at most 16 levels");
      for (const lvl of levels) if (typeof lvl !== "string" || !lvl.trim()) throw new Error("score levels must be non-empty strings");
      const warnings = lintScoreLevels(levels as string[]);
      if (warnings.length) console.warn(`[openjev] jev_score lint: ${warnings.join(" | ")}`);
      const instructions = String((args as { instructions?: string }).instructions ?? "").trim();
      if (!instructions) throw new Error("instructions must be a non-empty string");
      const state = parseState((args as { state: unknown }).state);
      const questions: Questions = { q: { type: "score", instructions, criteria: levels as string[] } };
      return run("jev_score", state, questions, (args as { model?: string }).model, (answers) => {
        const ans = answers.q as ScoreAnswer;
        return { model: decider.model, score: ans.score, probabilities: ans.probabilities, confidence: ans.confidence, legend: ans.legend, ...(warnings.length ? { warnings } : {}) };
      });
    },
  };
  (jev_score.input as Record<string, unknown>).required = ["state", "instructions", "criteria"];

  const jev_ask: ToolInfo = {
    name: "jev_ask",
    description:
      "Generic parallel Jev call. Send state + map of typed questions (choice/noul/score) and get calibrated answers in one fast round-trip. All questions evaluated in parallel, no context rot. Prefer this when you need multiple typed decisions at once. Each answer includes gated action.",
    input: {
      type: "object",
      properties: {
        state: { type: "string", description: "State (string or JSON string) to evaluate" },
        questions: {
          type: "string",
          description:
            'JSON object mapping id -> Question. Each Question: {type:"choice"|"noul"|"score", instructions:string, criteria:object|array}. Example: \'{"route":{"type":"choice","instructions":"Pick team","criteria":{"billing":"...","tech":"..."}},"is_urgent":{"type":"noul","instructions":"Is urgent?"}}\'',
        },
        model: modelSchema,
      },
      required: ["state", "questions"],
      additionalProperties: false,
    },
    async execute(args) {
      let questions: Questions;
      try {
        questions = JSON.parse(String((args as { questions: unknown }).questions));
      } catch (e) {
        throw new Error(`questions must be valid JSON: ${(e as Error).message}`);
      }
      for (const [id, q] of Object.entries(questions)) {
        if (q.type === "choice") {
          const w = lintChoiceCriteria((q as ChoiceQuestion).criteria);
          if (w.length) console.warn(`[openjev] jev_ask ${id} lint: ${w.join(" | ")}`);
        }
      }
      const state = parseState((args as { state: unknown }).state);
      return run("jev_ask", state, questions, (args as { model?: string }).model, (answers) => ({
        model: decider.model,
        answers,
      }));
    },
  };

  const jev_doctor: ToolInfo = {
    name: "jev_doctor",
    description:
      "Check OpenJev wiring: backend (native OpenCode decisions / custom System One / mock), decision model, and a live smoke decision. Also reports whether the guardrail and routing engines are active. No state needed.",
    input: {
      type: "object",
      properties: { probe_state: { type: "string", description: "Optional custom probe state" } },
      additionalProperties: false,
    },
    async execute(args) {
      const probe = String((args as { probe_state?: string }).probe_state ?? "").trim() || "Help! My payouts have been failing for 3 days.";
      const questions: Questions = {
        is_urgent: { type: "noul", instructions: "Does this convey urgency?" },
        team: {
          type: "choice",
          instructions: "Route to team",
          criteria: { billing: "payments/invoices", technical: "bugs/outages", sales: "buying", spam: "irrelevant" },
        },
      };
      const t0 = Date.now();
      try {
        const res = await decider.decide(probe, questions);
        const gated = { is_urgent: gateNoul((res.answers.is_urgent as NoulAnswer).noul), team: gateChoice((res.answers.team as ChoiceAnswer).confidence) };
        await audit.record(
          toAuditEntry({
            tool: "jev_doctor",
            model: res.model,
            backend: decider.backend,
            state: probe,
            questions,
            answers: res.answers,
            latencyMs: Date.now() - t0,
            usage: res.usage,
            gated,
          })
        );
        return {
          content: out({
            ok: true,
            backend: decider.backend,
            model: res.model,
            providerID: decider.providerID,
            answers: res.answers,
            gated,
            engines: { guard: engines.guardEnabled, routing: engines.routingEnabled },
            latencyMs: Date.now() - t0,
            usage: res.usage,
          }),
        };
      } catch (e) {
        return { content: out({ ok: false, backend: decider.backend, model: decider.model, engines: { guard: engines.guardEnabled, routing: engines.routingEnabled }, error: (e as Error).message }) };
      }
    },
  };

  const jev_audit: ToolInfo = {
    name: "jev_audit",
    description:
      "Read the OpenJev decision log — every engine and tool decision with its answer, confidence, and gated action (auto/escalate), plus permission-guard and model-routing verdicts. State is stored as a hash, not raw text. Use to review what the decision engine did.",
    input: {
      type: "object",
      properties: { limit: { type: "number", description: "How many recent entries to return (default 25)" } },
      additionalProperties: false,
    },
    async execute(args) {
      const limit = Math.max(1, Math.min(500, Number((args as { limit?: number }).limit ?? 25) || 25));
      const entries = await audit.recent(limit);
      return { content: out({ count: entries.length, entries: entries.slice().reverse() }) };
    },
  };

  return [jev_choice, jev_noul, jev_score, jev_ask, jev_doctor, jev_audit];
}
