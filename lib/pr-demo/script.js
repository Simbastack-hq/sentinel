// The replay script: what the explorer submits and the recorder replays.
// {"steps":[{action, locator?, value?, caption, expect}]} with 4 to 10 steps.
const ACTIONS = ['goto', 'click', 'fill', 'select', 'check', 'uncheck', 'press', 'hover', 'scroll'];
const BY = ['role', 'label', 'text', 'placeholder', 'testid', 'css'];
const NEEDS_LOCATOR = ['click', 'fill', 'select', 'check', 'uncheck', 'hover'];
const NEEDS_VALUE = ['goto', 'fill', 'select', 'press'];
const MIN = 4; const MAX = 10; const CAPTION_MAX = 90;

const locatorSchema = {
  type: 'object',
  description: 'How to find the element. Prefer role+name, then label, then text. Use css only when nothing else is stable.',
  properties: {
    by: { type: 'string', enum: BY },
    value: { type: 'string', description: 'The role (for by=role), label, text, placeholder, test id or CSS selector.' },
    name: { type: 'string', description: 'Accessible name, for by=role.' },
    exact: { type: 'boolean' },
    nth: { type: 'integer', minimum: 0, description: 'Only when several elements match.' },
  },
  required: ['by', 'value'],
};
const stepSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ACTIONS },
    locator: locatorSchema,
    value: { type: 'string', description: 'goto: a path starting with "/". fill: the text. select: the option label. press: a key such as Enter. scroll: "down" or "up" when there is no locator.' },
    caption: { type: 'string', description: `One plain-English line a non-engineer understands, at most ${CAPTION_MAX} characters.` },
    expect: {
      type: 'object',
      description: 'What must be true after the step. Pick something that was NOT already true before it.',
      properties: {
        type: { type: 'string', enum: ['text', 'url', 'element'] },
        value: { type: 'string', description: 'text: visible text. url: a part of the path or query.' },
        locator: locatorSchema,
      },
      required: ['type'],
    },
  },
  required: ['action', 'caption', 'expect'],
};

const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
function locatorProblem(l) {
  if (!l || typeof l !== 'object') return 'locator is missing';
  if (!BY.includes(l.by)) return `locator.by must be one of ${BY.join(', ')}`;
  if (!str(l.value, 300)) return 'locator.value is missing or too long';
  if (l.name !== undefined && !str(l.name, 200)) return 'locator.name is empty or too long';
  if (l.nth !== undefined && !(Number.isInteger(l.nth) && l.nth >= 0 && l.nth < 200)) return 'locator.nth must be a small integer';
  return null;
}
function stepProblem(s) {
  if (!s || typeof s !== 'object') return 'step is not an object';
  if (!ACTIONS.includes(s.action)) return `action must be one of ${ACTIONS.join(', ')}`;
  if (!str(s.caption, CAPTION_MAX)) return `caption is missing or over ${CAPTION_MAX} characters`;
  if (NEEDS_LOCATOR.includes(s.action) || s.locator) { const p = locatorProblem(s.locator); if (p) return p; }
  if (NEEDS_VALUE.includes(s.action) && !str(s.value, 500)) return `${s.action} needs a value`;
  if (s.action === 'goto' && !/^\/(?![/\\])/.test(s.value)) return 'goto takes a path inside the app, starting with a single "/"';
  if (s.action === 'press' && !/^((Control|Meta|Shift|Alt)\+)?[A-Za-z0-9]{1,12}$/.test(s.value)) return 'press takes one key, e.g. Enter';
  const e = s.expect;
  if (!e || !['text', 'url', 'element'].includes(e.type)) return 'expect.type must be text, url or element';
  if (e.type === 'element') { const p = locatorProblem(e.locator); if (p) return `expect.${p}`; }
  else if (!str(e.value, 300)) return 'expect.value is missing or too long';
  return null;
}
function scriptProblems(script) {
  const steps = script && script.steps;
  if (!Array.isArray(steps)) return ['steps must be a list'];
  const out = [];
  if (steps.length < MIN || steps.length > MAX) out.push(`need ${MIN} to ${MAX} steps, got ${steps.length}`);
  steps.forEach((s, i) => { const p = stepProblem(s); if (p) out.push(`step ${i + 1}: ${p}`); });
  return out;
}

// {{unique}} lets a script create a record without clashing with the one made while exploring.
function withUnique(value, unique) {
  if (typeof value === 'string') return value.split('{{unique}}').join(unique);
  if (Array.isArray(value)) return value.map((v) => withUnique(v, unique));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withUnique(v, unique)]));
  return value;
}

module.exports = { ACTIONS, MIN, MAX, CAPTION_MAX, stepSchema, stepProblem, scriptProblems, withUnique };
