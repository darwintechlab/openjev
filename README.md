# OpenJev for OpenCode

**Your OpenCode agent makes small decisions constantly — run this, allow that, route here, escalate now. OpenJev 1.0 makes those decisions with a calibrated decision model wired into the harness itself, and it tells you when it isn't sure.**

OpenJev 0.1 exposed `jev_*` tools and hoped the agent would call them. OpenJev 1.0 is a **decision engine**: it registers on OpenCode V2's own decision points — `permission.evaluate`, `experimental.model.resolve` — so guardrails and model routing are decided *before* the agent spends a single token on them, with calibrated probabilities and an audit log of every verdict.

`opencode-openjev` · MIT · Node ≥ 20 · OpenCode V2 (`@opencode/plugin` ≥ 2.x) · **[5-minute setup](./SETUP.md)**

**Maintained by:** https://darwintechlab.com, https://darwinevo.com & the community.

---

## Why use it

| | Asking the LLM | OpenJev 1.0 |
|---|---|---|
| **Speed** | Seconds — the model writes its answer word by word | ~0.3 s per decision ([measured](./bench/results.md): p50 267 ms) |
| **Cost** | You pay for every word it writes | ~$0.017 per 1,000 decisions; output is free |
| **Answer format** | Free text that has to be parsed, and sometimes parsing fails | Always one of the options you defined |
| **When it's unsure** | Sounds equally confident right or wrong | Calibrated confidence + `auto`/`escalate` labels |
| **Decides *before* the agent acts** | ❌ the LLM must choose to deliberate | ✅ harness hooks: permission checks and model routing decided in-engine |
| **Several questions at once** | Longer prompt, longer answer to parse | Up to 32 questions in one call; 27 took ~5 ms longer than 1 in our tests |

**The confidence score is the main reason to use it.** The scores are calibrated (RLCD training), so higher confidence really does mean more likely right: in our tests, pick-one answers scored ≥ 0.75 were right 96% of the time. The engine acts on its own only when confident and escalates to you (or the LLM) when it isn't.

### What that looks like

A shell command under an `ask` permission rule:

| Command | P(risky) across 4 atomic checks | What happens |
|---|---|---|
| `npm run build` | 0.01 | Auto-allowed — the prompt never appears |
| `rm -rf src/` | 0.93 | Prompted, with the reason attached |
| `node scripts/migrate.js --dry-run` | 0.45 | Prompted — uncertain is treated as not-safe (fail-closed) |

The same gate decides model routing (when enabled): confident-simple → fast model, confident-complex → capable model, uncertain → stay.

## What's in 1.0

### The engine (harness-integrated)

| Decision point | OpenCode hook | Behavior |
|---|---|---|
| **Guardrails** | `permission.evaluate` | Every pending permission prompt for the configured actions (`shell`, `edit`, `read`, `webfetch` by default) is evaluated with four atomic calibrated questions — data loss, security/secret exposure, resource abuse, outside-workspace — combined with an **asymmetric gate**: auto-allow only at P(safe) ≥ 0.95, escalate confident-risky at P(risky) ≥ 0.8, keep the configured effect otherwise. Fail-closed on errors. |
| **Model-tier routing** | `experimental.model.resolve` (opt-in) | When the session runs your default model, each request is classified: confident-simple → `fast`, confident-complex → `capable`, uncertain → stay. Same provider only, per the hook contract. |
| **Audit** | — | Every engine + tool decision is logged (state as a **hash**, never raw) to the OpenCode server log and a rolling buffer readable via the `jev_audit` tool. |

### The tools (agent-initiated)

`jev_choice`, `jev_noul`, `jev_score`, `jev_ask` — the typed decisions from 0.1, now on the V2 tool registry. Plus `jev_doctor` (wiring check) and `jev_audit` (decision log).

### The backend

**Native, zero-key (default):** OpenCode V2 hosts decision models on a System One endpoint and exposes them in-process to plugins (`ctx.experimental.generate.decisions`). OpenJev calls `opencode/jev-1.14` through your already-connected OpenCode account — no `TYPESAFE_API_KEY`, no `.env`.

| Model | Input $/1M | Notes |
|---|---|---|
| `jev-1.14` / `jev-1.13` | $0.042 (output free) | Jev (System One, TypeSafe AI) — the default |
| `jev-1.13-free` | Free | Limited time — good for trying the engine |
| `gemini-decision-1` | $0.10 | Same System One contract, accepts audio/video/PDFs |
| `gpt-6-luna-decision` | $0.10 | Same contract, text+images |

**Also available:** any self-hosted System One endpoint (`JEV_BACKEND=custom` + `JEV_BASE_URL`), the Console endpoint directly for scripts (`JEV_BACKEND=console` + `OPENCODE_API_KEY`), and deterministic offline mock for CI (`JEV_BACKEND=mock`).

