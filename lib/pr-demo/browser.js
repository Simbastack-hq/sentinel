// The browser half: one step executor shared by the explorer and the recorder, so a step that worked
// while exploring is replayed by the very same code.
const { chromium } = require('playwright');
const { errText } = require('./util');

const VIEWPORT = { width: 1280, height: 800 };

// Loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10), multicast, and IPv4-mapped
// or NAT64 forms of a private IPv4 address. Everything else (2000::/3 and the rest) is public.
function privateV6(h) {
  const v4 = h.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4 && /^(::ffff:|64:ff9b::)/.test(h)) return privateHost(v4[1]);
  if (h === '::' || h === '::1') return true;
  const first = parseInt((h.split(':')[0] || '0'), 16);
  if (Number.isNaN(first)) return true;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00 || first === 0;
}

function privateHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h.includes(':')) return privateV6(h);                           // IPv6 literal
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home|ts\.net)$/.test(h)) return true;
  if (!h.includes('.')) return true;                                  // single label or integer-encoded IP
  if (!/^[\d.]+$/.test(h)) return false;
  const [a, b] = h.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
}

// job: { base, allow_origins[], storage_state, session_storage, seed_local_storage }
async function openContext(browser, job, extra = {}) {
  const base = new URL(job.base).origin;
  const origins = new Set([base, ...(job.allow_origins || []).map((o) => new URL(o).origin)]);
  const context = await browser.newContext({
    viewport: VIEWPORT, locale: 'en-US', serviceWorkers: 'block', acceptDownloads: false,
    ...(job.storage_state ? { storageState: job.storage_state } : {}), ...extra,
  });
  context.setDefaultTimeout(10000);
  await context.addInitScript(maskScript, SECRET_WORDS);
  const guard = { violation: null };
  const httpOrigin = (u) => u.origin.replace(/^ws/, 'http');
  const internal = (u) => /^(https?|wss?):$/.test(u.protocol) && privateHost(u.hostname) && !origins.has(httpOrigin(u));
  // The page runs PR code. It may talk to its own app and to public hosts, never to this machine's
  // other services, and the tab may not leave the app.
  await context.route('**/*', (route) => {
    const req = route.request(); const u = new URL(req.url());
    const leaves = req.isNavigationRequest() && req.frame().parentFrame() === null && /^https?:$/.test(u.protocol) && !origins.has(u.origin);
    return internal(u) || leaves ? route.abort('blockedbyclient') : route.continue();
  });
  await context.routeWebSocket((u) => internal(new URL(u)), (ws) => ws.close());
  // Redirect hops skip route(), so check them as they happen and fail the run.
  context.on('request', (req) => {
    if (req.redirectedFrom() && internal(new URL(req.url()))) guard.violation = 'the app redirected to an internal address';
  });
  if (job.preview) {
    context.on('response', async (res) => {
      const addr = await res.serverAddr().catch(() => null);
      if (addr && privateHost(addr.ipAddress)) guard.violation = 'the preview resolved to an internal address';
    });
  }
  const seed = Object.entries(job.seed_local_storage || {}).filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
  if (seed.length || job.session_storage) {
    await context.addInitScript(({ seed, session, base }) => {
      if (window.top !== window.self || location.origin !== base) return;
      for (const [k, v] of seed) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
      for (const [k, v] of Object.entries(session)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
    }, { seed, session: job.session_storage || {}, base });
  }
  return { context, guard };
}

// Anything that looks like a secret is blurred in the page itself, so no frame, screenshot or video
// ever shows it readable: password fields, and inputs or code blocks labelled token, key, secret...
const SECRET_WORDS = 'token|secret|api[ _-]?key|access[ _-]?key|private[ _-]?key|client[ _-]?secret|password|passphrase|webhook|signing|credential|bearer';
function maskScript(words) {
  const re = new RegExp(words, 'i');
  const BLUR = 'blur(6px)';
  const labelOf = (el) => {
    const bits = [el.getAttribute('name'), el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('data-testid'), el.getAttribute('autocomplete')];
    for (const l of el.labels || []) bits.push(l.textContent);
    const by = el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) { const n = document.getElementById(id); if (n) bits.push(n.textContent); }
    // A heading or label just above the field, inside the same small block.
    // Only when the field has no label of its own: the nearest caption before it in the same small block.
    if (!(el.labels && el.labels.length) && !el.getAttribute('aria-label') && !by) {
      let box = el.parentElement;
      for (let i = 0; box && box !== document.body && i < 3; i++, box = box.parentElement) {
        const caps = [...box.querySelectorAll('label, legend, dt, h1, h2, h3, h4, h5, h6, [class*="label" i]')]
          .filter((c) => !c.contains(el) && (c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
        if (caps.length) { bits.push(caps[caps.length - 1].textContent); break; }
      }
    }
    return bits.filter(Boolean).join(' ');
  };
  const scan = () => {
    for (const el of document.querySelectorAll('input, textarea, code, pre, [contenteditable="true"]')) {
      if (el.dataset.sentinelMask) continue;
      const pw = el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'password';
      if (pw || re.test(labelOf(el))) { el.dataset.sentinelMask = '1'; el.style.setProperty('filter', BLUR, 'important'); }
    }
  };
  const start = () => { scan(); new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['type', 'name', 'aria-label', 'placeholder'] }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}

// Wait until the page has finished loading what it shows: network quiet, then no visible loading
// skeletons or busy markers. Bounded, never throws.
const BUSY = '[aria-busy="true"], [class*="skeleton" i], [class*="animate-pulse"], [class*="shimmer" i], [role="progressbar"]';
async function quiet(page, timeout = 8000) {
  const until = Date.now() + timeout;
  await page.waitForLoadState('networkidle', { timeout: Math.min(6000, timeout) }).catch(() => {});
  await page.waitForFunction((sel) => ![...document.querySelectorAll(sel)].some((el) => {
    const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && r.bottom > 0 && r.top < innerHeight;
  }), BUSY, { timeout: Math.max(500, until - Date.now()), polling: 150 }).catch(() => {});
}

const launch = () => chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });

