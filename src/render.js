// Draws key faces as SVG, then rasterises them to the raw PNG/JPEG bytes the pad wants.

let Resvg = null;
try { ({ Resvg } = require('@resvg/resvg-js')); } catch { Resvg = null; }
let jpeg = null;
try { jpeg = require('jpeg-js'); } catch { jpeg = null; }

// Every face is drawn in a fixed 144-unit square, so all the coordinates below hold
// whatever the pad's real key size turns out to be. S is only the output raster size:
// the SVG viewBox stays at U and resvg scales it on the way out.
const U = 144;
let S = 144;
// Left to itself resvg falls back to whatever it finds (a spindly script face on Ubuntu).
// DejaVu Sans Bold stays readable on a ~14 mm key.
const FONT = 'DejaVu Sans';

const COLORS = {
  idle: '#c7c9d1',
  working: '#3b82f6',
  done: '#22c55e',
  input: '#f5b014',
  error: '#ef4444',
  empty: '#2a2c31',
};

const LABELS = { idle: 'idle', working: 'working', done: 'done', input: 'needs you', error: 'error' };

// 24x24 stroke icons in the Codex Micro line style.
const ICONS = {
  new: '<path d="M13 2 4.5 13.5H11l-1 8.5 8.5-11.5H12z" stroke-linejoin="round"/>',
  approve: '<circle cx="12" cy="12" r="9"/><path d="M8 12.4l2.8 2.8L16.2 9.8"/>',
  reject: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"/>',
  ship: '<path d="M2.5 12H10l7.5-7.5"/><path d="M12.5 4.5h5v5"/><path d="M10 12l7.5 7.5"/><path d="M17.5 14.5v5h-5"/>',
  voice: '<rect x="9" y="2.5" width="6" height="11.5" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21.5"/>',
  next: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2H4.4z" stroke-linejoin="round"/><path d="M10 20.8a2 2 0 0 0 4 0"/>',
  plan: '<rect x="4.5" y="3.5" width="15" height="18" rx="2.5"/><path d="M8.5 9h7M8.5 13h7M8.5 17h4"/>',
  review: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.3 15.3 20.5 20.5"/><path d="M8.6 9l-1.8 1.5 1.8 1.5M12.4 9l1.8 1.5-1.8 1.5"/>',
  page: '<rect x="3.5" y="7.5" width="12" height="12" rx="2"/><path d="M8.5 4.5h10a2 2 0 0 1 2 2v10"/>',
  stop: '<circle cx="12" cy="12" r="9"/><rect x="8.6" y="8.6" width="6.8" height="6.8" rx="1.2" fill="currentColor"/>',
  slot: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  folder: '<path d="M3 7.5a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" stroke-linejoin="round"/>',
  plugin: '<path d="M12 2.5v19M2.5 12h19M5.3 5.3l13.4 13.4M18.7 5.3 5.3 18.7"/>',
  model: '<path d="M12 3 3.5 7.6v8.8L12 21l8.5-4.6V7.6z" stroke-linejoin="round"/><path d="M3.5 7.6 12 12.2l8.5-4.6M12 12.2V21"/>',
  compact: '<path d="M4 12h16"/><path d="M12 3v6M9 6.5l3 3 3-3"/><path d="M12 21v-6M9 17.5l3-3 3 3"/>',
  handoff: '<path d="M6 3.5h8l4 4v13H6z" stroke-linejoin="round"/><path d="M14 3.5v4h4"/><path d="M9 14.5h6M12.5 12l2.5 2.5-2.5 2.5"/>',
};

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function wrap(text, maxChars, maxLines) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (let w of words) {
    while (w.length > maxChars) { // hard-split long words
      if (cur) { lines.push(cur); cur = ''; }
      lines.push(w.slice(0, maxChars)); w = w.slice(maxChars);
    }
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    if (last.length > maxChars - 1) last = last.slice(0, maxChars - 1);
    kept[maxLines - 1] = last.replace(/[\s.,;:-]+$/, '') + '…';
    return kept;
  }
  return lines;
}

