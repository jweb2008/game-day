const test = require('node:test');
const assert = require('node:assert');
const { Scroller, cleanSeconds } = require('../lib/scroll');

test('steps through the games in slot order and wraps around', () => {
  const s = new Scroller(), k = ['A', 'B', 'C'];
  assert.deepStrictEqual([0, 29, 30, 59, 60, 90].map((t) => s.pick(k, 30, t * 1000)), ['A', 'A', 'B', 'B', 'C', 'A']);
});

test('a game that ends hands over to the one after it, not the top', () => {
  const s = new Scroller();
  s.pick(['A', 'B', 'C'], 30, 0); s.pick(['A', 'B', 'C'], 30, 30000);
  assert.strictEqual(s.pick(['A', 'C'], 30, 35000), 'C');
  assert.strictEqual(s.pick(['A', 'C'], 30, 64000), 'C'); // with its full time
  assert.strictEqual(s.pick(['A', 'C'], 30, 65000), 'A');
});

test('one game stays up; none gives nothing', () => {
  const s = new Scroller();
  assert.strictEqual(s.pick(['A'], 30, 0), 'A');
  assert.strictEqual(s.pick(['A'], 30, 99000), 'A');
  assert.strictEqual(s.pick([], 30, 99000), null);
});

test('a score holds only the game on screen', () => {
  const s = new Scroller(), k = ['A', 'B'];
  s.pick(k, 30, 0);
  s.hold('B', 100, 25000);
  s.hold('A', 35, 25000);
  assert.strictEqual(s.pick(k, 30, 59000), 'A');
  assert.strictEqual(s.pick(k, 30, 60000), 'B');
});

test('seconds must be 10 to 600', () => {
  assert.deepStrictEqual(['30', '9', '601', 'x', ''].map(cleanSeconds), [30, null, null, null, null]);
});
