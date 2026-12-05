// handoff.js decisions, against a scripted fake backend (the flow is the unit under test).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// A HOME with no coordination resolver and a cwd outside git: <cwd>/docs/summaries is the only dir searched.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deckhandoff-'));
process.env.HOME = tmp;
const handoff = require('../src/handoff');
const { DEFAULT_CONFIG: cfg } = require('../src/paths');
handoff.timing.scale = 0.001;
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
// files: how many handoff files /handoff writes. blocked: it stops on a question first.
function fake({ files = 1, blocked = false, canTarget = true } = {}) {
  const cwd = path.join(tmp, `proj${++n}`);
  const summaries = path.join(cwd, 'docs', 'summaries');
  fs.mkdirSync(summaries, { recursive: true });
  const b = { name: 'fake', cwd, sent: [], st: { status: 'done', sid: 'old' }, plan: [], screen: '', seen: [] };
  b.can = () => canTarget;
  b.agent = async () => { if (b.plan.length) Object.assign(b.st, b.plan.shift()); b.seen.push(b.st.status); return { ...b.st }; };
  b.read = async () => b.screen;
  b.prompt = async (t, text) => {
    b.sent.push({ text, sid: b.st.sid });
    if (text === cfg.handoffCmd) {
      for (let i = 0; i < files; i++) {
        const f = path.join(summaries, `pause-2026-12-05-x${i}.md`);
        fs.writeFileSync(f, '# handoff');
        b.screen += `Wrote ${f}\n`;
      }
      const q = blocked ? [{ status: 'blocked' }, { status: 'blocked' }, { status: 'blocked' }, { status: 'working' }] : [];
      b.plan = [{ status: 'working' }, ...q, { status: 'done' }];
    }
    // /clear: the old session id is still reported for two polls before the new one appears.
    if (text === cfg.clearCmd) b.plan = [{ status: 'idle' }, { status: 'idle' }, { status: 'idle', sid: 'new' }];
  };
  b.session = { hostId: `pane${n}`, state: 'done', title: 't', cwd, transcript: '' };
  return b;
}

async function run(b) {
  const logs = [];
  const ok = handoff.start(b.session, b, cfg, m => logs.push(m), () => {});
  if (!ok) return { ok, logs };
  while (!handoff.runs.get(b.session.hostId).finished) await new Promise(r => setTimeout(r, 5));
  return { ok, logs, run: handoff.runs.get(b.session.hostId) };
}

test('refuses a session that is working', async () => {
  const b = fake();
  b.session.state = 'working';
  assert.strictEqual((await run(b)).ok, false);
  assert.deepStrictEqual(b.sent, []);
});

test('refuses a session the backend cannot address', async () => {
  const b = fake({ canTarget: false });
  assert.strictEqual((await run(b)).ok, false);
  assert.deepStrictEqual(b.sent, []);
});

for (const files of [0, 2]) {
  test(`${files} new handoff files: never clears`, async () => {
    const b = fake({ files });
    const r = await run(b);
    assert.strictEqual(r.run.step, 'failed');
    assert.deepStrictEqual(b.sent.map(s => s.text), [cfg.handoffCmd]);
  });
}

test('exactly 1 file: handoff, clear, then pickup of that file once the session id changed', async () => {
  const b = fake();
  const r = await run(b);
  const file = path.join(b.cwd, 'docs', 'summaries', 'pause-2026-12-05-x0.md');
  assert.strictEqual(r.run.step, 'done', r.logs.join('\n'));
  assert.strictEqual(r.run.file, file);
  assert.deepStrictEqual(b.sent, [
    { text: '/handoff', sid: 'old' },
    { text: '/clear', sid: 'old' },
    { text: `/pickup ${file}`, sid: 'new' },
  ]);
});

test('a session with no session id is refused before anything is sent', async () => {
  const b = fake();
  b.st.sid = '';
  const r = await run(b);
  assert.strictEqual(r.run.step, 'failed');
  assert.match(r.run.error, /no session id/);
  assert.deepStrictEqual(b.sent, []);
});

test('a question mid-handoff waits instead of failing', async () => {
  const b = fake({ blocked: true });
  const r = await run(b);
  assert.strictEqual(r.run.step, 'done', r.logs.join('\n'));
  assert.ok(b.seen.includes('blocked'));
  assert.deepStrictEqual(b.sent.map(s => s.text.split(' ')[0]), ['/handoff', '/clear', '/pickup']);
});
