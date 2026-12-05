// herdr-app backend: argv and session lookup through an injected exec and fake ~/.claude + /proc dirs.
// Nothing is run and the real ~/.claude is never read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const herdrApp = require('../src/backends/herdr-app');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deckhapp-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const term = (terminal, app, status) => ({ terminal, pane: 'p' + terminal, status, app, name: null, sub_agents: [] });
const LS = { spaces: [{ id: 'sp1', name: 'work', active: true, tabs: [
  { id: 'tb1', name: 'api', active: true, terminals: [term('t7', 'claude-code', 'working'), term('t8', null, null)] },
  { id: 'tb2', name: 'docs', active: false, terminals: [term('t9', 'codex', 'blocked')] },
] }], recent: [] };

// A fresh home + proc per test. procs: pid -> { term, state, startedAt }.
function fixture(procs = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'f-'));
  const home = path.join(dir, 'home'), proc = path.join(dir, 'proc');
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  for (const [pid, p] of Object.entries(procs)) {
    fs.writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`),
      JSON.stringify({ pid: +pid, sessionId: p.sid, cwd: '/w/' + p.sid, startedAt: p.startedAt }));
    if (p.noProc) continue;
    fs.mkdirSync(path.join(proc, pid), { recursive: true });
    fs.writeFileSync(path.join(proc, pid, 'stat'), `${pid} (claude) ${p.state || 'S'} 1 1`);
    fs.writeFileSync(path.join(proc, pid, 'environ'), `A=b\0HC_TERMINAL_ID=${p.term}\0`);
  }
  return { home, proc };
}
function backend({ procs, ls = LS, status = { agent: 't7' }, get = {}, cfg = {} } = {}) {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'herdr-app' && args[0] === 'ls') return JSON.stringify(ls);
    if (cmd === 'herdr-app' && args[0] === 'status') return JSON.stringify(status);
    if (cmd === 'hc' && args[0] === 'get') {
      if (!get[args[1]]) throw new Error('hc get failed');
      return JSON.stringify(get[args[1]]);
    }
    return '';
  };
  const fx = fixture(procs);
  const b = herdrApp.create({ cfg, exec, ...fx });
  return { b, calls, home: fx.home, acted: () => calls.filter(c => !(c[1][0] === 'ls' || c[1][0] === 'status' || c[1][0] === 'get')) };
}

test('snapshot lists only terminals with an app, marks the focused one, title falls back to the tab name', async () => {
  const { b } = backend({ get: { t7: { title: 'fix the build', cwd: '/w/api' } } });
  const s = await b.snapshot();
  assert.strictEqual(s.host, 'herdr-app');
  assert.deepStrictEqual(s.hooks.map(h => [h.key, h.agent, h.focused, h.firstPrompt, h.live]), [
    ['t7', 'claude', true, 'fix the build', true],
    ['t9', 'codex', false, 'docs', true],
  ]);
  assert.strictEqual(s.hooks[0].cwd, '/w/api');
});

test('session lookup: newest non-suspended process per terminal; ignores .key files and pids with no /proc entry', async () => {
  const { b, home } = backend({ procs: {
    10: { sid: 'old', term: 't7', startedAt: 100 },
    11: { sid: 'new', term: 't7', startedAt: 200 },
    12: { sid: 'suspended', term: 't7', startedAt: 300, state: 'T' },
    13: { sid: 'gone', term: 't7', startedAt: 400, noProc: true },
    14: { sid: 'codexsid', term: 't9', startedAt: 50 },
  } });
  fs.writeFileSync(path.join(home, '.claude', 'sessions', '11.key'), 'not json');
  const s = await b.snapshot();
  assert.deepStrictEqual(s.hooks.map(h => [h.key, h.cliSessionId]), [['t7', 'new'], ['t9', 'codexsid']]);
  assert.strictEqual(s.hooks[0].cwd, '/w/new');
  assert.strictEqual(s.hooks[0].ctx, 0); // fake sid, no transcript
});

test('status mapping: null idle, blocked input, done and error stopped', async () => {
  const mk = (t, status) => term(t, 'claude-code', status);
  const ls = { spaces: [{ tabs: [{ name: 'x', terminals: [mk('t1', null), mk('t2', 'blocked'), mk('t3', 'done'), mk('t4', 'error'), mk('t5', 'working')] }] }] };
  const s = await backend({ ls, status: {} }).b.snapshot();
  assert.deepStrictEqual(s.hooks.map(h => h.state), ['idle', 'input', 'stopped', 'stopped', 'working']);
  assert.ok(s.hooks.every(h => !h.focused));
});

test('focus, read and newSession produce exactly these argv', async () => {
  const { b, acted } = backend({ cfg: { agentCmd: 'claude --foo' } });
  await b.focus('t7');
  await b.read('t7', 40);
  await b.newSession('/home/me/proj');
  assert.deepStrictEqual(acted(), [
    ['herdr-app', ['do', 'agent.focus', '--terminal', 't7']],
    ['hc', ['read', 't7', '--lines', '40']],
    ['herdr-app', ['do', 'tab.new', '--name', 'proj', '--folder', '/home/me/proj', '--argv', '["claude","--foo"]', '--focus', 'false']],
  ]);
});

test('keys and prompt: a null target goes to the focused agent; none focused throws', async () => {
  const { b, acted } = backend();
  await b.keys(null, 'esc', 'enter');
  await b.prompt(null, 'hi');
  await b.prompt('t9', 'yo');
  assert.deepStrictEqual(acted(), [
    ['hc', ['keys', 't7', 'esc', 'enter']],
    ['hc', ['send', 't7', 'hi']],
    ['hc', ['send', 't9', 'yo']],
  ]);
  const none = backend({ status: { agent: null } });
  await assert.rejects(none.b.keys(null, 'enter'), /no focused agent in the Herdr app/);
  await assert.rejects(none.b.prompt(null, 'x'), /no focused agent/);
  assert.deepStrictEqual(none.acted(), []);
  assert.strictEqual(await none.b.current(), null);
});

test('agent() returns status and sid, and throws for a missing terminal', async () => {
  const { b } = backend({ procs: { 10: { sid: 'abc', term: 't7', startedAt: 1 } } });
  assert.deepStrictEqual(await b.agent('t7'), { status: 'working', sid: 'abc' });
  assert.deepStrictEqual(await b.agent('t9'), { status: 'blocked', sid: '' });
  await assert.rejects(b.agent('t99'), /the terminal is gone/);
});

test('hc get is not called again within the 10 s cache window, even when it failed', async () => {
  const { b, calls } = backend({ get: { t7: { title: 'a' } } });
  await b.snapshot();
  await b.snapshot();
  const gets = calls.filter(c => c[0] === 'hc' && c[1][0] === 'get').map(c => c[1][1]);
  assert.deepStrictEqual(gets, ['t7', 't9']);
});
