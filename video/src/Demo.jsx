// The one demo template. Everything it draws comes from the props JSON, so there is nothing here for
// a model to edit.
import React, { useEffect, useState } from 'react';
import { AbsoluteFill, Easing, Freeze, Img, OffthreadVideo, cancelRender, continueRender, delayRender, interpolate, staticFile, useCurrentFrame } from 'remotion';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/800.css';

const SRC_W = 1280, SRC_H = 800;
const WIN_W = 1440, WIN_H = 900, WIN_X = 240, WIN_Y = 34;              // the browser window on the canvas
const K = WIN_W / SRC_W;
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' };
const smooth = { ...clamp, easing: Easing.inOut(Easing.cubic) };

const track = (keys, f, field, opts = clamp) => (keys.length < 2 ? keys[0][field] : interpolate(f, keys.map((k) => k.f), keys.map((k) => k[field]), opts));

const useFonts = (fonts) => {
  const [handle] = useState(() => delayRender('fonts'));
  useEffect(() => {
    const own = [[fonts.heading, fonts.heading_file, '700'], [fonts.body, fonts.body_file, '600']].filter(([, file]) => file)
      .map(async ([name, file, weight]) => { const face = new FontFace(name, `url(${staticFile(file)})`, { weight }); document.fonts.add(await face.load()); });
    Promise.all([...own, document.fonts.load('600 36px Inter'), document.fonts.load('800 36px Inter')])
      .then(() => continueRender(handle)).catch((e) => cancelRender(e));
  }, [fonts, handle]);
};

const Clip = ({ clip, next, fade, video, first }) => {
  const f = useCurrentFrame();
  const until = next ? next.from + fade : Infinity;
  if (f < clip.from || f > until) return null;
  const ms = interpolate(f, [clip.from, clip.from + clip.frames], [clip.src0, clip.src1], clamp);
  return (
    <AbsoluteFill style={{ opacity: first ? 1 : interpolate(f, [clip.from, clip.from + fade], [0, 1], clamp) }}>
      {/* Freeze pins the video to the source time we computed, which gives trims, holds and speed for free. */}
      <Freeze frame={Math.max(0, Math.round((ms / 1000) * 30))}>
        <OffthreadVideo src={staticFile(video)} muted style={{ width: '100%', height: '100%' }} />
      </Freeze>
    </AbsoluteFill>
  );
};

const Cursor = ({ props, zoom }) => {
  const f = useCurrentFrame();
  const x = track(props.cursor, f, 'x') * K, y = track(props.cursor, f, 'y') * K;
  const size = 1 / Math.sqrt(zoom);
  const click = props.clicks.filter((c) => f >= c.f - 4 && f < c.f + 22).pop();
  const t = click ? f - click.f : null;
  const press = click ? interpolate(t, [-4, 0, 6], [1, 0.82, 1], clamp) : 1;
  const accent = props.brand.colors.accent;
  return (
    <div style={{ position: 'absolute', left: x, top: y, transform: `scale(${size})`, transformOrigin: '0 0' }}>
      <div style={{ position: 'absolute', left: -30, top: -30, width: 60, height: 60, borderRadius: '50%', background: accent, opacity: 0.38, border: `2px solid ${props.brand.colors.background}` }} />
      {click && t >= 0 ? (
        <div style={{
          position: 'absolute', left: -70, top: -70, width: 140, height: 140, borderRadius: '50%', boxSizing: 'border-box',
          border: `7px solid ${accent}`, boxShadow: `0 0 0 2px ${props.brand.colors.background}55`,
          transform: `scale(${interpolate(t, [0, 21], [0.25, 1], { ...clamp, easing: Easing.out(Easing.cubic) })})`, opacity: interpolate(t, [0, 21], [1, 0], clamp),
        }} />
      ) : null}
      <svg width="40" height="46" viewBox="0 0 20 23" style={{ position: 'absolute', left: -3, top: -2, transform: `scale(${press})`, transformOrigin: '3px 2px', filter: 'drop-shadow(0 3px 4px rgba(0,0,0,.35))' }}>
        <path d="M1.5 1.2v17.2l4.5-4.1 2.9 6.6 3.1-1.4-2.9-6.4h6.1z" fill="#111" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </div>
  );
};

