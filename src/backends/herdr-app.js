// herdr-app backend: the Herdr desktop app, not the `herdr` command-line program (see herdr.js).
// The two keep separate session lists. The app has two CLIs: `herdr-app` (the window: focus,
// tabs) and `hc` (the terminals: keys, text, screen). Its `herdr-app ls` is the snapshot; no hook
// needed. Target ids are terminal addresses (t7).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defaultExec } = require('./tmux');
const { transcriptPath, contextTokens } = require('../context');

// herdr-app status -> the hook states store.js understands.
const STATE = { working: 'working', blocked: 'input', done: 'stopped', error: 'stopped', idle: 'idle', unknown: 'idle' };

function create({ cfg = {}, exec = defaultExec, home = os.homedir(), proc = '/proc' } = {}) {
  const app = args => exec('herdr-app', args);
  const hc = args => exec('hc', args);
  // The app gives no timestamps, so remember when each agent's status last changed.
  const seen = new Map(); // terminal -> { status, at }
  const info = new Map(); // terminal -> { at, data } from `hc get`, cached so a poll does not spawn one per agent
  const pidTerm = new Map(); // pid -> terminal (a pid's environment never changes)

  async function terminalInfo(t) {
    const hit = info.get(t);
    if (hit && Date.now() - hit.at < 10000) return hit.data;
    let data = hit ? hit.data : {};
    try { data = JSON.parse(await hc(['get', t, '--json'])); } catch {}
    info.set(t, { at: Date.now(), data });
    return data;
  }

  // The app knows no Claude session id. Each running claude writes ~/.claude/sessions/<pid>.json and
  // has HC_TERMINAL_ID in its environment: per terminal, the newest process that is not Ctrl+Z'd.
  function sessionsByTerminal() {
    const dir = path.join(home, '.claude', 'sessions');
    const best = new Map();
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch {}
    for (const f of files) {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (fs.readFileSync(path.join(proc, String(s.pid), 'stat'), 'utf8').replace(/^.*\) /, '')[0] === 'T') continue;
        if (!pidTerm.has(s.pid)) {
          const env = fs.readFileSync(path.join(proc, String(s.pid), 'environ'), 'utf8').split('\0').find(e => e.startsWith('HC_TERMINAL_ID='));
          pidTerm.set(s.pid, env ? env.slice(15) : null);
        }
        const t = pidTerm.get(s.pid);
        if (t && (!best.has(t) || s.startedAt > best.get(t).startedAt)) best.set(t, s);
      } catch {} // no such pid, unreadable or half-written file
    }
    return best;
  }

  async function agents() {
    const [ls, st] = await Promise.all([app(['ls']).then(JSON.parse), app(['status']).then(JSON.parse)]);
    const list = [];
    for (const sp of ls.spaces) for (const tab of sp.tabs) for (const t of tab.terminals) {
      if (t.app) list.push({ id: t.terminal, status: t.status || 'idle', app: t.app, tabName: tab.name, focused: t.terminal === st.agent });
    }
    return list;
  }
  async function current() {
    return JSON.parse(await app(['status'])).agent || null;
  }
  async function target(t) {
    const id = t || await current();
    if (!id) throw new Error('no focused agent in the Herdr app');
    return id;
  }

  return {
    name: 'herdr-app',
    // The CLI is installed and the app answers with at least one space.
    available() {
      try {
        const res = JSON.parse(execFileSync('herdr-app', ['ls'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }));
        return Array.isArray(res.spaces) && res.spaces.length > 0;
      } catch { return false; }
    },
    async snapshot() {
      const now = Date.now();
      const list = await agents();
      const sessions = sessionsByTerminal();
      const hooks = await Promise.all(list.map(async a => {
        const prev = seen.get(a.id);
        if (!prev || prev.status !== a.status) seen.set(a.id, { status: a.status, at: now });
        const [i, s] = [await terminalInfo(a.id), sessions.get(a.id)];
        const sid = s ? s.sessionId : '';
        const cwd = (s && s.cwd) || i.cwd;
        const transcript = sid ? transcriptPath(sid, cwd) : null;
        return {
          key: a.id,
          hostSessionId: a.id,
          cliSessionId: sid,
          state: STATE[a.status] || 'idle',
          live: true, // the app's state is current, not a last event that may be stale
          at: seen.get(a.id).at,
          cwd,
          firstPrompt: i.title || a.tabName || '',
          agent: a.app === 'claude-code' ? 'claude' : a.app,
          ctx: transcript ? contextTokens(transcript, 'claude') : 0,
          transcript: transcript || '',
          focused: a.focused,
        };
      }));
      for (const t of seen.keys()) if (!list.some(a => a.id === t)) seen.delete(t);
      return { now, host: 'herdr-app', records: [], hooks };
    },
    current,
    focus: t => app(['do', 'agent.focus', '--terminal', t]),
    keys: async (t, ...names) => hc(['keys', await target(t), ...names]),
    // Pastes the text and presses Enter; hc refuses while a dialog is open (no --force).
    prompt: async (t, text) => hc(['send', await target(t), text]),
    async agent(t) {
      const a = (await agents()).find(x => x.id === t);
      if (!a) throw new Error('the terminal is gone');
      const s = sessionsByTerminal().get(t);
      return { status: a.status, sid: s ? s.sessionId : '' };
    },
    read: (t, lines) => hc(['read', t, '--lines', String(lines)]),
    // A new tab running the agent; what is shown does not change. agentCmd is split on spaces into argv.
    newSession: cwd => app(['do', 'tab.new', '--name', path.basename(cwd) || 'agent', '--folder', cwd,
      '--argv', JSON.stringify((cfg.agentCmd || 'claude').trim().split(/\s+/)), '--focus', 'false']),
    can: () => true,
  };
}

module.exports = { create };
