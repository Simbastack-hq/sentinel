// Staging mode: merged PRs are filmed on the shared staging site once their deploy has finished.
// No PR code is booted on this machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { world, ROOT } = require('./helpers/world');

const M1 = 'a1'.padEnd(40, '0'); const M2 = 'a2'.padEnd(40, '0');
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

test('staging: waits for the deploy, films the merged feature, skips the refactor, posts after approval', { timeout: 300000 }, async (t) => {
  // "Staging": the Lunch Board with the feature merged, served on its own.
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-'));
  for (const d of ['base', 'feature']) fs.cpSync(path.join(ROOT, 'test/fixtures/demo-app', d), site, { recursive: true });
  const port = await freePort();
  const server = spawn(process.execPath, ['server.js'], { cwd: site, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => { server.kill(); fs.rmSync(site, { recursive: true, force: true }); });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }

  const w = await world({
    agent: { app: null, staging: { url: `http://127.0.0.1:${port}`, deployed_check: 'Deploy to Staging', allow_live_data: true } },
    env: { PR_DEMO_TEST_LOCAL_STAGING: '1' },
  }); t.after(w.close);
  const merged = new Date().toISOString();
  w.setGh((d) => {
    d.pulls = d.pulls.map((p, i) => ({ ...p, state: 'closed', merged_at: merged, merge_commit_sha: `a${i + 1}`.padEnd(40, '0') }));
    d.checks = { [M1]: [{ name: 'Deploy to Staging', status: 'in_progress', conclusion: null }], [M2]: [{ name: 'Deploy to Staging', status: 'in_progress', conclusion: null }] };
  });

  await w.sentinel(['tick']);
  assert.equal(w.pending().length, 0);
  assert.match(w.report(), /#1 waiting: the staging deploy is still running/);

  w.setGh((d) => { for (const k of [M1, M2]) d.checks[k] = [{ name: 'Deploy to Staging', status: 'completed', conclusion: 'success' }]; });
  const run = await w.sentinel(['run', 'lunch', 'pr-demo']);           // tick waits for the cadence; run does not
  assert.equal(run.code, 0, run.out);
  const [card] = w.pending(); assert.ok(card, w.logs());
  assert.equal(card.pr, 1); assert.equal(card.sha, M1, 'keyed by the merge commit');
  assert.match(w.logs(), /using staging http:\/\/127\.0\.0\.1/);
  assert.ok(!/booting/.test(w.logs()), 'never boots PR code');
  assert.match(w.report(), /#2 skipped by the gate/);

  await w.sentinel(['demo', 'approve', card.id, '--by', 'Robin', '--now']);
  const posted = w.gh().writes.filter((x) => x.url === 'repos/acme/lunch-board/issues/1/comments');
  assert.equal(posted.length, 1, 'posted once on the merged PR');

  await w.sentinel(['run', 'lunch', 'pr-demo']);
  assert.equal(w.pending().length, 0, 'a merge is filmed once');
});

test('staging config is refused unless it is https on a public host and says staging holds test data', () => {
  process.env.SENTINEL_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(process.env.SENTINEL_HOME, 'config'));
  const write = (staging) => fs.writeFileSync(path.join(process.env.SENTINEL_HOME, 'config/targets.json'), JSON.stringify({ targets: { s: { github: 'a/b', agents: { 'pr-demo': { staging } } } } }));
  delete require.cache[require.resolve('../lib/pr-demo/util')]; delete require.cache[require.resolve('../lib/pr-demo/pipeline')];
  const { loadConfig } = require('../lib/pr-demo/pipeline');
  const ok = { url: 'https://staging.example.com', deployed_check: 'Deploy to Staging', allow_live_data: true };
  write(ok); assert.equal(loadConfig('s').staging.base, 'https://staging.example.com');
  for (const bad of [{ ...ok, url: 'http://staging.example.com' }, { ...ok, url: 'https://10.0.0.5' }, { ...ok, url: 'https://lab.ts.net' }, { ...ok, allow_live_data: false }, { ...ok, deployed_check: '' }]) {
    write(bad); assert.throws(() => loadConfig('s'), /staging/, JSON.stringify(bad));
  }
  fs.rmSync(process.env.SENTINEL_HOME, { recursive: true, force: true });
});
