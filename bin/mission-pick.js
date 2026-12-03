#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
function stateAt(p) { try { return read(p); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } }
function pick(plan, state, n) {
  return (plan.critical_flows || []).map((f, i) => ({ f, i }))
    .sort((a, b) => (Date.parse(state[a.f.name]?.last_run) || 0) - (Date.parse(state[b.f.name]?.last_run) || 0) || a.i - b.i)
    .slice(0, Math.max(0, n)).sort((a, b) => Number(a.f.last === true) - Number(b.f.last === true)).map(x => x.i);
}
function record(state, flows, now = new Date().toISOString()) {
  for (const f of flows) state[f.name] = { last_run: now, runs: (state[f.name]?.runs || 0) + 1, last_verdict: f.verdict };
  return state;
}
if (require.main === module) {
  const [cmd, a, b, n] = process.argv.slice(2);
  if (cmd === 'pick' && /^\d+$/.test(n || '')) console.log(JSON.stringify(pick(read(a), stateAt(b), Number(n))));
  else if (cmd === 'record') {
    const state = record(stateAt(a), read(b).flows || []);
    fs.mkdirSync(path.dirname(a), { recursive: true });
    fs.writeFileSync(a + '.tmp', JSON.stringify(state, null, 2)); fs.renameSync(a + '.tmp', a);
  } else { console.error('usage: mission-pick.js pick <plan> <state> <n> | record <state> <flows.json>'); process.exit(2); }
}
module.exports = { pick, record };
