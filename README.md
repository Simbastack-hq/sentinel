# Sentinel

**24/7 specialized AI agents that watch your repos and apps and do one job well, unattended.**

**Launch post:** [Sentinel: an open-source QA agent that reads your code before it clicks anything](https://blog.simbastack.com/announcing-sentinel/)

Sentinel runs four kinds of agents on a schedule:

| Agent | What it does | Writes? |
|---|---|---|
| **review** | Reviews the git diff since its last run and posts a findings report. | no (read-only) |
| **docs-sync** | Updates Markdown docs to match the code, in a throwaway worktree, hard-guarded to **docs-only**; emits a patch or PR. | docs only, **never auto-merges** |
| **qa** | Boots the app and tests it — from a quick UI sweep up to an **autonomous, codebase-aware, deep frontend+backend test suite** that derives the real business flows from your code and exercises them end-to-end. | no (read-only vs the app) |
| **brain-sync** | Distills each repo's important changes (skills/conventions, architecture, API, deps/infra) into a shared team **knowledge repo** as a PR — one per-repo file, append-only dated bullets, single-file + secret-content guarded. | one per-repo file in the brain, **never auto-merges** |
| **pr-qa** | **On-demand QA from a PR comment**: a team member comments `/qa <what to test>` on a pull request → Sentinel resolves the PR's preview deployment, drives it with the comment as the goal, and posts one result comment back on the PR. Always an unfunded burner, never files issues. | one PR comment per request |

A launchd heartbeat (`sentinel tick`, every 15 min) checks each target's cadence and runs only what's due. It's self-contained — it only shells out to the CLIs it drives (`pi`/Mimo, `claude`, `codex`, `gh`, Playwright).

---

## How it works, in plain terms

Sentinel is a small set of tireless teammates that check your projects on a schedule, each with one job. A **reviewer** reads every new code change and flags what looks wrong. A **docs editor** notices when your README has drifted from the code and writes the fix — as a suggestion you approve, never a silent change. A **knowledge keeper** quietly records what each repo learned this week into one shared team doc. And a **QA tester** actually uses your app.

That last one is the part that's different. Most automated testers click around a screen and report if something looks off. Sentinel's reads your code first to work out what the product *is* — point it at a hotel booking app and it figures out, on its own, that it should test making a booking, checking a guest in, cancelling one, and running the nightly close. Then it does exactly that: it creates a real booking, confirms it actually saved on the server (not just that the screen looked happy), pokes at the edge cases a careful tester would, and writes up what broke — both what the guest sees and what's happening behind the scenes.

You don't write a single test. You point it at a repo and it works the rest out. It runs while you sleep, so you wake up to a report instead of a 2 a.m. bug.

---

## The `qa` flow engine — testing that understands your product

Point the `qa` agent at any web app with `engine: "flow"` and, **without you writing a test plan**, it:

1. **Understands the product** — `recon` reads the repo's routes, API modules, services, and DB schema; Mimo derives the critical end-to-end business flows (cached per commit). *On a hotel PMS it independently produces flows like "Book → Check-in → Night Audit → Checkout", "Group Reservation", "Cancellation → availability release", "Payment → Invoice → Refund".*
2. **Tests each flow deeply** — a Mimo + Playwright agent drives the UI **and** asserts the **backend** via a real authenticated `api_request` tool (it creates a reservation via the API, verifies it persisted, drives status transitions, checks the folio…).
3. **Is reliable despite a non-deterministic agent** — each flow runs **N attempts** and findings are **unioned + deduped** (one attempt finds 0 bugs, another finds 5 → you get all 5).
4. **Won't cry wolf** — the agent is handed the app's **real endpoint map** (mount prefixes resolved, so it can't invent a path, 404 itself, and declare a feature missing), and every finding needs `evidence` plus an honest `confidence`. `suspected` findings are shown but never escalated or filed as issues; `critical`/`high` require a confirmed observation *and* a disconfirming check. Findings that exist only in the agent's prose summary are caught rather than silently dropped.
5. **Adds a UI/UX review** — every captured screen is graded by a vision model (`mimo-v2-omni`) on hierarchy, spacing, **contrast/WCAG**, typography, consistency, usability, and states.

Output: one combined `report.html` + `report.md` with per-flow verdicts, a deduped **FE+BE bug list**, UI/UX findings, and per-attempt screenshot traces.

The other two `qa` engines are lighter: **`pi-native`** (single-goal agentic exploration) and **`node-loop`** (deterministic, cheapest).

---

## How it works

```
launchd ──(every 15 min)──▶ sentinel tick ──┐  single-flight lock
                                            ▼
            for each target × enabled agent: is its cadence due?
                                            │ yes
                                            ▼
                          agents/<agent>.sh  (review | docs-sync | qa)
                                            │
                  writes report.md + result.json → reports/ + ntfy push

qa engine "flow":
  api-map.js (real endpoints) + recon.js (digest)  →  Mimo derives flows (cached)  →  for each flow:
     N attempts × [ Mimo + Playwright + api_request, endpoint map, hard step cap ]  →  union/dedup
  →  UI/UX vision pass (mimo-v2-omni)  →  merge → combined report.html/json
```

- **Brains:** Mimo (`pi`, provider `xiaomi`) makes decisions and derives flows; `mimo-v2-omni` does vision (UI/UX). `claude` does docs edits; `codex`/`claude`/Mimo do code review (configurable).
- **Hands:** Playwright drives a headless browser. The LLM stays a decision-maker calling tools — it never touches your filesystem or shell.
- **Backend assertions:** the `api_request` tool runs `fetch` inside the page, reusing the app's own auth header, so it verifies server state, not just the UI.

Full architecture: [`docs/DESIGN.md`](docs/DESIGN.md).

---

## Prerequisites

Installed and on `PATH`:

- **[pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)** — the agent harness, authed for the **Xiaomi/Mimo** provider (`pi` uses `~/.pi/agent/auth.json`; the vision helpers read `.xiaomi.key` from there, or `$XIAOMI_API_KEY`).
- **node** ≥ 20, **jq**, **git**, **gh** (authed: `gh auth login`), **curl**, **lsof**, **python3**, and **timeout** (Linux: in coreutils, preinstalled; macOS: `gtimeout` via `brew install coreutils`).
- **Playwright** (installed by `npm install`; reuses the shared chromium cache). On Linux, install the browser system deps once: `npx playwright install --with-deps chromium`.
- **OS:** macOS (launchd) or Linux (systemd `--user` timer, with a cron fallback). On a headless Linux server `sentinel install` runs `loginctl enable-linger` so the timer fires while you're logged out — if that needs root, run `sudo loginctl enable-linger $USER`.
- For the agents you enable: **claude** (docs-sync, brain-sync, optional review), **codex** (optional review).
- **brain-sync** also needs a local clone of the shared knowledge repo at `BRAIN_PATH` (origin matching `BRAIN_GITHUB`) and `gh` with write access to it. See [`examples/brain-scaffold/SETUP.md`](examples/brain-scaffold/SETUP.md).

Check everything with `sentinel doctor`.

## Setup

```bash
git clone https://github.com/Simbastack-hq/sentinel.git ~/sentinel
cd ~/sentinel
npm install                              # Playwright (+ chromium)
( cd pi-ext/qa-browser && npm install )  # browser-tool extension deps

cp config/sentinel.env.example config/sentinel.env   # set a private NTFY_TOPIC; add login creds here
cp config/targets.json.example config/targets.json   # register your repos

bin/sentinel doctor                      # verify pi/claude/codex/gh/playwright/ntfy
bin/sentinel run <target> qa             # try one run
bin/sentinel install                     # load the 15-min scheduler (24/7): launchd on macOS, systemd/cron on Linux
```

`config/sentinel.env` and `config/targets.json` are **gitignored** — credentials and your registry stay local.

## Examples

Don't hand-write config from scratch — copy a ready-made one from [`examples/`](examples/README.md) and change the paths:

| Want to… | Start from |
|---|---|
| Review a repo on every commit | [`examples/targets/review-only.json`](examples/targets/review-only.json) |
| Boot + test a simple web app | [`examples/targets/qa-simple-webapp.json`](examples/targets/qa-simple-webapp.json) |
| Deep FE+BE flow test behind a login | [`examples/targets/qa-fullstack-flow.json`](examples/targets/qa-fullstack-flow.json) |
| Keep docs in sync as PRs | [`examples/targets/docs-sync.json`](examples/targets/docs-sync.json) |
| Feed important changes into a shared brain | [`examples/targets/brain-sync.json`](examples/targets/brain-sync.json) + [`examples/brain-scaffold/SETUP.md`](examples/brain-scaffold/SETUP.md) |
| Run all four agents on one repo | [`examples/targets/full-fleet.json`](examples/targets/full-fleet.json) |

## Usage

```bash
sentinel tick                 # evaluate cadences, run what's due (launchd runs this)
sentinel run <target> <agent> # run one now: review | docs-sync | qa | brain-sync
sentinel status               # recent runs (verdict, findings, cost)
sentinel report <target> qa   # print the latest report
sentinel logs <run-id> [n]    # tail a run log
sentinel targets              # registry + what's due
sentinel add-target <key> <path> [base]
sentinel install | uninstall  # load/unload the scheduler
sentinel doctor               # deps + config check
```

Each run's artifacts (combined `report.html`, screenshots, per-attempt traces, JSON) live under `var/runs/<run-id>/artifacts/qa/`.

## Configuring a target

See [`config/targets.json.example`](config/targets.json.example). Key `qa.app` fields:

| field | meaning |
|---|---|
| `engine` | `flow` (autonomous deep FE+BE) · `pi-native` (single-goal explore) · `node-loop` (deterministic) |
| `base_url` | QA an **already-deployed** app at this URL instead of booting locally (no `start_cmd`/`port` needed) — see below |
| `start_cmd`, `port`, `health_path` | how to boot the app + the URL to health-check |
| `set_port:false` | multi-process stacks (web+api) — don't force one `PORT` on every child |
| `aux_ports` | extra services to wait for + reap (e.g. the API on `4000`) |
| `host` | browser origin — `localhost` vs `127.0.0.1` (matters for CORS/sessions) |
| `api_base` | backend base URL for the flow engine's `api_request` assertions |
| `auth` | `{capture_url_re, storage_key}` — how `api_request` gets the app's own bearer (default: sniff the `Authorization` header on `/api/` requests, else a Supabase `localStorage` token). Set `capture_url_re` (a regex string matched against request URLs, e.g. `"mybackend\\.com"`; use `a|b` for alternatives) or `storage_key` (localStorage key holding the token) for non-Supabase apps |
| `login` | `{path, email_env, password_env}` — Playwright fills the form from env vars (never sent to the model or logged) |
| `goal` | (pi-native/node-loop only) what to exercise |
| `branch` + `worktree:true` | QA a *different* branch in a throwaway `git worktree` (real working tree untouched); `install_cmd` + `qa_env` (a gitignored `.env` dropped in as `.env.local`) |
| `web3` | QA a wallet-gated dApp: inject an **unfunded burner** wallet + stub gate endpoints — see below |
| `plan_file` | (flow engine) hand-authored `critical_flows` JSON used **verbatim** — recon+derive skipped. For routers recon can't read, or when you curate the flows |
| `model` / `provider` / `thinking` | per-target model override (falls back to the global `QA_MODEL`/`QA_PROVIDER`/`QA_THINKING`) — run a cheap model frequently and a strong one nightly from one sentinel |
| `flow_max` / `flow_attempts` / `flow_steps` | per-target flow-engine depth (falls back to the `FLOW_*` env) |
| `seed_local_storage` | `{key: value}` seeded into `localStorage` before first navigation — UX state only (dismiss first-visit onboarding/terms modals that would block the agent), **never** auth/token keys; `_`-prefixed keys are comments |
| `pre_cmd` / `post_cmd` | operator hooks: `pre_cmd` **gates** the run (nonzero exit aborts — e.g. a canary-wallet balance floor); `post_cmd` always runs after the engine (e.g. a janitor that closes what a trading run left open) |
| `qa.issues` (sibling of `app`) | `{repo, min_severity, max_per_run}` — file each **new** functional bug as a GitHub issue via `gh`, deduped persistently per target; issue links land in the report + the webhook brief |

Run briefs also post to `NOTIFY_WEBHOOK_URL` (Discord/Slack incoming webhook) when set in `config/sentinel.env`, alongside ntfy.

### QA a live/deployed app (no local boot)

Set `base_url` to test an app that's **already running** — a staging deploy, a preview URL, or production — instead of booting it locally. `recon` still reads the local repo to derive the flows; Sentinel just drives the remote origin and asserts its `api_base`. `start_cmd`/`port`/boot/teardown are skipped.

```json
"qa": {
  "enabled": true, "cadence": "every:12h",
  "app": {
    "engine": "flow",
    "base_url": "https://staging.example.com",
    "api_base": "https://api.example.com",
    "allow_live_data": true,
    "health_path": "/"
  }
}
```

The `path` at the target level still points at the local repo (for `recon`). Combine with `web3` to drive a deployed wallet-gated dApp. ⚠️ **Fail-closed safety:** a non-local `base_url` (anything but `localhost`/`127.0.0.1`) is **refused** unless you set `allow_live_data: true` — driving a live origin means QA can act on real data (UI actions *and* authenticated `api_request`), so opt in deliberately and scope the `goal`/flows to read-only or non-destructive actions.

### QA for wallet dApps (web3 mode)

For apps gated behind MetaMask/Rabby, `qa.app.web3` injects a programmatic wallet so the agent can connect and exercise the UI — **without touching the app's code**. It's built to be safe by construction: a **fresh unfunded burner** key held only in Node (never in the page/model/logs), **no transaction is ever broadcast** (deny-by-prefix + a read-only RPC allow-list), and a **fail-closed preflight** aborts if the key is ever funded/used. Gate endpoints (whitelist/geo/health) are stubbed at the network layer.

```json
"web3": {
  "enabled": true,
  "rpc": "https://arb1.arbitrum.io/rpc",     // chain reads (use a keyed/private RPC or an anvil fork for reliability)
  "chain_id": 42161,
  "stubs": [
    { "url": "**/api/records*", "whitelist": true, "json": { "data": [{ "fields": { "Address": "__WL_ADDR__" } }] } },
    { "url": "**/api/country*", "json": { "message": "YES" } }
  ]
}
```

`whitelist:true` splices the burner address (AES-encrypted with the app's own `NEXT_PUBLIC_CRYPTO_KEY`, read from the QA `.env`) into the `__WL_ADDR__` token so the app sees it as whitelisted. `branch` + `worktree:true` let you QA a branch where the gated UI is live, in a throwaway worktree. The full design is in [`docs/DESIGN.md`](docs/DESIGN.md) (§5c). For real on-chain *execution* without real money, point `rpc` at a local `anvil --fork-url`.

**Specific / funded wallet (advanced).** By default the burner is a fresh random unfunded key. To drive flows that need a real account (e.g. a perps UI that gates trading on a funded venue balance), supply a key and opt in:

```json
"web3": {
  "enabled": true, "rpc": "...", "chain_id": 42161,
  "private_key_env": "MYAPP_QA_WALLET_PK",  // env-var NAME; the key lives in config/sentinel.env, never here
  "allow_funded": true                       // permit a key with on-chain balance/nonce (relaxes the unfunded preflight)
}
```

⚠️ `allow_funded` only relaxes the unfunded preflight — **broadcasts are still blocked** (Sentinel never sends an on-chain tx). A real *fill* can still happen if the app submits trades through its **own backend** (signed action / API), so treat this as live trading: use a **small, capped, dedicated** wallet, keep leverage minimal, and make the flow `goal` close what it opens. The key is referenced by env-var name (value in the gitignored `config/sentinel.env`) and never enters the page, model, trace, or logs.

Proven against a live wallet-gated perpetuals exchange frontend: from an unfunded burner the agent connected, opened the trade screen, and surfaced **9 functional bugs + 13 UI/UX findings** in a 61-step session for ~$0.28 — with **no transaction ever broadcast**.

Credentials referenced by `email_env`/`password_env` live only in `config/sentinel.env` (gitignored), keyed by the **name** you put in `targets.json`.

### Tuning the flow engine (env or `config/sentinel.env`)
`FLOW_MAX` (flows per run, default 2) · `FLOW_ATTEMPTS` (attempts per flow, default 2) · `FLOW_STEPS` (hard tool-call cap per attempt, default 90) · `RUN_WALL_TIMEOUT` (per-run wall cap, default 3600s). A full 2×2 deep run is ~40 min / ~$2 of Mimo.

### Models & providers (OpenRouter, etc.)
Sentinel is provider-agnostic. The **QA decisions + flow derivation** run through `pi` — set `QA_PROVIDER`/`QA_MODEL` and configure that provider in `pi` itself (e.g. an `openrouter` provider in `~/.pi/agent/auth.json`). The **vision UI/UX pass** calls any OpenAI-compatible `/chat/completions` endpoint — set `VISION_BASE_URL`, `VISION_MODEL`, `VISION_API_KEY` (e.g. point them at `https://openrouter.ai/api/v1`). All default to Xiaomi/Mimo if unset; the old `XIAOMI_*`/`MIMO_VISION_MODEL` names still work as aliases.

### Configuring brain-sync (env or `config/sentinel.env`)
The brain location is **global** (one brain for all targets): `BRAIN_PATH` (local clone — leave blank to disable), `BRAIN_GITHUB` (default `Simbastack-hq/simbastack-brain`), `BRAIN_BASE` (default `main`), `ENABLE_BRAIN_PR` (`0` dry-run patch / `1` open PR), `MAX_BRAIN_DIFF_CHARS` (default 80000 — above this it sends a stat+commit-log summary), `BRAIN_MIN_DIFF_LINES` (default 8 — trivial windows below this open no PR). Per target you only set `brain-sync: { enabled, cadence }` in `targets.json` (use `every:24h`, never `on-commit`). Full walkthrough: [`examples/brain-scaffold/SETUP.md`](examples/brain-scaffold/SETUP.md).

## Safety model

- **review** is read-only (sandboxed). **docs-sync** runs in an isolated git worktree with a docs-only allow-list — one non-doc change discards everything; it never auto-merges. **qa** is read-only against the app, boots it on localhost, and tears down the whole process tree (incl. orphans).
- **brain-sync** reads a repo's diff (only when `ai_allowed=true`) and edits an isolated worktree of the **brain** repo guarded to a **single per-repo file** — any other changed path discards everything — plus a **secret-content scan** of the staged diff (any match discards everything and wipes the patch). It opens a PR (`ENABLE_BRAIN_PR=1`), never auto-merges, and **holds its diff baseline on any failure** so a window is retried, never silently dropped.
- The LLM only ever gets browser/API tools — no shell/filesystem access.
- `ai_allowed` per target gates sending a repo's code/DOM/diff to external models. **Work/proprietary repos are not seeded** — add them deliberately.
- Notifications carry summaries only; credentials are filled into forms by Playwright and never enter prompts, traces, or logs.

## Repo layout

```
bin/        sentinel (CLI) · recon.js · api-map.js · pi-ask.js · qa-drive.js · mimo-vision.js · uiux-review.js · merge-flows.js · render-report.js
agents/     review.sh · docs-sync.sh · qa.sh · brain-sync.sh
examples/   ready-to-copy targets.json registries + brain-repo scaffold (see examples/README.md)
lib/        common.sh  (shared: env, cadence, locking, accessors)
pi-ext/     qa-browser/  (pi extension: Playwright-backed browser + api_request tools)
config/     *.example  (copy to the real, gitignored files)
launchd/    com.sentinel.scheduler.plist   (macOS scheduler)
systemd/    sentinel.service · sentinel.timer   (Linux scheduler)
docs/       DESIGN.md
```

## License & credits

MIT — see [LICENSE](LICENSE).

Built by **[Hemanshu Upadhyay](https://github.com/Hemanshu-Upadhyay)** at **[SimbaStack](https://github.com/Simbastack-hq)**.

### Persona missions and UX suggestions

For the `flow` engine, a `critical_flows[]` entry may add `persona`,
`persona_brief`, `task`, and `guardrails` (strings, with guardrails an array).
The agent then works as that person through the UI, using the API only afterwards
to confirm what the UI claimed was saved. Existing plans keep their QA-engineer
checklists; `ui_steps`, `backend_checks`, and `edge_cases` are optional for missions.
See [the two-persona example](examples/plans/personas-hotel-pms.json).

`suggest_ux` captures observed friction, evidence, one concrete change, impact,
screen, URL, step, and a screenshot. Suggestions stay separate from bugs and the
vision review, do not affect verdicts, and merge across attempts with a `seen` count.

Set `qa.app.flow_pick: "rotate"` to choose the least recently run missions (never-run
first, ties in plan order), up to `flow_max`. Default `"top"` keeps the first flows.
`"last": true` schedules a selected flow after the other selected flows. Coverage
is stored in `var/state/<target>__qa_missions.json`; use unique, stable flow names.

Flow runs also produce local `tickets.json` and `tickets.md` previews, never filing
those drafts to a tracker. Confirmed bugs and evidence-backed, concrete suggestions
qualify; `TICKET_BUG_CAP` (5) and `TICKET_UX_CAP` (2) limit new drafts. Overflow and
repeat findings appear in the digest; `var/state/<target>__qa_ledger.json` tracks
appearances per run, including capped items. `SUGGEST_JUDGE=1` optionally judges all
suggestions in one call using `QA_PROVIDER`, `QA_MODEL`, and `QA_THINKING`; failed
judging is marked unavailable and falls back to the evidence rules. The existing
optional bug issue-filing configuration remains independent of these previews.

Run offline fixtures with `node --test test/` (or `npm test`).
