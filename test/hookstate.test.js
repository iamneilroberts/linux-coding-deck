// hookstate.read: state files whose agent process is gone are not sessions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const hookstate = require('../src/backends/hookstate');

test('files of dead agents are dropped, and deleted after a day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckstate-'));
  const deadPid = spawnSync('true').pid; // exited, so its pid is free
  const put = (key, pid, at) => fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ key, pid, at, state: 'idle', cwd: '/w' }));
  put('alive', process.pid, Date.now());
  put('dead_recent', deadPid, Date.now());
  put('dead_old', deadPid, Date.now() - 2 * 86400 * 1000);
  assert.deepStrictEqual(hookstate.read(dir).map(s => s.key), ['alive']);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['alive.json', 'dead_recent.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});
