import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.JEV_BACKEND = "mock";
delete process.env.TYPESAFE_API_KEY;

describe("package entry (OpenCode V2 loader contract)", () => {
  it("default-exports a Plugin.define { id, setup }", async () => {
    const mod = await import("../dist/index.js");
    const entry = mod.default;
    assert.equal(typeof entry, "object");
    assert.ok(entry && !Array.isArray(entry));
    assert.equal(entry.id, "openjev");
    assert.equal(typeof entry.setup, "function");
  });

  it("keeps the public SDK exports", async () => {
    const mod = await import("../dist/index.js");
    assert.equal(typeof mod.OpenJevPlugin, "object");
    assert.equal(typeof mod.createDecider, "function");
    assert.equal(typeof mod.decideSystemOne, "function");
    assert.equal(typeof mod.guardPolicy, "function");
    assert.equal(typeof mod.routingPolicy, "function");
    assert.equal(typeof mod.parseOptions, "function");
    assert.equal(typeof mod.createAuditSink, "function");
    assert.equal(typeof mod.GUARD_QUESTIONS, "object");
  });
});
