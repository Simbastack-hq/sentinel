// Fast checks of the rules, the script format, the props maths and the process handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

process.env.SENTINEL_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-demo-unit-'));
const ROOT = path.resolve(__dirname, '..');
fs.symlinkSync(path.join(ROOT, 'lib'), path.join(process.env.SENTINEL_HOME, 'lib'));
const R = require('../lib/pr-demo/rules');
const S = require('../lib/pr-demo/script');
const { buildProps, sheetFrames, cleanTuning, brandOf } = require('../lib/pr-demo/props');
const U = require('../lib/pr-demo/util');
const boot = require('../lib/pr-demo/boot');
const { readDecision, files } = require('../lib/pr-demo/pipeline');
const { privateHost } = require('../lib/pr-demo/browser');
U.ensureDirs();
test.after(() => fs.rmSync(process.env.SENTINEL_HOME, { recursive: true, force: true }));

const pr = (o = {}) => ({ number: 5, draft: false, labels: [], user: { login: 'dev' }, author_association: 'MEMBER', head: { sha: 'abc', ref: 'x', repo: { full_name: 'acme/app' } }, ...o });
const go = (p, o = {}) => R.triage(p, { repo: 'acme/app', command: null, seen: {}, today: '2026-01-01', ...o });
const comment = (id, body, author_association = 'MEMBER') => ({ id, body, author_association, user: { login: 'dev' } });

test('triage: who gets considered', () => {
  assert.equal(go(pr()).go, true);
  assert.match(go(pr({ draft: true })).why, /draft/);
  assert.match(go(pr({ labels: [{ name: 'No-Demo' }] }), { command: { id: 9, force: true } }).why, /no-demo label/);
  assert.match(go(pr({ author_association: 'NONE' })).why, /not allowed/);
  assert.equal(go(pr({ author_association: 'NONE' }), { logins: ['dev'] }).go, true);
  assert.match(go(pr({ head: { sha: 'abc', ref: 'x', repo: { full_name: 'evil/app' } } }), { command: { id: 9, force: true } }).why, /fork/);
  assert.match(go(pr({ head: { sha: 'abc', ref: 'x', repo: null } })).why, /fork/);
});
test('triage: once per commit, two attempts, a daily cap, and /demo to force', () => {
  const seen = { shas: { abc: { final: true, outcome: 'video made' } }, last_command: 7 };
  assert.equal(go(pr(), { seen }).go, false);
  assert.equal(go(pr(), { seen, command: { id: 7, force: true } }).go, false, 'an old /demo does not fire twice');
  assert.deepEqual(go(pr({ draft: true }), { seen, command: { id: 8, force: true } }), { go: true, forced: true });
  assert.match(go(pr(), { seen: { shas: { abc: { attempts: 2, outcome: 'x' } } } }).why, /2 attempts/);
  assert.match(go(pr(), { seen: { videos: { '2026-01-01': 2 } }, command: { id: 8, force: true } }).why, /daily cap/);
});
test('comments: newest command from a member wins, near-misses do not', () => {
  assert.equal(R.demoCommand([comment(1, '/demo'), comment(2, '/no-demo')]).force, false);
  assert.deepEqual(R.demoCommand([comment(3, '/demo show the filter\nmore'), comment(1, '/no-demo')]), { id: 3, force: true, by: 'dev', note: 'show the filter' });
  assert.equal(R.demoCommand([comment(1, '/demolish'), comment(2, 'try /demo'), comment(3, '/demo', 'NONE')]), null);
});
test('checks: green means finished and passed', () => {
  const ok = { name: 'ci', status: 'completed', conclusion: 'success' };
  assert.equal(R.checksVerdict([ok], []).green, true);
  assert.equal(R.checksVerdict([], []).green, false);
  assert.equal(R.checksVerdict([], [], { requireChecks: false }).green, true);
  assert.equal(R.checksVerdict([ok, { name: 'e2e', status: 'in_progress' }], []).green, false);
  assert.equal(R.checksVerdict([ok, { name: 'e2e', status: 'completed', conclusion: 'cancelled' }], []).green, false);
  assert.equal(R.checksVerdict([ok], [{ context: 'host/preview', state: 'pending' }]).green, false);
  assert.equal(R.checksVerdict([ok], [{ context: 'host/preview', state: 'pending' }], { ignore: ['host/*'] }).green, true);
});
test('tickets: branch first, prefixes narrow it down', () => {
  assert.deepEqual(R.ticketKeys({ branch: 'lab/demo-12-form', title: 'KIT-3: form', body: 'utf-8' }), ['DEMO-12', 'KIT-3', 'UTF-8']);
  assert.deepEqual(R.ticketKeys({ branch: 'x', title: 'KIT-3: form', body: 'UTF-8' }, ['kit']), ['KIT-3']);
});
test('files that never show on screen are recognised', () => {
  assert.equal(R.onlyInvisible(['.github/workflows/ci.yml', 'src/a.test.ts', 'README.md', 'pnpm-lock.yaml']), true);
  assert.equal(R.onlyInvisible(['README.md', 'src/app/page.tsx']), false);
  assert.equal(R.onlyInvisible([]), false);
});

