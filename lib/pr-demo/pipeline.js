// The pr-demo flow for one target: decisions first, then triggers → gate → reach → explore → replay →
// animate → review → waiting for approval. Nothing is written on a PR except by approve().
const fs = require('fs');
const path = require('path');
const U = require('./util');
const { P, readJson, writeJson, log, errText, GiveUp } = U;
const rules = require('./rules');
const gh = require('./github');
const linear = require('./linear');
const models = require('./models');
const boot = require('./boot');
const { buildProps, cleanTuning } = require('./props');
const { scriptProblems } = require('./script');
const { render, sheet, gif, poster, roomToRender } = require('./render');

const intOr = (v, d, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
const today = () => new Date().toISOString().slice(0, 10);

// Staging mode: film merged PRs on the shared staging site once their deploy is done. No PR code runs
// here and no preview is needed. `allow_live_data: true` says staging holds only test data.
function stagingConfig(s, base) {
  if (!s) return null;
  if (!s.url || !s.allow_live_data || !s.deployed_check) throw new Error('staging needs url, deployed_check and allow_live_data: true');
  const u = new URL(s.url);
  const localOk = process.env.PR_DEMO_TEST_LOCAL_STAGING === '1';           // the test suite serves staging on 127.0.0.1
  if (!localOk && (u.protocol !== 'https:' || require('./browser').privateHost(u.hostname))) throw new Error('staging.url must be https on a public host');
  return { base: u.origin, testLocal: localOk && u.protocol === 'http:', start_path: s.start_path || '/', branch: s.branch || base || 'dev', deployed_check: s.deployed_check, settle: (Number(s.settle_minutes) || 0) * 60000, maxAge: (Number(s.max_age_hours) || 72) * 3600000 };
}

function loadConfig(target) {
  const all = readJson(path.join(P.home, 'config/targets.json'));
  const t = all && all.targets && all.targets[target];
  const c = t && t.agents && t.agents['pr-demo'];
  if (!c) throw new Error(`no agents.pr-demo block for ${target}`);
  return {
    target, path: t.path, repo: c.repo || t.github, mediaRepo: c.media_repo || process.env.PR_DEMO_MEDIA_REPO || null, app: c.app || null, preview: c.preview || null, login: c.login || null, brand: c.brand,
    staging: stagingConfig(c.staging, t.base),
    seed: c.seed_local_storage, allowOrigins: c.allow_origins || [],
    allowed: Array.isArray(c.allowed_associations) ? c.allowed_associations : rules.DEFAULT_ASSOC, logins: c.allowed_authors || [],
    ignoreChecks: c.ignore_checks || [], requireChecks: c.require_checks !== false, prefixes: c.ticket_prefixes || [],
    perTick: intOr(c.max_videos_per_tick, 1, 1, 5), perDay: intOr(c.max_videos_per_pr_per_day, 2, 1, 10),
  };
}

const files = {
  pending: (id) => path.join(P.pending, `${id}.json`), decision: (id) => path.join(P.decisions, `${id}.json`), record: (id) => path.join(P.records, `${id}.json`),
};
const loadRecord = (id) => readJson(files.record(id));
const saveRecord = (r) => writeJson(files.record(r.id), r);
const idsIn = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(U.validId);

const prState = {
  file: (target) => path.join(P.targets, `${target}.json`),
  get(target, n) { return (readJson(this.file(target), {})[n]) || { shas: {}, videos: {}, last_command: 0 }; },
  // Throws if it cannot be written, which stops the run: an unclaimed run would repeat every tick.
  set(target, n, value) { const all = readJson(this.file(target), {}); all[n] = value; writeJson(this.file(target), all); },
};

// ---- the video itself (steps 3 to 8) ----

async function reach(cfg, rec, runDir) {
  if (cfg.staging) { log(`using staging ${cfg.staging.base}`); return { base: cfg.staging.base, preview: true, start_path: cfg.staging.start_path, testLocal: cfg.staging.testLocal }; }
  const base = await boot.resolvePreview({ repo: cfg.repo, sha: rec.sha, branch: rec.branch, pr: rec.pr, preview: cfg.preview });
  if (base) { log(`using the preview ${base}`); return { base, preview: true, start_path: cfg.preview.start_path }; }
  if (!cfg.app) throw new GiveUp('no usable preview and no app block to boot');
  log(`booting ${cfg.repo} at ${rec.sha.slice(0, 7)}`);
  const h = await boot.bootLocal({ target: cfg.target, repoPath: cfg.path, app: cfg.app, pr: rec.pr, sha: rec.sha, branch: rec.branch, runDir });
  h.start_path = cfg.app.start_path;
  return h;
}

async function browserJob(mode, job, { dir, timeout, env = {}, jail = [] }) {
  const file = path.join(dir, `${mode}-job.json`);
  fs.writeFileSync(file, JSON.stringify(job), { mode: 0o600 });
  const [cmd, ...args] = [...jail, process.execPath, path.join(P.home, 'bin/demo-browser.js'), mode, file];
  const r = await U.run(cmd, args, { timeout, env: U.cleanEnv([], env), logFile: path.join(dir, 'browser.log') });
  U.rm(file);
  return r;
}

async function signIn(cfg, app, job, dir, jail) {
  if (!cfg.login) return job;
  const email = process.env[cfg.login.email_env || '']; const password = process.env[cfg.login.password_env || ''];
  if (!email || !password) throw new Error('the test login env vars are not set');
  U.addSecret(password);
  const session_file = path.join(dir, 'session.json');
  const { email_env, password_env, ...form } = cfg.login;
  const r = await browserJob('login', { ...job, login: form, session_file }, { dir, timeout: 90000, env: { DEMO_LOGIN_EMAIL: email, DEMO_LOGIN_PASSWORD: password }, jail });
  const session = readJson(session_file); U.rm(session_file);
  if (r.code !== 0 || !session) throw new Error(`could not sign in with the test account: ${U.redact(r.stderr.trim().split('\n').pop() || '')}`);
  return { ...job, ...session };
}

// Explore, then replay on camera. One retry with the error, then give up: a failed run is never reviewed.
async function film(cfg, rec, app, ctx) {
  const jail = app.preview && process.env.QA_NET_GROUP ? [path.join(P.home, 'bin/qa-net-jail'), process.env.QA_NET_GROUP] : [];
  const aux = app.preview ? [] : (cfg.app.aux_ports || []).flatMap((p) => [`http://127.0.0.1:${p}`, `http://localhost:${p}`]);
  const plain = { base: app.base, preview: app.preview && !app.testLocal, start_path: app.start_path || '/', allow_origins: [...aux, ...cfg.allowOrigins], seed_local_storage: cfg.seed };
  const number = () => String(100 + Math.floor(Math.random() * 900));
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const dir = path.join(ctx.dir, `take-${attempt}`); fs.mkdirSync(dir, { recursive: true });
    log(`exploring (attempt ${attempt})`);
    const job = await signIn(cfg, app, plain, dir, jail);
    const script = await models.explore({ job: { ...job, unique: number(), script_file: path.join(dir, 'script.json'), jail }, summary: rec.feature_summary, pr: ctx.pr, ticket: ctx.ticket, files: ctx.files, note: ctx.note, lastError, dir });
    U.rm(path.join(dir, 'explore-job.json'));
    const bad = scriptProblems(script);
    if (bad.length) { lastError = bad.join('; '); continue; }
    await boot.reset(app);                                            // the recording starts from the same data exploring did
    log('recording');
    const fresh = await signIn(cfg, app, plain, dir, jail);
    await browserJob('replay', { ...fresh, script, unique: number(), out_dir: dir }, { dir, timeout: 300000, jail });
    const replay = readJson(path.join(dir, 'replay.json'));
    if (replay && replay.ok) return { replay, dir };
    lastError = replay && replay.failed_step ? `step ${replay.failed_step} ("${replay.failed_caption}") ${replay.error}` : (replay && replay.error) || 'the recorder stopped early';
    log(`replay failed: ${lastError}`);
  }
  throw new GiveUp(`couldn't record: ${lastError} failed`);
}

