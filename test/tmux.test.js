// tmux backend against a real, private tmux server (own socket name, own TMUX_TMPDIR).
// The pane runs a fake agent that reports SessionStart through the real hook, then echoes its input.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const hasTmux = spawnSync('tmux', ['-V']).status === 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decktmux-'));
const name = `decktest-${process.pid}`;
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, TERM: 'xterm-256color', CLAUDE_CODE_ENTRYPOINT: 'cli',
  TMUX_TMPDIR: path.join(tmp, 't'), CODING_DECK_DIR: path.join(tmp, 'deck'),
};
fs.mkdirSync(env.TMUX_TMPDIR);
Object.assign(process.env, { TMUX_TMPDIR: env.TMUX_TMPDIR, CODING_DECK_DIR: env.CODING_DECK_DIR });
delete process.env.TMUX; delete process.env.TMUX_PANE;
const tm = (...a) => execFileSync('tmux', ['-L', name, ...a], { env }).toString();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; }
  return fn();
}

let b, t;
test.before(async () => {
  if (!hasTmux) return;
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const hook = path.join(__dirname, '..', 'hooks', 'deck-hook.mjs');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash
echo '{"session_id":"fake-1","hook_event_name":"SessionStart","cwd":"'"$PWD"'"}' | '${process.execPath}' '${hook}'
while :; do if IFS= read -r line; then printf 'GOT[%q]\\n' "$line"; else sleep 0.1; fi; done
`, { mode: 0o755 });
  tm('new-session', '-d', '-s', 'main', '-x', '120', '-y', '30', '-c', tmp, path.join(bin, 'claude'));
  t = `tmux_${name}_%0`;
  await until(() => fs.existsSync(path.join(env.CODING_DECK_DIR, 'state', `${t}.json`)));
  b = require('../src/backends/tmux').create({ cfg: {} });
});
test.after(() => {
  if (hasTmux) spawnSync('tmux', ['-L', name, 'kill-server'], { env });
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('snapshot lists the hooked pane under its socket and pane id', { skip: !hasTmux && 'tmux not installed' }, async () => {
  const s = (await b.snapshot()).hooks.find(h => h.key === t);
  assert.ok(s, `no session ${t}`);
  assert.deepStrictEqual([s.state, s.cliSessionId, s.hostSessionId], ['idle', 'fake-1', t]);
  assert.deepStrictEqual(await b.agent(t), { status: 'idle', sid: 'fake-1' });
});

test('prompt and keys arrive in the pane, read returns them', { skip: !hasTmux && 'tmux not installed' }, async () => {
  await b.prompt(t, 'hello deck');
  await b.keys(t, 'shift+tab', 'enter');
  const screen = await until(async () => { const s = await b.read(t, 50); return s.includes("GOT[$'\\E[Z']") && s; });
  assert.ok(screen.includes('GOT[hello\\ deck]'), screen);
  assert.ok(screen.includes("GOT[$'\\E[Z']"), screen);
});

test('focus selects the pane\'s window and pane', { skip: !hasTmux && 'tmux not installed' }, async () => {
  tm('new-window', '-t', 'main'); // now the active window
  await b.focus(t);
  const active = tm('list-panes', '-a', '-F', '#{pane_id} #{window_active}#{pane_active}').split('\n');
  assert.ok(active.includes('%0 11'), active.join(' | '));
});
