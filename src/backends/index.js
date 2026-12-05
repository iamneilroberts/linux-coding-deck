// Session backends: where the deck gets its sessions and where its keys go. One is active.
//
// Each module exports create({ cfg, exec, log }) returning exactly this object
// (exec(cmd, args, opts) -> Promise<stdout> is injectable for tests):
//   name                     'herdr-app' | 'herdr' | 'tmux' | 'terminal'
//   available()              sync + cheap: can this backend run here right now?
//   async snapshot()         -> { now, host, records: [], hooks: [Session...] } for store.js
//   async current()          -> target id of the session the user is looking at, or null
//   async focus(target)      bring that session to the front. Throws if unsupported.
//   async keys(target, ...names)  names: 'enter','esc','shift+tab','ctrl+u','ctrl+c'. null = current
//   async prompt(target, text)    type text, then Enter. null = current
//   async agent(target)      -> { status: 'idle'|'working'|'blocked'|'done'|'unknown', sid }
//   async read(target, lines)     recent screen text ('' if unsupported)
//   async newSession(cwd)    start a new agent session. Throws if unsupported.
//   can(target, what)        what: 'focus'|'target'|'read'|'new' -> boolean, per session
//
// A Session: { key (stable per pane/terminal), hostSessionId (= target id), cliSessionId,
//   state: 'working'|'input'|'stopped'|'idle'|'error'|'ended', at, cwd, firstPrompt (title),
//   ctx, transcript, focused }.
const BACKENDS = {
  'herdr-app': require('./herdr-app'),
  herdr: require('./herdr'),
  tmux: require('./tmux'),
  terminal: require('./terminal'),
};

// cfg.backend: 'auto' = herdr-app if the Herdr desktop app answers, else herdr if its server answers, else tmux if a
// server runs, else terminal. herdr-app goes first: it lists what its window shows, while a herdr server can sit in
// the background with sessions nobody is looking at.
function pick(cfg, log = () => {}) {
  const want = cfg.backend || 'auto';
  let b;
  if (want === 'auto') {
    b = ['herdr-app', 'herdr', 'tmux'].map(n => BACKENDS[n].create({ cfg, log })).find(x => x.available())
      || BACKENDS.terminal.create({ cfg, log });
  } else {
    if (!BACKENDS[want]) throw new Error(`unknown backend "${want}" (use auto, herdr-app, herdr, tmux or terminal)`);
    b = BACKENDS[want].create({ cfg, log });
  }
  log(`backend: ${b.name}${want === 'auto' ? ' (auto)' : ''}`);
  return b;
}

module.exports = { pick, BACKENDS };