const Screen = ({ props }) => {
  const f = useCurrentFrame();
  const s = track(props.camera, f, 's', smooth);
  const cx = track(props.camera, f, 'x', smooth) * K, cy = track(props.camera, f, 'y', smooth) * K;
  // Centre the target, but never pan past the edge of the page.
  const tx = Math.min(0, Math.max(WIN_W - WIN_W * s, WIN_W / 2 - cx * s));
  const ty = Math.min(0, Math.max(WIN_H - WIN_H * s, WIN_H / 2 - cy * s));
  return (
    <div style={{ position: 'absolute', left: WIN_X, top: WIN_Y, width: WIN_W, height: WIN_H, borderRadius: 18, overflow: 'hidden', background: '#fff', boxShadow: '0 30px 80px rgba(0,0,0,.45)' }}>
      <div style={{ position: 'absolute', width: WIN_W, height: WIN_H, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${s})` }}>
        {props.clips.map((c, i) => <Clip key={i} clip={c} next={props.clips[i + 1]} fade={props.fade} video={props.video} first={i === 0} />)}
        <Cursor props={props} zoom={s} />
      </div>
    </div>
  );
};

const Caption = ({ props }) => {
  const f = useCurrentFrame();
  const { accent, background, text } = props.brand.colors;
  return props.captions.filter((c) => f >= c.from - 2 && f < c.to + 6).map((c) => {
    const lastOne = c.n === props.captions.length;
    const opacity = Math.min(interpolate(f, [c.from, c.from + 8], [0, 1], clamp), lastOne ? 1 : interpolate(f, [c.to - 6, c.to], [1, 0], clamp));
    return (
      <div key={c.n} style={{ position: 'absolute', left: 140, right: 140, top: 948, height: 118, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 26, opacity, transform: `translateY(${interpolate(f, [c.from, c.from + 10], [12, 0], smooth)}px)` }}>
        <div style={{ flex: 'none', width: 54, height: 54, borderRadius: 27, background: accent, color: background, fontWeight: 800, fontSize: 28, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{c.n}</div>
        <div style={{ color: text, fontSize: c.text.length > 64 ? 34 : 40, lineHeight: 1.22, fontWeight: 600 }}>{c.text}</div>
      </div>
    );
  });
};

const Card = ({ props, big, lines, opacity }) => {
  const { background, accent, text } = props.brand.colors;
  const heading = `"${props.brand.fonts.heading}", Inter, sans-serif`;
  const long = big.length;
  return (
    <AbsoluteFill style={{ background, opacity, padding: '0 170px', justifyContent: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 24, marginBottom: 44 }}>
        {props.brand.logo ? <Img src={staticFile(props.brand.logo)} style={{ height: 72, maxWidth: 360, objectFit: 'contain' }} /> : <div style={{ width: 22, height: 22, borderRadius: 11, background: accent }} />}
        <div style={{ color: accent, fontSize: 38, fontWeight: 600 }}>{props.brand.name}</div>
      </div>
      <div style={{ color: text, fontFamily: heading, fontWeight: 700, fontSize: long > 110 ? 62 : long > 60 ? 78 : 96, lineHeight: 1.12, letterSpacing: '-0.02em', overflowWrap: 'anywhere' }}>{big}</div>
      <div style={{ color: text, opacity: 0.72, fontSize: 36, fontWeight: 500, marginTop: 44 }}>{lines.filter(Boolean).join('  ·  ')}</div>
    </AbsoluteFill>
  );
};

export const Demo = (props) => {
  const f = useCurrentFrame();
  useFonts(props.brand.fonts);
  const { title, end } = props;
  return (
    <AbsoluteFill style={{ background: props.brand.colors.background, fontFamily: `"${props.brand.fonts.body}", Inter, sans-serif` }}>
      {f >= title.to - 14 ? <><Screen props={props} /><Caption props={props} /></> : null}
      {f < title.to ? <Card props={props} big={title.text} lines={[title.repo, `PR #${title.pr}`, title.ticket]} opacity={interpolate(f, [0, 10, title.to - 14, title.to], [0, 1, 1, 0], clamp)} /> : null}
      {f >= end.from ? <Card props={props} big={`PR #${end.pr}`} lines={[end.ticket, end.repo, 'Recorded by Sentinel']} opacity={interpolate(f, [end.from, end.from + 14], [0, 1], clamp)} /> : null}
    </AbsoluteFill>
  );
};
