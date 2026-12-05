// terminal backend: the argv each driver builds, through an injected exec. Nothing is run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deckterm-'));
process.env.CODING_DECK_DIR = tmp;
const terminal = require('../src/backends/terminal');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// One live session per driver.
const LOCS = {
  tmux_default_2: { tmux: '/tmp/tmux-1000/default,1,0', tmuxPane: '%2' },
  kitty_k_3: { kittyWindow: '3', kittyListenOn: 'unix:/tmp/kitty-k' },
  wezterm_5: { weztermPane: '5', weztermSocket: '/run/wez/sock' },
  tty_pts_4: { windowId: '0x1', tty: 'pts-4' },
};
fs.mkdirSync(path.join(tmp, 'state'));
for (const [key, locator] of Object.entries(LOCS)) {
  fs.writeFileSync(path.join(tmp, 'state', `${key}.json`), JSON.stringify({ key, locator, pid: process.pid, at: Date.now(), state: 'idle', cwd: '/w' }));
}
// A PATH where only the named programs "exist" (empty files; exec is injected, so never run).
function pathWith(...bins) {
  const d = fs.mkdtempSync(path.join(tmp, 'bin-'));
  for (const b of bins) fs.writeFileSync(path.join(d, b), '', { mode: 0o755 });
  return d;
}
async function backend(cfg = {}, env = { PATH: pathWith() }) {
  const calls = [];
  const b = terminal.create({ cfg, env, exec: async (cmd, args, opts) => { calls.push(opts ? [cmd, args, opts] : [cmd, args]); return ''; } });
  await b.snapshot();
  return { b, calls };
}

test('tmux pane: send-keys on the locator\'s socket', async () => {
  const { b, calls } = await backend();
  await b.prompt('tmux_default_2', 'hi');
  await b.keys('tmux_default_2', 'esc');
  const S = ['tmux', ['-S', '/tmp/tmux-1000/default', 'send-keys', '-t', '%2']];
  assert.deepStrictEqual(calls, [
    [S[0], [...S[1], '-l', '--', 'hi']], [S[0], [...S[1], 'Enter']], [S[0], [...S[1], 'Escape']],
  ]);
});

test('kitty: kitten @ send-text and focus-window by window id', async () => {
  const { b, calls } = await backend();
  await b.keys('kitty_k_3', 'enter');
  await b.focus('kitty_k_3');
  const K = ['@', '--to', 'unix:/tmp/kitty-k'];
  assert.deepStrictEqual(calls, [
    ['kitten', [...K, 'send-text', '--match', 'id:3', '\r']],
    ['kitten', [...K, 'focus-window', '--match', 'id:3']],
  ]);
});

test('wezterm: wezterm cli send-text --no-paste on the pane\'s socket', async () => {
  const { b, calls } = await backend();
  await b.prompt('wezterm_5', 'hi');
  await b.focus('wezterm_5');
  assert.deepStrictEqual(calls.map(c => [c[0], c[1]]), [
    ['wezterm', ['cli', 'send-text', '--pane-id', '5', '--no-paste', 'hi']],
    ['wezterm', ['cli', 'send-text', '--pane-id', '5', '--no-paste', '\r']],
    ['wezterm', ['cli', 'activate-pane', '--pane-id', '5']],
  ]);
  assert.strictEqual(calls[0][2].env.WEZTERM_UNIX_SOCKET, '/run/wez/sock');
});

test('typed on X11: untargeted text via xdotool, focus by WINDOWID, never targeted', async () => {
  const { b, calls } = await backend({}, { PATH: pathWith('xdotool'), DISPLAY: ':0' });
  assert.strictEqual(b.can('tty_pts_4', 'target'), false);
  await assert.rejects(b.prompt('tty_pts_4', 'hi'));
  await b.prompt(null, 'hi');
  await b.focus('tty_pts_4');
  assert.deepStrictEqual(calls, [
    ['xdotool', ['type', '--clearmodifiers', '--', 'hi']],
    ['xdotool', ['key', '--clearmodifiers', 'Return']],
    ['xdotool', ['windowactivate', '0x1']],
  ]);
});

test('typed: wtype and ydotool key argv', async () => {
  const w = await backend({ typer: 'wtype' });
  await w.b.keys(null, 'shift+tab', 'ctrl+c');
  assert.deepStrictEqual(w.calls, [['wtype', ['-M', 'shift', '-k', 'Tab', '-m', 'shift']], ['wtype', ['-M', 'ctrl', '-k', 'c', '-m', 'ctrl']]]);
  const y = await backend({ typer: 'ydotool' });
  await y.b.keys(null, 'enter');
  assert.deepStrictEqual(y.calls, [['ydotool', ['key', '28:1', '28:0']]]);
});

test('typer auto on GNOME Wayland without ydotool: no typer, clear error', async () => {
  const { b, calls } = await backend({}, { PATH: pathWith('wtype'), WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' });
  await assert.rejects(b.keys(null, 'enter'), { message: terminal.NO_TYPER });
  assert.deepStrictEqual(calls, []);
});

test('newSession runs newSessionCmd with the folder shell-quoted', async () => {
  const { b, calls } = await backend({ newSessionCmd: 'kitty --directory {cwd}' });
  await b.newSession("/w/it's");
  assert.deepStrictEqual(calls, [['sh', ['-c', "kitty --directory '/w/it'\\''s' >/dev/null 2>&1 &"]]]);
});