function find(page, l) {
  const opts = l.exact ? { exact: true } : {};
  let loc;
  switch (l.by) {
    case 'role': loc = page.getByRole(l.value, { ...opts, ...(l.name ? { name: l.name } : {}) }); break;
    case 'label': loc = page.getByLabel(l.value, opts); break;
    case 'text': loc = page.getByText(l.value, opts); break;
    case 'placeholder': loc = page.getByPlaceholder(l.value, opts); break;
    case 'testid': loc = page.getByTestId(l.value); break;
    default: loc = page.locator(l.value);
  }
  return l.nth === undefined ? loc : loc.nth(l.nth);
}

const urlMatches = (url, part) => { const u = new URL(url); return (u.pathname + u.search + u.hash).includes(part); };
const expected = (page, e) => (e.type === 'text' ? page.getByText(e.value) : find(page, e.locator)).filter({ visible: true }).first();
async function holds(page, e) {
  if (e.type === 'url') return urlMatches(page.url(), e.value);
  return expected(page, e).isVisible().catch(() => false);
}
async function waitExpected(page, e, timeout) {
  if (e.type === 'url') { await page.waitForURL((u) => urlMatches(u.toString(), e.value), { timeout, waitUntil: 'commit' }); return null; }
  const loc = expected(page, e);
  await loc.waitFor({ state: 'visible', timeout });
  return loc.boundingBox().catch(() => null);
}

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);

