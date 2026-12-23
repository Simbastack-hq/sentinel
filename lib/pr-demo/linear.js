// The four Linear calls this agent needs. Key: LINEAR_API_KEY, or a file named by LINEAR_API_KEY_FILE.
const fs = require('fs');
const { addSecret, mdSafe } = require('./util');

function key() {
  let k = process.env.LINEAR_API_KEY || '';
  if (!k && process.env.LINEAR_API_KEY_FILE) { try { k = fs.readFileSync(process.env.LINEAR_API_KEY_FILE, 'utf8').trim(); } catch { /* reported as not configured */ } }
  addSecret(k);
  return k;
}
const configured = () => !!key();

async function gql(query, variables) {
  const res = await fetch(process.env.LINEAR_API_URL || 'https://api.linear.app/graphql', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: key() }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.errors) { const e = new Error(`Linear: ${(j.errors && j.errors[0].message) || res.status}`); e.missing = /not found/i.test(e.message); throw e; }
  return j.data;
}

// The first key that is a real ticket. Null when none is.
async function findTicket(keys) {
  for (const id of keys) {
    try {
      const { issue } = await gql('query($id:String!){issue(id:$id){id identifier title description url labels{nodes{name}}}}', { id });
      if (issue) return { id: issue.id, key: issue.identifier, title: issue.title, description: issue.description || '', url: issue.url, labels: issue.labels.nodes.map((l) => l.name) };
    } catch (e) { if (!e.missing) throw e; }
  }
  return null;
}

// GitHub links to a private repo do not render inside Linear, so the GIF is uploaded to Linear itself.
async function upload(file, contentType, filename) {
  const size = fs.statSync(file).size;
  const { fileUpload } = await gql('mutation($c:String!,$f:String!,$s:Int!){fileUpload(contentType:$c,filename:$f,size:$s){success uploadFile{uploadUrl assetUrl headers{key value}}}}', { c: contentType, f: filename, s: size });
  const u = fileUpload.uploadFile;
  const headers = { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000' };
  for (const h of u.headers) headers[h.key] = h.value;
  const res = await fetch(u.uploadUrl, { method: 'PUT', headers, body: fs.readFileSync(file), signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`Linear upload: ${res.status}`);
  return u.assetUrl;
}

async function commentReady(ticket, { id, gif, mp4Url, steps, reason, prUrl, again }) {
  let gifLine;
  try { gifLine = `![Demo](${await upload(gif, 'image/gif', `${id}.gif`)})`; } catch (e) { gifLine = `(GIF upload failed: ${mdSafe(e.message)})`; }
  const body = [`**Demo video ready, waiting for approval**${again ? ' (redone)' : ''}`, '', gifLine, '',
    mp4Url ? `[MP4](${mp4Url})` : 'The MP4 link follows once it is approved (public repo).', '',
    ...steps.map((s, i) => `${i + 1}. ${mdSafe(s)}`), '', `Why this got a video: ${mdSafe(reason)}`, `PR: ${prUrl}`, `Id: \`${id}\``].join('\n');
  await gql('mutation($i:CommentCreateInput!){commentCreate(input:$i){success}}', { i: { issueId: ticket.id, body } });
}

const attach = (ticket, url, title) => gql('mutation($i:AttachmentCreateInput!){attachmentCreate(input:$i){success}}', { i: { issueId: ticket.id, url, title } });

module.exports = { configured, findTicket, commentReady, attach };
