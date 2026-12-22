#!/usr/bin/env node
// The whole flow on the Lunch Board with the REAL Claude Code and Codex. GitHub and Linear stay fake,
// so nothing leaves this machine except the model calls. Usage: npm run demo:synthetic
// Prints where the pending video is; the temp folder is kept for you to look at and delete.
process.env.KEEP_WORLD = '1';
const fs = require('fs');
const path = require('path');
const { world } = require('./helpers/world');

(async () => {
  const w = await world({ live: true });
  const t = Date.now();
  await w.sentinel(['run', 'lunch', 'pr-demo']);
  console.log(w.logs()); console.log(w.report());
  const [card] = w.pending();
  console.log(card ? JSON.stringify(card, null, 2) : 'NO VIDEO');
  console.log(`folder: ${w.dir}  (${Math.round((Date.now() - t) / 1000)}s)  left running: ${w.leftovers() || 'nothing'}`);
  if (card) {
    await w.sentinel(['demo', 'approve', card.id, '--by', 'Test Person', '--now']);
    fs.writeFileSync(path.join(w.dir, 'pr-comment.md'), w.gh().comments[1][0].body);
    console.log(`stubbed PR comment:\n${w.gh().comments[1][0].body}`);
  }
  w.close(); process.exit(card ? 0 : 1);
})();
