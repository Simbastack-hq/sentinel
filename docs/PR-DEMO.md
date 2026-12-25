# pr-demo: demo videos of important PR features

When a pull request is ready, `pr-demo` decides whether the feature is worth showing, works out the flow on the PR's own code, records it, and turns the recording into a short captioned video. The video then **waits for a person**. Only after someone approves is it posted on the PR.

It works for any web repo. Adding one is a config block; there is no per-repo code.

## What happens, in order

1. **Trigger.** Each run looks at open PRs. A PR is considered when it is not a draft, its checks are green and it links a Linear ticket (key in the branch, title or body, confirmed with Linear). One video per commit, a daily cap per PR, one run at a time on the machine.
   - A `/demo` comment from a member forces a video, even on a draft or without a ticket. Text after it is passed on: `/demo show the filter too`.
   - A `no-demo` label, or a `/no-demo` comment, skips the PR.
2. **Gate.** Claude Code reads the PR, the diff and the ticket, and says whether users can see the change. PRs that touch only tests, docs, CI or config are skipped without asking. Every skip and its reason is in the run report; nothing is written on the PR.
3. **Reach the code.** In staging mode, the staging site once the merge is deployed. Otherwise a green preview if you allow it, otherwise the exact commit is booted in a throwaway worktree. A target with a `preview` block and no `app` block never boots PR code: until the preview is up it waits, without using up an attempt.
4. **Explore.** Claude Code gets four browser tools and nothing else. It does the feature, then hands in a replay script of 4 to 10 steps. Each step has a locator, a caption and something that must be true afterwards.
5. **Record.** A plain Playwright program replays the script in a fresh browser and checks every step. If a step fails, explore runs once more with the error; if it fails again the run ends with `couldn't record: ... failed`.
6. **Animate.** One fixed Remotion template: zooms, a drawn cursor with click ripples, captions, a title and an end card. Claude may adjust zoom, pacing and caption wording through a clamped JSON file. It never touches the template.
7. **Review.** Codex looks at about 8 frames: is the feature clear, is any text cut off, is anything private visible. One re-render with its notes, then give up. No verdict counts as a fail.
8. **Wait.** The video goes to the private media repo (`media_repo`), or without one to the source repo's `sentinel-media` branch. The ticket gets a comment, and a card file appears for the dashboard.
9. **Approve.** The PR gets one comment with the GIF, the MP4 link, the steps and who approved it. The ticket gets the MP4 link.

## Staging mode

For a repo with no PR previews, where you'd rather not run PR code on the machine at all. Sentinel watches PRs **merged** into the staging branch. Once the deploy check for the merge commit passes, it films the feature on the shared staging site and posts the approved video on the merged PR.

```json
"staging": { "url": "https://staging.example.com", "deployed_check": "Deploy to Staging", "allow_live_data": true, "start_path": "/app", "branch": "dev" }
```

| Field | Meaning |
|---|---|
| `url` | The staging site. Must be https on a public host. |
| `deployed_check` | The check run or commit status (glob) that means "this commit is live on staging". Until it passes, the PR waits; a failed deploy stops it. |
| `allow_live_data` | Required: says staging holds only test data, and the test login belongs to a test property there. |
| `branch` | The branch that deploys to staging. Default: the target's `base`. |
| `settle_minutes` | Extra wait after the deploy check passes, for a frontend that builds separately. Default 0. |
| `max_age_hours` | How far back to look for merges. Default 72. |

Leave out `app` and `preview`. One video per merge commit; `/demo` on a merged PR forces one. Staging may already include later merges, so the video shows staging as it is when filmed.

## Install

Needs what Sentinel already needs, plus `claude` and `codex` logged in on their subscriptions, and Node 20 or newer.

```bash
npm install && npx playwright install chromium-headless-shell
cd video && npm install && node render.js --ensure && ./get-fonts.sh && cd ..
bin/sentinel doctor
```

`get-fonts.sh` fetches Satoshi for headings. Its licence does not allow shipping the file in this repo; without it, headings use Inter.

Check it works without touching a real repo:

```bash
npm test                 # everything faked except the browser, the recording and the render
npm run demo:synthetic   # the real Claude Code and Codex on the small app in test/fixtures
```

Then, in `config/sentinel.env`:

| Setting | Meaning |
|---|---|
| `LINEAR_API_KEY` or `LINEAR_API_KEY_FILE` | Needed to confirm tickets and comment on them. Without it only `/demo` works. |
| the test login's two variables | Whatever names you use in the target's `login` block. |
| `PR_DEMO_CLAUDE_MODEL`, `PR_DEMO_CODEX_MODEL` | Default `claude-opus-5-6`, and `CODEX_MODEL`. |
| `PR_DEMO_WALL_TIMEOUT` | Seconds for one run, default 5400. |
| `PR_DEMO_RENDER_CONCURRENCY` | Browser tabs per render, default 4. |
| `PR_DEMO_MIN_DISK_GB`, `PR_DEMO_MIN_MEM_GB` | Wait for a later tick below these. Default 5 and 3. |
| `PR_DEMO_MEDIA_REPO` | A private repo for every target's videos, e.g. `acme/demo-media`. A target's `media_repo` wins. |
| `PR_DEMO_MEDIA_TOKEN` | Token used only for the media repo (contents write there). Then the source repos' token needs only contents read and pull request write. |

**Cost.** Claude Code and Codex run on their logged-in seats. API keys are removed from their environment, so they cannot fall back to pay-per-call billing.

