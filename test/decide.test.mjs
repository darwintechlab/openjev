import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  toNativeQuestions,
  fromNativeAnswers,
  createDecider,
  resolveDeciderConfig,
  clipState,
  CONSOLE_SYSTEMONE_URL,
} from "../dist/src/decide.js";

const savedEnv = { ...process.env };

describe("question mapping -> native", () => {
  it("maps noul -> predicate with criteria", () => {
    const [q] = toNativeQuestions({
      is_urgent: { type: "noul", instructions: "Is urgent?", criteria: { true: "urgent", false: "chill" } },
    });
    assert.equal(q.type, "predicate");
    assert.equal(q.name, "is_urgent");
    assert.equal(q.instructions, "Is urgent?");
    assert.deepEqual(q.criteria, { true: "urgent", false: "chill" });
  });

  it("maps choice criteria -> choices array, dropping null descriptions", () => {
    const [q] = toNativeQuestions({
      team: { type: "choice", instructions: "Route", criteria: { billing: "payments", none: null } },
    });
    assert.equal(q.type, "choice");
    assert.deepEqual(q.choices, [
      { value: "billing", description: "payments" },
      { value: "none" },
    ]);
  });

  it("maps score levels -> levels array", () => {
    const [q] = toNativeQuestions({ sev: { type: "score", instructions: "Rate", criteria: ["low", "high"] } });
    assert.equal(q.type, "score");
    assert.deepEqual(q.levels, [{ label: "low" }, { label: "high" }]);
  });
});

describe("answer mapping <- native", () => {
  it("predicate -> noul", () => {
    const out = fromNativeAnswers([{ type: "predicate", name: "is_urgent", probability: 0.82 }]);
    assert.deepEqual(out.is_urgent, { type: "noul", noul: 0.82 });
  });

  it("choice -> probabilities record keyed by value", () => {
    const out = fromNativeAnswers([
      {
        type: "choice",
        name: "team",
        choice: "billing",
        probabilities: [
          { value: "billing", probability: 0.9 },
          { value: "tech", probability: 0.1 },
        ],
        confidence: 0.9,
      },
    ]);
    assert.equal(out.team.choice, "billing");
    assert.equal(out.team.probabilities.billing, 0.9);
    assert.equal(out.team.confidence, 0.9);
  });

  it("score -> legend and index-keyed probabilities", () => {
    const out = fromNativeAnswers([
      {
        type: "score",
        name: "sev",
        score: 1.2,
        probabilities: [
          { value: 0, label: "low", probability: 0.3 },
          { value: 1, label: "high", probability: 0.7 },
        ],
        confidence: 0.7,
      },
    ]);
    assert.equal(out.sev.score, 1.2);
    assert.equal(out.sev.legend["1"], "high");
    assert.equal(out.sev.probabilities["1"], 0.7);
  });

  it("throws a useful error on error answers", () => {
    assert.throws(
      () => fromNativeAnswers([{ type: "error", name: "bad", reason: "too many questions", message: "max 32" }]),
      /question "bad" failed: too many questions/
    );
  });
});

describe("createDecider backends", () => {
  it("native maps end to end through a fake decisions fn", async () => {
    const decider = createDecider(
      async (input) => {
        assert.equal(input.model.id, "jev-1.14");
        assert.equal(input.model.providerID, "opencode");
        assert.equal(input.input[0].type, "text");
        assert.equal(input.input[0].text, "ticket: payouts failing");
        assert.equal(input.questions[0].type, "predicate");
        return {
          answers: [{ type: "predicate", name: "is_urgent", probability: 0.9 }],
          tokens: { input: 42, output: 0 },
        };
      },
      { backend: "native", model: "jev-1.14" }
    );
    const res = await decider.decide("ticket: payouts failing", { is_urgent: { type: "noul", instructions: "urgent?" } });
    assert.equal(res.model, "jev-1.14");
    assert.equal(res.answers.is_urgent.noul, 0.9);
    assert.equal(res.usage.input_tokens, 42);
  });

  it("native honors a per-call model override", async () => {
    const decider = createDecider(async (input) => {
      assert.equal(input.model.id, "jev-1.13-free");
      return { answers: [{ type: "predicate", name: "q", probability: 0.5 }] };
    }, { backend: "native" });
    await decider.decide("hi", { q: { type: "noul", instructions: "?" } }, { model: "jev-1.13-free" });
  });

  it("native without a decisions fn throws", () => {
    assert.throws(() => createDecider(undefined, { backend: "native" }), /requires the OpenCode plugin context/);
  });

  it("custom without baseURL throws", () => {
    assert.throws(() => createDecider(undefined, { backend: "custom" }), /JEV_BASE_URL/);
  });

  it("mock is deterministic and offline", async () => {
    const decider = createDecider(undefined, { backend: "mock" });
    const q = { a: { type: "noul", instructions: "x" } };
    const r1 = await decider.decide("state", q);
    const r2 = await decider.decide("state", q);
    assert.equal(r1.model, "mock");
    assert.deepEqual(r1.answers, r2.answers);
  });
});

describe("resolveDeciderConfig", () => {
  beforeEach(() => {
    delete process.env.JEV_BACKEND;
    delete process.env.JEV_BASE_URL;
    delete process.env.OPENCODE_API_KEY;
    delete process.env.JEV_MODEL;
  });
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("defaults to native + jev-1.14", () => {
    const cfg = resolveDeciderConfig();
    assert.equal(cfg.backend, "native");
    assert.equal(cfg.model, "jev-1.14");
  });

  it("honors JEV_BACKEND=mock from the environment", () => {
    process.env.JEV_BACKEND = "mock";
    assert.equal(resolveDeciderConfig().backend, "mock");
  });

  it("console preset resolves to the Console System One endpoint", () => {
    process.env.OPENCODE_API_KEY = "oc_test";
    const cfg = resolveDeciderConfig({ backend: "console" });
    assert.equal(cfg.backend, "custom");
    assert.equal(cfg.baseURL, CONSOLE_SYSTEMONE_URL);
    assert.equal(cfg.apiKey, "oc_test");
    assert.equal(cfg.model, "jev-1.14");
  });
});

describe("clipState", () => {
  it("keeps short state as-is", () => {
    assert.equal(clipState("hello"), "hello");
  });
  it("serializes objects", () => {
    assert.deepEqual(JSON.parse(clipState({ a: 1 })), { a: 1 });
  });
  it("head+tail truncates oversized state with a marker", () => {
    const big = "x".repeat(200_000);
    const clipped = clipState(big, 1000);
    assert.ok(clipped.length < 2000);
    assert.ok(clipped.includes("[truncated"));
  });
  it("rejects empty state", () => {
    assert.throws(() => clipState("   "), /non-empty/);
  });
});
