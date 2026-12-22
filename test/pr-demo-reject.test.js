// A video the reviewer rejects twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/world');
const only1 = (w) => w.setGh((d) => { d.pulls = d.pulls.filter((p) => p.number === 1); });

test('a video rejected twice is dropped, and the notes reach the second render', { timeout: 240000 }, async (t) => {
  const w = await world({ models: { reviews: [{ pass: false, notes: 'The caption hides the total' }, { pass: false, notes: 'Still hidden' }] } }); t.after(w.close); only1(w);
  await w.sentinel(['run', 'lunch', 'pr-demo']);
  assert.match(w.report(), /video review failed twice: Still hidden/);
  assert.equal(w.pending().length, 0); assert.equal(w.gh().writes.length, 0);
  const tunes = w.calls('tune'); assert.equal(tunes.length, 2); assert.ok(tunes[1].prompt.includes('The caption hides the total'));
});
