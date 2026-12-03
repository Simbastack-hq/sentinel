const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pick, record } = require('../bin/mission-pick');
const { draft, judgeSuggestions } = require('../bin/ticket-drafts');
const { sections } = require('../bin/qa-report-sections');
const root = path.resolve(__dirname, '..');
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
function temp(t) { const dir = fs.mkdtempSync(path.join(__dirname, '.fixture-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
function write(p, v) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v)); }
function run(script, args, env = {}) { return execFileSync(process.execPath, [path.join(root, 'bin', script), ...args], { encoding: 'utf8', env: { ...process.env, SUGGEST_JUDGE: '0', ...env } }); }
test('merge unions suggestions across attempts/flows, counts each attempt once, preserves first evidence and persona', t => {
  const dir = temp(t), plan = path.join(dir, 'plan.json'); write(plan, fixture('persona-plan.json'));
  const a = fixture('attempt.json'); a.suggestions.push({ ...a.suggestions[0] });
  a.bugs = [{ desc: 'Save failed', severity: 'high', confidence: 'confirmed', step: 1 }];
  write(path.join(dir, 'flow-0-a1/report.json'), a);
  const b = fixture('attempt.json'); b.suggestions[0].screen = 'https://app.test/items/456?x=1';
  write(path.join(dir, 'flow-0-a2/report.json'), b); write(path.join(dir, 'flow-2-a1/report.json'), b);
  run('merge-flows.js', [dir, plan], { QA_MODEL: 'fixture-model' });
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'report.json')));
  assert.equal(r.suggestions.length, 1); assert.equal(r.suggestions[0].seen, 3);
  assert.equal(r.suggestions[0].persona, 'Member'); assert.equal(r.suggestions[0].screenshot, 'flow-0-a1/ux-1.png');
  assert.equal(r.bugs[0].screenshot, 'flow-0-a1/step-1.png'); assert.equal(r.bugs[0].persona, 'Member');
  assert.equal(r.steps[0].attempt, 'flow-0-a1'); assert.equal(r.flows[1].name, 'Search');
  assert.equal(r.flows[0].persona, 'Member'); assert.equal(r.model, 'fixture-model'); assert.equal(r.verdict, 'pass');
  run('render-report.js', [dir]); assert.match(fs.readFileSync(path.join(dir, 'report.html'), 'utf8'), /UX suggestions: 1/);
});
test('rotation chooses never-run then oldest, plan-order ties; last only reorders chosen missions', t => {
  const plan = fixture('persona-plan.json');
  const state = { Browse: { last_run: '2026-01-02' }, Export: { last_run: '2026-01-01' } };
  assert.deepEqual(pick(plan, state, 3), [2, 3, 1]); assert.deepEqual(pick(plan, {}, 2), [0, 1]);
  assert.deepEqual(pick(plan, {}, 0), []);
  assert.deepEqual(pick(plan, { Browse: { last_run: '2026-01-01' }, Settings: { last_run: '2026-01-01' }, Search: { last_run: '2026-01-01' }, Export: { last_run: '2026-01-01' } }, 3), [0, 2, 1]);
  const dir = temp(t), p = path.join(dir, 'plan.json'), st = path.join(dir, 'state/missions.json'), fl = path.join(dir, 'flows.json');
  write(p, plan); assert.deepEqual(JSON.parse(run('mission-pick.js', ['pick', p, st, '3'])), [0, 2, 1]);
  write(fl, { flows: [{ name: 'Browse', verdict: 'issues' }] }); run('mission-pick.js', ['record', st, fl]); run('mission-pick.js', ['record', st, fl]);
  const result = JSON.parse(fs.readFileSync(st)); assert.equal(result.Browse.runs, 2); assert.equal(result.Browse.last_verdict, 'issues'); assert.ok(Date.parse(result.Browse.last_run));
  assert.equal(record({}, [{ name: 'X', verdict: 'pass' }], 'now').X.last_run, 'now');
});
test('ticket gates require confirmed bugs and grounded specific suggestions; caps rank impact then seen', () => {
  const s = fixture('attempt.json').suggestions[0];
  const report = { bugs: [{ desc: 'Confirmed', confidence: 'confirmed', severity: 'low' }, { desc: 'Suspected', confidence: 'suspected' }, { desc: 'Missing confidence' }, { desc: 'Refuted', confidence: 'confirmed', real: false }], suggestions: [s, { ...s, change: 'Rename Submit to Save', kind: 'rename', impact: 'high' }, { ...s, change: 'Remove duplicate button', impact: 'high', seen: 3 }, { ...s, evidence: ' ' }, { ...s, change: '' }, { ...s, kind: 'other' }, { ...s, change: 'Move rejected', judge: 'reject' }] };
  const result = draft(report, {}, { TICKET_BUG_CAP: '1', TICKET_UX_CAP: '1' });
  assert.equal(result.tickets.length, 2); assert.equal(result.digest.length, 2);
  assert.equal(result.tickets.find(t => t.type === 'UX suggestion').change, 'Remove duplicate button');
  assert.equal(result.tickets.find(t => t.type === 'Bug').desc, 'Confirmed');
  assert.equal(draft(report, {}, { TICKET_BUG_CAP: '0', TICKET_UX_CAP: '0' }).tickets.length, 0);
});
test('judge is one batch, validates complete output, rejection gates and failure falls back without model calls', () => {
  const suggestions = [fixture('attempt.json').suggestions[0]];
  let calls = 0;
  judgeSuggestions(suggestions, { SUGGEST_JUDGE: '1' }, () => { calls++; return '[{"i":0,"keep":false,"reason":"not common"}]'; });
  assert.equal(calls, 1); assert.equal(draft({ suggestions }, {}).tickets.length, 0);
  judgeSuggestions(suggestions, { SUGGEST_JUDGE: '1' }, () => { throw Error('offline'); });
  assert.equal(suggestions[0].judge, 'unavailable'); assert.equal(draft({ suggestions }, {}).tickets.length, 1);
  judgeSuggestions(suggestions, { SUGGEST_JUDGE: '1' }, () => '[]'); assert.equal(suggestions[0].judge, 'unavailable');
  judgeSuggestions(suggestions, {}, () => { throw Error('must not call'); });
});
test('draft CLI writes previews and persistent seen-again ledger; traces are attempt-scoped and capped at 15', t => {
  const dir = temp(t), report = fixture('attempt.json');
  report.suggestions[0] = { ...report.suggestions[0], flow: 'Browse', persona: 'Member', attempt: 'flow-0-a2', step: 20 };
  report.steps = Array.from({ length: 22 }, (_, i) => ({ n: i + 1, flow: 'Browse', attempt: 'flow-0-a2', action: { type: 'click' }, observation: `step-${i + 1}` }));
  report.steps.push({ n: 1, flow: 'Browse', attempt: 'flow-0-a1', observation: 'WRONG ATTEMPT' });
  write(path.join(dir, 'report.json'), report);
  const env = { VAR: dir, QA_HEAD: 'fixture-sha', TICKET_UX_CAP: '2' };
  run('ticket-drafts.js', [dir, 'fixture'], env);
  let tickets = JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json')));
  assert.equal(tickets.tickets.length, 1); assert.match(tickets.tickets[0].title, /^\[Sentinel\] Member/);
  assert.equal(tickets.tickets[0].body.match(/^\d+\./gm).length, 15); assert.doesNotMatch(tickets.tickets[0].body, /WRONG ATTEMPT|step-21/); assert.match(tickets.tickets[0].body, /fixture-sha/);
  run('ticket-drafts.js', [dir, 'fixture'], env);
  tickets = JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json')));
  assert.equal(tickets.tickets.length, 0); assert.equal(tickets.digest[0].status, 'seen again (2 runs)');
  const ledger = Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'state/fixture__qa_ledger.json'))))[0];
  assert.equal(ledger.status, 'seen-again'); assert.equal(ledger.runs_seen, 2);
  assert.match(fs.readFileSync(path.join(dir, 'tickets.md'), 'utf8'), /seen again \(2 runs\)/);
  const md = sections({ ...report, missionCoverage: [{ name: 'Browse', runs: 0 }] }, tickets);
  assert.match(md, /## UX suggestions/); assert.match(md, /## Would file/); assert.match(md, /## Mission coverage/); assert.match(md, /Digest: 1/);
});
test('suggest_ux screenshots persist on finish and shutdown paths, without hiding unfiled defects or changing verdict', async t => {
  const vm = require('node:vm');
  const { stripTypeScriptTypes } = require('node:module');
  let source = fs.readFileSync(path.join(root, 'pi-ext/qa-browser/index.ts'), 'utf8');
  source = stripTypeScriptTypes(source).replace(/^import .*;$/gm, '').replace('export default function', 'function register');
  for (const mode of ['finish', 'agent_end', 'session_shutdown', 'defect-guard']) {
    const dir = temp(t), tools = {}, events = {}, shots = [];
    const fakePage = { url: () => 'http://app.test/items/123', screenshot: async o => shots.push(o.path) };
    const context = vm.createContext({ fs, path, process: { env: { QA_OUT: dir } }, URL, console, Type: new Proxy({}, { get: () => (...args) => args }), fakePage, pi: { registerTool: x => { tools[x.name] = x; }, on: (name, fn) => { events[name] = fn; } } });
    vm.runInContext(source + '\npage = fakePage; calls = 4; register(pi);', context);
    await tools.suggest_ux.execute('1', fixture('attempt.json').suggestions[0]);
    assert.equal(shots.length, 1); assert.match(shots[0], /ux-1.png$/);
    if (mode === 'defect-guard') {
      const bounced = await tools.finish.execute('2', { verdict: 'issues', summary: 'BUGS FOUND: save fails to persist' });
      assert.match(JSON.stringify(bounced), /NOT FINISHED/); assert.equal(fs.existsSync(path.join(dir, 'report.json')), false);
      await tools.report_bug.execute('3', { severity: 'medium', description: 'Save fails', evidence: 'Saved value absent', confidence: 'confirmed' });
      await tools.finish.execute('4', { verdict: 'issues', summary: 'Filed defect' });
    } else if (mode === 'finish') await tools.finish.execute('2', { verdict: 'pass', summary: 'Task complete' });
    else await events[mode]();
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json')));
    assert.equal(report.suggestions.length, 1); assert.equal(report.suggestions[0].step, 4); assert.equal(report.suggestions[0].url, fakePage.url()); assert.equal(report.suggestions[0].screenshot, 'ux-1.png');
    assert.equal(report.bugs.length, mode === 'defect-guard' ? 1 : 0); assert.equal(report.verdict, mode === 'defect-guard' ? 'issues' : 'pass');
  }
});
test('legacy reports without persona or suggestions still merge and preserve verdicts and bugs', t => {
  const dir = temp(t), plan = path.join(dir, 'plan.json');
  write(plan, { critical_flows: [{ name: 'Legacy QA' }] });
  write(path.join(dir, 'flow-0/report.json'), { verdict: 'fail', bugs: [{ desc: 'Broken control', severity: 'high', confidence: 'confirmed' }], steps: [] });
  run('merge-flows.js', [dir, plan]);
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'report.json')));
  assert.equal(r.verdict, 'fail'); assert.equal(r.bugs.length, 1); assert.deepEqual(r.suggestions, []);
  assert.equal(r.flows[0].name, 'Legacy QA'); assert.equal(r.flows[0].attempts, 1);
});
test('suggestion fingerprints strip query/hash and common record IDs but retain distinct screens and kinds', () => {
  const { suggestionKey } = require('../bin/qa-findings');
  const s = fixture('attempt.json').suggestions[0];
  const key = suggestionKey(s);
  assert.equal(suggestionKey({ ...s, screen: '/items/550e8400-e29b-41d4-a716-446655440000#edit' }), key);
  assert.equal(suggestionKey({ ...s, screen: '/items/507f1f77bcf86cd799439011' }), key);
  assert.notEqual(suggestionKey({ ...s, screen: '/other/123' }), key);
  assert.notEqual(suggestionKey({ ...s, kind: 'rename' }), key);
});

