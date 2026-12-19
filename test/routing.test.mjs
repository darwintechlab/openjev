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

describe("registerRouting per-turn cache", () => {
  const userMsg = (text, id) => ({
    ...(id ? { id } : {}),
    role: "user",
    parts: [{ type: "text", text }],
  });

  function countingDecider(pFn) {
    let calls = 0;
    return {
      get calls() {
        return calls;
      },
      backend: "mock",
      model: "mock",
      async decide(state, questions) {
        calls += 1;
        const p = typeof pFn === "function" ? pFn(calls, state) : pFn;
        const answers = {};
        for (const id of Object.keys(questions)) answers[id] = { type: "noul", noul: p };
        return { model: "mock", answers, usage: {} };
      },
    };
  }

  function recordingAudit() {
    const entries = [];
    return {
      entries,
      record: async (e) => {
        entries.push(e);
      },
      recent: async () => entries,
    };
  }

  it("reuses the routed model and emits 1 audit entry across tool continuations in the same turn", async () => {
    const transcript = [userMsg("rename foo to bar", "msg_1")];
    const host = fakeHost(transcript);
    const decider = countingDecider(0.02);
    const audit = recordingAudit();
    await registerRouting(host, decider, cfg, audit);

    const resolve = host.hooks["experimental.model.resolve"];

    const ev1 = event();
    await resolve(ev1);
    assert.equal(ev1.model.id, "gpt-5.4-mini");

    // Simulate assistant tool calls and tool outputs within the same user turn
    transcript.push({ role: "assistant", parts: [{ type: "text", text: "calling tool..." }] });
    const ev2 = event();
    await resolve(ev2);
    assert.equal(ev2.model.id, "gpt-5.4-mini");

    transcript.push({ role: "tool", parts: [{ type: "text", text: "tool result" }] });
    const ev3 = event();
    await resolve(ev3);
    assert.equal(ev3.model.id, "gpt-5.4-mini");

    assert.equal(decider.calls, 1);
    assert.equal(audit.entries.length, 1);
  });

  it("invalidates cache on a new user turn (new message id or repeated prompt without id)", async () => {
    const transcript = [userMsg("rename foo to bar", "msg_1")];
    const host = fakeHost(transcript);
    const decider = countingDecider((call) => (call === 1 ? 0.02 : 0.95));
    const audit = recordingAudit();
    await registerRouting(host, decider, cfg, audit);

    const resolve = host.hooks["experimental.model.resolve"];

    const ev1 = event();
    await resolve(ev1);
    assert.equal(ev1.model.id, "gpt-5.4-mini");

    // New turn with identical prompt text but new message id
    transcript.push(userMsg("rename foo to bar", "msg_2"));
    const ev2 = event();
    await resolve(ev2);
    assert.equal(ev2.model.id, "gpt-6.2-sol");
    assert.equal(decider.calls, 2);
    assert.equal(audit.entries.length, 2);

    // Without message ids, repeating the exact same prompt in a new turn still re-evaluates
    const noIdTranscript = [userMsg("same prompt")];
    const host2 = fakeHost(noIdTranscript);
    const decider2 = countingDecider((call) => (call === 1 ? 0.02 : 0.95));
    await registerRouting(host2, decider2, cfg, sink);
    const resolve2 = host2.hooks["experimental.model.resolve"];

    const evA = event();
    await resolve2(evA);
    assert.equal(evA.model.id, "gpt-5.4-mini");

    noIdTranscript.push({ role: "assistant", parts: [{ type: "text", text: "done" }] });
    noIdTranscript.push(userMsg("same prompt"));
    const evB = event();
    await resolve2(evB);
    assert.equal(evB.model.id, "gpt-6.2-sol");
    assert.equal(decider2.calls, 2);
  });

  it("caches default-kept turns (target === null) across tool continuations", async () => {
    const transcript = [userMsg("ambiguous request", "msg_10")];
    const host = fakeHost(transcript);
    const decider = countingDecider(0.5);
    const audit = recordingAudit();
    await registerRouting(host, decider, cfg, audit);

    const resolve = host.hooks["experimental.model.resolve"];
    const ev1 = event();
    await resolve(ev1);
    assert.equal(ev1.model.id, "gpt-6.1-sol");

    transcript.push({ role: "assistant", parts: [{ type: "text", text: "step 1" }] });
    const ev2 = event();
    await resolve(ev2);
    assert.equal(ev2.model.id, "gpt-6.1-sol");

    assert.equal(decider.calls, 1);
    assert.equal(audit.entries.length, 0);
  });

  it("bounds turn cache size to 200 sessions", async () => {
    const transcript = [userMsg("quick question", "msg_1")];
    const host = fakeHost(transcript);
    const decider = countingDecider(0.02);
    await registerRouting(host, decider, cfg, sink);

    const resolve = host.hooks["experimental.model.resolve"];
    for (let i = 0; i < 201; i++) {
      await resolve(event({ sessionID: `ses_${i}` }));
    }
    assert.equal(decider.calls, 201);

    // Most recent session stays cached
    await resolve(event({ sessionID: "ses_200" }));
    assert.equal(decider.calls, 201);

    // Oldest session (ses_0) was evicted at 201st entry
    await resolve(event({ sessionID: "ses_0" }));
    assert.equal(decider.calls, 202);
  });
});