async function produce(cfg, rec, ctx) {
  let app; let take;
  try { app = await reach(cfg, rec, ctx.dir); take = await film(cfg, rec, app, ctx); } finally { await boot.stop(app); }

  const meta = { replay: take.replay, title: rec.title, repo: cfg.repo.split('/').pop(), pr: rec.pr, ticket: rec.ticket && rec.ticket.key, brand: cfg.brand };
  let notes = null; let props; let mp4; let captions;
  for (let round = 1; ; round++) {
    const tuning = await models.tune({ replay: take.replay, props: props || buildProps(meta), summary: rec.feature_summary, notes, dir: take.dir });
    props = buildProps({ ...meta, tuning });
    captions = cleanTuning(tuning, take.replay.steps).map((s) => s.caption);
    log(`rendering ${(props.durationInFrames / props.fps).toFixed(0)}s (round ${round})`);
    mp4 = await render({ props, recording: path.join(take.dir, 'replay.webm'), dir: take.dir });
    const verdict = await models.review({ sheet: await sheet({ props, mp4, dir: take.dir }), captions, summary: rec.feature_summary, dir: take.dir });
    log(`video review: ${verdict.pass ? 'pass' : 'fail'}: ${verdict.notes}`);
    if (verdict.pass) break;
    if (round === 2) throw new GiveUp(`video review failed twice: ${verdict.notes}`);
    notes = verdict.notes;
  }
  const [g, p] = await Promise.all([gif({ mp4, dir: take.dir }), poster({ props, mp4, dir: take.dir })]);

  // Only a finished, reviewed video replaces what was there before.
  const out = path.join(P.media, rec.id); fs.mkdirSync(out, { recursive: true });
  const keep = (from, name) => { const to = path.join(out, name); fs.copyFileSync(from, `${to}.tmp`); fs.renameSync(`${to}.tmp`, to); return to; };
  Object.assign(rec, { mp4_path: keep(mp4, 'demo.mp4'), gif_path: keep(g, 'demo.gif'), poster_path: keep(p, 'poster.png'), steps: captions, media: null, status: 'pending', take: (rec.take || 0) + 1, created_at: new Date().toISOString() });
  return rec;
}

