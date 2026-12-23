// A run cut off by the wall clock leaves nothing behind and does not wedge the next one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/world');

test('a run killed half way cleans up after itself', { timeout: 90000 }, async (t) => {
  const w = await world({ env: { PR_DEMO_WALL_TIMEOUT: '9' } }); t.after(w.close);
  w.setGh((d) => { d.pulls = d.pulls.filter((p) => p.number === 1); });
  const r = await w.sentinel(['run', 'lunch', 'pr-demo']);
  assert.match(r.out, /timeout/); assert.equal(w.calls('explore').length, 1, 'it was cut off while exploring');
  assert.ok(!/\/proc\//.test(w.leftovers()), w.leftovers());
  assert.equal(w.pending().length, 0);
  const dry = await w.sentinel(['run', 'lunch', 'pr-demo'], { DRY_RUN: '1' });
  assert.equal(dry.code, 0); assert.match(w.report(), /PR #1 is a candidate \[dry run\]/, 'the lock was released');
});