function frame(inner, bg = '#0d0e10') {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${U} ${U}" font-family="${FONT}">` +
    `<rect width="${U}" height="${U}" fill="${bg}"/>${inner}</svg>`;
}

function icon(name, x, y, size, color, strokeW = 1.9) {
  const k = size / 24;
  return `<g transform="translate(${x} ${y}) scale(${k})" fill="none" stroke="${color}" color="${color}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</g>`;
}

// Light keycap face for command keys, like the white Codex Micro keys.
function commandFace(name, label, opts = {}) {
  const { accent = null, badge = null, dim = false } = opts;
  const bg = dim ? '#9a9ca3' : '#e9eaee';
  let inner = `<defs><radialGradient id="g" cx="50%" cy="38%" r="70%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="${bg}"/></radialGradient></defs>` +
    `<rect width="${U}" height="${U}" fill="url(#g)"/>`;
  if (accent) inner += `<rect x="4" y="4" width="${U - 8}" height="${U - 8}" rx="18" fill="none" stroke="${accent}" stroke-width="8"/>`;
  inner += icon(name, 38, 26, 68, '#1c1d21', 1.7);
  // Dark and as large as the label allows: pale grey on white was unreadable on the pad.
  if (label) inner += `<text x="72" y="126" text-anchor="middle" font-size="${Math.min(22, Math.floor(130 / (label.length * 0.68)))}" font-weight="700" fill="#1c1d21">${esc(label.toUpperCase())}</text>`;
  if (badge !== null) {
    inner += `<circle cx="116" cy="28" r="20" fill="${accent || COLORS.input}"/>` +
      `<text x="116" y="36" text-anchor="middle" font-size="22" font-weight="700" fill="#111">${esc(badge)}</text>`;
  }
  return frame(inner, bg);
}

// One agent slot: dark face with a state-colored glow, title and age.
function slotFace(slot, tick) {
  if (!slot) {
    return frame(`<rect x="10" y="10" width="${U - 20}" height="${U - 20}" rx="18" fill="none" stroke="${COLORS.empty}" stroke-width="3" stroke-dasharray="7 7"/>`);
  }
  // Built to be read on a ~14 mm key from arm's length: the whole key is the state colour,
  // one short name in the biggest type that fits, and a dark bottom band for the context
  // meter (or a running Handoff's step). The full title is on the knob screen.
  const st = slot.state;
  const c = COLORS[st];
  const quiet = st === 'idle';
  const bg = quiet ? '#1b1d22' : st === 'working' && tick % 2 ? '#2563eb' : c;
  const ink = quiet ? '#e5e7eb' : st === 'input' || st === 'done' ? '#111111' : '#ffffff';
  let inner = quiet ? `<rect x="3" y="3" width="${U - 6}" height="${U - 6}" rx="16" fill="none" stroke="${c}" stroke-opacity="0.45" stroke-width="5"/>` : '';
  const { size, lines } = fitName(shortName(slot), 128, 92);
  const top = 8 + (92 - lines.length * size * 1.1) / 2 + size * 0.85;
  lines.forEach((ln, i) => {
    inner += `<text x="72" y="${top + i * size * 1.1}" text-anchor="middle" font-size="${size}" font-weight="700" fill="${ink}">${esc(ln)}</text>`;
  });
  inner += `<rect x="0" y="104" width="${U}" height="${U - 104}" fill="#0d0e10"/>`;
  if (slot.step) {
    const sc = slot.step === 'failed' ? COLORS.error : '#fb923c';
    inner += `<text x="72" y="133" text-anchor="middle" font-size="24" font-weight="700" fill="${sc}">${esc(slot.step.toUpperCase())}</text>`;
  } else if (slot.ctx) {
    const f = Math.min(1, slot.ctx / CTX.max);
    const cc = slot.ctx >= CTX.urgent ? COLORS.error : slot.ctx >= CTX.warn ? '#fb923c' : '#9ca3af';
    inner += `<text x="10" y="128" font-size="24" font-weight="700" fill="${cc}">${Math.round(slot.ctx / 1000)}k</text>` +
      `<rect x="86" y="113" width="48" height="14" rx="4" fill="#2c2e35"/>` +
      `<rect x="86" y="113" width="${Math.max(4, 48 * f)}" height="14" rx="4" fill="${cc}"/>` +
      `<rect x="10" y="134" width="${U - 20}" height="5" rx="2" fill="${quiet ? '#2c2e35' : c}"/>`;
  } else {
    inner += `<text x="72" y="133" text-anchor="middle" font-size="20" font-weight="700" fill="${quiet ? '#6f7380' : c}">${esc((LABELS[st] || '').toUpperCase())}</text>`;
  }
  return frame(inner, bg);
}

