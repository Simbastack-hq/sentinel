// Two lab settings: videos go to a separate private repo with their own token, and a previews-only
// target never boots PR code: it waits for the preview instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./helpers/world');

test('videos go to the private media repo with its own token; the source token only comments', { timeout: 300000 }, async (t) => {
  const w = await world({ agent: { media_repo: 'acme/demo-media' }, env: { GH_TOKEN: 'source-token', PR_DEMO_MEDIA_TOKEN: 'media-token' } }); t.after(w.close);
  w.setGh((d) => { d.repos = { 'acme/demo-media': { private: true } }; d.refs = { 'acme/demo-media:main': 'm0' }; d.commits.m0 = { tree: 't0' }; });
  const run = await w.sentinel(['tick']);
  assert.equal(run.code, 0, run.out);
  const [card] = w.pending(); assert.ok(card, w.logs());

  const writes = w.gh().writes;
  const media = writes.filter((x) => x.url.startsWith('repos/acme/demo-media/'));
  assert.ok(media.length >= 4, 'blobs, tree, commit and ref in the media repo');
  assert.ok(media.every((x) => x.token === 'media-token'), 'the media repo is written with its own token');
  assert.ok(!writes.some((x) => /^repos\/acme\/lunch-board\/git\//.test(x.url)), 'nothing is pushed to the source repo');
  const tree = media.find((x) => x.url.endsWith('/git/trees'));
  assert.ok(tree.body.tree.every((e) => e.path.startsWith('acme/lunch-board/pr-1/')), JSON.stringify(tree.body.tree.map((e) => e.path)));
  assert.equal(tree.body.base_tree, 't0', 'added on top of the media repo, not replacing it');
  assert.equal(w.gh().refs['acme/demo-media:main'] !== 'm0', true, 'main moved forward');

  await w.sentinel(['demo', 'approve', card.id, '--by', 'Robin', '--now']);
  const comment = w.gh().writes.find((x) => x.url === 'repos/acme/lunch-board/issues/1/comments');
  assert.ok(comment, 'one PR comment');
  assert.equal(comment.token, 'source-token');
  assert.match(comment.body.body, /github\.com\/acme\/demo-media\/raw\/main\/acme\/lunch-board\/pr-1\/.*\/demo\.gif/);
});

test('a public media repo is refused, and the video waits instead of leaking', { timeout: 300000 }, async (t) => {
  const w = await world({ agent: { media_repo: 'acme/demo-media' } }); t.after(w.close);
  w.setGh((d) => { d.repos = { 'acme/demo-media': { private: false } }; });
  await w.sentinel(['tick']);
  const [card] = w.pending(); assert.ok(card, w.logs());
  assert.match(w.report(), /media repo acme\/demo-media is public/);
  assert.ok(!w.gh().writes.some((x) => x.url.includes('/git/')), 'nothing pushed anywhere');
  await w.sentinel(['demo', 'approve', card.id, '--by', 'Robin', '--now']);
  assert.ok(!w.gh().writes.some((x) => x.url.endsWith('/comments')), 'not posted while the media repo is public');
  assert.equal(w.pending().length, 1, 'the card stays until it can be posted');
});

test('previews only: no PR code is booted, and a missing preview waits without using an attempt', { timeout: 120000 }, async (t) => {
  const w = await world({ agent: { app: null, preview: { url_template: 'https://deploy-preview-{pr}--lunch.invalid.example', allow: ['.invalid.example'], allow_live_data: true } } }); t.after(w.close);
  for (let i = 0; i < 3; i++) await w.sentinel(['tick']);
  assert.equal(w.pending().length, 0);
  assert.match(w.report(), /#1 waits for the next tick: its preview is not up yet/);
  assert.ok(!/booting/.test(w.logs()), 'never boots the app');
  const state = require('fs').readFileSync(`${w.home}/var/state/pr-demo/targets/lunch.json`, 'utf8');
  const claim = Object.values(JSON.parse(state)['1'].shas)[0];
  assert.equal(claim.attempts, 0, 'waiting costs no attempt');
  assert.equal(claim.outcome, 'waiting for the preview');
  assert.equal(w.calls('gate').length, 2, 'each PR judged once (the feature and the refactor), then it only waits');
});
