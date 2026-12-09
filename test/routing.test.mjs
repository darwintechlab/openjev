import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ROUTING, ROUTING_QUESTIONS, routingPolicy, registerRouting } from "../dist/src/routing.js";

const sink = { record: async () => {}, recent: async () => [] };

const cfg = { ...DEFAULT_ROUTING, enabled: true, default: "gpt-6.1-sol", fast: "gpt-5.4-mini", capable: "gpt-6.2-sol" };

function fakeDecider(p) {
  return {
    backend: "mock",
    model: "mock",
    async decide(_state, questions) {
      const answers = {};
      for (const id of Object.keys(questions)) answers[id] = { type: "noul", noul: p };
      return { model: "mock", answers, usage: {} };
    },
  };
}

function fakeHost(messages) {
  const hooks = {};
  return {
    hooks,
    session: {
      hook: async (name, cb) => {
        hooks[name] = cb;
        return { dispose: async () => {} };
      },
      context: async () => messages,
    },
  };
}

const event = (over = {}) => ({
  sessionID: "ses_1",
  agent: "build",
  kind: "primary",
  model: { providerID: "openai", id: "gpt-6.1-sol" },
  ...over,
});

describe("routingPolicy (pure)", () => {
  it("confident-complex -> capable", () => {
    assert.equal(routingPolicy(0.9, cfg), "capable");
  });
  it("confident-simple -> fast", () => {
    assert.equal(routingPolicy(0.05, cfg), "fast");
  });
  it("uncertain -> stay on default", () => {
    assert.equal(routingPolicy(0.5, cfg), null);
    assert.equal(routingPolicy(0.74, cfg), null);
  });
});

describe("registerRouting hook behavior", () => {
  const hardTask = [{ role: "user", parts: [{ type: "text", text: "Refactor the auth layer and fix the race condition in the session store" }] }];

  it("routes a confident-simple request to the fast model", async () => {
    const host = fakeHost([{ role: "user", parts: [{ type: "text", text: "rename the variable foo to bar in src/a.ts" }] }]);
    await registerRouting(host, fakeDecider(0.02), cfg, sink);
    const ev = event();
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-5.4-mini");
    assert.equal(ev.model.providerID, "openai"); // provider is preserved
  });

  it("routes a confident-complex request to the capable model", async () => {
    const host = fakeHost(hardTask);
    await registerRouting(host, fakeDecider(0.95), cfg, sink);
    const ev = event();
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-6.2-sol");
  });

  it("keeps the default model when uncertain", async () => {
    const host = fakeHost(hardTask);
    await registerRouting(host, fakeDecider(0.5), cfg, sink);
    const ev = event();
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-6.1-sol");
  });

  it("never touches non-primary requests", async () => {
    const host = fakeHost(hardTask);
    await registerRouting(host, fakeDecider(0.95), cfg, sink);
    const ev = event({ kind: "title" });
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-6.1-sol");
  });

  it("respects an explicit non-default model selection", async () => {
    const host = fakeHost(hardTask);
    await registerRouting(host, fakeDecider(0.95), cfg, sink);
    const ev = event({ model: { providerID: "openai", id: "gpt-5.4-mini" } });
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-5.4-mini");
  });

  it("fail-open: decision errors keep the model", async () => {
    const host = fakeHost(hardTask);
    const decider = { backend: "mock", model: "mock", decide: async () => { throw new Error("net down"); } };
    await registerRouting(host, decider, cfg, sink);
    const ev = event();
    await host.hooks["experimental.model.resolve"](ev);
    assert.equal(ev.model.id, "gpt-6.1-sol");
  });

  it("asks exactly one calibrated question", () => {
    assert.equal(Object.keys(ROUTING_QUESTIONS).length, 1);
    assert.equal(ROUTING_QUESTIONS.needs_full.type, "noul");
  });
});