// Context thresholds for the slot meter, set from config by main.js.
const CTX = { warn: 300000, urgent: 360000, max: 400000 };
function setContextLimits(l) { Object.assign(CTX, l); }

// A slot's name: the first two words of its title (or its folder), not the whole title.
function shortName(slot) {
  const words = String(slot.title || slot.project || 'Session').replace(/[^\p{L}\p{N}\s._-]/gu, ' ').trim().split(/\s+/);
  return words.slice(0, 2).join(' ');
}

// Biggest font size at which `text` wraps into the box (2 lines; 3 at the smallest size).
function fitName(text, width, height) {
  const soft = text.replace(/-/g, '- '); // let "my-project" break after the hyphen
  for (const size of [40, 34, 30, 26]) {
    const chars = Math.floor(width / (size * 0.66));
    if (soft.split(/\s+/).some(w => w.length > chars)) continue; // would break a word
    const lines = wrap(soft, chars, 99).map(l => l.replace(/- /g, '-'));
    if (lines.length <= 2 && lines.length * size * 1.1 <= height) return { size, lines };
  }
  // Still too long: smallest size, and cut long words with an ellipsis rather than mid-word.
  const chars = Math.floor(width / (22 * 0.66));
  const cut = text.split(/\s+/).map(w => (w.length > chars ? `${w.slice(0, chars - 1)}…` : w)).join(' ');
  return { size: 22, lines: wrap(cut, chars, 3) };
}

// source: { label: the backend's name, online: bool }
function pageFace(page, pages, overflow, source) {
  let inner = icon('page', 50, 10, 44, '#1c1d21', 1.8);
  inner += `<text x="72" y="84" text-anchor="middle" font-size="22" font-weight="700" fill="#1c1d21">${page === 0 ? '1–6' : '7–12'}</text>`;
  inner += `<text x="72" y="105" text-anchor="middle" font-size="14" font-weight="600" fill="#5d6068">${pages > 1 ? `PAGE ${page + 1}/${pages}` : 'SLOTS'}${overflow ? ` +${overflow}` : ''}</text>`;
  if (source) {
    const tag = String(source.label || '').toUpperCase().slice(0, 12);
    const color = source.online === false ? COLORS.error : '#5d6068';
    inner += `<rect x="10" y="114" width="124" height="24" rx="12" fill="${color}"/>` +
      `<text x="72" y="131" text-anchor="middle" font-size="13" font-weight="700" fill="#fff" letter-spacing="1">${esc(tag)}</text>`;
  }
  return frame(inner, '#e9eaee');
}

