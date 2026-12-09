/**
 * opencode-openjev — decision engine for OpenCode V2.
 *
 * Entry point. The default export is the V2 plugin definition
 * (`Plugin.define({ id, setup })`) — OpenCode reads `id` and `setup`
 * from it. Named exports are the public SDK surface for direct use.
 */

export { OpenJevPlugin, OpenJev, Jev } from "./src/plugin.js";
export type { BackendRequest, BackendMode, Decider, DeciderConfig, NativeDecisionInput } from "./src/decide.js";
export { createDecider, resolveDeciderConfig, toNativeQuestions, fromNativeAnswers, withTimeout, clipState, noulConfidence } from "./src/decide.js";
export type { Questions, Question, ChoiceQuestion, NoulQuestion, ScoreQuestion, Answer, ChoiceAnswer, NoulAnswer, ScoreAnswer, JevResponse } from "./src/client.js";
export { decide as decideSystemOne, resolveBackend, mockAnswer, validateQuestions, resolveAuth } from "./src/client.js";
export type { GuardConfig, GuardPolicyResult, GuardEvent, Effect } from "./src/guard.js";
export { DEFAULT_GUARD, GUARD_QUESTIONS, guardPolicy, registerGuard, looksRiskyCommand, looksSensitivePath, worthEvaluating } from "./src/guard.js";
export type { RoutingConfig, RoutingEvent, RouteTarget } from "./src/routing.js";
export { DEFAULT_ROUTING, ROUTING_QUESTIONS, routingPolicy, registerRouting } from "./src/routing.js";
export { DEFAULT_THRESHOLDS, gateChoice, gateNoul, gateScore, gateGuardrail, gateGuardrailFlags, gateAnswer } from "./src/gate.js";
export { toAuditEntry, auditLogLine, createAuditSink } from "./src/audit.js";
export type { AuditEntry, AuditSink } from "./src/audit.js";
export { parseOptions } from "./src/options.js";
export type { OpenJevPluginOptions, ResolvedOptions } from "./src/options.js";
export { extractLastUserText, lastUserText } from "./src/harness.js";
export { loadDotEnv, dotEnvPaths, type DotEnvResult } from "./src/dotenv.js";
export { smartTruncate, lintChoiceCriteria, lintScoreLevels } from "./src/state.js";

import { OpenJevPlugin } from "./src/plugin.js";

export default OpenJevPlugin;
