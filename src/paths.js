// Where things live, XDG style. CODING_DECK_DIR puts config and state in one folder (tests).
//   config  $XDG_CONFIG_HOME/coding-deck/config.json   (~/.config/coding-deck)
//   state   $XDG_STATE_HOME/coding-deck/               (~/.local/state/coding-deck)
//           deck.log, deck.pid, slots.json, and state/ (one file per agent, from the hook)
// No dependencies: hooks/lib/state.mjs imports this too.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const xdg = (name, fallback) => process.env[name] || path.join(os.homedir(), fallback);
const own = process.env.CODING_DECK_DIR;
const CONFIG_DIR = own || path.join(xdg('XDG_CONFIG_HOME', '.config'), 'coding-deck');
const STATE_DIR = own || path.join(xdg('XDG_STATE_HOME', path.join('.local', 'state')), 'coding-deck');

const DEFAULT_CONFIG = {
  backend: 'auto',          // 'auto' | 'herdr-app' | 'herdr' | 'tmux' | 'terminal'
  herdrSession: '',         // herdr: named session to use (--session); '' = the default one
  agentKind: 'claude',      // herdr: --kind for the New key
  agentCmd: 'claude',       // tmux, herdr-app: command the New key runs in a new window or tab
  newSessionCmd: '',        // terminal: shell command for the New key, {cwd} = folder; '' = no New
  typer: 'auto',            // terminal: 'auto' | 'xdotool' | 'wtype' | 'ydotool' (keys into the focused window)
  voiceCmd: '',             // shell command the Voice button runs; '' = button off
  models: ['opus', 'sonnet', 'haiku'], // what the Model key cycles through (/model <name>)
  handoffCmd: '/handoff',
  clearCmd: '/clear',
  pickupCmd: '/pickup {file}',
  handoffGlob: 'pause-*.md',
  handoffDirs: [],          // extra folders to look for handoff files in (~ is expanded)
  windowHours: 12,          // show sessions active in the last N hours
  projectCount: 5,          // the Project key cycles through at most this many recent projects
  slotCount: 12,            // 6 keys x 2 pages
  ctxWarn: 300000,          // context tokens at which a slot's meter turns orange (time to hand off)
  ctxUrgent: 360000,        // ... and red
  ctxMax: 400000,           // ... and full
  // pad
  brightness: 60,
  modeByte: 0x33,
  keyPx: 96,
  stripPx: 80,
  slotScheme: 'identity',
};

function loadConfig() {
  try { return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'config.json'), 'utf8')) }; } catch { return { ...DEFAULT_CONFIG }; }
}

module.exports = {
  CONFIG_DIR, STATE_DIR,
  CONFIG_FILE: path.join(CONFIG_DIR, 'config.json'),
  HOOK_STATE_DIR: path.join(STATE_DIR, 'state'),
  LOG_FILE: path.join(STATE_DIR, 'deck.log'),
  PID_FILE: path.join(STATE_DIR, 'deck.pid'),
  SLOTS_FILE: path.join(STATE_DIR, 'slots.json'),
  DEFAULT_CONFIG, loadConfig,
};
