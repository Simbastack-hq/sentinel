#!/usr/bin/env node
// render.js <job.json> — job: { props, public_dir, out, concurrency, scale }.  render.js --ensure downloads
// the headless browser Remotion renders with. Separate from the agent so its deps stay in video/.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { bundle } = require('@remotion/bundler');
const { ensureBrowser, renderMedia, selectComposition } = require('@remotion/renderer');

(async () => {
  await ensureBrowser({ logLevel: 'error' });
  if (process.argv[2] === '--ensure') return;
  const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-bundle-'));
  try {
    const serveUrl = await bundle({ entryPoint: path.join(__dirname, 'src/index.jsx'), publicDir: job.public_dir, outDir });
    const composition = await selectComposition({ serveUrl, id: 'Demo', inputProps: job.props });
    await renderMedia({
      serveUrl, composition, inputProps: job.props, codec: 'h264', crf: 19, pixelFormat: 'yuv420p', muted: true,
      outputLocation: job.out, concurrency: job.concurrency || 4, scale: job.scale || 1, overwrite: true, logLevel: 'error',
    });
  } finally { fs.rmSync(outDir, { recursive: true, force: true }); }
})().catch((e) => { console.error(e && e.stack ? e.stack.slice(0, 4000) : e); process.exit(1); });