// Push the video once per take: to the private media repo when one is set, else to the source repo's
// media branch. A public source repo without a media repo waits for approval: a push there is publishing.
async function ensureMedia(cfg, rec) {
  if (!rec.media) {
    const where = await gh.mediaTarget(cfg);
    const dir = `${where.orphan ? '' : `${cfg.repo}/`}pr-${rec.pr}/${rec.id}-${rec.take}`;
    rec.media = await gh.pushMedia(where, dir, { 'demo.mp4': rec.mp4_path, 'demo.gif': rec.gif_path }); saveRecord(rec);
  }
  return { mp4: rec.media['demo.mp4'], gif: rec.media['demo.gif'] };
}

async function announce(cfg, rec, note) {
  saveRecord(rec);
  let mp4Url = null;
  try { if (!cfg.mediaRepo && await gh.isPublic(cfg.repo)) note('public repo: the video is not pushed until someone approves it'); else mp4Url = (await ensureMedia(cfg, rec)).mp4.page; } catch (e) { note(`media push failed, will retry on approval: ${errText(e)}`); }
  if (rec.ticket) {
    try { await linear.commentReady(rec.ticket, { id: rec.id, gif: rec.gif_path, mp4Url, steps: rec.steps, reason: rec.reason, prUrl: rec.pr_url, again: rec.take > 1 }); } catch (e) { note(`Linear comment failed: ${errText(e)}`); }
  }
  // One card per PR: a newer commit's video replaces an older one still waiting.
  for (const id of idsIn(P.pending)) {
    const old = loadRecord(id);
    if (old && id !== rec.id && old.target === rec.target && old.pr === rec.pr) { U.rm(files.pending(id)); saveRecord({ ...old, status: 'superseded', by_id: rec.id }); }
  }
  // The dashboard contract. Written last, so a card always has a finished video behind it.
  const { id, pr, pr_url, sha, title, reason, steps, mp4_path, gif_path, poster_path, created_at } = rec;
  writeJson(files.pending(id), { id, repo: cfg.repo, pr, pr_url, sha, ticket: rec.ticket ? rec.ticket.key : null, title, reason, steps, mp4_path, gif_path, poster_path, created_at });
}

