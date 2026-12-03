// Shared stable identity for suggestions and local ticket drafts.
const stop = new Set('a an the to of in on for and or is it this that with'.split(' '));
function screenPath(screen = '') {
  let p = String(screen);
  try { p = new URL(p).pathname; } catch { p = p.split(/[?#]/)[0]; }
  return p.toLowerCase().replace(/\/(?:\d+|[a-f0-9]{8}-[a-f0-9-]{27,}|[a-f0-9]{24})(?=\/|$)/g, '/:id').replace(/\/$/, '') || '/';
}
function words(s) { return (String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => !stop.has(w)).slice(0, 8).join(' '); }
function suggestionKey(s) { return `${screenPath(s.screen || s.url)}|${s.kind}|${words(s.change)}`; }
module.exports = { screenPath, words, suggestionKey };
