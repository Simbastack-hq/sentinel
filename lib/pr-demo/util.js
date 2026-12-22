// Shared helpers for the pr-demo agent: paths, atomic JSON, child processes, redaction.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const HOME = process.env.SENTINEL_HOME || path.resolve(__dirname, '../..');
const STATE = path.join(HOME, 'var/state/pr-demo');
const P = {
  home: HOME,
  state: STATE,
  pending: path.join(STATE, 'pending'),       // one card per file, read by the dashboard
  decisions: path.join(STATE, 'decisions'),   // written by the dashboard or `sentinel demo`
  records: path.join(STATE, 'records'),       // private bookkeeping, one per video id
  targets: path.join(STATE, 'targets'),       // per-target PR state (claims, caps, comment ids)
  media: path.join(HOME, 'var/pr-demo/media'),
  homes: path.join(HOME, 'var/pr-demo/homes'),
  worktrees: path.join(HOME, 'var/pr-demo/worktrees'),
};
const ensureDirs = () => Object.values(P).forEach((d) => fs.mkdirSync(d, { recursive: true }));

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const validId = (id) => typeof id === 'string' && ID_RE.test(id) && !id.includes('..');

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
// Readers (the dashboard) must never see half a file, so write beside it and rename.
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const rm = (f) => fs.rmSync(f, { force: true, recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 300);

// Final for this commit: retrying the same code will not help (step failed twice, review rejected).
class GiveUp extends Error {}

// ---- secrets ----
const secrets = new Set();
const addSecret = (v) => { if (typeof v === 'string' && v.length >= 4) secrets.add(v); };
function redact(s) {
  let out = String(s);
  for (const v of secrets) out = out.split(v).join('***');
  return out;
}
const log = (...a) => console.log(`${new Date().toTimeString().slice(0, 8)} ${redact(a.join(' '))}`);

// ---- child processes ----
// Every child carries this marker in its environment. Teardown finds leftovers by it, so a dev
// server that daemonises or opens its own session is still ours to kill, and nothing else is.
const MARK_KEY = 'SENTINEL_DEMO_RUN';
const MARK_HOME = `${crypto.createHash('sha256').update(HOME).digest('hex').slice(0, 12)}:`;
const MARK = MARK_HOME + crypto.randomBytes(6).toString('hex');

const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'SHELL', 'TERM',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'PLAYWRIGHT_BROWSERS_PATH',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
// An allow-list, never process.env: sentinel.env holds every target's credentials.
function cleanEnv(extraNames = [], extra = {}) {
  const env = {};
  for (const k of [...BASE_ENV, ...extraNames]) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...extra, [MARK_KEY]: MARK };
}

const live = new Set();
function killGroup(pid, sig) { try { process.kill(-pid, sig); } catch { /* already gone */ } }

function start(cmd, args, { cwd, env, stdio } = {}) {
  const child = spawn(cmd, args, { cwd, env: env || { ...process.env, [MARK_KEY]: MARK }, stdio, detached: true });
  if (child.pid) { live.add(child.pid); child.on('exit', () => live.delete(child.pid)); }
  return child;
}
// Run to completion. Resolves with {code, stdout, stderr, timedOut}; never rejects.
function run(cmd, args, { input, timeout = 60000, cwd, env, logFile, maxBytes = 32 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const child = start(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; const err = []; let size = 0; let timedOut = false; let done = false;
    const timer = setTimeout(() => {
      timedOut = true; killGroup(child.pid, 'SIGTERM');
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 3000).unref();
    }, timeout);
    const finish = (code, extra = '') => {
      if (done) return; done = true; clearTimeout(timer);
      const res = { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') + extra, timedOut };
      if (logFile) fs.appendFileSync(logFile, redact(`$ ${path.basename(cmd)} → ${timedOut ? 'timeout' : code}\n${res.stderr.slice(-8000)}\n`));
      resolve(res);
    };
    child.stdout.on('data', (d) => { size += d.length; if (size <= maxBytes) out.push(d); });
    child.stderr.on('data', (d) => { if (err.length < 4000) err.push(d); });
    child.on('error', (e) => finish(127, errText(e)));
    child.on('close', (code) => finish(code === null ? 1 : code));
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

// Processes carrying our marker. `prefix` matches any run of this SENTINEL_HOME (stale-run reaping).
function marked(prefix) {
  const want = `${MARK_KEY}=${prefix}`;
  const pids = [];
  if (process.platform === 'linux') {
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
      try {
        const env = fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0');
        if (env.some((e) => e.startsWith(want))) pids.push(Number(pid));
      } catch { /* not ours, or gone */ }
    }
  } else {
    try {
      for (const line of execFileSync('ps', ['eww', '-A', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64e6 }).split('\n')) {
        const m = line.match(/^\s*(\d+)\s/);
        if (m && Number(m[1]) !== process.pid && line.includes(want)) pids.push(Number(m[1]));
      }
    } catch { /* ps unavailable: the process-group kill still ran */ }
  }
  return pids;
}
// Kill everything this run started and wait until it is gone. Synchronous so signal handlers can use it.
function reap({ stale = false } = {}) {
  for (const pid of live) killGroup(pid, 'SIGKILL');
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let left = [];
  for (let i = 0; i < 40; i++) {
    left = marked(stale ? MARK_HOME : MARK);
    if (!left.length) return [];
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    Atomics.wait(nap, 0, 0, 50);
  }
  return left;
}

// PR and ticket text ends up in comments: no pings, no raw HTML, one line.
const mdSafe = (s, max = 300) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max)
  .replace(/</g, '&lt;').replace(/@/g, '@\u200b').replace(/([\\`*_[\]|])/g, '\\$1');

module.exports = { P, ensureDirs, validId, readJson, writeJson, rm, sleep, errText, GiveUp, addSecret, redact, log,
  MARK, MARK_KEY, cleanEnv, start, run, killGroup, reap, marked, mdSafe };