// ---- decisions ----

const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 60);

function readDecision(id, rec) {
  const d = readJson(files.decision(id));
  if (!d || typeof d !== 'object') return { bad: 'not valid JSON' };
  if (!['approve', 'redo', 'skip'].includes(d.action)) return { bad: 'unknown action' };
  const by = cleanName(d.by); if (!by) return { bad: 'no name in "by"' };
  const at = Date.parse(d.at); if (Number.isNaN(at)) return { bad: 'no valid time in "at"' };
  // Someone who clicked before a redo finished was looking at the old video.
  if (at < Math.floor(Date.parse(rec.created_at) / 1000) * 1000) return { bad: 'made before the current video existed' };
  return { action: d.action, by, note: String(d.note || '').slice(0, 1000), at: d.at };
}

async function approve(cfg, rec, d, note) {
  Object.assign(rec, { approved: rec.approved || { by: d.by, at: d.at, note: d.note } }); saveRecord(rec);
  const media = await ensureMedia(cfg, rec);
  if (!rec.comment_url) { rec.comment_url = await gh.postDemo(cfg.repo, rec.pr, { id: `${rec.id}-${rec.take}`, title: rec.title, steps: rec.steps, media, by: rec.approved.by, sha: rec.sha }); saveRecord(rec); }
  if (rec.ticket) {
    try { await linear.attach(rec.ticket, media.mp4.page, `Demo video: PR #${rec.pr}`); } catch (e) {
      rec.attach_failures = (rec.attach_failures || 0) + 1; saveRecord(rec);
      if (rec.attach_failures < 3) throw e;                           // a deleted ticket must not hold the card forever
      note(`posted, but the ticket link failed 3 times: ${errText(e)}`);
    }
  }
  rec.status = 'approved'; saveRecord(rec); U.rm(files.pending(rec.id));
}

async function redo(cfg, rec, d, runDir, note) {
  if ((rec.redos || 0) >= 5) throw new GiveUp('already redone 5 times');
  rec.redos = (rec.redos || 0) + 1; saveRecord(rec);
  const busy = roomToRender(); if (busy) throw new Error(busy);
  const changed = await gh.files(cfg.repo, rec.pr);
  const pr = cfg.staging ? asStaging(await gh.pull(cfg.repo, rec.pr)) : (await gh.openPulls(cfg.repo)).find((x) => x.number === rec.pr);
  if (!pr) throw new GiveUp(cfg.staging ? 'the PR is no longer merged' : 'the PR is closed');
  const ok = rules.bootAllowed(pr, cfg.repo, { allowed: cfg.allowed, logins: cfg.logins }); if (!ok.ok) throw new GiveUp(ok.why);
  const dir = path.join(runDir, `redo-${rec.id}`); fs.mkdirSync(dir, { recursive: true });
  const ticket = rec.ticket ? await linear.findTicket([rec.ticket.key]) : null;
  const next = await produce(cfg, { ...rec, approved: undefined, comment_url: undefined, attach_failures: undefined }, { dir, pr, ticket, files: changed, note: d.note });
  await announce(cfg, next, note);
}

async function decisions(cfg, runDir, report) {
  for (const id of idsIn(P.decisions)) {
    const rec = loadRecord(id);
    if (rec && rec.target !== cfg.target) continue;                   // another target's run handles it
    const drop = (why) => { report.line(`decision on ${id} ignored: ${why}`); U.rm(files.decision(id)); };
    if (!rec || !fs.existsSync(files.pending(id))) { drop('nothing is waiting under that id'); continue; }
    const d = readDecision(id, rec);
    if (d.bad) { drop(d.bad); report.failed++; continue; }
    const note = (s) => report.line(`${id}: ${s}`);
    try {
      if (d.action === 'approve') {                                   // kept until it is fully done, so a failure retries next tick
        await approve(cfg, rec, d, note); U.rm(files.decision(id)); report.line(`approved by ${d.by}: ${id} posted at ${rec.comment_url}`); report.done++;
      } else if (d.action === 'skip') {
        saveRecord({ ...rec, status: 'skipped', skipped: { by: d.by, note: d.note, at: d.at } }); U.rm(files.pending(id)); U.rm(files.decision(id));
        report.line(`skipped by ${d.by}: ${id}${d.note ? ` (${d.note})` : ''}`); report.done++;
      } else {                                                        // consumed first: a redo that crashes must not loop
        U.rm(files.decision(id)); await redo(cfg, rec, d, runDir, note); report.line(`redone for ${d.by}: ${id} is waiting again`); report.videos++;
      }
    } catch (e) { report.line(`${d.action} on ${id} failed: ${errText(e)}${d.action === 'redo' ? '. The previous video is still waiting' : '. Will retry'}`); report.failed++; }
  }
}

