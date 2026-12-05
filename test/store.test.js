// Slot assignment in store.js, fed snapshots directly (no backend, no pad).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deckstore-'));
process.env.CODING_DECK_DIR = tmp;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { Store } = require('../src/store');

const snap = (...keys) => {
  const now = Date.now();
  return { now, host: 'test', records: [], hooks: keys.map((key, i) => ({
    key, hostSessionId: key, cliSessionId: '', state: 'idle', live: true, at: now - (i + 1) * 1000,
    cwd: `/w/${key}`, firstPrompt: key, ctx: 0, transcript: '', focused: false,
  })) };
};

test('when a session ends, the later ones move up and a new one goes on the end', () => {
  const st = new Store(() => {}, async () => snap(), path.join(tmp, 'slots.json'));
  st.apply(snap('a', 'b', 'c'));
  assert.deepStrictEqual(st.slots.slice(0, 4), ['a', 'b', 'c', null]);
  st.apply(snap('a', 'c'));
  assert.deepStrictEqual(st.slots.slice(0, 4), ['a', 'c', null, null]);
  st.apply(snap('a', 'c', 'd'));
  assert.deepStrictEqual(st.slots.slice(0, 4), ['a', 'c', 'd', null]);
});

test('hiding a session closes its gap at once', () => {
  const st = new Store(() => {}, async () => snap(), path.join(tmp, 'slots2.json'));
  st.apply(snap('a', 'b', 'c'));
  st.hide('a');
  assert.deepStrictEqual(st.slots.slice(0, 3), ['b', 'c', null]);
});
