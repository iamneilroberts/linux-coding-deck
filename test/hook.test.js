// The real hooks/deck-hook.mjs as a child process, events on stdin, state in a temp CODING_DECK_DIR.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'deck-hook.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckhook-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// A pane in a tmux server whose socket is named "decksock": the file key is tmux_decksock_%7.
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, CODING_DECK_DIR: dir,
  CLAUDE_CODE_ENTRYPOINT: 'cli', TMUX: '/tmp/fake/decksock,123,0', TMUX_PANE: '%7',
};
const stateDir = path.join(dir, 'state');
const file = path.join(stateDir, 'tmux_decksock_%7.json');

function hook(input) {
  const r = spawnSync(process.execPath, [HOOK], { env, input: typeof input === 'string' ? input : JSON.stringify(input) });
  assert.strictEqual(r.status, 0, String(r.stderr));
}
const ev = (session_id, hook_event_name, extra = {}) => hook({ session_id, hook_event_name, cwd: '/w/proj', transcript_path: `/t/${session_id}.jsonl`, ...extra });
const state = () => JSON.parse(fs.readFileSync(file, 'utf8'));

test('garbage stdin exits 0 and writes nothing', () => {
  hook('this is {not json');
  hook('');
  assert.ok(!fs.existsSync(stateDir) || fs.readdirSync(stateDir).length === 0);
});

test('events move the state file through the session states', () => {
  ev('s1', 'SessionStart', { source: 'startup' });
  assert.strictEqual(state().state, 'idle');
  assert.strictEqual(state().cliSessionId, 's1');
  assert.strictEqual(state().transcript, '/t/s1.jsonl');
  ev('s1', 'UserPromptSubmit', { prompt: 'fix the bug' });
  assert.strictEqual(state().state, 'working');
  assert.strictEqual(state().firstPrompt, 'fix the bug');
  ev('s1', 'PermissionRequest', { tool_name: 'Bash' });
  assert.deepStrictEqual([state().state, state().detail], ['input', 'Allow Bash?']);
  ev('s1', 'PostToolUse', { tool_name: 'Bash' });
  assert.strictEqual(state().state, 'working');
  ev('s1', 'Stop');
  assert.strictEqual(state().state, 'stopped');
  assert.strictEqual(state().pid, process.pid); // first non-shell ancestor of the hook
});

test('/clear keeps one file per terminal, with the new session id', () => {
  ev('s1', 'SessionEnd', { reason: 'clear' });
  assert.strictEqual(state().state, 'ended');
  ev('s2', 'SessionStart', { source: 'clear' });
  assert.deepStrictEqual([state().state, state().cliSessionId, state().firstPrompt], ['idle', 's2', '']);
  assert.deepStrictEqual(fs.readdirSync(stateDir), ['tmux_decksock_%7.json']);
});

test('a late SessionEnd from the old session is ignored', () => {
  ev('s2', 'SessionStart', { source: 'clear' });
  ev('s1', 'SessionEnd', { reason: 'clear' });
  assert.deepStrictEqual([state().state, state().cliSessionId], ['idle', 's2']);
});
