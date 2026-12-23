// GitHub through the gh CLI (same login as the other agents). Tests put a fake `gh` first on PATH.
const fs = require('fs');
const { run, sleep, mdSafe } = require('./util');

const MEDIA_BRANCH = 'sentinel-media';

async function api(path, { method, body, jq, pages } = {}) {
  const args = ['api', path];
  if (method) args.push('-X', method);
  if (pages) args.push('--paginate', '--slurp');
  if (jq) args.push('--jq', jq);
  if (body) args.push('--input', '-');
  const r = await run('gh', args, { input: body ? JSON.stringify(body) : '', timeout: 120000 });
  if (r.code !== 0) { const e = new Error(`gh api ${path.split('?')[0]}: ${r.stderr.trim().split('\n').pop().slice(0, 200)}`); e.missing = /HTTP 404/.test(r.stderr); throw e; }
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const list = async (path) => (await api(path, { pages: true })).flat();

const openPulls = (repo) => list(`repos/${repo}/pulls?state=open&per_page=100`);
const comments = (repo, n) => list(`repos/${repo}/issues/${n}/comments?per_page=100`);
const files = (repo, n) => list(`repos/${repo}/pulls/${n}/files?per_page=100`);
async function checks(repo, sha) {
  const runs = await api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`, { pages: true });
  const status = await api(`repos/${repo}/commits/${sha}/status?per_page=100`);
  return { runs: runs.flatMap((p) => p.check_runs), statuses: status.statuses };
}
const isPublic = async (repo) => (await api(`repos/${repo}`)).private !== true;

const mediaUrl = (repo, file, raw) => `https://github.com/${repo}/${raw ? 'raw' : 'blob'}/${MEDIA_BRANCH}/${file}`;

// Commit files to the orphan media branch through the git data API: no clone, no working tree, and the
// branch shares no history with the code.
async function pushMedia(repo, dir, sources) {
  const g = `repos/${repo}/git`;
  const tree = [];
  for (const [name, file] of Object.entries(sources)) {
    const blob = await api(`${g}/blobs`, { method: 'POST', body: { encoding: 'base64', content: fs.readFileSync(file).toString('base64') } });
    tree.push({ path: `${dir}/${name}`, mode: '100644', type: 'blob', sha: blob.sha });
  }
  // Tell preview hosts to leave this branch alone; a deploy of it would put the videos on a public URL.
  const quiet = { 'vercel.json': '{"git":{"deploymentEnabled":false}}\n', 'netlify.toml': '[build]\n  ignore = "exit 0"\n', 'README.md': 'Demo videos recorded by Sentinel. No code lives here.\n' };
  for (let attempt = 1; ; attempt++) {
    let parent = null;
    try { parent = (await api(`${g}/ref/heads/${MEDIA_BRANCH}`)).object.sha; } catch (e) { if (!e.missing) throw e; }
    const entries = parent ? tree : [...tree, ...Object.entries(quiet).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }))];
    const base = parent ? (await api(`${g}/commits/${parent}`)).tree.sha : undefined;
    const t = await api(`${g}/trees`, { method: 'POST', body: { ...(base ? { base_tree: base } : {}), tree: entries } });
    const c = await api(`${g}/commits`, { method: 'POST', body: { message: `demo: ${dir} [skip ci]`, tree: t.sha, parents: parent ? [parent] : [] } });
    try {
      if (parent) await api(`${g}/refs/heads/${MEDIA_BRANCH}`, { method: 'PATCH', body: { sha: c.sha, force: false } });
      else await api(`${g}/refs`, { method: 'POST', body: { ref: `refs/heads/${MEDIA_BRANCH}`, sha: c.sha } });
      break;
    } catch (e) { if (attempt >= 3) throw e; await sleep(1500 * attempt); }     // someone else pushed first
  }
  return Object.fromEntries(Object.keys(sources).map((n) => [n, { page: mediaUrl(repo, `${dir}/${n}`), raw: mediaUrl(repo, `${dir}/${n}`, true) }]));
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

module.exports = { openPulls, comments, files, checks, isPublic, pushMedia, postDemo, MEDIA_BRANCH };
