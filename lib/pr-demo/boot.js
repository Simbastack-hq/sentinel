// Reach the PR's code: a green preview when one is configured, else boot the exact head commit in a
// throwaway worktree. Same config names as qa.app (branch + worktree boot), with two differences that
// matter here: it pins the commit the gate read, and the app gets a clean environment and its own HOME,
// so PR code never sees sentinel.env.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { P, cleanEnv, start, run, killGroup, marked, MARK, rm, sleep, log, GiveUp } = require('./util');

// Taken? Ask by binding: a firewalled host may drop connections to a closed port instead of refusing them.
const portTaken = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.on('error', () => resolve(true));
  s.listen({ port, host: '0.0.0.0', exclusive: true }, () => s.close(() => resolve(false)));
});
const portAnswers = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  const end = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(500, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
});
async function healthy(url, port) {
  if (!(await portAnswers(port))) return false;
  // Generous: a dev server may compile the page on its first request.
  try { const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000) }); return r.status < 500; } catch { return false; }
}
const git = (cwd, ...args) => run('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], { timeout: 180000 });

async function resolvePreview({ repo, sha, branch, pr = '', preview }) {
  if (!preview || !preview.allow_live_data) return null;              // driving a deployed app is an explicit opt-in
  const sh = '. "$1/lib/preview.sh"; repo="$2"; url_template="$3"; allow_suffixes="$4"; resolve_preview "$5" "$6" "$7"';
  const r = await run('bash', ['-c', sh, '_', P.home, repo, preview.url_template || '', (preview.allow || []).join(' '), sha, branch, String(pr)], { timeout: 60000 });
  const url = r.stdout.trim();
  if (r.code !== 0 || !url) return null;
  try {                                                               // a redirect is not a clean preview
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (res.status >= 200 && res.status < 300) return new URL(url).origin;
    log(`preview answered ${res.status}; not using it`);
  } catch { log('preview did not answer; not using it'); }
  return null;
}

async function dropWorktree(repoPath, dir) {
  if (fs.existsSync(dir)) await git(repoPath, 'worktree', 'remove', '--force', dir);
  rm(dir); await git(repoPath, 'worktree', 'prune');
}

async function bootLocal({ target, repoPath, app, pr, sha, branch, runDir }) {
  const ports = [app.port, ...(app.aux_ports || [])].map(Number);
  if (!app.start_cmd || !Number.isInteger(ports[0])) throw new GiveUp('app.start_cmd and app.port are required to boot locally');
  for (const p of ports) if (await portTaken(p)) throw new Error(`port ${p} is already in use; not touching it`);

  const dir = path.join(P.worktrees, target);
  await dropWorktree(repoPath, dir);
  const applog = path.join(runDir, 'app.log');
  // The commit must be the one the gate read, whatever the branch has moved to since.
  let got = await git(repoPath, 'fetch', '-q', 'origin', `refs/pull/${pr}/head`);
  if (got.code !== 0) got = await git(repoPath, 'fetch', '-q', 'origin', `refs/heads/${branch}`);
  const add = await git(repoPath, 'worktree', 'add', '--force', '--detach', dir, sha);
  if (add.code !== 0) throw new Error(`could not check out ${sha.slice(0, 7)}`);

  const home = path.join(P.homes, target); fs.mkdirSync(home, { recursive: true });
  const env = cleanEnv(app.pass_env || [], { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'), HOST: '127.0.0.1' });
  delete env.XDG_RUNTIME_DIR; delete env.PLAYWRIGHT_BROWSERS_PATH;
  env.PATH = `${dir}/node_modules/.bin:${env.PATH}`;
  if (app.set_port !== false) env.PORT = String(ports[0]);
  if (app.qa_env) fs.copyFileSync(path.resolve(P.home, app.qa_env), path.join(dir, app.qa_env_dest || '.env.local'));

  const handle = { base: `http://${app.host || '127.0.0.1'}:${ports[0]}`, dir, repoPath, ports, app, env, applog, child: null, preview: false };
  try {
    if (app.install_cmd) {
      log(`installing: ${app.install_cmd}`);
      const r = await run('bash', ['-c', app.install_cmd], { cwd: dir, env, timeout: (app.install_timeout || 900) * 1000, logFile: applog });
      if (r.code !== 0) throw new Error(`install_cmd ${r.timedOut ? 'timed out' : 'failed'} (see app.log)`);
    }
    await startApp(handle);
  } catch (e) { await stop(handle); throw e; }
  return handle;
}

async function startApp(h) {
  const fd = fs.openSync(h.applog, 'a');
  h.child = start('bash', ['-c', h.app.start_cmd], { cwd: h.dir, env: h.env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const until = Date.now() + (h.app.boot_timeout || 60) * 1000;
  while (!(await healthy(h.base + (h.app.health_path || '/'), h.ports[0]))) {
    if (h.child.exitCode !== null) throw new Error('the app exited while starting (see app.log)');
    if (Date.now() > until) throw new Error('the app did not become healthy in time (see app.log)');
    await sleep(300);
  }
  for (const p of h.ports.slice(1)) {
    while (!(await portAnswers(p))) { if (Date.now() > until) throw new Error(`aux port ${p} never came up`); await sleep(300); }
  }
}

// Stop the app: its process group, then anything it left behind in the checkout (new sessions included).
async function stopApp(h) {
  if (!h.child) return;
  killGroup(h.child.pid, 'SIGTERM');
  for (let i = 0; i < 15 && h.child.exitCode === null && h.child.signalCode === null; i++) await sleep(100);
  killGroup(h.child.pid, 'SIGKILL');
  const inside = (pid) => { try { return `${fs.readlinkSync(`/proc/${pid}/cwd`)}/`.startsWith(`${fs.realpathSync(h.dir)}/`); } catch { return false; } };
  for (let i = 0; i < 40; i++) {
    const left = marked(MARK).filter(inside);
    if (!left.length) break;
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    await sleep(50);
  }
  h.child = null;
}
// Between exploring and recording: put test data back, then start clean.
async function reset(h) {
  if (h.preview || h.app.restart_before_replay === false) return;
  await stopApp(h);
  if (h.app.reset_cmd) {
    const r = await run('bash', ['-c', h.app.reset_cmd], { cwd: h.dir, env: h.env, timeout: 300000, logFile: h.applog });
    if (r.code !== 0) throw new Error('reset_cmd failed (see app.log)');
  }
  await startApp(h);
}
async function stop(h) {
  if (!h || h.preview) return;
  await stopApp(h);
  await dropWorktree(h.repoPath, h.dir);
}

module.exports = { resolvePreview, bootLocal, reset, stop, dropWorktree, portTaken };
