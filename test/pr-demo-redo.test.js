// Redo keeps the id and passes the note on; stale and unsigned decisions do nothing; skip is recorded.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/world');

test('redo, stale decisions and skip', { timeout: 300000 }, async (t) => {
  const w = await world(); t.after(w.close);
  w.setGh((d) => { d.public = true; d.pulls = d.pulls.filter((p) => p.number === 1); });
  await w.sentinel(['run', 'lunch', 'pr-demo']);
  assert.equal(w.pending().length, 1, w.logs());
  const first = w.pending()[0];

  await t.test('a public repo gets no push before approval', () => assert.equal(w.gh().writes.length, 0));
  await t.test('redo re-explores with the note and replaces the video', async () => {
    const r = await w.sentinel(['demo', 'redo', first.id, 'show the filter last', '--by', 'Robin', '--now']); assert.equal(r.code, 0, r.out);
    const [card] = w.pending(); assert.equal(card.id, first.id); assert.ok(card.created_at > first.created_at, w.logs());
    const explores = w.calls('explore'); assert.equal(explores.length, 2);
    assert.ok(!explores[0].prompt.includes('show the filter last')); assert.ok(explores[1].prompt.includes('show the filter last'));
    assert.equal(w.record(first.id).take, 2); assert.equal(w.decisions().length, 0); assert.equal(w.leftovers(), '');
  });
  await t.test('an approval of the old video, or one without a name, is refused', async () => {
    w.decide(first.id, { action: 'approve', at: first.created_at }); await w.sentinel(['tick']);
    assert.match(w.report(), /made before the current video existed/);
    w.decide(first.id, { action: 'approve', by: '' }); await w.sentinel(['tick']);
    assert.match(w.report(), /no name in "by"/);
    assert.deepEqual(w.gh().comments, {}); assert.equal(w.gh().writes.length, 0); assert.equal(w.pending().length, 1);
  });
  await t.test('skip removes the card and records who and why', async () => {
    await w.sentinel(['demo', 'skip', first.id, 'not needed', '--by', 'Robin', '--now']);
    assert.equal(w.pending().length, 0); assert.deepEqual(w.gh().comments, {});
    const rec = w.record(first.id); assert.equal(rec.status, 'skipped'); assert.equal(rec.skipped.by, 'Robin'); assert.equal(rec.skipped.note, 'not needed');
    await w.sentinel(['run', 'lunch', 'pr-demo']); assert.equal(w.pending().length, 0, 'a skipped commit stays skipped');
  });
});
