// protocol.decode: the 512-byte input report ("ACK\0\0OK\0\0", control id at 9, state at 10).
const test = require('node:test');
const assert = require('node:assert');
const { decode } = require('../src/protocol');

const report = (id, state) => {
  const b = Buffer.alloc(512);
  Buffer.from('ACK\0\0OK\0\0', 'latin1').copy(b);
  b[9] = id;
  b[10] = state;
  return b;
};

test('grid key down and up', () => {
  assert.deepStrictEqual(decode(report(0x01, 0x01)), [{ type: 'key', index: 0, down: true }]);
  assert.deepStrictEqual(decode(report(0x0f, 0x00)), [{ type: 'key', index: 14, down: false }]);
});

test('knob turns are read with state byte 0', () => {
  assert.deepStrictEqual(decode(report(0x32, 0x00)), [{ type: 'knob', delta: -1 }]);
  assert.deepStrictEqual(decode(report(0x33, 0x00)), [{ type: 'knob', delta: 1 }]);
});

test('23 02 is the pad reporting Console mode', () => {
  assert.deepStrictEqual(decode(report(0x23, 0x02)), [{ type: 'mode', mode: 2 }]);
});

test('knob-menu scroll ids are ignored', () => {
  for (const id of [0xaa, 0xbb, 0xcc]) assert.deepStrictEqual(decode(report(id, 0x01)), []);
});
