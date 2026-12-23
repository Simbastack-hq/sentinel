#!/usr/bin/env node
// pr-demo.js — entry point used by agents/pr-demo.sh and `sentinel demo`.
//   tick <target>                       one pass (needs RUN_DIR; writes report.md + result.json)
//   decide <action> <id> [note] --by N  write a decision file, exactly like the dashboard does
//   list                                videos waiting for approval
//   waiting <target>                    exit 0 when a decision is waiting for this target
//   target <id>                         which target a video belongs to
//   reap                                kill leftovers of a crashed run (caller holds the lock)
const fs = require('fs');
const path = require('path');
const U = require('../lib/pr-demo/util');
const { tick, files, idsIn, loadRecord } = require('../lib/pr-demo/pipeline');

const [cmd, ...rest] = process.argv.slice(2);
const fail = (m) => { console.error(`pr-demo: ${m}`); process.exit(1); };
U.ensureDirs();

async function runTick(target) {
  const rd = process.env.RUN_DIR || fail('RUN_DIR is not set');
  for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.on(sig, () => { U.reap(); process.exit(code); });
  let r; let crash = null;
  try { r = await tick(target, rd, { onlyDecisions: process.env.PR_DEMO_ONLY_DECISIONS === '1' }); } catch (e) { crash = U.errText(e); r = { videos: 0, done: 0, failed: 1, lines: [`stopped: ${crash}`] }; }
  const left = U.reap();
  if (left.length) { r.failed++; r.lines.push(`could not kill: ${left.join(', ')}`); }
  fs.writeFileSync(path.join(rd, 'report.md'), U.redact(`# pr-demo: ${target}\n\n${r.lines.length ? r.lines.map((l) => `- ${l}`).join('\n') : '_nothing new_'}\n`));
  const verdict = crash ? 'error' : r.failed ? 'warn' : r.videos + r.done ? 'pass' : 'skipped';
  const summary = r.lines.filter((l) => !/ (skipped|waiting|waits)/.test(l)).slice(-3).join(' • ') || r.lines[r.lines.length - 1] || 'nothing new';
  fs.writeFileSync(path.join(rd, 'result.json'), JSON.stringify({ verdict, summary: U.redact(summary).slice(0, 400), findings: 0, cost: '', skipped: verdict === 'skipped', sha: '' }));
}

const need = (id) => { if (!U.validId(id)) fail('that is not a video id (try: sentinel demo list)'); const r = loadRecord(id); if (!r) fail(`no video with id ${id}`); return r; };
const commands = {
  tick: () => runTick(rest[0]),
  decide: () => {
    const i = rest.indexOf('--by'); const by = i >= 0 ? rest.splice(i, 2)[1] : '';
    const [action, id, ...note] = rest;
    if (!['approve', 'redo', 'skip'].includes(action)) fail('action must be approve, redo or skip');
    if (!by) fail('no name to sign the decision with (use --by)');
    need(id);
    if (!fs.existsSync(files.pending(id))) fail(`${id} is not waiting for approval`);
    U.writeJson(files.decision(id), { action, note: note.join(' '), by, at: new Date().toISOString() });
    console.log(`${action} recorded for ${id}`);
  },
  list: () => {
    const ids = idsIn(U.P.pending);
    if (!ids.length) console.log('nothing is waiting for approval');
    for (const id of ids) { const p = U.readJson(files.pending(id)); if (p) console.log(`${p.id}\n  ${p.title}\n  ${p.pr_url}\n  ${p.mp4_path}`); }
  },
  waiting: () => process.exit(idsIn(U.P.decisions).some((id) => { const r = loadRecord(id); return r && r.target === rest[0]; }) ? 0 : 1),
  target: () => console.log(need(rest[0]).target),
  reap: () => { const left = U.reap({ stale: true }); if (left.length) fail(`still running: ${left.join(', ')}`); },
};
if (!commands[cmd]) fail('usage: pr-demo.js tick|decide|list|waiting|target|reap');
Promise.resolve(commands[cmd]()).catch((e) => fail(U.redact(U.errText(e))));
