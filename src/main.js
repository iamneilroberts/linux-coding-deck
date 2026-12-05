// linux-coding-deck: a control deck for coding-agent sessions on the VSD N1 pad, straight
// over USB HID. Run with `npm start`.
//
// The pieces:
//   device.js    opens the pad, writes key images, turns input reports into events
//   protocol.js  the byte layouts (the only file that cares about the wire format)
//   keymap.js    which physical key does what
//   backends/    where sessions come from and where keys go: herdr, tmux or any terminal
//   store.js     slots, pages, projects, who needs you, from the backend's snapshot
//   render.js    draws each key face and rasterises it
//   handoff.js   the Handoff key's /handoff -> /clear -> /pickup run
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');

const R = require('./render');
const KM = require('./keymap');
const paths = require('./paths');
const backends = require('./backends');
const handoff = require('./handoff');
const { Deck, isPresent } = require('./device');
const { Store } = require('./store');

let protocol = null;
try { protocol = require('./protocol'); } catch (e) { protocol = null; }

fs.mkdirSync(paths.STATE_DIR, { recursive: true });
const LOG_FILE = paths.LOG_FILE;
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.old`);
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
  if (process.env.DECK_VERBOSE) console.log(line);
}
process.on('uncaughtException', e => log(`uncaught: ${e.stack || e}`));
process.on('unhandledRejection', e => log(`unhandled: ${(e && e.stack) || e}`));

// Only one deck at a time: two processes on the pad fight over it (doubled key presses,
// interleaved image writes).
const LOCK_FILE = paths.PID_FILE;
function claimLock() {
  try {
    const prev = Number(fs.readFileSync(LOCK_FILE, 'utf8'));
    if (prev && prev !== process.pid) {
      try { process.kill(prev, 0); } catch { fs.writeFileSync(LOCK_FILE, String(process.pid)); return true; }
      log(`another deck is already running as pid ${prev}; exiting`);
      return false;
    }
  } catch {}
  fs.writeFileSync(LOCK_FILE, String(process.pid));
  return true;
}
if (!claimLock()) process.exit(0);

const backend = backends.pick(paths.loadConfig(), log);
const st = new Store(log, () => backend.snapshot());

// Run one backend call for a key press: flash the key now, red if the call fails.
let lastPress = null; // key index of the latest press
function act(what, fn, i = lastPress) {
  if (i !== null) showOk(i);
  Promise.resolve().then(fn).catch(e => {
    log(`${what} failed: ${String(e.message || e).split('\n')[0]}`);
    if (i !== null) showAlert(i);
  });
}
const keys = (...names) => act(`keys ${names.join(' ')}`, () => backend.keys(null, ...names));
const type = text => act(`prompt ${text}`, () => backend.prompt(null, text));

// ---------- deck state ----------
let deck = null;
let page = 0;
let tick = 0;
const lastSent = new Map();  // key index -> hash of the image last written
const downAt = new Map();    // "type:index" -> when it went down
const flash = new Map();     // key index -> { kind: 'ok'|'alert', until }

// No backend can read the model back, so the Model key shows the last one the deck set.
let modelSet = '';

// ---------- drawing ----------
function faceFor(k) {
  switch (k.action) {
    case 'slot': {
      if (!st.online) return R.offlineFace(backend.name);
      let s = st.slot(k.slot + page * KM.slotsPerPage);
      const run = s && handoff.runs.get(s.hostId);
      if (run) s = { ...s, step: run.paused ? 'question' : run.step };
      const svg = R.slotFace(s, tick);
      // The knob's pick gets a thick white ring.
      return k.slot === cursor ? svg.replace(/<\/svg>$/, '<rect x="4" y="4" width="136" height="136" rx="18" fill="none" stroke="#ffffff" stroke-width="8"/></svg>') : svg;
    }
    case 'handoff': {
      // Running: the step. Finished: DONE/FAILED until tapped. Otherwise: who needs one.
      const run = handoff.active() || handoff.finished();
      if (run) {
        const label = run.paused ? 'Question' : run.step;
        return R.commandFace('handoff', label, { accent: run.step === 'failed' ? R.COLORS.error : run.step === 'done' ? R.COLORS.done : '#fb923c' });
      }
      const due = handoffDue();
      if (!due.length) return R.commandFace('handoff', 'Handoff');
      const urgent = due[0].ctx >= st.cfg.ctxUrgent;
      return R.commandFace('handoff', due[0].title.split(/\s+/).slice(0, 2).join(' '), { accent: urgent ? R.COLORS.error : '#fb923c', badge: String(due.length) });
    }
    case 'mode': return R.commandFace('plan', 'Mode');
    case 'compact': return R.commandFace('compact', 'Compact');
    case 'new': return R.commandFace('new', 'New');
    case 'approve': return R.commandFace('approve', 'Approve');
    case 'reject': return R.commandFace('reject', 'Reject');
    case 'ship': return R.commandFace('ship', 'Ship');
    case 'plan': return R.commandFace('plan', 'Plan');
    case 'voice': return R.commandFace('voice', 'Voice');
    case 'stop': return R.commandFace('stop', 'Stop');
    case 'model': return R.modelFace(modelSet, false);
    case 'next': {
      const list = st.needsMe();
      const err = list.some(s => s.state === 'error');
      return R.commandFace('next', list.length ? 'Needs you' : 'All clear',
        list.length ? { accent: err ? R.COLORS.error : R.COLORS.input, badge: String(list.length) } : {});
    }
    case 'page': {
      const total = st.slots.filter(Boolean).length;
      return R.pageFace(page, total > KM.slotsPerPage ? 2 : 1, st.overflow, { label: backend.name, online: st.online });
    }
    case 'project': {
      const name = st.projectName();
      const i = name ? st.projects.findIndex(p => p.name.toLowerCase() === name.toLowerCase()) : -1;
      return R.projectFace(name, Math.max(0, i), st.projects.length, st.needsMe(true).length, st.needsMe(false).length);
    }
    case 'blank': return R.frame('');
    default: return null;
  }
}

// A pressed key gets a brief tint so you can see the deck registered it.
function flashOverlay(svg, kind) {
  const c = kind === 'alert' ? R.COLORS.error : R.COLORS.done;
  return svg.replace(/<\/svg>$/, `<rect width="100%" height="100%" fill="${c}" opacity="0.28"/></svg>`);
}

// Flash state for a key index, dropping it once it has run out.
function flashFor(i, now) {
  const f = flash.get(i);
  if (f && f.until <= now) flash.delete(i);
  return f && f.until > now ? f : null;
}

function stripFaceFor(action) {
  if (action === 'voice') return R.stripFace('voice', { dim: !paths.loadConfig().voiceCmd });
  if (action === 'session') {
    const s = cursorSession();
    return R.stripFace('session', s ? { title: s.title, state: s.state } : {});
  }
  return R.stripFace(action);
}

// The three small screens above the grid: the two round buttons and the knob. A round
// button's press flashes its screen (round button n is key index -1 - n).
function drawStrip() {
  if (!deck || !protocol.stripCount) return;
  const now = Date.now();
  for (let i = 0; i < Math.min(KM.strip.length, protocol.stripCount); i++) {
    let svg = stripFaceFor(KM.strip[i]);
    const f = i < KM.round.length ? flashFor(-1 - i, now) : null;
    if (f) svg = flashOverlay(svg, f.kind);
    const key = `strip:${i}`;
    if (lastSent.get(key) === svg) continue;
    lastSent.set(key, svg);
    try {
      deck.setStripImage(i, protocol.encodeImage(svg, protocol.stripPx));
    } catch (e) { log(`strip ${i}: ${e.message}`); }
  }
}

function draw() {
  if (!deck) return;
  drawStrip();
  const now = Date.now();
  for (const k of KM.keys) {
    let svg = faceFor(k);
    if (!svg) continue;
    const f = flashFor(k.index, now);
    if (f) svg = flashOverlay(svg, f.kind);
    // Cheap change test: the SVG string is the face's identity.
    if (lastSent.get(k.index) === svg) continue;
    lastSent.set(k.index, svg);
    let image;
    try { image = protocol.encodeImage(svg); } catch (e) { log(`render key ${k.index}: ${e.message}`); continue; }
    deck.setKeyImage(k.index, image);
  }
}

function repaintAll() {
  lastSent.clear();
  draw();
}

let refreshing = false;
async function refreshAndDraw() {
  if (refreshing) return;
  refreshing = true;
  try {
    await st.refresh();
    R.setContextLimits({ warn: st.cfg.ctxWarn, urgent: st.cfg.ctxUrgent, max: st.cfg.ctxMax });
  } catch (e) { log(`refresh: ${e.stack || e}`); }
  refreshing = false;
  draw();
}

function showOk(i) { flash.set(i, { kind: 'ok', until: Date.now() + 350 }); draw(); }
function showAlert(i) { flash.set(i, { kind: 'alert', until: Date.now() + 500 }); draw(); }

// ---------- actions ----------
function jump(s, i) {
  if (!s) return showAlert(i);
  act(`focus ${s.hostId}`, () => backend.focus(s.hostId), i);
}

function onPress(k, heldMs) {
  const long = heldMs > KM.HOLD_MS;
  const cfg = paths.loadConfig();
  const i = k.index;
  lastPress = i;
  switch (k.action) {
    case 'slot': {
      const s = st.slot(k.slot + page * KM.slotsPerPage);
      if (long && s) { st.hide(s.key); log(`hide ${s.key}`); showOk(i); break; }
      jump(s, i);
      break;
    }
    case 'new': {
      // The knob's pick, else the session you are looking at, else the chosen project, else home.
      const here = cursorSession() || [...st.sessions.values()].find(s => s.focused);
      const folder = (here && here.cwd) || st.projectFolder() || os.homedir();
      act(`new session in ${folder}`, () => backend.newSession(folder));
      break;
    }
    case 'approve': keys('enter'); break;
    case 'reject': keys(long ? 'ctrl+u' : 'esc'); break;
    case 'stop': keys('esc'); break;
    case 'mode': keys('shift+tab'); break;        // normal -> accept edits -> plan
    case 'voice': {
      if (!cfg.voiceCmd) { log('voice: set voiceCmd in config.json to use this button'); showAlert(i); break; }
      act('voiceCmd', () => new Promise((resolve, reject) => {
        const p = spawn('sh', ['-c', cfg.voiceCmd], { detached: true, stdio: 'ignore' });
        p.on('error', reject);
        p.on('spawn', () => { p.unref(); resolve(); });
      }));
      break;
    }
    case 'ship': type(long ? '/code-review' : 'push'); break;
    case 'compact': type(long ? cfg.clearCmd : '/compact'); break;
    case 'handoff': {
      if (!handoff.active() && handoff.finished()) { handoff.dismiss(); repaintAll(); break; }
      const target = cursorSession() || handoffDue()[0];
      if (!target) { log('handoff: no session over the warning threshold and none picked on the knob'); showAlert(i); break; }
      cursor = null;
      if (handoff.start(target, backend, cfg, log, draw)) showOk(i); else showAlert(i);
      break;
    }
    case 'plan': type(long ? '/code-review' : '/plan'); break;
    case 'model': {
      const models = cfg.models && cfg.models.length ? cfg.models : paths.DEFAULT_CONFIG.models;
      modelSet = long ? models[0] : models[(models.indexOf(modelSet) + 1) % models.length];
      log(`model -> ${modelSet}`);
      type(`/model ${modelSet}`);
      break;
    }
    case 'next': {
      if (long) { page = page ? 0 : 1; repaintAll(); break; } // Page's old job
      const list = st.needsMe();
      if (list.length) jump(list[0], i); else showOk(i);
      break;
    }
    case 'page':
      page = page ? 0 : 1;
      repaintAll();
      break;
    case 'project':
      if (long) st.clearProject(); else st.cycleProject();
      page = 0;
      log(`project -> ${st.projectName() || 'all'}`);
      repaintAll();
      break;
    default: break;
  }
  setTimeout(refreshAndDraw, 50);
}

// Sessions past the context warning, fullest first: what the Handoff key offers.
function handoffDue() {
  return [...st.sessions.values()].filter(s => s.ctx >= st.cfg.ctxWarn).sort((a, b) => b.ctx - a.ctx);
}

// The knob scrolls a highlight across the filled slots; pressing it jumps there.
let cursor = null;   // slot number on this page, or null
let cursorAt = 0;
let cursorKey = null; // the session ringed, so the ring is dropped if slots move under it
const cursorSession = () => (cursor === null ? null : st.slot(cursor + page * KM.slotsPerPage));
function scroll(delta) {
  const filled = [];
  for (let s = 0; s < KM.slotsPerPage; s++) if (st.slot(s + page * KM.slotsPerPage)) filled.push(s);
  if (!filled.length) { log('knob: no filled slots on this page'); return; }
  const at = filled.indexOf(cursor);
  // The first turn picks an end; after that the ring stops at the ends instead of wrapping.
  const to = at === -1 ? (delta > 0 ? 0 : filled.length - 1) : at + Math.sign(delta);
  cursor = filled[Math.max(0, Math.min(filled.length - 1, to))];
  cursorAt = Date.now();
  cursorKey = cursorSession().key;
  log(`knob ${delta > 0 ? 'right' : 'left'} -> slot #${cursor + 1}`);
  draw();
}
function pickCursor() {
  const s = cursorSession();
  if (!s) { log('knob press: no slot picked'); return; }
  log(`knob press -> slot #${cursor + 1}`);
  jump(s, KM.keys.find(k => k.slot === cursor).index);
  cursor = null;
  draw();
}

