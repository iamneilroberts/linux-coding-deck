// tmux backend. Sessions are the deck hook's states for panes that still exist, plus panes
// running claude or codex that have no hook state yet. Target ids are the state-file keys,
// tmux_<socket name>_<pane id>, so a pane keeps its slot across /clear.
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const hookstate = require('./hookstate');

const KEYS = { enter: 'Enter', esc: 'Escape', 'shift+tab': 'BTab', 'ctrl+u': 'C-u', 'ctrl+c': 'C-c' };
const AGENTS = /^(claude|codex)$/;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 5000, ...opts }, (err, out) => (err ? reject(err) : resolve(String(out))));
  });
}

const defaultSocket = () => path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, 'default');
// Same naming as keyFor() in hooks/lib/state.mjs.
const keyOf = (socket, pane) => `tmux_${path.basename(socket).replace(/[^\w.%-]/g, '_')}_${pane.replace(/[^\w.%-]/g, '_')}`;
// $TMUX is "socket,server pid,session".
const fromLocator = loc => ({ socket: String(loc.tmux || '').split(',')[0] || defaultSocket(), pane: loc.tmuxPane });

// Pane operations on { socket, pane }. terminal.js reuses these for panes inside tmux.
function paneOps(exec) {
  const tmux = (socket, ...a) => exec('tmux', ['-S', socket, ...a]);
  return {
    tmux,
    async focus({ socket, pane }) {
      // Switch the most recently used client (if any is attached) to the pane's session.
      const clients = await tmux(socket, 'list-clients', '-F', '#{client_activity}\t#{client_name}').catch(() => '');
      const last = clients.split('\n').filter(Boolean).map(l => l.split('\t')).sort((a, b) => b[0] - a[0])[0];
      if (last) await tmux(socket, 'switch-client', '-c', last[1], '-t', pane);
      await tmux(socket, 'select-window', '-t', pane);
      await tmux(socket, 'select-pane', '-t', pane);
    },
    async keys({ socket, pane }, ...names) {
      const k = names.map(n => { if (!KEYS[n]) throw new Error(`unknown key ${n}`); return KEYS[n]; });
      await tmux(socket, 'send-keys', '-t', pane, ...k);
    },
    // Text literally, then Enter as its own call: Enter inside the same paste can be dropped.
    async prompt({ socket, pane }, text) {
      await tmux(socket, 'send-keys', '-t', pane, '-l', '--', text);
      await sleep(150);
      await tmux(socket, 'send-keys', '-t', pane, 'Enter');
    },
    read: ({ socket, pane }, lines) => tmux(socket, 'capture-pane', '-p', '-t', pane, '-S', `-${lines}`),
  };
}

function create({ cfg = {}, exec = defaultExec } = {}) {
  const ops = paneOps(exec);
  const targets = new Map();   // key -> { socket, pane }
  const firstSeen = new Map(); // key -> when a hook-less agent pane was first listed
  let sockets = new Set([defaultSocket()]);

  const where = t => {
    const loc = targets.get(t);
    if (!loc) throw new Error(`unknown tmux target ${t}`);
    return loc;
  };

  // Every process's name and children, from one ps call.
  async function processTree() {
    const comm = new Map();
    const kids = new Map();
    for (const line of (await exec('ps', ['-e', '-o', 'pid=,ppid=,comm='])).split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) continue;
      comm.set(m[1], m[3]);
      if (!kids.has(m[2])) kids.set(m[2], []);
      kids.get(m[2]).push(m[1]);
    }
    return { comm, kids };
  }
  // The pane's own process (`tmux new-window claude`) or one under its shell.
  const runsAgent = (tree, pid, depth = 0) => AGENTS.test(tree.comm.get(pid) || '')
    || (depth < 6 && (tree.kids.get(pid) || []).some(c => runsAgent(tree, c, depth + 1)));

  async function lastClient() {
    let best = null;
    for (const socket of sockets) {
      const out = await ops.tmux(socket, 'list-clients', '-F', '#{client_activity}\t#{pane_id}').catch(() => '');
      for (const [at, pane] of out.split('\n').filter(Boolean).map(l => l.split('\t'))) {
        if (!best || Number(at) > best.at) best = { at: Number(at), socket, pane };
      }
    }
    return best;
  }

  async function current() {
    const c = await lastClient();
    if (!c) return null;
    const key = keyOf(c.socket, c.pane);
    targets.set(key, { socket: c.socket, pane: c.pane });
    return key;
  }
  async function resolve(t) {
    const k = t || await current();
    if (!k) throw new Error('no attached tmux client');
    return where(k);
  }

  return {
    name: 'tmux',
    available() {
      try { execFileSync('tmux', ['-S', defaultSocket(), 'list-sessions'], { stdio: 'ignore', timeout: 3000 }); return true; } catch { return false; }
    },
    async snapshot() {
      const now = Date.now();
      const hooks = new Map(hookstate.read().filter(s => s.locator.tmuxPane).map(s => [s.key, s]));
      sockets = new Set([defaultSocket(), ...[...hooks.values()].map(s => fromLocator(s.locator).socket)]);
      let kids = null;
      const out = [];
      for (const socket of sockets) {
        let list;
        try { list = await ops.tmux(socket, 'list-panes', '-a', '-F', '#{pane_id}\t#{pane_pid}\t#{pane_current_path}'); } catch { continue; } // no server there
        for (const [pane, pid, cwd] of list.split('\n').filter(Boolean).map(l => l.split('\t'))) {
          const key = keyOf(socket, pane);
          targets.set(key, { socket, pane });
          if (hooks.has(key)) { out.push(hooks.get(key)); continue; }
          kids = kids || await processTree();
          if (!runsAgent(kids, pid)) continue;
          if (!firstSeen.has(key)) firstSeen.set(key, now);
          out.push({ key, hostSessionId: key, cliSessionId: '', state: 'idle', at: firstSeen.get(key), cwd, firstPrompt: path.basename(cwd), ctx: 0, transcript: '', focused: false });
        }
      }
      return { now, host: 'tmux', records: [], hooks: out };
    },
    current,
    focus: async t => ops.focus(where(t)),
    keys: async (t, ...names) => ops.keys(await resolve(t), ...names),
    prompt: async (t, text) => ops.prompt(await resolve(t), text),
    async agent(t) {
      if (hookstate.readFile(t)) return hookstate.agent(t);
      where(t);
      return { status: 'idle', sid: '' };
    },
    read: async (t, lines) => ops.read(where(t), lines),
    async newSession(cwd) {
      const c = await lastClient();
      await ops.tmux(c ? c.socket : defaultSocket(), 'new-window', '-c', cwd, cfg.agentCmd || 'claude');
    },
    can: () => true,
  };
}

module.exports = { create, paneOps, fromLocator, defaultExec, KEYS };
