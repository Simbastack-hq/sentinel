// The trigger rules, as pure functions: which PRs are candidates and why the others are not.

const DEFAULT_ASSOC = ['OWNER', 'MEMBER', 'COLLABORATOR'];

const glob = (pattern) => new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
const matchesAny = (name, patterns = []) => patterns.some((p) => glob(p).test(name));

// checkRuns: GitHub check-runs; statuses: latest commit status per context.
// ignore: glob patterns for checks that never settle (e.g. a broken preview provider).
function checksVerdict(checkRuns, statuses, { ignore = [], requireChecks = true } = {}) {
  const all = [
    ...checkRuns.map((c) => ({ name: c.name, ok: ['success', 'neutral', 'skipped'].includes(c.conclusion), busy: c.status !== 'completed' })),
    ...statuses.map((s) => ({ name: s.context, ok: s.state === 'success', busy: s.state === 'pending' })),
  ].filter((c) => !matchesAny(c.name, ignore));
  if (!all.length) return requireChecks ? { green: false, why: 'no checks reported yet' } : { green: true, why: 'no checks configured' };
  const failed = all.filter((c) => !c.busy && !c.ok);
  if (failed.length) return { green: false, why: `check failed: ${failed[0].name}` };
  const busy = all.filter((c) => c.busy);
  if (busy.length) return { green: false, why: `check still running: ${busy[0].name}` };
  return { green: true, why: `${all.length} check(s) green` };
}

// Ticket keys in the order we trust them. "UTF-8" looks like a key too, so callers verify with Linear
// (and may narrow with ticket_prefixes).
function ticketKeys({ branch = '', title = '', body = '' }, prefixes = []) {
  const keys = [];
  for (const text of [branch, title, body || '']) {
    for (const m of text.matchAll(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,6})-(\d{1,6})(?![A-Za-z0-9])/g)) {
      const key = `${m[1].toUpperCase()}-${m[2]}`;
      if (prefixes.length && !prefixes.map((p) => p.toUpperCase()).includes(m[1].toUpperCase())) continue;
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys.slice(0, 5);
}

// The newest /demo or /no-demo from an allowed person. The rest of the first line is a hint.
function demoCommand(comments, allowed = DEFAULT_ASSOC) {
  const hits = comments
    .filter((c) => allowed.includes(c.author_association))
    .map((c) => ({ c, m: String(c.body || '').match(/^\/(demo|no-demo)(?:[ \t]+([^\r\n]*))?(?:\r?\n|$)/) }))
    .filter((h) => h.m)
    .sort((a, b) => a.c.id - b.c.id);
  const last = hits.pop();
  return last ? { id: last.c.id, force: last.m[1] === 'demo', by: (last.c.user && last.c.user.login) || 'a member', note: (last.m[2] || '').trim().slice(0, 500) } : null;
}

// Files that can never show up on screen. A PR made only of these is skipped without asking a model.
const NOT_VISIBLE = [
  /(^|\/)(__tests__|tests?|spec|e2e|cypress|\.github|\.circleci|\.husky|docs?)\//i,
  /\.(test|spec|stories)\.[cm]?[jt]sx?$/i, /\.(md|mdx|txt|snap)$/i,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Dockerfile|LICENSE|CODEOWNERS|\.[^/]*rc(\.[a-z]+)?|\.gitignore|\.editorconfig|renovate\.json)$/i,
];
const onlyInvisible = (files) => files.length > 0 && files.every((f) => NOT_VISIBLE.some((re) => re.test(f)));

// PR code runs on this machine, so the branch must live in the repo itself and come from someone we allow.
function bootAllowed(pr, repo, { allowed = DEFAULT_ASSOC, logins = [] } = {}) {
  if (!pr.head || !pr.head.repo || pr.head.repo.full_name.toLowerCase() !== repo.toLowerCase()) return { ok: false, why: 'branch is on a fork' };
  if (allowed.includes(pr.author_association) || logins.includes(pr.user.login)) return { ok: true };
  return { ok: false, why: `author ${pr.user.login} is not allowed` };
}

// Everything that needs no model and no extra API call. `seen` is this PR's saved state.
function triage(pr, { repo, command, seen = {}, today, maxPerDay = 2, allowed, logins }) {
  const labels = (pr.labels || []).map((l) => l.name.toLowerCase());
  if (labels.includes('no-demo')) return { go: false, why: 'no-demo label' };
  if (command && !command.force) return { go: false, why: `/no-demo from ${command.by}` };
  const forced = !!(command && command.force && command.id > (seen.last_command || 0));
  const sha = (seen.shas || {})[pr.head.sha];
  if (!forced && sha && sha.final) return { go: false, why: `already handled: ${sha.outcome}`, quiet: true };
  if (!forced && sha && (sha.attempts || 0) >= 2) return { go: false, why: `gave up after 2 attempts: ${sha.outcome}` };
  if (!forced && pr.draft) return { go: false, why: 'draft' };
  const boot = bootAllowed(pr, repo, { allowed, logins });
  if (!boot.ok) return { go: false, why: boot.why };
  if (((seen.videos || {})[today] || 0) >= maxPerDay) return { go: false, why: `daily cap (${maxPerDay}) reached` };
  return { go: true, forced };
}

// Staging mode: has the deploy that puts this merge commit on staging finished? `pattern` names the
// check run or status (glob). Pending waits; a failed deploy is final for this commit.
function stagingDeployed(checkRuns = [], statuses = [], pattern) {
  if (!pattern) return { state: 'missing', why: 'staging.deployed_check is not set' };
  const runs = checkRuns.filter((r) => glob(pattern).test(r.name));
  const stats = statuses.filter((s) => glob(pattern).test(s.context));
  if (!runs.length && !stats.length) return { state: 'pending', why: `no "${pattern}" check yet` };
  const ok = [...runs.filter((r) => r.status === 'completed' && r.conclusion === 'success').map((r) => r.completed_at),
    ...stats.filter((s) => s.state === 'success').map((s) => s.updated_at)];
  if (ok.length) return { state: 'deployed', at: Math.max(0, ...ok.map((t) => Date.parse(t) || 0)) };
  if (runs.some((r) => r.status !== 'completed') || stats.some((s) => s.state === 'pending')) return { state: 'pending', why: 'the staging deploy is still running' };
  return { state: 'failed', why: 'the staging deploy failed' };
}

module.exports = { stagingDeployed, DEFAULT_ASSOC, checksVerdict, ticketKeys, demoCommand, onlyInvisible, bootAllowed, triage, matchesAny };