// Project filter key. name '' = all projects.
function projectFace(name, index, total, needsHere, needsElsewhere) {
  const all = !name;
  let inner = icon('folder', 46, 10, 52, '#1c1d21', 1.8);
  const label = all ? 'ALL' : name;
  const size = label.length > 11 ? 16 : label.length > 8 ? 19 : 23;
  inner += `<text x="72" y="90" text-anchor="middle" font-size="${size}" font-weight="700" fill="#1c1d21">${esc(label.slice(0, 15))}</text>`;
  inner += `<text x="72" y="114" text-anchor="middle" font-size="14" font-weight="600" fill="#5d6068" letter-spacing="1">${all ? 'PROJECTS' : `PROJECT ${index + 1}/${total}`}</text>`;
  if (needsHere) {
    inner += `<circle cx="118" cy="26" r="17" fill="${COLORS.input}"/><text x="118" y="33" text-anchor="middle" font-size="19" font-weight="700" fill="#111">${needsHere}</text>`;
  }
  if (needsElsewhere && !all) {
    inner += `<rect x="12" y="122" width="120" height="17" rx="8.5" fill="${COLORS.input}" opacity="0.9"/>` +
      `<text x="72" y="135" text-anchor="middle" font-size="12" font-weight="700" fill="#111">+${needsElsewhere} ELSEWHERE</text>`;
  }
  return frame(inner, all ? '#e9eaee' : '#eef7ea');
}

// Model key. `pending` is a pick made on the deck that the session has not been told about yet.
const MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
const MODEL_TINT = { opus: '#a78bfa', sonnet: '#38bdf8', haiku: '#34d399', fable: '#fb923c' };

// The session record stores a full id like "claude-opus-5" or "claude-sonnet-5-5".
const modelFamily = id => MODELS.find(m => String(id || '').toLowerCase().includes(m)) || '';

// "claude-opus-5" -> "opus 5", "claude-sonnet-5-5" -> "sonnet 5.5". Shows the version,
// because "opus" alone does not tell you which Opus you are on.
function modelLabel(id) {
  const s = String(id || '').toLowerCase();
  const fam = modelFamily(s);
  if (!fam) return s ? s.replace(/^claude-/, '').slice(0, 12) : '?';
  const ver = (s.split(fam)[1] || '').replace(/^[-_]/, '').replace(/[-_]/g, '.');
  return ver ? `${fam} ${ver}` : fam;
}

function modelFace(model, pending) {
  const name = modelLabel(model);
  const c = MODEL_TINT[modelFamily(model)] || '#8a8e99';
  let inner = `<text x="72" y="28" text-anchor="middle" font-size="15" font-weight="600" fill="#8a8e99" letter-spacing="2">MODEL</text>`;
  inner += icon('model', 54, 36, 36, c, 1.8);
  const size = name.length > 9 ? 22 : name.length > 6 ? 26 : 31;
  inner += `<text x="72" y="104" text-anchor="middle" font-size="${size}" font-weight="700" fill="#fff">${esc(name)}</text>`;
  const i = MODELS.indexOf(modelFamily(model));
  for (let k = 0; k < MODELS.length; k++) {
    inner += `<circle cx="${54 + k * 12}" cy="120" r="${k === i ? 4.5 : 3}" fill="${k === i ? c : '#34363d'}"/>`;
  }
  inner += pending
    ? `<text x="72" y="140" text-anchor="middle" font-size="13" font-weight="700" fill="${COLORS.input}">SENDING…</text>`
    : `<text x="72" y="140" text-anchor="middle" font-size="13" font-weight="600" fill="#5d6068">TAP TO CHANGE</text>`;
  return frame(inner);
}

