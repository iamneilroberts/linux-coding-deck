// context.contextTokens: the latest main-thread usage in a Claude transcript's tail.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { contextTokens } = require('../src/context');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckctx-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const jsonl = (name, rows) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return p;
};

test('Claude transcript: input + cache read + cache write of the last main-thread turn', () => {
  const usage = (n, side) => ({ type: 'assistant', isSidechain: side, message: { usage: { input_tokens: n, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 7 } } });
  const p = jsonl('claude.jsonl', [
    { type: 'user', message: { content: 'hi' } },
    usage(5, false),
    usage(10, false),
    usage(99999, true), // a subagent's turn: not this session's context
  ]);
  assert.strictEqual(contextTokens(p, 'claude'), 1210);
});

test('unknown shapes, agents and files give 0', () => {
  const p = jsonl('other.jsonl', [{ kind: 'x', usage: { tokens: 5 } }, { type: 'assistant', message: {} }]);
  assert.strictEqual(contextTokens(p, 'claude'), 0);
  assert.strictEqual(contextTokens(p, 'aider'), 0);
  assert.strictEqual(contextTokens(path.join(dir, 'missing.jsonl'), 'claude'), 0);
});
