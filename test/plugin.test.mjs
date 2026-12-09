import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { OpenJevPlugin } from "../dist/src/plugin.js";

process.env.JEV_BACKEND = "mock";
delete process.env.TYPESAFE_API_KEY;
delete process.env.OPENCODE_API_KEY;

function fakeCtx(options = {}) {
  const state = {
    tools: new Map(),
    hooks: {},
    disposed: false,
  };
  const storage = new Map();
  return {
    state,
    options,
    location: { directory: "/workspace/proj" },
    app: { name: "opencode", version: "2.4.5" },
    storage: {
      get: async (k) => storage.get(k),
      set: async (k, v) => {
        storage.set(k, v);
      },
    },
    tool: {
      transform: async (cb) => {
        cb({
          add: (t) => state.tools.set(t.name, t),
          list: () => [...state.tools.values()],
          update: () => {},
          remove: () => {},
          namespace: () => {},
          get: (id) => state.tools.get(id),
        });
        return { dispose: async () => {} };
      },
    },
    permission: {
      hook: async (name, cb) => {
        state.hooks[name] = cb;
        return { dispose: async () => {} };
      },
    },
    session: {
      hook: async (name, cb) => {
        state.hooks[name] = cb;
        return { dispose: async () => {} };
      },
      context: async () => [],
    },
    experimental: {
      generate: {
        decisions: async () => ({ answers: [] }), // unused: mock backend
      },
    },
  };
}

async function setup(options) {
  const ctx = fakeCtx(options);
  const cleanup = await OpenJevPlugin.setup(ctx);
  return { ctx, cleanup };
}

beforeEach(() => {
  // keep tests quiet
  const orig = console.log;
  console.log = () => {};
  console.warn = () => {};
  process.on("exit", () => {
    console.log = orig;
  });
});

describe("plugin setup (V2, mock backend)", () => {
  it("registers six jev_* tools", async () => {
    const { ctx } = await setup({ backend: "mock" });
    assert.deepEqual([...ctx.state.tools.keys()].sort(), ["jev_ask", "jev_audit", "jev_choice", "jev_doctor", "jev_noul", "jev_score"]);
  });

  it("wires the permission guard hook by default, routing only when configured", async () => {
    const { ctx } = await setup({ backend: "mock" });
    assert.equal(typeof ctx.state.hooks.evaluate, "function");
    assert.equal(ctx.state.hooks["experimental.model.resolve"], undefined);
  });

  it("wires routing when enabled with valid model ids", async () => {
    const { ctx } = await setup({
      backend: "mock",
      routing: { enabled: true, default: "m-default", fast: "m-fast", capable: "m-big" },
    });
    assert.equal(typeof ctx.state.hooks["experimental.model.resolve"], "function");
  });

  it("does not wire the guard when disabled", async () => {
    const { ctx } = await setup({ backend: "mock", guard: { enabled: false } });
    assert.equal(ctx.state.hooks.evaluate, undefined);
  });

  it("cleanup disposes without throwing", async () => {
    const { cleanup } = await setup({ backend: "mock" });
    await cleanup();
    assert.ok(true);
  });
});

describe("tool execution (mock decisions)", () => {
  it("jev_choice validates and returns typed JSON", async () => {
    const { ctx } = await setup({ backend: "mock" });
    const tool = ctx.state.tools.get("jev_choice");
    const res = await tool.execute(
      { state: "ticket: payout fails", instructions: "Route", criteria: JSON.stringify({ billing: "payment problems", technical: "bugs and outages" }) },
      { sessionID: "s", agent: "build", messageID: "m", id: "c" }
    );
    const j = JSON.parse(res.content);
    assert.ok(["billing", "technical"].includes(j.choice));
    assert.ok(j.confidence > 0 && j.confidence <= 1);
    assert.ok(j.gated.q.action === "auto" || j.gated.q.action === "escalate");
    assert.equal(j.model, "mock");
  });

  it("jev_choice rejects bad criteria", async () => {
    const { ctx } = await setup({ backend: "mock" });
    await assert.rejects(
      () => ctx.state.tools.get("jev_choice").execute({ state: "hi", instructions: "pick", criteria: "not-json" }, {}),
      /criteria must be/
    );
  });

  it("jev_noul returns noul 0..1 with a gate", async () => {
    const { ctx } = await setup({ backend: "mock" });
    const res = await ctx.state.tools.get("jev_noul").execute({ state: "pr deletes db", instructions: "Is risky?" }, {});
    const j = JSON.parse(res.content);
    assert.ok(j.noul >= 0 && j.noul <= 1);
    assert.equal(j.is_yes, j.noul > 0.5);
    assert.ok(j.confidence >= 0.5 && j.confidence <= 1);
  });

  it("jev_score validates levels", async () => {
    const { ctx } = await setup({ backend: "mock" });
    await assert.rejects(
      () => ctx.state.tools.get("jev_score").execute({ state: "hi", instructions: "rate", criteria: JSON.stringify(["only"]) }, {}),
      /at least 2 levels/
    );
    const res = await ctx.state.tools.get("jev_score").execute({ state: "hi", instructions: "rate", criteria: JSON.stringify(["low", "high"]) }, {});
    assert.equal(typeof JSON.parse(res.content).score, "number");
  });

  it("jev_ask answers several questions in one call", async () => {
    const { ctx } = await setup({ backend: "mock" });
    const res = await ctx.state.tools.get("jev_ask").execute(
      {
        state: "hello",
        questions: JSON.stringify({ a: { type: "noul", instructions: "is hello?" }, b: { type: "choice", instructions: "pick", criteria: { x: "option one", y: "option two" } } }),
      },
      {}
    );
    const j = JSON.parse(res.content);
    assert.equal(j.model, "mock");
    assert.ok(j.answers.a.noul >= 0);
    assert.ok(j.answers.b.choice);
    assert.ok(j.gated.a && j.gated.b);
  });

  it("jev_doctor reports ok plus engine status on mock", async () => {
    const { ctx } = await setup({ backend: "mock", routing: { enabled: true, default: "d", fast: "f", capable: "c" } });
    const res = await ctx.state.tools.get("jev_doctor").execute({}, {});
    const j = JSON.parse(res.content);
    assert.equal(j.ok, true);
    assert.equal(j.backend, "mock");
    assert.deepEqual(j.engines, { guard: true, routing: true });
  });

  it("jev_audit returns recorded decisions (newest first)", async () => {
    const { ctx } = await setup({ backend: "mock" });
    await ctx.state.tools.get("jev_noul").execute({ state: "first decision", instructions: "urgent?" }, {});
    await ctx.state.tools.get("jev_noul").execute({ state: "second decision", instructions: "urgent?" }, {});
    const res = await ctx.state.tools.get("jev_audit").execute({ limit: 10 }, {});
    const j = JSON.parse(res.content);
    assert.equal(j.count, 2);
    assert.equal(j.entries[0].tool, "jev_noul");
    assert.ok(j.entries[0].stateHash);
    assert.equal(j.entries[0].stateChars, "second decision".length);
  });
});