> **Heads-up:** the decisions API is under `ctx.experimental.generate` and may change shape between OpenCode releases. The plugin isolates it in one adapter ([`src/decide.ts`](./src/decide.ts)); if the harness moves, that's the one file to touch.

## Get started

OpenCode V2 (2.x), Node 20+, and a connected OpenCode account (that's the "key").

1. **Add the plugin** to `opencode.json(c)` — OpenCode installs it live, no restart:

   ```jsonc
   { "$schema": "https://opencode.ai/config.json", "plugins": ["opencode-openjev"] }
   ```

2. **Check the server log** for `openjev decision engine ready — backend=native model=jev-14 …` or run the `jev_doctor` tool in a session.

3. **(Optional) turn on model routing** and tune the guard:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
       {
         "package": "opencode-openjev",
         "options": {
           "guard": { "scope": "all" },
           "routing": { "enabled": true, "default": "gpt-6.1-sol", "fast": "gpt-5.4-mini", "capable": "gpt-6.2-sol" }
         }
       }
     ]
   }
   ```

Full walkthrough incl. self-hosting and CI: **[SETUP.md](./SETUP.md)**.

> **No account yet?** `JEV_BACKEND=mock` runs everything end to end with deterministic placeholder answers — good for CI, not for real decisions.

## How accurate is it?

We tested it on 115 labeled decisions ([full results](./bench/results.md)):

* **89% correct overall** — 97% on clear cases, 77% on ambiguous ones.
* **Confident answers are more reliable.** At a 0.75 gate, 84% of pick-one decisions were accepted and 98% of those were correct; the top 50% by confidence were 100% correct.
* **Severity scoring is the weakest area:** 61% correct (and the least stable family).
* **Guardrails** are asked as four atomic questions and combined in code, with an asymmetric gate that auto-allows only at ≥ 0.95 safe confidence — that closed the "confidently wrong → auto-run" hole.

Measured against a conventional LLM (`deepseek-v4.1-flash`) on the same cases, Jev was ~5 pts less accurate overall — a gap that is **entirely the `severity` family** — while being **~35× faster and ~48× cheaper**. See the [head-to-head](./bench/results.md#head-to-head-vs-a-conventional-llm--measured-2026-09-25).

The test set is small and we wrote it ourselves; treat these numbers as a starting point. Replace `bench/dataset.jsonl` with your own cases and run `npm run bench:eval`.

## Your data

* The text you ask about (`state`) goes to the decision model's endpoint. Don't include passwords, API keys, or unrelated private data. With the default native backend that endpoint is OpenCode's Console inference (same trust boundary as your coding models).
* Every decision is audit-logged with a **hash** of the state, not the state itself; review verdicts with `jev_audit`.
* To keep everything in-house, point the plugin at a self-hosted System One endpoint (below).

---

# Reference

## Tools

| Tool | Answers questions like | Returns (JSON string) |
|---|---|---|
| `jev_choice` | "Which team should get this?" (one of 2–32 options) | `{choice, probabilities, confidence, gated, usage}` |
| `jev_noul` | "Is this destructive?" (yes/no as probability 0..1) | `{noul, is_yes, confidence, gated, usage}` |
| `jev_score` | "How severe is this?" (ordered scale) | `{score, probabilities, confidence, legend, gated, usage}` |
| `jev_ask` | Any mix of the above, in one call | `{answers:{id→…}, gated, usage}` |
| `jev_doctor` | "Is my setup working?" | `{ok, backend, model, answers, engines, usage}` or `{ok:false, error}` |
| `jev_audit` | "What has the engine decided?" | `{count, entries:[…]}` newest-first |

Default confidence gates: `choice`/`noul` 0.75, `score` 0.65 (`src/gate.ts`). All questions in one `jev_ask` are evaluated **in parallel**; adding questions barely changes latency.

## Engine configuration

All options live under `plugins[].options` in `opencode.json(c)` and hot-reload with the config.

| Option | Default | Meaning |
|---|---|---|
| `backend` | `"native"` | `"native"` (OpenCode decisions API) · `"console"` (Console System One, needs `OPENCODE_API_KEY`) · `"custom"` (self-hosted, needs `JEV_BASE_URL`) · `"mock"` |
| `model` | `"jev-1.14"` | Any decision model id on the `opencode` provider |
| `guard.enabled` | `true` | Wire the permission engine |
| `guard.scope` | `"ask"` | `"ask"`: weigh in only on pending prompts (zero friction). `"all"`: also double-check rule-allowed actions (cheap lexicon pre-filter keeps it fast) |
| `guard.actions` | `["shell","edit","read","webfetch"]` | Which permission actions to evaluate |
| `guard.autoAllow` | `true` | Let P(safe) ≥ 0.95 skip an `ask` prompt |
| `guard.autoAllowThreshold` | `0.95` | The asymmetric gate |
| `guard.escalateThreshold` | `0.8` | P(risky) that forces `ask` (or `deny` with `denyMode: true`) |
| `guard.denyMode` | `false` | Hard-deny confident-risky instead of prompting |
| `routing.enabled` | `false` | Wire `experimental.model.resolve` |
| `routing.default` / `fast` / `capable` | — | Model ids, **same provider**; routing applies when the session runs `default` |
| `routing.threshold` | `0.75` | Confidence gate for either direction |
| `auditMaxEntries` | `500` | Rolling buffer size for `jev_audit` |

Environment fallbacks (shell/OS vars always win; a project `.env` is auto-loaded): `JEV_MODEL`, `JEV_BACKEND`, `JEV_BASE_URL`, `JEV_API_KEY`.

## Direct Node.js (without OpenCode)

```ts
import { createDecider } from "opencode-openjev";