test('replay scripts are validated', () => {
  const step = { action: 'click', locator: { by: 'role', value: 'button', name: 'Go' }, caption: 'Go', expect: { type: 'text', value: 'Done' } };
  assert.deepEqual(S.scriptProblems({ steps: [step, step, step, step] }), []);
  assert.match(S.scriptProblems({ steps: [step] })[0], /4 to 10/);
  for (const value of ['//evil.test', '/\\evil.test', 'https://evil.test', 'javascript:alert(1)']) assert.match(S.stepProblem({ ...step, action: 'goto', value }), /goto/);
  assert.match(S.stepProblem({ ...step, caption: 'x'.repeat(91) }), /caption/);
  assert.match(S.stepProblem({ ...step, expect: undefined }), /expect/);
  assert.match(S.stepProblem({ ...step, locator: undefined }), /locator/);
  assert.deepEqual(S.withUnique({ a: ['Team {{unique}}'] }, '42'), { a: ['Team 42'] });
});

const log = (n, o = {}) => Array.from({ length: n }, (_, i) => { const t = 1000 + i * 3000; return { action: 'click', caption: `Step ${i + 1}`, start: t, ready: t + 50, act: t + 1000, acted: t + 1050, ok: t + 1100, end: t + 2200, box: { x: 900, y: 100, width: 100, height: 40 }, cursor: [{ t: t + 400, x: 700, y: 300 }, { t: t + 800, x: 950, y: 120 }], ...o }; });
const props = (steps, tuning) => buildProps({ replay: { steps }, title: 'T', repo: 'app', pr: 1, tuning });
test('props: always 30 to 75 seconds, rising keyframes, every step covered', () => {
  for (const steps of [log(4), log(10), log(10, { end: undefined }).map((s) => ({ ...s, end: s.ok + 6500 })), log(7, { action: 'goto', box: null, cursor: [] })]) {
    const p = props(steps); const sec = p.durationInFrames / p.fps;
    assert.ok(sec >= 30 && sec <= 75, `${sec}s`);
    for (const list of [p.camera, p.cursor]) for (let i = 1; i < list.length; i++) assert.ok(list[i].f > list[i - 1].f);
    for (let i = 1; i < p.clips.length; i++) assert.ok(p.clips[i].from >= p.clips[i - 1].from + p.clips[i - 1].frames);
    for (const c of p.captions) assert.ok(c.to > c.from);
    const f = sheetFrames(p); assert.ok(f.length >= 6 && f.length <= 8 && f.every((x) => x < p.durationInFrames));
  }
  assert.throws(() => props(log(10).map((s, i) => ({ ...s, start: i * 20000, ready: i * 20000, act: i * 20000 + 1000, acted: i * 20000 + 18000, ok: i * 20000 + 18100, end: i * 20000 + 19000 }))), /too long/);
});
test('props: a slow save is cut, and the zoom is in before the click and out after it', () => {
  const steps = log(4); steps[1] = { ...steps[1], ok: steps[1].acted + 5000, end: steps[1].acted + 6000 };
  const p = props(steps); assert.equal(p.clips.length, 5);
  p.captions.forEach((c, i) => { const cam = p.camera.filter((k) => k.f >= c.from && k.f <= c.to); const peak = cam.find((k) => k.s > 1.1); assert.ok(peak.f <= p.clicks[i].f); assert.equal(cam[cam.length - 1].s, 1); });
});
test('props: model tuning is clamped and brand values are checked', () => {
  const [a, b] = cleanTuning({ steps: [{ step: 1, zoom: 99, hold_s: -5, caption: 'x'.repeat(200), css: 'nope' }, { step: 2, caption: ' Better ' }] }, log(2));
  assert.deepEqual(a, { caption: 'Step 1', zoom: 2.2, hold: 0 }); assert.equal(b.caption, 'Better');
  assert.equal(brandOf({ colors: { accent: 'red;}', text: '#ffffff' } }).colors.accent, '#A0F4C5');
  assert.equal(brandOf().colors.background, '#131B2E');
});

