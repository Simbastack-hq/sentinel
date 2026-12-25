// GitHub through the gh CLI (same login as the other agents). Tests put a fake `gh` first on PATH.
const fs = require('fs');
const { run, sleep, mdSafe } = require('./util');

const MEDIA_BRANCH = 'sentinel-media';

async function api(path, { method, body, jq, pages, token } = {}) {
  const args = ['api', path];
  if (method) args.push('-X', method);
  if (pages) args.push('--paginate', '--slurp');
  if (jq) args.push('--jq', jq);
  if (body) args.push('--input', '-');
  // A media repo can have its own token, so the source repo's token never needs contents write.
  const env = token ? { ...process.env, GH_TOKEN: token } : undefined;
  const r = await run('gh', args, { input: body ? JSON.stringify(body) : '', timeout: 120000, env });
  if (r.code !== 0) { const e = new Error(`gh api ${path.split('?')[0]}: ${r.stderr.trim().split('\n').pop().slice(0, 200)}`); e.missing = /HTTP 404/.test(r.stderr); throw e; }
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const list = async (path) => (await api(path, { pages: true })).flat();

const openPulls = (repo) => list(`repos/${repo}/pulls?state=open&per_page=100`);
const pull = (repo, n) => api(`repos/${repo}/pulls/${n}`);
// PRs merged into `base` since `since` (ms). One page of the most recently updated closed PRs is plenty
// for a tick every few minutes.
async function mergedPulls(repo, base, since) {
  const page = await api(`repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=50`);
  return (page || []).filter((p) => p.merged_at && p.merge_commit_sha && Date.parse(p.merged_at) >= since);
}
const comments = (repo, n) => list(`repos/${repo}/issues/${n}/comments?per_page=100`);
const files = (repo, n) => list(`repos/${repo}/pulls/${n}/files?per_page=100`);
async function checks(repo, sha) {
  const runs = await api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`, { pages: true });
  const status = await api(`repos/${repo}/commits/${sha}/status?per_page=100`);
  return { runs: runs.flatMap((p) => p.check_runs), statuses: status.statuses };
}
const isPublic = async (repo, token) => (await api(`repos/${repo}`, { token })).private !== true;

const mediaUrl = (repo, branch, file, raw) => `https://github.com/${repo}/${raw ? 'raw' : 'blob'}/${branch}/${file}`;

// Commit files through the git data API: no clone, no working tree. Two places they can go:
// - target: { repo, branch: 'sentinel-media' } — an orphan branch of the source repo, sharing no history;
// - target: { repo: <media repo>, branch: its default branch, token } — a separate private repo, so
//   the source repo's token needs no contents write at all.
async function mediaTarget(cfg) {
  if (!cfg.mediaRepo) return { repo: cfg.repo, branch: MEDIA_BRANCH, orphan: true };
  const token = process.env.PR_DEMO_MEDIA_TOKEN || undefined;
  const info = await api(`repos/${cfg.mediaRepo}`, { token });
  if (info.private !== true) throw new Error(`the media repo ${cfg.mediaRepo} is public; it must be private`);
  return { repo: cfg.mediaRepo, branch: info.default_branch || 'main', token, orphan: false };
}

async function pushMedia(target, dir, sources) {
  const { repo, branch, token, orphan } = target;
  const api_ = (p, o = {}) => api(p, { ...o, token });
  const g = `repos/${repo}/git`;
  const tree = [];
  for (const [name, file] of Object.entries(sources)) {
    const blob = await api_(`${g}/blobs`, { method: 'POST', body: { encoding: 'base64', content: fs.readFileSync(file).toString('base64') } });
    tree.push({ path: `${dir}/${name}`, mode: '100644', type: 'blob', sha: blob.sha });
  }
  // Tell preview hosts to leave this branch alone; a deploy of it would put the videos on a public URL.
  const quiet = { 'vercel.json': '{"git":{"deploymentEnabled":false}}\n', 'netlify.toml': '[build]\n  ignore = "exit 0"\n', 'README.md': 'Demo videos recorded by Sentinel. No code lives here.\n' };
  for (let attempt = 1; ; attempt++) {
    let parent = null;
    try { parent = (await api_(`${g}/ref/heads/${branch}`)).object.sha; } catch (e) { if (!e.missing) throw e; }
    if (!parent && !orphan) throw new Error(`the media repo ${repo} has no ${branch} branch; give it a first commit (a README)`);
    const entries = parent ? tree : [...tree, ...Object.entries(quiet).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }))];
    const base = parent ? (await api_(`${g}/commits/${parent}`)).tree.sha : undefined;
    const t = await api_(`${g}/trees`, { method: 'POST', body: { ...(base ? { base_tree: base } : {}), tree: entries } });
    const c = await api_(`${g}/commits`, { method: 'POST', body: { message: `demo: ${dir} [skip ci]`, tree: t.sha, parents: parent ? [parent] : [] } });
    try {
      if (parent) await api_(`${g}/refs/heads/${branch}`, { method: 'PATCH', body: { sha: c.sha, force: false } });
      else await api_(`${g}/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: c.sha } });
      break;
    } catch (e) { if (attempt >= 3) throw e; await sleep(1500 * attempt); }     // someone else pushed first
  }
  return Object.fromEntries(Object.keys(sources).map((n) => [n, { page: mediaUrl(repo, branch, `${dir}/${n}`), raw: mediaUrl(repo, branch, `${dir}/${n}`, true) }]));
}

// The only thing this agent ever writes on a PR, and only after a person approved.
async function postDemo(repo, n, { id, title, steps, media, by, sha }) {
  const marker = `<!-- sentinel-demo:${id} -->`;
  const old = (await comments(repo, n)).find((c) => String(c.body).includes(marker));
  if (old) return old.html_url;                                       // a crash after posting must not post twice
  const body = [marker, `### Demo: ${mdSafe(title, 160)}`, '',
    `[![Demo of this PR](${media.gif.raw})](${media.mp4.page})`, '', `[Watch the full video (MP4)](${media.mp4.page})`, '',
    ...steps.map((s, i) => `${i + 1}. ${mdSafe(s)}`), '', `Recorded by Sentinel at \`${sha.slice(0, 7)}\`, approved by ${mdSafe(by, 60)}.`].join('\n');
  return (await api(`repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body } })).html_url;
}

module.exports = { openPulls, pull, mergedPulls, comments, files, checks, isPublic, mediaTarget, pushMedia, postDemo, MEDIA_BRANCH };