// Runs one step. With `rec` (the recorder) it moves at a watchable pace and logs times, the target's
// box and the cursor path. Returns { ok, error?, already? , log }.
async function runStep(page, step, { base, cursor = { x: 640, y: 400 }, rec = false, now = Date.now, timeout = 10000 } = {}) {
  const log = { action: step.action, caption: step.caption, start: now(), box: null, result_box: null, cursor: [] };
  const pause = (ms) => (rec ? page.waitForTimeout(ms) : Promise.resolve());
  const moveTo = async (x, y) => {
    const from = { ...cursor }; const n = rec ? 18 : 1;
    for (let i = 1; i <= n; i++) {
      const k = ease(i / n);
      cursor.x = from.x + (x - from.x) * k; cursor.y = from.y + (y - from.y) * k;
      await page.mouse.move(cursor.x, cursor.y);
      log.cursor.push({ t: now(), x: Math.round(cursor.x), y: Math.round(cursor.y) });
      if (rec) await page.waitForTimeout(22);
    }
  };
  let phase = 'find';
  try {
    if (step.action !== 'goto') log.already = await holds(page, step.expect);
    let loc = null;
    if (step.locator) {
      loc = find(page, step.locator);
      await loc.waitFor({ state: 'visible', timeout });
      if (step.action === 'scroll' && rec) {
        await loc.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        await page.waitForTimeout(700);
      } else await loc.scrollIntoViewIfNeeded({ timeout });
      const b = await loc.boundingBox();
      if (!b) throw new Error('the element has no visible box');
      log.box = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
    }
    log.ready = now();
    await pause(250);
    if (loc && step.action !== 'scroll') {
      const x = Math.min(Math.max(log.box.x + log.box.width / 2, 4), VIEWPORT.width - 4);
      const y = Math.min(Math.max(log.box.y + log.box.height / 2, 4), VIEWPORT.height - 4);
      await moveTo(x, y);
      await pause(260);
    }
    phase = 'act';
    log.act = now();
    switch (step.action) {
      case 'goto': await page.goto(new URL(step.value, base).toString(), { waitUntil: 'domcontentloaded', timeout: 30000 }); break;
      case 'click': await loc.click({ timeout }); break;
      case 'hover': await loc.hover({ timeout }); break;
      case 'check': await loc.check({ timeout }); break;
      case 'uncheck': await loc.uncheck({ timeout }); break;
      case 'select':
        await loc.selectOption({ label: step.value }, { timeout: 3000 }).catch(() => loc.selectOption(step.value, { timeout: 3000 })); break;
      case 'press': if (loc) await loc.press(step.value); else await page.keyboard.press(step.value); break;
      case 'scroll':
        if (!loc) for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, step.value === 'up' ? -45 : 45); await page.waitForTimeout(rec ? 25 : 0); }
        break;
      case 'fill': {
        const type = ((await loc.getAttribute('type').catch(() => '')) || '').toLowerCase();
        if (type === 'password') throw new Error('password fields are off limits');
        await loc.click({ timeout });
        await loc.fill('');
        const typed = !['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(type) && step.value.length <= 60;
        if (typed) await loc.pressSequentially(step.value, { delay: rec ? 45 : 0 }); else await loc.fill(step.value);
        // An input's value is not page text, so check it here on top of the step's own assertion.
        const got = await loc.inputValue().catch(() => null);
        if (got !== null && got !== step.value && !typed) throw new Error('the field did not keep the value');
        if (got === '') throw new Error('the field is still empty after typing');
        break;
      }
      default: throw new Error(`unknown action ${step.action}`);
    }
    log.acted = now();
    phase = 'check';
    log.result_box = await waitExpected(page, step.expect, timeout);
    if (rec) await quiet(page, 6000);                                 // the step's frame shows the loaded page
    log.ok = now();
    await pause(1100);
    log.end = now();
    return { ok: true, log };
  } catch (e) {
    log.end = now();
    const what = { find: 'could not find the element', act: `could not ${step.action}`, check: 'the expected result did not appear' }[phase];
    return { ok: false, error: `${what}: ${errText(e)}`, log };
  }
}

// Fill the login form with a configured test account. Only the outcome is ever reported.
async function login(page, { base, path: loginPath, email, password, email_selector, password_selector, submit_selector }) {
  const emailSel = email_selector || 'input[type="email"], input[name="email"], input[autocomplete="username"], #email';
  const pwSel = password_selector || 'input[type="password"]';
  await page.goto(new URL(loginPath || '/login', base).toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  const pw = page.locator(pwSel).first();
  await pw.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(1200);                                    // let the form hydrate
  const mail = page.locator(emailSel).first();
  await mail.fill(email); await pw.fill(password);
  if ((await mail.inputValue()) !== email) { await mail.fill(''); await mail.pressSequentially(email, { delay: 20 }); }
  const before = page.url();
  if (submit_selector) await page.locator(submit_selector).first().click(); else await pw.press('Enter');
  await Promise.race([
    page.waitForURL((u) => u.toString() !== before, { timeout: 25000 }),
    pw.waitFor({ state: 'hidden', timeout: 25000 }),
  ]).catch(() => {});
  await page.waitForTimeout(1500);
  if (await pw.isVisible().catch(() => false)) throw new Error('login did not go through');
}

module.exports = { VIEWPORT, privateHost, openContext, launch, find, runStep, login, quiet, maskScript, SECRET_WORDS };
