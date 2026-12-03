#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
function sections(rep, tickets) {
  const lines = ['', '## UX suggestions', ''];
  for (const s of rep.suggestions || []) lines.push(`- **${s.persona || 'QA'} · ${s.screen}** — ${s.friction} → ${s.change} (seen ${s.seen || 1})`);
  lines.push('', '## Would file', '');
  for (const type of ['Bug', 'UX suggestion']) {
    lines.push(`${type}:`);
    for (const t of tickets.tickets || []) if (t.type === type) lines.push(`- ${t.title}`);
    lines.push('');
  }
  lines.push(`Digest: ${(tickets.digest || []).length}`);
  if (rep.missionCoverage) {
    lines.push('', '## Mission coverage', '');
    for (const f of rep.missionCoverage) lines.push(`- ${f.name}: ${f.last_run || 'never'} · ${f.runs || 0} runs · ${f.last_verdict || 'not run'}`);
  }
  return lines.join('\n');
}
if (require.main === module) {
  const dir = process.argv[2];
  const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  let tickets = {}; try { tickets = JSON.parse(fs.readFileSync(path.join(dir, 'tickets.json'), 'utf8')); } catch {}
  console.log(sections(rep, tickets));
}
module.exports = { sections };