**Remotion licence.** Remotion is free for companies of up to 3 people; larger for-profit companies need a [company licence](https://www.remotion.dev/license). Check this before turning the agent on.

## Add a repo

1. Clone it on the machine that runs Sentinel, and give it a test account on a test tenant.
2. Add an `agents.pr-demo` block to its target. Start from [`pr-demo-local-boot.json`](../examples/targets/pr-demo-local-boot.json) or [`pr-demo-preview.json`](../examples/targets/pr-demo-preview.json).
3. `DRY_RUN=1 bin/sentinel run <target> pr-demo` lists the candidates without calling a model or making anything. `bin/sentinel report <target> pr-demo` shows the result.
4. If the repo deploys every branch, exclude `sentinel-media`. The branch carries a `vercel.json` and a `netlify.toml` that ask those hosts not to build it, but check the first time.

| Field | Meaning |
|---|---|
| `cadence` | Use `every:10m`. A waiting decision is handled on the next tick whatever the cadence. |
| `app` | Boot locally: `start_cmd`, `port`, `aux_ports`, `set_port`, `host`, `health_path`, `start_path`, `boot_timeout`, `install_cmd`, `qa_env` (copied to `.env.local`, or `qa_env_dest`). Same meaning as in `qa.app`. |
| `app.pass_env` | Names of variables the app may see. It gets nothing else from Sentinel. |
| `app.reset_cmd` | Puts test data back between exploring and recording. The app is restarted either way, unless `restart_before_replay` is `false`. |
| `preview` | `url_template`, `allow` (host suffixes, required) and `allow_live_data: true`. That last one says you know the preview talks only to test data. The template can use `{branch}` and `{pr}`, e.g. `https://deploy-preview-{pr}--site.netlify.app`. Leave out `app` to use previews only. |
| `media_repo` | A **private** repo for this target's videos, pushed to its default branch under `<owner>/<repo>/pr-<n>/`. Give it a first commit (a README). A public one is refused and the video waits. |
| `login` | `path`, `email_env`, `password_env`: variable **names**. Optional `email_selector`, `password_selector`, `submit_selector`. |
| `brand` | `name`, `logo`, `colors` (`background`, `accent`, `text` as `#rrggbb`), `fonts` (`heading`, `body`, and `heading_file`, `body_file`). Paths are relative to Sentinel's folder. Default: SimbaStack navy, mint and cream. |
| `ticket_prefixes` | Only accept these ticket keys, e.g. `["SHOP"]`. |
| `ignore_checks` | Patterns for checks that never finish, e.g. `["*deploy-preview*"]`. |
| `require_checks` | `false` for a repo with no CI. |
| `allowed_associations`, `allowed_authors` | Whose branches may run here. Default owners, members and collaborators. Forks never run. |
| `max_videos_per_pr_per_day`, `max_videos_per_tick` | Default 2 and 1. |
| `seed_local_storage`, `allow_origins` | Skip a first-visit popup; extra origins the tab may open. |

A target with neither `app` nor `preview` is not a web repo and is skipped quietly.

## Approve, redo, skip

```bash
bin/sentinel demo list
bin/sentinel demo approve <id> [note] [--by "Name"] [--now]
bin/sentinel demo redo    <id> "show the filter as well"
bin/sentinel demo skip    <id> "not needed"
```

The command writes the same decision file the dashboard does. It is applied on the next tick, or right away with `--now`.

### File contract for the dashboard

Under `$SENTINEL_HOME/var/state/pr-demo/`. Write files whole: to a temporary name, then rename.

`pending/<id>.json`, written by Sentinel. A file here is a card; when it is gone, so is the card.

```json
{ "id": "shop-12-ab12cd34", "repo": "acme/shop", "pr": 12, "pr_url": "https://github.com/acme/shop/pull/12",
  "sha": "ab12cd34…", "ticket": "SHOP-7", "title": "…", "reason": "…", "steps": ["…"],
  "mp4_path": "/…/demo.mp4", "gif_path": "/…/demo.gif", "poster_path": "/…/poster.png",
  "created_at": "2026-01-01T10:00:00.000Z" }
```

`ticket` is `null` when a forced video has no ticket. A redo keeps the `id` and changes `created_at`.

`decisions/<id>.json`, written by the dashboard:

```json
{ "action": "approve", "note": "", "by": "Robin", "at": "2026-01-01T10:05:00Z" }
```

`by` is required: it is the name shown on the PR. `at` must not be older than `created_at`, so an approval of the old video cannot land on a redone one. Decisions that break these rules are dropped and logged. Sentinel removes the file once it has acted; a failed approval stays and is retried.

## Safety

- **PR code runs on this machine**, so only branches in the repo itself, from allowed authors, are booted. The app gets a clean environment and its own home folder: no Sentinel secrets, no `gh` or model logins in its variables. It still runs as the same user, so for stronger isolation run Sentinel as a user that owns nothing else.
- The page can talk to its own app and to public hosts. Other local or private addresses are blocked, and the tab cannot leave the app.
- The model that explores has browser tools only. PR, ticket and page text is fenced off as data. The test login is typed by Playwright and is not in any prompt, log or video.
- The app, the browsers and everything they started carry a marker and are killed at the end of the run. If a run is itself killed, the next one cleans up first.
- **On a shared machine, use previews only and a media repo.** Then no PR code runs there, and the source repo's token cannot push code.
- **Public repos** without a media repo get no push to `sentinel-media` until approval, because pushing there is already publishing.
- Skipping a video does not remove it from the `sentinel-media` history of a private repo. If a video showed something it should not have, delete that branch.