test('decisions: refused unless signed, timed after the video and well formed', () => {
  const rec = { id: 'v1', created_at: '2026-01-01T10:00:00.500Z' };
  const put = (d) => { fs.writeFileSync(files.decision('v1'), typeof d === 'string' ? d : JSON.stringify(d)); return readDecision('v1', rec); };
  const ok = { action: 'approve', by: 'Robin', at: '2026-01-01T10:00:00Z' };
  assert.equal(put(ok).by, 'Robin');
  assert.equal(put({ ...ok, by: '@everyone <b>' }).by, 'everyone b');
  assert.match(put({ ...ok, at: '2026-01-01T09:59:59Z' }).bad, /before the current video/);
  assert.match(put({ ...ok, by: ' ' }).bad, /name/); assert.match(put({ ...ok, action: 'merge' }).bad, /action/); assert.match(put({ ...ok, at: 'now' }).bad, /time/); assert.match(put('{"act').bad, /JSON/);
  assert.equal(U.validId('../../etc/passwd'), false);
});

test('comments cannot ping people or inject markup', () => {
  const s = U.mdSafe('Hi @team <img src=x> [a](b)\nnext'); assert.ok(!/@team|<img|\n/.test(s)); assert.ok(s.includes('\\[a\\]'));
});
test('the page cannot reach internal hosts, and the shared preview guard still holds', () => {
  for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '100.100.1.1', '169.254.169.254', '192.168.1.1', '172.20.0.1', '[::1]', '2130706433', 'db', 'x.internal']) assert.equal(privateHost(h), true, h);
  for (const h of ['example.com', '8.8.8.8', 'fonts.gstatic.com']) assert.equal(privateHost(h), false, h);
  const ok = (url, allow = '.preview.example') => spawnSync('bash', ['-c', `. "${ROOT}/lib/preview.sh"; allow_suffixes="$2"; preview_url_ok "$1"`, '_', url, allow]).status === 0;
  assert.equal(ok('https://pr-1.preview.example'), true);
  for (const u of ['http://pr-1.preview.example', 'https://u:p@127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://pr-1.other.example']) assert.equal(ok(u), false, u);
  assert.equal(ok('https://pr-1.preview.example', ''), false, 'no allow-list means no preview');
});

test('the app sees no secrets, and even a process that detaches is killed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-demo-boot-')); const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const port = 20000 + Math.floor(Math.random() * 9000);
  const out = path.join(dir, 'seen.json');
  fs.writeFileSync(path.join(dir, 'server.js'), `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.env)); require('http').createServer((q, r) => r.end('ok')).listen(process.env.PORT, '127.0.0.1');`);
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'app'); git('remote', 'add', 'origin', dir); const sha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/pull/1/head', sha);
  process.env.SOME_TARGET_PASSWORD = 'hunter-secret'; process.env.NEEDED = 'yes';
  const app = { port, start_cmd: 'setsid sleep 300 & node server.js', boot_timeout: 20, pass_env: ['NEEDED'] };
  const h = await boot.bootLocal({ target: 'unit', repoPath: dir, app, pr: 1, sha, branch: 'x', runDir: dir });
  const env = JSON.parse(fs.readFileSync(out)); assert.equal(env.SOME_TARGET_PASSWORD, undefined); assert.equal(env.NEEDED, 'yes'); assert.ok(env.HOME.startsWith(U.P.homes));
  assert.ok(U.marked(U.MARK).length >= 2);
  await assert.rejects(boot.bootLocal({ target: 'unit2', repoPath: dir, app, pr: 1, sha, branch: 'x', runDir: dir }), /already in use/);
  await boot.stop(h);
  assert.deepEqual(U.marked(U.MARK), []); assert.equal(await boot.portTaken(port), false); assert.equal(fs.existsSync(h.dir), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secrets are blurred on the page, other fields stay readable', async () => {
  const { launch, maskScript, SECRET_WORDS } = require('../lib/pr-demo/browser');
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div><div class="label">Embed token</div><input id="a" value="local-dev-4f9c2a"></div>
      <label>Website <input id="b" value="https://example.com"></label>
      <input id="c" type="password" value="x">
      <input id="d" aria-label="API key" value="sk-123">
      <div id="late"></div>`);
    await page.evaluate(maskScript, SECRET_WORDS);
    await page.evaluate(() => { document.getElementById('late').innerHTML = '<label for="e">Client secret</label><input id="e" value="s">'; });
    await page.waitForTimeout(100);
    const blur = (id) => page.$eval(`#${id}`, (el) => getComputedStyle(el).filter);
    for (const id of ['a', 'c', 'd', 'e']) assert.match(await blur(id), /blur/, `#${id} should be blurred`);
    assert.equal(await blur('b'), 'none');
  } finally { await browser.close(); }
});

