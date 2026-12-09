import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseOptions } from "../dist/src/options.js";

describe("parseOptions defaults", () => {
  it("guard on with ask scope; routing off", () => {
    const cfg = parseOptions(undefined);
    assert.equal(cfg.guard.enabled, true);
    assert.equal(cfg.guard.scope, "ask");
    assert.deepEqual(cfg.guard.actions, ["shell", "edit", "read", "webfetch"]);
    assert.equal(cfg.guard.autoAllowThreshold, 0.95);
    assert.equal(cfg.guard.escalateThreshold, 0.8);
    assert.equal(cfg.routing.enabled, false);
    assert.equal(cfg.auditMaxEntries, 500);
  });

  it("passes decider options through", () => {
    const cfg = parseOptions({ backend: "mock", model: "jev-1.13-free" });
    assert.equal(cfg.decider.backend, "mock");
    assert.equal(cfg.decider.model, "jev-1.13-free");
  });

  it("deep-merges guard overrides", () => {
    const cfg = parseOptions({ guard: { scope: "all", denyMode: true, actions: ["shell"] } });
    assert.equal(cfg.guard.scope, "all");
    assert.equal(cfg.guard.denyMode, true);
    assert.deepEqual(cfg.guard.actions, ["shell"]);
    assert.equal(cfg.guard.enabled, true); // untouched default
  });

  it("disables routing when model ids are missing", () => {
    const cfg = parseOptions({ routing: { enabled: true } });
    assert.equal(cfg.routing.enabled, false);
  });

  it("invalid values fall back to defaults", () => {
    const cfg = parseOptions({
      guard: { autoAllowThreshold: "nope", escalateThreshold: 5 },
      auditMaxEntries: -3,
    });
    assert.equal(cfg.guard.autoAllowThreshold, 0.95);
    assert.equal(cfg.guard.escalateThreshold, 0.8);
    assert.equal(cfg.auditMaxEntries, 500);
  });
});
