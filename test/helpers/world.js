// A throwaway Sentinel home with a git repo, a fake GitHub and a mock Linear. The Lunch Board app,
// browser, recording and Remotion render are real. Nothing outside the temp folder is touched.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const APP = path.join(ROOT, 'test/fixtures/demo-app');
// The tests swap HOME, which is where Playwright looks for its browser. Point at the real one.
const BROWSERS = process.env.PLAYWRIGHT_BROWSERS_PATH || require('playwright').chromium.executablePath().split(/[\\/]chromium/)[0];
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function world({ live = false, app = {}, agent = {}, env = {}, models = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-demo-')); const home = path.join(dir, 'sentinel');
  const j = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); };
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  for (const d of ['agents', 'bin', 'lib', 'video', 'node_modules']) fs.symlinkSync(path.join(ROOT, d), path.join(home, d));

  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', '-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const src = path.join(dir, 'lunch-board'); const origin = path.join(dir, 'origin.git');
  fs.mkdirSync(src); git(dir, 'init', '-q', '--bare', origin); git(src, 'init', '-q'); git(src, 'remote', 'add', 'origin', origin);
  fs.cpSync(path.join(APP, 'base'), src, { recursive: true }); git(src, 'add', '.'); git(src, 'commit', '-qm', 'Lunch board'); git(src, 'push', '-q', 'origin', 'main');
  const gh = path.join(dir, 'gh.json'); const pulls = []; const files = {};
  const addPr = (n, branch, overlay, title, extra = {}) => {
    git(src, 'checkout', '-qB', branch, 'main'); fs.cpSync(path.join(APP, overlay), src, { recursive: true });
    git(src, 'add', '.'); git(src, 'commit', '-qm', title); git(src, 'push', '-qf', 'origin', branch, `HEAD:refs/pull/${n}/head`);
    const sha = git(src, 'rev-parse', 'HEAD');
    files[n] = git(src, 'diff', '--name-only', 'main').split('\n').map((filename) => ({ filename, status: 'modified', additions: 10, deletions: 4, patch: git(src, 'diff', 'main', '--', filename) }));
    git(src, 'checkout', '-q', 'main');
    pulls.push({ number: n, title, body: '', draft: false, labels: [], html_url: `https://github.com/acme/lunch-board/pull/${n}`, user: { login: 'dev-one' }, author_association: 'MEMBER', head: { ref: branch, sha, repo: { full_name: 'acme/lunch-board' } }, ...extra });
  };
  addPr(1, 'demo-7-order-form', 'feature', 'Place a lunch order from the board');
  addPr(2, 'demo-8-tidy-orders', 'refactor', 'Tidy the order helpers');
  j(gh, { pulls, files, comments: {}, commits: {}, writes: [] });

  const linearCalls = [];
  const linear = http.createServer((req, res) => {
    const chunks = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
      const raw = Buffer.concat(chunks); const send = (v) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
      if (req.method === 'PUT') { linearCalls.push({ upload: raw.length }); return send({}); }
      const { query, variables } = JSON.parse(raw); linearCalls.push({ query, variables });
      if (query.includes('issue(id')) {
        const t = { 'DEMO-7': ['Order from the board', 'Feature'], 'DEMO-8': ['Tidy order helpers', 'Chore'] }[variables.id];
        return send(t ? { data: { issue: { id: `uuid-${variables.id}`, identifier: variables.id, title: t[0], description: '', url: `https://linear.app/acme/issue/${variables.id}`, labels: { nodes: [{ name: t[1] }] } } } } : { errors: [{ message: 'Entity not found: Issue' }] });
      }
      if (query.includes('fileUpload')) return send({ data: { fileUpload: { success: true, uploadFile: { uploadUrl: `http://127.0.0.1:${linear.address().port}/up`, assetUrl: 'https://uploads.linear.app/demo.gif', headers: [] } } } });
      return send({ data: { ok: true } });
    });
  });
  await new Promise((r) => linear.listen(0, '127.0.0.1', r));

  const port = await freePort();
  j(path.join(home, 'config/targets.json'), { targets: { lunch: { path: src, github: 'acme/lunch-board', base: 'main', ai_allowed: true, agents: { 'pr-demo': {
    enabled: true, cadence: 'every:10m', app: { start_cmd: 'node server.js', port, health_path: '/health', boot_timeout: 20, ...app },
    login: { path: '/login', email_env: 'LUNCH_DEMO_EMAIL', password_env: 'LUNCH_DEMO_PASSWORD' }, ...agent } } } } });

  const fakeHome = path.join(dir, 'home'); fs.mkdirSync(fakeHome);
  j(path.join(fakeHome, 'fake-models.json'), { script: read(path.join(ROOT, 'test/fixtures/lunch-script.json')), ...models });
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  for (const f of live ? ['gh'] : ['gh', 'claude', 'codex']) fs.symlinkSync(path.join(ROOT, 'test/helpers/fakebin', f), path.join(bin, f));
  const fullEnv = {
    ...process.env, SENTINEL_HOME: home, PATH: `${bin}:${process.env.PATH}`, FAKE_GH: gh, ENABLE_NOTIFY: '0', DRY_RUN: '0',
    LINEAR_API_URL: `http://127.0.0.1:${linear.address().port}/graphql`, LINEAR_API_KEY: 'lin-test-key', LUNCH_DEMO_EMAIL: 'demo@example.com', LUNCH_DEMO_PASSWORD: 'lunch-demo-pass',
    PLAYWRIGHT_BROWSERS_PATH: BROWSERS, ANTHROPIC_API_KEY: 'must-not-leak', OPENAI_API_KEY: 'must-not-leak', PR_DEMO_MIN_DISK_GB: '1', PR_DEMO_MIN_MEM_GB: '1',
    ...(live ? {} : { HOME: fakeHome, PR_DEMO_RENDER_SCALE: '0.25', PR_DEMO_RENDER_CONCURRENCY: '2' }), ...env,
  };
  delete fullEnv.CLAUDE_CONFIG_DIR;
  const S = path.join(home, 'var/state/pr-demo');
  const ls = (d) => { try { return fs.readdirSync(path.join(S, d)).filter((f) => f.endsWith('.json')); } catch { return []; } };
  return {
    dir, home, src, port, linearCalls, env: fullEnv,
    sentinel: (args, extra = {}) => new Promise((resolve) => {
      const c = spawn(path.join(ROOT, 'bin/sentinel'), args, { env: { ...fullEnv, ...extra } }); let out = '';
      c.stdout.on('data', (d) => { out += d; if (live) process.stdout.write(d); }); c.stderr.on('data', (d) => { out += d; }); c.on('close', (code) => resolve({ code, out }));
    }),
    gh: () => read(gh), setGh: (fn) => { const d = read(gh); fn(d); j(gh, d); },
    setModels: (v) => j(path.join(fakeHome, 'fake-models.json'), { script: read(path.join(ROOT, 'test/fixtures/lunch-script.json')), ...v }),
    calls: (kind) => { try { return fs.readFileSync(path.join(fakeHome, 'model-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => !kind || c.kind === kind); } catch { return []; } },
    pending: () => ls('pending').map((f) => read(path.join(S, 'pending', f))), decisions: () => ls('decisions'),
    decide: (id, d) => j(path.join(S, 'decisions', `${id}.json`), { note: '', by: 'Robin', at: new Date().toISOString(), ...d }),
    record: (id) => read(path.join(S, 'records', `${id}.json`)),
    report: () => fs.readFileSync(path.join(home, 'reports/lunch__pr-demo.md'), 'utf8'),
    logs: () => execFileSync('bash', ['-c', `cat "${home}"/var/runs/*/run.log; find "${home}/var/runs" -name "*.log" -path "*take*" -exec tail -n 20 {} +`], { encoding: 'utf8' }),
    // Every file the agent left behind, to check nothing secret was written down.
    grepAll: (needle) => { try { return execFileSync('grep', ['-rlF', '--', needle, path.join(home, 'var'), path.join(home, 'reports')], { encoding: 'utf8' }).trim().split('\n'); } catch { return []; } },
    leftovers: () => { try { return execFileSync('bash', ['-c', `for p in /proc/[0-9]*; do c=$(readlink $p/cwd 2>/dev/null) && case "$c" in "${home}"/var/*) echo "$p";; esac; done; ls "${home}/var/pr-demo/worktrees" 2>/dev/null`], { encoding: 'utf8' }).trim(); } catch { return ''; } },
    close: () => { linear.close(); if (!process.env.KEEP_WORLD) fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
module.exports = { world, ROOT };
