/**
 * Plugin options (from `opencode.json` `plugins[].options`) resolved into
 * engine configuration. Everything has a safe default; nothing here throws —
 * a bad option logs a warning and falls back.
 */

import type { BackendRequest, DeciderConfig } from "./decide.js";
import { DEFAULT_GUARD, type GuardConfig } from "./guard.js";
import { DEFAULT_ROUTING, type RoutingConfig } from "./routing.js";

export interface OpenJevPluginOptions extends DeciderConfig {
  backend?: BackendRequest;
  guard?: Partial<GuardConfig>;
  routing?: Partial<RoutingConfig>;
  auditMaxEntries?: number;
}

export interface ResolvedOptions {
  decider: DeciderConfig;
  guard: GuardConfig;
  routing: RoutingConfig;
  auditMaxEntries: number;
}

function num(raw: unknown, fallback: number): number {
  const v = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : fallback;
}

function bool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

export function parseOptions(raw: Record<string, unknown> | undefined): ResolvedOptions {
  const o = (raw ?? {}) as Partial<OpenJevPluginOptions>;
  const warnings: string[] = [];

  const guardRaw = (o.guard ?? {}) as Record<string, unknown>;
  let guard: GuardConfig = {
    ...DEFAULT_GUARD,
    ...(typeof guardRaw.scope === "string" && ["ask", "all"].includes(guardRaw.scope) ? { scope: guardRaw.scope as GuardConfig["scope"] } : {}),
    ...(Array.isArray(guardRaw.actions) && guardRaw.actions.every((a) => typeof a === "string") ? { actions: guardRaw.actions as string[] } : {}),
    ...(guardRaw.actions !== undefined && !Array.isArray(guardRaw.actions) ? {} : {}),
    autoAllow: bool(guardRaw.autoAllow, DEFAULT_GUARD.autoAllow),
    autoAllowThreshold: num(guardRaw.autoAllowThreshold, DEFAULT_GUARD.autoAllowThreshold),
    escalateThreshold: num(guardRaw.escalateThreshold, DEFAULT_GUARD.escalateThreshold),
    denyMode: bool(guardRaw.denyMode, DEFAULT_GUARD.denyMode),
    enabled: bool(guardRaw.enabled, DEFAULT_GUARD.enabled),
  };
  if (guardRaw.actions !== undefined && !Array.isArray(guardRaw.actions)) warnings.push("guard.actions must be an array of action names — using defaults");
  if (guardRaw.scope !== undefined && !["ask", "all"].includes(String(guardRaw.scope))) warnings.push('guard.scope must be "ask" or "all" — using "ask"');
  if (guard.autoAllowThreshold < 0.5 || guard.autoAllowThreshold > 1) warnings.push("guard.autoAllowThreshold should be in [0.5, 1]");

  const routingRaw = (o.routing ?? {}) as Record<string, unknown>;
  const routing: RoutingConfig = {
    ...DEFAULT_ROUTING,
    enabled: bool(routingRaw.enabled, DEFAULT_ROUTING.enabled),
    default: typeof routingRaw.default === "string" ? routingRaw.default : DEFAULT_ROUTING.default,
    fast: typeof routingRaw.fast === "string" ? routingRaw.fast : DEFAULT_ROUTING.fast,
    capable: typeof routingRaw.capable === "string" ? routingRaw.capable : DEFAULT_ROUTING.capable,
    threshold: num(routingRaw.threshold, DEFAULT_ROUTING.threshold),
    timeoutMs: typeof routingRaw.timeoutMs === "number" ? routingRaw.timeoutMs : DEFAULT_ROUTING.timeoutMs,
  };
  if (routing.enabled && (!routing.default || !routing.fast || !routing.capable)) {
    warnings.push("routing.enabled=true needs routing.default, routing.fast and routing.capable model ids (same provider) — routing disabled");
    routing.enabled = false;
  }
  if (routing.enabled && routing.fast === routing.capable) warnings.push("routing.fast and routing.capable are the same model — routing is a no-op");

  for (const w of warnings) console.warn(`[openjev] options: ${w}`);

  return {
    decider: {
      backend: o.backend,
      model: o.model,
      providerID: o.providerID,
      baseURL: o.baseURL,
      apiKey: o.apiKey,
      timeoutMs: o.timeoutMs,
      maxRetries: o.maxRetries,
    },
    guard,
    routing,
    auditMaxEntries: typeof o.auditMaxEntries === "number" && o.auditMaxEntries > 0 ? Math.floor(o.auditMaxEntries) : 500,
  };
}
