// A step that fails on camera.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, ROOT } = require('./helpers/world');
const script = require(`${ROOT}/test/fixtures/lunch-script.json`);
const only1 = (w) => w.setGh((d) => { d.pulls = d.pulls.filter((p) => p.number === 1); });

test('a step that fails twice is given up and never reviewed', { timeout: 120000 }, async (t) => {
  const bad = structuredClone(script); bad.steps[3].expect = { type: 'text', value: 'This never appears' };
  const w = await world({ models: { script: bad, blind: true } }); t.after(w.close); only1(w);
  await w.sentinel(['run', 'lunch', 'pr-demo']);
  assert.match(w.report(), /couldn't record: step 4 .* the expected result did not appear/);
  assert.equal(w.calls('explore').length, 2); assert.ok(w.calls('explore')[1].prompt.includes('failed on camera'));
  assert.equal(w.calls('review').length, 0); assert.equal(w.pending().length, 0); assert.equal(w.leftovers(), '');
  await w.sentinel(['run', 'lunch', 'pr-demo']); assert.equal(w.calls('explore').length, 2, 'final for this commit');
});
