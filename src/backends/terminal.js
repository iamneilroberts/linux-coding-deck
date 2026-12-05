// terminal backend: agents in any terminal emulator (VS Code's integrated terminal included),
// tracked by the deck hook. Each session gets a driver from where the hook ran:
//   tmux pane          -> tmux (same calls as the tmux backend)
//   kitty + listen_on  -> `kitten @` remote control (needs allow_remote_control in kitty.conf)
//   WezTerm pane       -> `wezterm cli`
//   anything else      -> typed: keystrokes synthesised into whatever window has OS focus
//
// UNTESTED ON REAL TERMINALS: the kitty, WezTerm, xdotool, wtype and ydotool calls are built
// from their documented syntax only. Only their argv has been checked (inject `exec`).
const fs = require('node:fs');
const path = require('node:path');
const hookstate = require('./hookstate');
const tmux = require('./tmux');

// Bytes a terminal receives for each key name.
const BYTES = { enter: '\r', esc: '\x1b', 'shift+tab': '\x1b[Z', 'ctrl+u': '\x15', 'ctrl+c': '\x03' };
// Per typer: argv for one key, and for a run of text.
const TYPERS = {
  xdotool: {
    key: k => ['xdotool', ['key', '--clearmodifiers', { enter: 'Return', esc: 'Escape', 'shift+tab': 'shift+Tab', 'ctrl+u': 'ctrl+u', 'ctrl+c': 'ctrl+c' }[k]]],
    text: t => ['xdotool', ['type', '--clearmodifiers', '--', t]],
  },
  wtype: {
    key: k => ['wtype', { enter: ['-k', 'Return'], esc: ['-k', 'Escape'], 'shift+tab': ['-M', 'shift', '-k', 'Tab', '-m', 'shift'], 'ctrl+u': ['-M', 'ctrl', '-k', 'u', '-m', 'ctrl'], 'ctrl+c': ['-M', 'ctrl', '-k', 'c', '-m', 'ctrl'] }[k]],
    text: t => ['wtype', [t]],
  },
  // Linux input event codes, key:1 = press, key:0 = release.
  ydotool: {
    key: k => ['ydotool', ['key', ...{ enter: ['28:1', '28:0'], esc: ['1:1', '1:0'], 'shift+tab': ['42:1', '15:1', '15:0', '42:0'], 'ctrl+u': ['29:1', '22:1', '22:0', '29:0'], 'ctrl+c': ['29:1', '46:1', '46:0', '29:0'] }[k]]],
    text: t => ['ydotool', ['type', t]],
  },
};
const NO_TYPER = 'no typer available — run agents in tmux, kitty with remote control, or WezTerm';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${String(s).replace(/'/g, "'\\''")}'`;

function driverOf(loc) {
  if (loc.tmuxPane) return 'tmux';
  if (loc.kittyWindow && loc.kittyListenOn) return 'kitty';
  if (loc.weztermPane) return 'wezterm';
  return 'typed';
}

function create({ cfg = {}, exec = tmux.defaultExec, log = () => {}, env = process.env } = {}) {
  const ops = tmux.paneOps(exec);
  const sessions = new Map(); // key -> session, from the last snapshot
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY;
  const gnome = /gnome/i.test(env.XDG_CURRENT_DESKTOP || '');
  const has = bin => String(env.PATH || '').split(':').some(d => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });
  const ydotoolSocket = () => [env.YDOTOOL_SOCKET, '/tmp/.ydotool_socket', env.XDG_RUNTIME_DIR && path.join(env.XDG_RUNTIME_DIR, '.ydotool_socket')]
    .some(p => p && fs.existsSync(p));

  // auto: xdotool on X11. On Wayland: ydotool if its daemon is up, else wtype unless the
  // compositor is GNOME (Mutter lacks the virtual-keyboard protocol wtype needs), else none.
  let warned = false;
  function typer() {
    let t = cfg.typer && cfg.typer !== 'auto' ? cfg.typer : null;
    if (!t && !wayland && env.DISPLAY && has('xdotool')) t = 'xdotool';
    if (!t && wayland && has('ydotool') && ydotoolSocket()) t = 'ydotool';
    if (!t && wayland && !gnome && has('wtype')) t = 'wtype';
    if (TYPERS[t]) return TYPERS[t];
    if (!warned) { warned = true; log(`terminal: ${NO_TYPER}`); }
    throw new Error(NO_TYPER);
  }
  const typeKeys = names => names.reduce((p, n) => p.then(() => exec(...typer().key(n))), Promise.resolve());

  const loc = t => {
    if (!sessions.has(t)) throw new Error(`unknown session ${t}`);
    return sessions.get(t).locator;
  };
  const kitty = (l, ...a) => exec('kitten', ['@', '--to', l.kittyListenOn, ...a]);
  const wez = (l, ...a) => exec('wezterm', ['cli', ...a], l.weztermSocket ? { env: { ...env, WEZTERM_UNIX_SOCKET: l.weztermSocket } } : {});
  const send = {
    kitty: (l, bytes) => kitty(l, 'send-text', '--match', `id:${l.kittyWindow}`, bytes),
    wezterm: (l, bytes) => wez(l, 'send-text', '--pane-id', l.weztermPane, '--no-paste', bytes),
  };
  const canFocusTyped = l => l.termProgram === 'vscode' || (!wayland && !!l.windowId && has('xdotool'));

  return {
    name: 'terminal',
    available: () => true,
    async snapshot() {
      const hooks = hookstate.read();
      sessions.clear();
      for (const s of hooks) sessions.set(s.key, s);
      return { now: Date.now(), host: 'terminal', records: [], hooks };
    },
    // Which terminal has OS focus is unknown, so untargeted keys are typed into it.
    current: async () => null,
    async focus(t) {
      const l = loc(t);
      const d = driverOf(l);
      if (d === 'tmux') return ops.focus(tmux.fromLocator(l));
      if (d === 'kitty') return kitty(l, 'focus-window', '--match', `id:${l.kittyWindow}`);
      if (d === 'wezterm') return wez(l, 'activate-pane', '--pane-id', l.weztermPane);
      if (l.termProgram === 'vscode') return exec('code', [sessions.get(t).cwd || '.']);
      if (canFocusTyped(l)) return exec('xdotool', ['windowactivate', l.windowId]);
      throw new Error('cannot focus this terminal; run agents in tmux, kitty with remote control, or WezTerm');
    },
    async keys(t, ...names) {
      if (names.some(n => !BYTES[n])) throw new Error(`unknown key in ${names}`);
      if (!t) return typeKeys(names);
      const l = loc(t);
      const d = driverOf(l);
      if (d === 'tmux') return ops.keys(tmux.fromLocator(l), ...names);
      if (d === 'typed') throw new Error('typed sessions cannot be targeted');
      for (const n of names) await send[d](l, BYTES[n]);
    },
    async prompt(t, text) {
      if (!t) {
        const ty = typer();
        await exec(...ty.text(text));
        await sleep(150);
        return exec(...ty.key('enter'));
      }
      const l = loc(t);
      const d = driverOf(l);
      if (d === 'tmux') return ops.prompt(tmux.fromLocator(l), text);
      if (d === 'typed') throw new Error('typed sessions cannot be targeted');
      await send[d](l, text);
      await sleep(150);
      await send[d](l, BYTES.enter);
    },
    agent: async t => hookstate.agent(t),
    read: async (t, lines) => (driverOf(loc(t)) === 'tmux' ? ops.read(tmux.fromLocator(loc(t)), lines) : ''),
    async newSession(cwd) {
      if (!cfg.newSessionCmd) throw new Error('set newSessionCmd in config.json to start sessions from the deck');
      await exec('sh', ['-c', `${cfg.newSessionCmd.replace(/\{cwd\}/g, quote(cwd))} >/dev/null 2>&1 &`]);
    },
    can(t, what) {
      const l = sessions.has(t) && sessions.get(t).locator;
      if (what === 'new') return !!cfg.newSessionCmd;
      if (!l) return false;
      const d = driverOf(l);
      if (what === 'focus') return d !== 'typed' || canFocusTyped(l);
      if (what === 'target') return d !== 'typed';
      if (what === 'read') return d === 'tmux';
      return false;
    },
  };
}

module.exports = { create, driverOf, TYPERS, BYTES, NO_TYPER };