// ---------- connect, and reconnect when the pad comes back ----------
function wire(d) {
  d.on('down', (kind, index) => { downAt.set(`${kind}:${index}`, Date.now()); });
  d.on('up', (kind, index) => {
    const id = `${kind}:${index}`;
    const held = Date.now() - (downAt.get(id) || Date.now());
    downAt.delete(id);
    const k = kind === 'round'
      ? { index: -1 - index, action: KM.round[index] || 'blank', slot: null }
      : KM.keys[index];
    if (!k) { log(`press on unmapped key ${id}`); return; }
    const where = kind === 'round' ? `round ${index + 1}` : `key ${index + 1} (r${k.row + 1}c${k.col + 1})`;
    log(`press ${where} -> ${k.action}${k.slot !== null ? ` #${k.slot + 1}` : ''}${held > KM.HOLD_MS ? ' HOLD' : ''} ${held}ms`);
    onPress(k, held);
  });
  d.on('knob', scroll);
  d.on('knobPress', pickCursor);
  // Console mode: MOD at init may switch some units; on others the user picks it on the
  // knob. Either way the pad reports the switch and THEN blanks its own screen, so wait for that before waking, clearing and
  // redrawing everything (drawing immediately gets wiped).
  d.on('mode', m => {
    if (m !== 2 || !deck) return;
    log('pad entered Console mode; redrawing in 1s');
    setTimeout(() => {
      if (!deck) return;
      deck.wake();
      deck.clearAll();
      repaintAll();
    }, 1000);
  });
  d.on('disconnected', () => {
    log('pad disconnected; waiting for it to come back');
    try { d.close(); } catch {}
    deck = null;
    lastSent.clear();
    setTimeout(connect, 2000);
  });
}

async function connect() {
  if (deck) return;
  if (!protocol) {
    log('src/protocol.js is missing, so the pad cannot be driven yet');
    return;
  }
  if (!isPresent()) { setTimeout(connect, 3000); return; }
  try {
    const d = new Deck(protocol, log);
    wire(d);                 // before open, so no early event is missed
    await d.open();          // announces the host (CONNECT), then wakes and clears the pad
    deck = d;
    R.setKeySize(d.keyPx);   // brightness and the first clear happen inside open()
    repaintAll();
    refreshAndDraw();
    log(`deck ready: ${d.keyCount} keys at ${d.keyPx}px, slots ${protocol.slotScheme}${protocol.learned ? ', learned input map' : ''}`);
  } catch (e) {
    log(`open failed: ${e.message}`);
    setTimeout(connect, 3000);
  }
}

// ---------- loops ----------
// Animation (working dots, blinking knob pick) and data refresh.
setInterval(() => {
  tick++;
  if (cursor !== null && (Date.now() - cursorAt > 10000 || (cursorSession() || {}).key !== cursorKey)) cursor = null;
  draw();
}, 600);
setInterval(refreshAndDraw, 1500);

async function shutdown() {
  log('shutting down');
  try {
    if (deck) {
      await deck.shutdown();  // back to the pad's idle logo, then sleep the panel
      deck.close();
    }
  } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log(`starting, node ${process.version}`);
connect();
