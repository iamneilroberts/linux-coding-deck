// herdr backend (herdr.dev, a terminal workspace for coding agents). herdr already tracks
// every agent's state, so `herdr agent list` becomes the snapshot; no hook needed.
// Target ids are herdr pane ids.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defaultExec } = require('./tmux');
const { transcriptPath, contextTokens } = require('../context');

// herdr agent_status -> the hook states store.js understands.
const STATE = { working: 'working', blocked: 'input', done: 'stopped', idle: 'idle', unknown: 'idle' };

function create({ cfg = {}, exec = defaultExec } = {}) {
  const session = cfg.herdrSession ? ['--session', cfg.herdrSession] : [];
  const run = args => exec('herdr', [...session, ...args]);
  // herdr gives no timestamps, so remember when each agent's status last changed.
  const seen = new Map(); // pane_id -> { status, at }

  async function agents() {
    const res = JSON.parse(await run(['agent', 'list']));
    return (res.result && res.result.agents) || [];
  }
  async function current() {
    const a = (await agents()).find(x => x.focused);
    return a ? a.pane_id : null;
  }
  async function pane(t) {
    const p = t || await current();
    if (!p) throw new Error('no focused agent pane in herdr');
    return p;
  }

  return {
    name: 'herdr',
    // The CLI is installed and its server answers.
    available() {
      try {
        const res = JSON.parse(execFileSync('herdr', [...session, 'agent', 'list'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }));
        return !!res.result;
      } catch { return false; }
    },
    async snapshot() {
      const now = Date.now();
      const list = await agents();
      const hooks = list.map(a => {
        const prev = seen.get(a.pane_id);
        if (!prev || prev.status !== a.agent_status) seen.set(a.pane_id, { status: a.agent_status, at: now });
        const sid = (a.agent_session && a.agent_session.value) || '';
        // Only Claude transcripts can be found from a session id; other agents get no meter.
        const transcript = sid && a.agent === 'claude' ? transcriptPath(sid, a.cwd) : null;
        return {
          key: a.pane_id,
          hostSessionId: a.pane_id,
          cliSessionId: sid,
          state: STATE[a.agent_status] || 'idle',
          live: true, // herdr's state is current, not a last event that may be stale
          at: seen.get(a.pane_id).at,
          cwd: a.cwd,
          firstPrompt: a.terminal_title_stripped || '',
          agent: a.agent || '',
          ctx: transcript ? contextTokens(transcript, 'claude') : 0,
          transcript: transcript || '',
          focused: !!a.focused,
        };
      });
      for (const p of seen.keys()) if (!list.some(a => a.pane_id === p)) seen.delete(p);
      return { now, host: 'herdr', records: [], hooks };
    },
    current,
    focus: t => run(['agent', 'focus', t]),
    // herdr's key names are the interface's names.
    keys: async (t, ...names) => run(['agent', 'send-keys', await pane(t), ...names]),
    // Types the text and presses Enter; herdr refuses (agent_blocked) while a dialog is open.
    prompt: async (t, text) => run(['agent', 'prompt', await pane(t), text]),
    async agent(t) {
      const a = (await agents()).find(x => x.pane_id === t);
      if (!a) throw new Error('the pane is gone');
      return { status: a.agent_status, sid: (a.agent_session && a.agent_session.value) || '' };
    },
    read: (t, lines) => run(['agent', 'read', t, '--lines', String(lines)]),
    // A new pane beside the focused one, then the agent in it.
    async newSession(cwd) {
      const res = JSON.parse(await run(['pane', 'split', '--direction', 'right', '--cwd', cwd, '--no-focus']));
      const id = res.result && res.result.pane && res.result.pane.pane_id;
      if (!id) throw new Error('herdr pane split returned no pane id');
      const name = `${path.basename(cwd) || 'agent'}-${Date.now().toString(36).slice(-4)}`;
      await exec('herdr', [...session, 'agent', 'start', name, '--kind', cfg.agentKind || 'claude', '--pane', id], { timeout: 40000 })
        // Started but stopped on a dialog (e.g. folder trust): it is running, its slot shows it waiting.
        .catch(e => { if (!/agent_not_ready/.test(e.message)) throw e; });
    },
    can: () => true,
  };
}

module.exports = { create };