// ---- triggers ----

async function consider(cfg, pr, runDir, report, budget) {
  const n = pr.number; const sha = pr.head.sha; const name = `PR #${n}`;
  const seen = prState.get(cfg.target, n);
  const command = rules.demoCommand(await gh.comments(cfg.repo, n), cfg.allowed);
  const t = rules.triage(pr, { repo: cfg.repo, command, seen, today: today(), maxPerDay: cfg.perDay, allowed: cfg.allowed, logins: cfg.logins });
  if (!t.go) { if (!t.quiet) report.line(`${name} skipped: ${t.why}`); return; }
  if (cfg.staging) {                                                  // the code must be on staging, /demo or not
    const c = await gh.checks(cfg.repo, sha);
    const d = rules.stagingDeployed(c.runs, c.statuses, cfg.staging.deployed_check);
    if (d.state !== 'deployed') { report.line(`${name} waiting: ${d.why}`); return; }
    // The site itself may build after the check (a separate frontend build): give it time.
    const ready = d.at + cfg.staging.settle; if (Date.now() < ready) { report.line(`${name} waiting: staging may still be building (${Math.ceil((ready - Date.now()) / 60000)} min)`); return; }
  } else if (!t.forced) {
    const c = await gh.checks(cfg.repo, sha);
    const v = rules.checksVerdict(c.runs, c.statuses, { ignore: cfg.ignoreChecks, requireChecks: cfg.requireChecks });
    if (!v.green) { report.line(`${name} waiting: ${v.why}`); return; }
  }
  if (!linear.configured() && !t.forced) { report.line(`${name} skipped: Linear is not configured, so no linked ticket can be confirmed`); return; }
  const ticket = linear.configured() ? await linear.findTicket(rules.ticketKeys({ branch: pr.head.ref, title: pr.title, body: pr.body }, cfg.prefixes)) : null;
  if (!ticket && !t.forced) { report.line(`${name} skipped: no linked Linear ticket`); return; }
  if (process.env.DRY_RUN === '1') { report.line(`${name} is a candidate${t.forced ? ' (forced)' : ''} [dry run]`); return; }

  // Claim before spending anything: a crash must not replay this commit every tick.
  const claim = { attempts: 0, ...(seen.shas[sha] || {}), at: new Date().toISOString() };
  if (t.forced) Object.assign(claim, { attempts: 0, verdict: null });
  seen.shas = { ...seen.shas, [sha]: claim };
  const settle = (outcome, final = false) => { Object.assign(claim, { outcome, final }); prState.set(cfg.target, n, seen); };

  const changed = await gh.files(cfg.repo, n);
  let verdict = claim.verdict;                                        // judged on an earlier tick, waiting for its turn
  if (!verdict) {
    if (budget.gates-- <= 0) { report.line(`${name} waits for the next tick (gate limit)`); return; }
    claim.attempts++; settle('judging');
    try {
      if (!t.forced && rules.onlyInvisible(changed.map((f) => f.filename))) verdict = { worth_it: false, reason: 'only tests, docs, CI or config files changed' };
      else verdict = await models.gate({ pr, files: changed, ticket, dir: runDir });
    } catch (e) {
      if (!t.forced) { settle(errText(e)); report.line(`${name} not judged: ${errText(e)}`); report.failed++; return; }
      verdict = { worth_it: true, reason: '', feature_summary: pr.title };
    }
    claim.attempts--; claim.verdict = verdict;
  }
  if (!verdict.worth_it && !t.forced) { settle(`not worth a video: ${verdict.reason}`, true); report.line(`${name} skipped by the gate: ${verdict.reason}`); return; }
  const busy = budget.videos <= 0 ? 'one video at a time' : roomToRender();
  if (busy) { settle('waiting for its turn'); report.line(`${name} waits for the next tick: ${busy}`); return; }
  // Previews only (no app block): no PR code ever runs here. Until the preview is up, wait without
  // spending an attempt; it usually builds a few minutes after the checks go green.
  if (!cfg.app && !cfg.staging && !(await boot.resolvePreview({ repo: cfg.repo, sha, branch: pr.head.ref, pr: n, preview: cfg.preview }))) {
    settle('waiting for the preview'); report.line(`${name} waits for the next tick: its preview is not up yet`); return;
  }

  budget.videos--; claim.attempts++;
  if (t.forced) seen.last_command = command.id;
  seen.videos = { ...seen.videos, [today()]: ((seen.videos || {})[today()] || 0) + 1 };
  settle('filming');
  const id = `${cfg.target}-${n}-${sha.slice(0, 8)}`;
  const rec = { ...(loadRecord(id) || {}), id, target: cfg.target, repo: cfg.repo, pr: n, pr_url: pr.html_url, branch: pr.head.ref, sha, title: pr.title,
    ticket: ticket && { id: ticket.id, key: ticket.key, url: ticket.url }, reason: t.forced ? `requested with /demo by ${command.by}` : verdict.reason, feature_summary: verdict.feature_summary || pr.title,
    approved: undefined, comment_url: undefined, attach_failures: undefined, skipped: undefined };
  report.line(`${name} gets a video: ${rec.reason}`);
  const dir = path.join(runDir, `pr-${n}`); fs.mkdirSync(dir, { recursive: true });
  try {
    await produce(cfg, rec, { dir, pr, ticket, files: changed, note: t.forced ? command.note : '' });
    await announce(cfg, rec, (s) => report.line(`${id}: ${s}`));
    settle('video made', true); report.line(`${id} is waiting for approval`); report.videos++;
  } catch (e) {
    settle(errText(e), e instanceof GiveUp); report.line(`${name}: ${errText(e)}`); report.failed++;
  }
}

