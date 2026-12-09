# Setup — opencode-openjev 1.0 (2 minutes)

This guide takes you from zero to a live decision engine in OpenCode V2: guardrails on permission prompts, optional model-tier routing, and the `jev_*` typed-decision tools.

> On OpenCode **1.x**? Pin `opencode-openjev@0.1.2` and use the README from that tag — 1.0 is V2-only.

## 1. Prerequisites

* **Node ≥ 20**
* **OpenCode V2** — `opencode --version` → 2.x
* **A connected OpenCode account** (`/connect` → OpenCode). That's the only credential: decisions are billed to it like any other model, and Jev 1.14 is $0.042 per 1M input tokens with free output.

> No account and just want to poke at it? Set `JEV_BACKEND=mock` (below) — everything works end to end with deterministic placeholder answers.

## 2. Install the plugin

Add it to `opencode.json(c)` (global: `~/.config/opencode/opencode.json(c)`, project: repo root or `.opencode/`):

```jsonc
{ "$schema": "https://opencode.ai/config.json", "plugins": ["opencode-openjev"] }
```

OpenCode installs the package and **hot-loads it — no restart**. Watch the server log for the ready line:

```
[openjev] decision engine ready — backend=native model=jev-1.14 (opencode) guard=on(ask) routing=off
```

Or run the doctor tool in any session:

```
jev_doctor
```

```json
{
  "ok": true,
  "backend": "native",
  "model": "jev-1.14",
  "answers": { "is_urgent": { "type": "noul", "noul": 0.91 }, "team": { "type": "choice", "choice": "billing", "confidence": 0.94 } },
  "engines": { "guard": true, "routing": false }
}
```

That's it. The guardrail engine is live: pending permission prompts for `shell`/`edit`/`read`/`webfetch` are now decided by the calibrated model — confident-safe ones (P(safe) ≥ 0.95) stop generating prompts, confident-risky ones come with a reason.

## 3. Configure (all optional)

Everything lives under `plugins[].options` and hot-reloads:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-openjev",
      "options": {
        // any decision model on the opencode provider
        "model": "jev-1.14",           // or "jev-1.13-free" while it's free

        // guardrail engine
        "guard": {
          "scope": "ask",               // "all" = also double-check rule-allowed actions
          "actions": ["shell", "edit", "read", "webfetch"],
          "autoAllowThreshold": 0.95,   // asymmetric gate — don't lower this casually
          "escalateThreshold": 0.8,
          "denyMode": false             // true = hard-deny instead of prompt when confident-risky
        },

        // model-tier routing (opt-in; ids must share one provider)
        "routing": {
          "enabled": true,
          "default": "gpt-6.1-sol",     // routing applies when the session runs this
          "fast": "gpt-5.4-mini",
          "capable": "gpt-6.2-sol",
          "threshold": 0.75
        }
      }
    }
  ]
}
```

With routing on, each primary request on the default model is classified — confident-simple goes to the fast model, confident-complex to the capable one, everything else stays. Titles and compaction are never routed.

## 4. Use it

* **Do nothing** — guardrails and (if enabled) routing are harness-level now.
* In conversation, the agent has `jev_choice` / `jev_noul` / `jev_score` / `jev_ask` for bounded decisions (routing, triage, verdicts, scoring).
* `jev_audit { "limit": 25 }` — replay what the engine decided, with confidences and `auto`/`escalate` labels.
* To make the agent reach for `jev_*` by default, register the bundled skill (optional):

```jsonc
{ "$schema": "https://opencode.ai/config.json", "skills": { "paths": ["openjev/skill"] } }
```

## 5. Alternative backends

**Self-hosted / custom System One** (in-house trust boundary):

```jsonc
{ "plugins": [{ "package": "opencode-openjev", "options": { "backend": "custom", "baseURL": "https://your-openjev.example.com/v1/systemone", "apiKey": "{env:JEV_API_KEY}" } }] }
```

**OpenCode Console endpoint directly** (scripts/SDK use; the plugin itself doesn't need this):

```bash
export JEV_BACKEND=console OPENCODE_API_KEY=oc_...
node examples/demo.mjs
```

**Offline mock for CI:**

```bash
JEV_BACKEND=mock npm test   # 131 tests, deterministic, no key, no network
```

## 6. Local development

```bash
git clone https://github.com/darwintechlab/openjev.git
cd openjev
npm install
npm run typecheck
npm test                 # builds first; mock backend, no key

# live-load your working copy into OpenCode (no npm publish):
mkdir -p .opencode/plugins/openjev
cat > .opencode/plugins/openjev/index.ts <<'TS'
export { default } from "/abs/path/to/openjev/dist/index.js";
TS
# then check the log or run jev_doctor
```

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| No `[openjev]` line in the log | Check `plugins` (plural) in `opencode.json(c)`; run `opencode service status`; plugins hot-load but a stuck service needs `opencode service restart` |
| `jev_doctor` → `ok:false, backend:native` | OpenCode account not connected or out of credits — `/connect` → OpenCode, or pick `model: "jev-1.13-free"` |
| Prompts still appear for safe commands | They only disappear when P(safe) ≥ 0.95 — that's the asymmetric gate doing its job. Check `jev_audit` for the recorded confidences |
| Guard too chatty with `scope:"all"` | That's expected — it double-checks rule-allowed risky lexicon commands. Keep `"ask"` (default) for zero friction |
| Routing never fires | Routing only applies when the session's model id equals `routing.default`, kind is `primary`, and the fast/capable ids share its provider |
| `custom` backend errors | `JEV_BASE_URL`/`options.baseURL` must point at a System One endpoint; auth errors log the backend name only, never the key |

## 8. Your data

* The `state` you ask about goes to the decision model's endpoint. With the default native backend that's OpenCode's Console inference — the same trust boundary as your coding models. Never include secrets in `state`.
* The audit log stores a **hash** of the state, never the text.
* Fully in-house? Self-host a System One-compatible endpoint and set `backend: "custom"`.
