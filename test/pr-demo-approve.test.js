// End to end on the Lunch Board: one video waits, one refactor is skipped, approval posts it once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { world } = require('./helpers/world');

test('films the feature, skips the refactor, posts only after approval', { timeout: 240000 }, async (t) => {
  const w = await world(); t.after(w.close);
  const run = await w.sentinel(['tick']);
  assert.equal(run.code, 0, run.out);
  const cards = w.pending(); assert.equal(cards.length, 1, w.logs());
  const card = cards[0];

  await t.test('the pending file matches the dashboard contract', () => {
    assert.deepEqual(Object.keys(card), ['id', 'repo', 'pr', 'pr_url', 'sha', 'ticket', 'title', 'reason', 'steps', 'mp4_path', 'gif_path', 'poster_path', 'created_at']);
    assert.equal(card.pr, 1); assert.equal(card.ticket, 'DEMO-7'); assert.equal(card.steps.length, 5);
    for (const f of [card.mp4_path, card.gif_path, card.poster_path]) assert.ok(fs.statSync(f).size > 5000, f);
    assert.ok(fs.statSync(card.gif_path).size < 8 * 1024 * 1024);
    assert.equal(fs.readFileSync(card.gif_path).subarray(0, 6).toString(), 'GIF89a');
  });
  await t.test('the video has a zoom, cursor, click ripple and caption for every step', () => {
    const find = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(`${d}/${e.name}`) : e.name === 'props.json' ? [`${d}/${e.name}`] : []));
    const p = JSON.parse(fs.readFileSync(find(`${w.home}/var/runs`)[0]));
    assert.equal(p.captions.length, 5); assert.equal(p.clicks.length, 5);
    for (const c of p.captions) assert.ok(p.camera.some((k) => k.s > 1.1 && k.f >= c.from && k.f <= c.to), `step ${c.n} never zooms`);
    assert.ok(p.cursor.length > 50);
    assert.ok(p.durationInFrames / p.fps >= 30 && p.durationInFrames / p.fps <= 75);
    assert.equal(p.clips.length, 6, 'the slow save should be cut out of step 4');
  });
  await t.test('the refactor is skipped with a logged reason', () => {
    assert.match(w.report(), /PR #2 skipped by the gate: Refactor of the order helpers/);
  });
  await t.test('nothing is on any PR before approval', () => {
    assert.deepEqual(w.gh().comments, {}); assert.equal(w.gh().writes.some((x) => /issues|pulls/.test(x.url)), false);
  });
  await t.test('the media branch is an orphan and is told not to deploy', () => {
    const { commits, writes } = w.gh(); const [c] = Object.values(commits);
    assert.deepEqual(c.parents, []); assert.match(c.message, /\[skip ci\]/);
    const tree = writes.find((x) => x.url.endsWith('/trees')).body.tree.map((e) => e.path);
    assert.ok(tree.includes('vercel.json') && tree.some((p) => p.endsWith('/demo.mp4')) && tree.some((p) => p.endsWith('/demo.gif')));
  });
  await t.test('Linear hears about it, with the GIF uploaded there', () => {
    const c = w.linearCalls.find((x) => x.query && x.query.includes('commentCreate')).variables.i;
    assert.equal(c.issueId, 'uuid-DEMO-7');
    assert.match(c.body, /Demo video ready, waiting for approval/); assert.match(c.body, /uploads\.linear\.app/); assert.match(c.body, /Why this got a video: New order form/);
    assert.ok(w.linearCalls.some((x) => x.upload > 5000));
  });
  await t.test('models get no API keys or login, and no secret is written down', () => {
    for (const c of w.calls()) assert.ok(!c.env.some((k) => /API_KEY|LUNCH_DEMO|DEMO_LOGIN|LINEAR/.test(k)), `${c.kind}: ${c.env}`);
    for (const c of w.calls()) assert.ok(!c.prompt.includes('lunch-demo-pass'));
    assert.deepEqual(w.grepAll('lunch-demo-pass'), []); assert.deepEqual(w.grepAll('lin-test-key'), []);
  });
  await t.test('the app, browsers and checkout are gone', () => assert.equal(w.leftovers(), ''));
  await t.test('a second tick makes nothing new', async () => {
    const before = w.calls().length; await w.sentinel(['run', 'lunch', 'pr-demo']);
    assert.equal(w.calls().length, before); assert.equal(w.pending().length, 1);
  });
  await t.test('approve: a failed post is retried, then posted exactly once', async () => {
    const said = await w.sentinel(['demo', 'approve', card.id, '--by', 'Robin']); assert.equal(said.code, 0, said.out);
    assert.deepEqual(w.gh().comments, {}, 'recording a decision must not post by itself');
    w.setGh((d) => { d.fail = '/issues/1/comments'; });
    await w.sentinel(['tick']);                                       // cadence is not due: the decision alone triggers it
    assert.equal(w.pending().length, 1); assert.equal(w.decisions().length, 1); assert.match(w.report(), /Will retry/);
    w.setGh((d) => { d.fail = null; });
    await w.sentinel(['tick']);
    const posted = w.gh().comments[1]; assert.equal(posted.length, 1);
    assert.match(posted[0].body, /!\[Demo of this PR\]\(https:\/\/github\.com\/acme\/lunch-board\/raw\/sentinel-media\/pr-1\//);
    assert.match(posted[0].body, /approved by Robin/); assert.match(posted[0].body, /1\. Start a new lunch order/);
    assert.equal(w.pending().length, 0); assert.equal(w.decisions().length, 0);
    assert.ok(w.linearCalls.some((x) => x.query && x.query.includes('attachmentCreate') && x.variables.i.url.endsWith('demo.mp4')));
    await w.sentinel(['run', 'lunch', 'pr-demo']); assert.equal(w.gh().comments[1].length, 1);
  });
});
