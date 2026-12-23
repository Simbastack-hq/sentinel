// Props JSON → MP4, GIF, poster and the reviewer's frame sheet. One render at a time: callers hold the
// agent's global lock.
const fs = require('fs');
const path = require('path');
const { P, cleanEnv, run, rm } = require('./util');
const { sheetFrames, FPS } = require('./props');

const GIF_MAX = 8 * 1024 * 1024;
const VIDEO = path.join(P.home, 'video');

function roomToRender() {
  const need = { disk: Number(process.env.PR_DEMO_MIN_DISK_GB || 5), mem: Number(process.env.PR_DEMO_MIN_MEM_GB || 3) };
  const s = fs.statfsSync(P.media); const disk = (s.bavail * s.bsize) / 1e9;
  let mem = Infinity;
  try { mem = Number(fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/)[1]) / 1e6; } catch { /* not Linux */ }
  if (disk < need.disk) return `only ${disk.toFixed(1)} GB of disk free, need ${need.disk}`;
  if (mem < need.mem) return `only ${mem.toFixed(1)} GB of memory free, need ${need.mem}`;
  return null;
}

// Remotion ships its own ffmpeg, so nothing has to be installed system-wide.
let bin;
function ffmpeg(args, timeout = 180000) {
  if (!bin) {
    const dir = path.join(VIDEO, 'node_modules/@remotion');
    const name = fs.readdirSync(dir).find((d) => d.startsWith('compositor-') && fs.existsSync(path.join(dir, d, 'ffmpeg')));
    if (!name) throw new Error('Remotion is not installed (npm install in video/)');
    bin = path.join(dir, name);
  }
  return run(path.join(bin, 'ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout, env: cleanEnv([], { LD_LIBRARY_PATH: bin, DYLD_LIBRARY_PATH: bin }) })
    .then((r) => { if (r.code !== 0) throw new Error(`ffmpeg: ${r.stderr.trim().split('\n').pop()}`); });
}

function asset(publicDir, file, name) {
  const from = path.resolve(P.home, file);
  if (!fs.existsSync(from)) throw new Error(`brand file not found: ${file}`);
  const to = name + path.extname(from); fs.copyFileSync(from, path.join(publicDir, to));
  return to;
}

async function render({ props, recording, dir }) {
  const pub = path.join(dir, 'public'); rm(pub); fs.mkdirSync(pub, { recursive: true });
  fs.copyFileSync(recording, path.join(pub, 'replay.webm'));
  const p = structuredClone(props); const { fonts } = p.brand;
  if (p.brand.logo) p.brand.logo = asset(pub, p.brand.logo, 'logo');
  const satoshi = path.join(VIDEO, 'fonts/Satoshi-Bold.woff2');
  if (!fonts.heading_file && fonts.heading === 'Satoshi' && fs.existsSync(satoshi)) fonts.heading_file = satoshi;
  if (fonts.heading_file) fonts.heading_file = asset(pub, fonts.heading_file, 'heading');
  if (fonts.body_file) fonts.body_file = asset(pub, fonts.body_file, 'body');
  const job = path.join(dir, 'render-job.json'); const mp4 = path.join(dir, 'demo.mp4'); rm(mp4);
  fs.writeFileSync(path.join(dir, 'props.json'), JSON.stringify(p, null, 1));
  fs.writeFileSync(job, JSON.stringify({ props: p, public_dir: pub, out: mp4, concurrency: Number(process.env.PR_DEMO_RENDER_CONCURRENCY || 4), scale: Number(process.env.PR_DEMO_RENDER_SCALE || 1) }));
  // Its own temp folder inside the run: a killed render leaves ~50 MB behind, and agents/pr-demo.sh clears it.
  const tmp = path.join(dir, 'render-tmp'); fs.mkdirSync(tmp, { recursive: true });
  const r = await run(process.execPath, [path.join(VIDEO, 'render.js'), job], { cwd: VIDEO, timeout: Number(process.env.PR_DEMO_RENDER_TIMEOUT || 900) * 1000, env: cleanEnv([], { TMPDIR: tmp }), logFile: path.join(dir, 'render.log') });
  rm(tmp);
  if (r.code !== 0 || !fs.existsSync(mp4)) throw new Error(`render ${r.timedOut ? 'timed out' : 'failed'} (see render.log)`);
  return mp4;
}

const still = (mp4, frame, out, width) => ffmpeg(['-ss', (frame / FPS).toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', `scale=${width}:-2`, out]);

async function sheet({ props, mp4, dir }) {
  const frames = sheetFrames(props);
  const files = frames.map((_, i) => path.join(dir, `frame-${i + 1}.png`));
  await Promise.all(frames.map((f, i) => still(mp4, f, files[i], 960)));
  const { launch } = require('./browser');
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1940, height: 600 } });
    await page.setContent(`<body style="margin:0;background:#888;display:grid;grid-template-columns:960px 960px;gap:12px;padding:4px;font:700 22px sans-serif">${files.map((f, i) => `<figure style="margin:0"><img width=960 src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"><figcaption>${i + 1}</figcaption></figure>`).join('')}</body>`);
    const out = path.join(dir, 'sheet.png');
    await page.screenshot({ path: out, fullPage: true });
    return out;
  } finally { await browser.close(); files.forEach(rm); }
}

// Step down in size until the GIF fits: GitHub and Linear both choke on big ones.
async function gif({ mp4, dir }) {
  const out = path.join(dir, 'demo.gif');
  for (const [width, fps, colors] of [[960, 10, 128], [800, 8, 96], [640, 7, 64], [520, 5, 48], [400, 4, 32]]) {
    await ffmpeg(['-i', mp4, '-r', String(fps), '-vf', `scale=${width}:-2,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`, '-loop', '0', out], 300000);
    if (fs.statSync(out).size < GIF_MAX) return out;
  }
  throw new Error('could not get the GIF under 8 MB');
}
const poster = ({ props, mp4, dir }) => { const out = path.join(dir, 'poster.png'); return still(mp4, props.marks[Math.floor(props.marks.length / 2)].mid, out, 1280).then(() => out); };

module.exports = { render, sheet, gif, poster, roomToRender, GIF_MAX };