// Console System One endpoint — any OpenCode Console API key
const decider = createDecider(undefined, { backend: "console", apiKey: process.env.OPENCODE_API_KEY });
const res = await decider.decide("Help! payouts failing", {
  team: { type: "choice", instructions: "Route", criteria: { billing: "payments", technical: "bugs" } },
  is_urgent: { type: "noul", instructions: "Is urgent?" },
});
```

See `examples/demo.mjs` (auto-picks mock/console/typesafe) and `examples/harness-acceleration.md`.

## Migrating from 0.1.x

* **Breaking:** 1.0 targets OpenCode V2's plugin API. On OpenCode 1.x, pin `opencode-openjev@0.1.2` (the last V1 build). The V1 config field `plugin` becomes `plugins` in V2.
* `TYPESAFE_API_KEY` is no longer needed by default — the native backend rides your OpenCode account. Custom/gateway backends still work via `JEV_BACKEND=custom`.
* The five 0.1 tools return the same JSON; your prompts don't change. New in 1.0: the engine hooks and `jev_audit`.

## Development

```bash
npm install
npm run typecheck
npm test            # builds first (pretest), 131 tests, mock backend, no key
JEV_BACKEND=mock npm test
npm run bench:eval  # decision-quality eval (accuracy/Brier/ECE/risk-coverage + optional LLM baseline)
node examples/demo.mjs
opencode service status   # engine log lines appear in the OpenCode server log
```

### Project layout

```
src/
  decide.ts   # the Decider: native (ctx.experimental.generate.decisions) / custom / mock + question mapping
  plugin.ts   # V2 Plugin.define — wires tools + guard + routing + audit
  guard.ts    # permission.evaluate engine (4 atomic questions, asymmetric gate, fail-closed)
  routing.ts  # experimental.model.resolve engine (fast/capable tiering, opt-in)
  tools.ts    # jev_* tool registrations (V2 tool transform)
  gate.ts     # confidence gating (auto / escalate thresholds)
  audit.ts    # privacy-safe audit entries + sink (server log + storage ring buffer)
  options.ts  # plugin options parsing with safe defaults
  harness.ts  # defensive session-transcript helpers
  state.ts    # criteria lint + smart truncation
  client.ts   # raw System One HTTP client (custom/console backends, retries, mock)
  dotenv.ts   # zero-dep .env loader (custom backend path)
skill/
  openjev/SKILL.md   # agent guidance: jev_* by default for bounded decisions
test/                # node --test, mock backend, no key needed
bench/               # decision-quality eval + LLM head-to-head
examples/            # demo.mjs, harness-acceleration.md
```

### Error handling

* Input validation before any network (`state` 0–60k chars with head+tail truncation marker, 1–32 questions, per-type criteria limits).
* Custom backend: retries with exponential backoff + jitter for `429`/`529`/`5xx` and timeouts.
* Native backend: the harness owns transport/auth; errors fail **closed** (guard keeps the configured effect, routing keeps the model).
* Mock backend is deterministic (FNV + softmax) so CI is reproducible without a key.

## Security

* Never send passwords, API keys, or unrelated private data as `state` — there is no free-form generation to leak, but the state does travel to the decision endpoint.
* Guardrail auto-allow is deliberately asymmetric: the engine only skips a human prompt when the calibrated safe-side confidence is ≥ 0.95; anything else asks. Hard `deny` rules from your config always win — hooks never see them.
* Irreversible actions should stay behind your own human approval; OpenJev escalates, it doesn't rubber-stamp.

## Contributing

PRs welcome — please add a test for new question types, backends, or engine policies. Run `npm run typecheck && npm test` before pushing.

## License

MIT — see `LICENSE`.

## Ecosystem

```bash
npm pack --dry-run   # clean files list before publishing
opencode plugin      # verify the package installs and loads under V2
```