test('ticket steps read like instructions and known findings are matched by meaning', () => {
  const { stepLines, matchLedger, draft } = require('../bin/ticket-drafts');
  const lines = stepLines([
    { n: 1, url: 'http://x/app?step=1', action: { type: 'snapshot' } },
    { n: 2, action: { type: 'click', index: 4, label: 'Continue' }, result: 'clicked #4' },
    { n: 3, action: { type: 'type', index: 7, label: 'First name' }, result: 'typed into #7' },
    { n: 4, action: { type: 'click', index: 9 }, result: 'click failed: Timeout' },
  ]);
  assert.deepEqual(lines.slice(0, 3), ['1. On /app', '2. Click "Continue"', '3. Type into "First name"']);
  assert.match(lines[3], /element #9 \(click failed/);
  const ledger = { 'bug|/|old words': { first_seen: 'a', last_seen: 'a', runs_seen: 1, status: 'new', title: 'Folio totals do not add up' } };
  const report = { bugs: [{ desc: 'The folio summary does not reconcile', confidence: 'confirmed', severity: 'medium' }] };
  const off = draft(JSON.parse(JSON.stringify(report)), { ...ledger }, {}, 'b', () => '[{"i":0,"k":0}]');
  assert.equal(off.tickets.length, 1);
  const on = draft(report, ledger, { TICKET_DEDUPE: '1' }, 'b', () => 'Here you go:\n```json\n[{"i":0,"k":0}]\n```');
  assert.equal(on.tickets.length, 0); assert.match(on.digest[0].reason, /seen again \(2 runs\)/);
  assert.equal(ledger['bug|/|old words'].runs_seen, 2);
  const bad = [{ type: 'Bug', desc: 'x', fingerprint: 'new' }];
  matchLedger(bad, ledger, { TICKET_DEDUPE: '1' }, () => 'not json'); assert.equal(bad[0].fingerprint, 'new');
});