async function tick(target, runDir, { onlyDecisions = false } = {}) {
  U.ensureDirs();
  const lines = [];
  const report = { videos: 0, done: 0, failed: 0, line: (s) => { const x = U.redact(s); lines.push(x); log(x); }, lines };
  const cfg = loadConfig(target);
  if (!U.validId(target)) throw new Error('the target key may only use letters, digits, dot, dash and underscore');
  if (!cfg.app && !cfg.preview && !cfg.staging) { report.line('no app, preview or staging block: not a web repo'); return report; }
  if (!cfg.repo) throw new Error('no repo (set target.github)');
  const dry = process.env.DRY_RUN === '1';
  if (!dry) {
    const left = U.reap({ stale: true });                             // we hold the lock, so anything marked is from a crash
    if (left.length) throw new Error(`processes from an earlier run will not die: ${left.join(', ')}`);
    await decisions(cfg, runDir, report);
  }
  if (onlyDecisions) return report;
  const budget = { videos: cfg.perTick, gates: 5 };
  const prs = cfg.staging
    ? (await gh.mergedPulls(cfg.repo, cfg.staging.branch, Date.now() - cfg.staging.maxAge)).map(asStaging).filter(Boolean)
    : await gh.openPulls(cfg.repo);
  for (const pr of prs.sort((a, b) => a.number - b.number)) {
    try { await consider(cfg, pr, runDir, report, budget); } catch (e) { report.line(`PR #${pr.number}: ${errText(e)}`); report.failed++; }
  }
  return report;
}

// A merged PR, seen as the commit that reached staging: everything keyed by sha (claims, ids) uses the
// merge commit, so a PR is filmed once per merge.
function asStaging(pr) {
  if (!pr || !pr.merged_at || !pr.merge_commit_sha) return null;
  return { ...pr, draft: false, head: { ...pr.head, sha: pr.merge_commit_sha } };
}

module.exports = { tick, loadConfig, asStaging, readDecision, files, idsIn, loadRecord };
