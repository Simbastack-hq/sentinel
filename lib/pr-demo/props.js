// Turns a replay log into the props JSON the Remotion template draws. Pure maths, no model.
// The template has no logic of its own: every cut, zoom, cursor point and caption is decided here.
const FPS = 30;
const MIN_S = 30; const MAX_S = 75;
const FADE = 9;                                                       // crossfade frames between clips
const TITLE = 90; const END = 90;
const ZOOM_IN = 20; const ZOOM_OUT = 22;
const W = 1280; const H = 800;

const DEFAULT_BRAND = {
  name: 'SimbaStack', logo: null,
  colors: { background: '#131B2E', accent: '#A0F4C5', text: '#FBF9F4' },
  fonts: { heading: 'Satoshi', body: 'Inter' },
};
const HEX = /^#[0-9a-f]{6}$/i;
function brandOf(b = {}) {
  const colors = { ...DEFAULT_BRAND.colors };
  for (const k of Object.keys(colors)) if (HEX.test((b.colors || {})[k] || '')) colors[k] = b.colors[k];
  return { name: String(b.name || DEFAULT_BRAND.name).slice(0, 60), logo: b.logo || null, colors, fonts: { ...DEFAULT_BRAND.fonts, ...(b.fonts || {}) } };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// Model-supplied tuning, clamped. Unknown keys are dropped; nothing else reaches the template.
function cleanTuning(t, steps, captionMax = 90) {
  const list = t && Array.isArray(t.steps) ? t.steps : [];
  return steps.map((s, i) => {
    const o = list.find((x) => x && x.step === i + 1) || {};
    const caption = typeof o.caption === 'string' && o.caption.trim() ? o.caption.replace(/\s+/g, ' ').trim() : s.caption;
    return { caption: caption.length <= captionMax ? caption : s.caption, zoom: o.zoom == null ? null : clamp(num(o.zoom, 1.5), 1, 2.2), hold: clamp(num(o.hold_s, 0), 0, 3) };
  });
}

function autoZoom(box) {
  if (!box || !box.width || !box.height) return 1;
  return clamp(Math.min((W * 0.42) / box.width, (H * 0.36) / box.height), 1.12, 1.75);
}

function buildProps({ replay, title, repo, pr, ticket, brand, tuning, video = 'replay.webm' }) {
  const steps = replay.steps;
  const tune = cleanTuning(tuning, steps);

  // 1. Which stretches of the recording to keep. Waiting for the page is cut out.
  const plan = steps.map((s, i) => {
    const from = Math.max(s.start, (s.ready || s.start) - 200);
    const actEnd = Math.max(s.acted, s.act + 300) + 350;
    const okAt = s.ok || s.acted;
    const end = Math.max(s.end, okAt + 200);
    const parts = okAt - 150 - actEnd > 600 ? [[from, actEnd], [okAt - 150, end]] : [[from, end]];
    const read = 1700 + tune[i].caption.length * 42;                  // time to read the caption
    const play = parts.reduce((n, [a, b]) => n + b - a, 0);
    return { s, parts, play, hold: Math.max(0, read - play) + tune[i].hold * 1000, okAt };
  });

  // 2. Fit 30 to 75 seconds: hold the results longer when short, then trim holds and speed up when long.
  const budget = (sec) => sec * 1000 - ((TITLE + END) / FPS) * 1000;
  const total = (rate) => plan.reduce((n, p) => n + p.play / rate + p.hold, 0);
  let rate = 1;
  const short = budget(MIN_S + 1.5) - total(1);
  if (short > 0) plan.forEach((p) => { p.hold += short / plan.length; });
  const long = total(1) - budget(MAX_S - 1.5);
  if (long > 0) {
    const holds = plan.reduce((n, p) => n + p.hold, 0);
    const keep = Math.max(0, holds - long) / (holds || 1);
    plan.forEach((p) => { p.hold *= keep; });
    const play = plan.reduce((n, p) => n + p.play, 0);
    rate = Math.max(1, play / (budget(MAX_S - 1.5) - plan.reduce((n, p) => n + p.hold, 0)));
    if (rate > 2) throw new Error('the flow is too long for a 75 second video');
  }

  // 3. Lay it out on the output timeline, everything in absolute frames.
  const fr = (ms) => Math.round((ms / 1000) * FPS);
  const clips = []; const camera = []; const cursor = []; const clicks = []; const captions = []; const marks = [];
  let f = TITLE; let last = { x: W / 2, y: H / 2 };
  camera.push({ f, s: 1, x: W / 2, y: H / 2 }); cursor.push({ f, ...last });
  plan.forEach((p, i) => {
    const begin = f; const own = [];
    p.parts.forEach(([a, b], k) => {
      const isLast = k === p.parts.length - 1;
      const play = Math.max(1, fr((b - a) / rate));
      own.push({ from: f, frames: play, src0: Math.round(a), src1: Math.round(b) });
      f += play + (isLast ? fr(p.hold) : 0);
    });
    clips.push(...own);
    const at = (t) => {                                               // recording time → output frame
      for (const c of own) { if (t <= c.src0) return c.from; if (t <= c.src1) return Math.round(c.from + ((t - c.src0) / (c.src1 - c.src0)) * c.frames); }
      const c = own[own.length - 1]; return c.from + c.frames;
    };
    const endF = f;
    captions.push({ from: begin, to: endF, n: i + 1, text: tune[i].caption });
    for (const c of p.s.cursor || []) { cursor.push({ f: at(c.t), x: c.x, y: c.y }); last = { x: c.x, y: c.y }; }
    cursor.push({ f: endF, ...last });
    const act = at(p.s.act); const ok = at(p.okAt);
    if (p.s.box && ['click', 'check', 'uncheck', 'select', 'fill'].includes(p.s.action)) clicks.push({ f: act });
    const box = p.s.box;
    const scale = box && p.s.action !== 'scroll' ? (tune[i].zoom || autoZoom(box)) : 1;
    if (scale > 1.01) {
      const x = box.x + box.width / 2; const y = box.y + box.height / 2;
      const inDone = Math.max(begin + 6, act - 2);
      const outFrom = Math.max(inDone + 4, Math.min(ok + 8, endF - ZOOM_OUT - 2));
      camera.push({ f: Math.max(begin, inDone - ZOOM_IN), s: 1, x, y }, { f: inDone, s: Number(scale.toFixed(3)), x, y },
        { f: outFrom, s: Number(scale.toFixed(3)), x, y }, { f: Math.min(endF, outFrom + ZOOM_OUT), s: 1, x, y });
    }
    marks.push({ act, ok, mid: Math.min(endF - 2, ok + ZOOM_OUT + 10) });
  });
  const steady = (list) => {                                          // interpolate() needs strictly rising frames
    const out = [];
    for (const k of list) { if (out.length && k.f <= out[out.length - 1].f) out[out.length - 1] = { ...k, f: out[out.length - 1].f }; else out.push(k); }
    return out;
  };
  return {
    fps: FPS, width: 1920, height: 1080, durationInFrames: f + END, fade: FADE,
    brand: brandOf(brand), video,
    title: { to: TITLE, repo, text: title, pr, ticket: ticket || null },
    end: { from: f, repo, pr, ticket: ticket || null },
    clips, camera: steady(camera), cursor: steady(cursor), clicks, captions, marks,
  };
}

// About 8 frames for the reviewer: title, the moment each step shows its result, end card.
function sheetFrames(props) {
  const mids = props.marks.map((m) => m.mid);
  const room = 6; const pick = mids.length <= room ? mids : Array.from({ length: room }, (_, i) => mids[Math.round((i * (mids.length - 1)) / (room - 1))]);
  return [Math.round(props.title.to * 0.6), ...pick, Math.min(props.durationInFrames - 5, props.end.from + 45)];
}

module.exports = { FPS, MIN_S, MAX_S, W, H, DEFAULT_BRAND, brandOf, cleanTuning, autoZoom, buildProps, sheetFrames };
