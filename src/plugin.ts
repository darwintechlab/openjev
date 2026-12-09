/**
 * OpenJev — the decision engine for OpenCode V2.
 *
 * Instead of merely exposing tools the agent may or may not call, the
 * plugin wires the harness's own decision points to a calibrated decision
 * model (Jev / System One):
 *
 *   permission.evaluate   -> guardrail engine (auto-allow confident-safe at
 *                            P>=0.95, escalate confident-risky, fail-closed)
 *   experimental.model.resolve -> model-tier routing (opt-in)
 *   jev_* tools           -> agent-initiated typed decisions
 *
 * Default backend is OpenCode's native decisions API (decision models on
 * the `opencode` provider — no separate key). Self-hosted System One
 * endpoints and offline mock remain available.
 */

import { Plugin } from "@opencode/plugin";
import { createDecider, type NativeDecisionInput } from "./decide.js";
import { createAuditSink } from "./audit.js";
import { parseOptions } from "./options.js";
import { buildTools } from "./tools.js";
import { registerGuard, type GuardHost } from "./guard.js";
import { registerRouting, type RoutingHost } from "./routing.js";
import { loadDotEnv } from "./dotenv.js";

export const OpenJevPlugin = Plugin.define({
  id: "openjev",
  async setup(ctx) {
    // opencode does not load .env into the server process; the custom
    // backend path still benefits from it. Shell/OS vars always win.
    const dotenv = loadDotEnv([`${ctx.location.directory}/.env`]);
    const cfg = parseOptions(ctx.options);

    const nativeDecisions = (input: NativeDecisionInput) => ctx.experimental.generate.decisions(input);
    let decider;
    try {
      decider = createDecider(nativeDecisions, cfg.decider);
    } catch (e) {
      console.warn(`[openjev] falling back to mock backend — ${(e as Error).message}`);
      decider = createDecider(undefined, { backend: "mock" });
    }
    const audit = createAuditSink(ctx.storage, { max: cfg.auditMaxEntries });

    const registrations: Array<{ dispose(): Promise<void> }> = [];

    // 1. jev_* tools
    registrations.push(
      await ctx.tool.transform((editor) => {
        for (const tool of buildTools(decider, audit, { guardEnabled: cfg.guard.enabled, routingEnabled: cfg.routing.enabled })) {
          editor.add(tool);
        }
      })
    );

    // 2. guardrail engine — permission.evaluate
    if (cfg.guard.enabled) {
      registrations.push(await registerGuard(ctx as unknown as GuardHost, decider, cfg.guard, audit));
    }

    // 3. model-tier routing — experimental.model.resolve
    if (cfg.routing.enabled) {
      registrations.push(await registerRouting(ctx as unknown as RoutingHost, decider, cfg.routing, audit));
    }

    console.log(
      `[openjev] decision engine ready — backend=${decider.backend} model=${decider.model}` +
        `${decider.providerID ? ` (${decider.providerID})` : ""}` +
        `${dotenv.loaded.length ? ` env=[${dotenv.loaded.join(", ")}]` : ""}` +
        ` guard=${cfg.guard.enabled ? `on(${cfg.guard.scope})` : "off"}` +
        ` routing=${cfg.routing.enabled ? `on(${cfg.routing.default} -> ${cfg.routing.fast} | ${cfg.routing.capable})` : "off"}`
    );

    return async () => {
      for (const r of registrations.reverse()) await r.dispose().catch(() => {});
    };
  },
});

export const OpenJev = OpenJevPlugin;
export const Jev = OpenJevPlugin;
export default OpenJevPlugin;