test('the recorder waits for loading skeletons to go before showing a step', async () => {
  const { launch, quiet } = require('../lib/pr-demo/browser');
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<div class="h-4 animate-pulse" style="width:200px;height:20px;background:#ddd"></div>');
    await page.evaluate(() => setTimeout(() => document.querySelector('.animate-pulse').remove(), 900));
    const t = Date.now(); await quiet(page, 5000); const took = Date.now() - t;
    assert.ok(took >= 800 && took < 4000, `waited ${took}ms`);
    const t2 = Date.now(); await quiet(page, 5000); assert.ok(Date.now() - t2 < 1500, 'a settled page does not wait');
  } finally { await browser.close(); }
});

test('shell scripts never expand a possibly empty array bare (bash 3.2 with set -u)', () => {
  for (const f of ['bin/sentinel', 'lib/common.sh', 'agents/pr-demo.sh']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const name of ['shots', 'note', 'args']) {
      const bare = src.split('\n').filter((l) => l.includes(`"\${${name}[@]}"`) && !l.includes(`\${${name}[@]+`));
      if (f === 'lib/common.sh' && name === 'args') { assert.ok(bare.every((l) => /curl/.test(l)), `${f}: ${bare.join(' | ')}`); continue; }
      assert.deepEqual(bare, [], `${f} expands ${name}[@] bare`);
    }
  }
});

test('preview template: {pr} becomes the PR number, and is refused without one', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'nogh-'));
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });             // no deployments: use the template
  const sh = (pr) => spawnSync('bash', ['-c', '. "$1/lib/preview.sh"; repo=acme/app; url_template="$2"; allow_suffixes=".netlify.app"; resolve_preview abc feature/x "$3"', '_', ROOT, 'https://deploy-preview-{pr}--kk-staging.netlify.app', pr],
    { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(sh('1640').stdout, 'https://deploy-preview-1640--kk-staging.netlify.app');
  assert.equal(sh('').stdout, '');
  assert.equal(sh('1;rm').stdout, '');
  fs.rmSync(bin, { recursive: true, force: true });
});

test('staging deploy: done, still running, missing or failed', () => {
  const { stagingDeployed } = require('../lib/pr-demo/rules');
  const run = (status, conclusion, name = 'Deploy to Staging') => ({ name, status, conclusion });
  assert.equal(stagingDeployed([run('completed', 'success')], [], 'Deploy to Staging').state, 'deployed');
  assert.equal(stagingDeployed([run('in_progress', null)], [], 'Deploy to Staging').state, 'pending');
  assert.equal(stagingDeployed([run('completed', 'success', 'Lint')], [], 'Deploy to Staging').state, 'pending');
  assert.equal(stagingDeployed([run('completed', 'failure')], [], 'Deploy to Staging').state, 'failed');
  assert.equal(stagingDeployed([], [{ context: 'netlify/staging', state: 'success' }], 'netlify/*').state, 'deployed');
  assert.equal(stagingDeployed([], [], '').state, 'missing');
  assert.equal(stagingDeployed([{ ...run('completed', 'success'), completed_at: '2026-01-01T10:00:00Z' }], [], 'Deploy to Staging').at, Date.parse('2026-01-01T10:00:00Z'));
});

test('IPv6: public addresses are public, private ranges are not', () => {
  const { privateHost } = require('../lib/pr-demo/browser');
  for (const h of ['::1', '::', 'fd12:3456::1', 'fc00::5', 'fe80::1', 'ff02::1', '::ffff:10.0.0.1', '64:ff9b::192.168.1.1', '[::1]']) assert.equal(privateHost(h), true, h);
  for (const h of ['2406:da18:b3d:e201::258', '2a00:1450:4001::200e', '::ffff:8.8.8.8']) assert.equal(privateHost(h), false, h);
});