// The three small screens on the top strip. They are a fraction of a key's size, so these
// are deliberately plain: one big glyph, or for the knob the picked session's name.
// Anything with body text is unreadable at that size.
function stripFace(action, data = {}) {
  // The knob's screen: which session the knob has picked (press the knob to jump there).
  if (action === 'session') {
    let inner = `<text x="72" y="32" text-anchor="middle" font-size="19" font-weight="600" fill="#8a8e99" letter-spacing="1">SESSION</text>`;
    if (!data.title) {
      inner += `<text x="72" y="84" text-anchor="middle" font-size="22" font-weight="600" fill="#6f7380">turn knob</text>`;
      return frame(inner);
    }
    const c = COLORS[data.state] || COLORS.idle;
    const t = String(data.title);
    const lines = [t.slice(0, 11), t.length > 11 ? t.slice(11, 21) + (t.length > 21 ? '…' : '') : ''];
    lines.forEach((l, n) => { if (l) inner += `<text x="72" y="${70 + n * 28}" text-anchor="middle" font-size="24" font-weight="700" fill="#fff">${esc(l)}</text>`; });
    inner += `<text x="72" y="132" text-anchor="middle" font-size="18" font-weight="700" fill="${c}">${esc(LABELS[data.state] || '')}</text>`;
    return frame(inner);
  }
  // data.dim: the button does nothing yet (Voice with no voiceCmd configured).
  const tint = data.dim ? '#4b4e57' : ({ voice: '#38bdf8', stop: '#ef4444' }[action] || '#c7c9d1');
  const label = { voice: 'VOICE', stop: 'STOP' }[action] || '';
  let inner = icon(action, 36, 18, 72, tint, 2.1);
  if (label) {
    inner += `<text x="72" y="128" text-anchor="middle" font-size="${label.length > 6 ? 17 : 20}" font-weight="700" fill="${tint}" letter-spacing="${label.length > 6 ? 1 : 2}">${label}</text>`;
  }
  return frame(inner);
}

function offlineFace(label) {
  return frame(`<rect x="10" y="10" width="${U - 20}" height="${U - 20}" rx="18" fill="none" stroke="${COLORS.error}" stroke-opacity="0.6" stroke-width="3" stroke-dasharray="7 7"/>` +
    `<text x="72" y="68" text-anchor="middle" font-size="17" font-weight="700" fill="${COLORS.error}">OFFLINE</text>` +
    `<text x="72" y="92" text-anchor="middle" font-size="14" font-weight="600" fill="#8a8e99">${esc(String(label || '').slice(0, 14))}</text>`);
}

// ---------- rasterising ----------
// Faces are drawn at the pad's native key size, so nothing is ever scaled twice.
function setKeySize(n) {
  const v = Math.max(16, Math.round(Number(n) || 0));
  if (v === S) return;
  S = v;
  cache.clear(); // every cached face was drawn at the old size
}
const keySize = () => S;

const cache = new Map();
function cached(key, make) {
  const hit = cache.get(key);
  if (hit) return hit;
  const out = make();
  if (cache.size > 300) cache.clear();
  cache.set(key, out);
  return out;
}

function render(svg) {
  if (!Resvg) throw new Error('@resvg/resvg-js is not installed, so key faces cannot be drawn');
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: S },
    font: { loadSystemFonts: true, defaultFontFamily: FONT },
  }).render();
}

// Raw RGBA pixels, for device code that has to rotate, mirror or swap channels before sending.
function toRgba(svg) {
  return cached(`rgba:${S}:${svg}`, () => {
    const img = render(svg);
    return { data: Buffer.from(img.pixels), width: img.width, height: img.height };
  });
}

function toPng(svg) {
  return cached(`png:${S}:${svg}`, () => Buffer.from(render(svg).asPng()));
}

// jpeg-js wants RGBA in, and most pads in this family want baseline JPEG out.
function encodeJpeg(rgba, quality = 90) {
  if (!jpeg) throw new Error('jpeg-js is not installed, so JPEG key images cannot be built');
  return Buffer.from(jpeg.encode({ data: rgba.data, width: rgba.width, height: rgba.height }, quality).data);
}

function toJpeg(svg, quality = 90) {
  return cached(`jpeg:${S}:${quality}:${svg}`, () => encodeJpeg(toRgba(svg), quality));
}

// Only used by tools/faces.js to preview the deck in a browser.
function toDataUrl(svg) {
  return `data:image/png;base64,${toPng(svg).toString('base64')}`;
}

module.exports = {
  slotFace, setContextLimits, commandFace, pageFace, projectFace, modelFace, stripFace, offlineFace,
  toRgba, toPng, toJpeg, encodeJpeg, toDataUrl,
  setKeySize, keySize, icon, frame,
  MODELS, COLORS, ICONS, modelFamily, modelLabel,
};
