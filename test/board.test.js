// Run: node --test test/board.test.js
const test = require('node:test');
const assert = require('node:assert');
const { layout, cells, ROWS, COLS } = require('../public/board-layout');

const text = (rows) => rows.map((r) => r.map((c) => (c.length > 1 ? '#' : c)).join('').trimEnd());

test('short message is centered both ways', () => {
  const { rows, overflow } = layout('Go Bruins');
  assert.strictEqual(rows.length, ROWS);
  assert.ok(rows.every((r) => r.length === COLS));
  assert.strictEqual(overflow, false);
  assert.deepStrictEqual(text(rows), ['', '', '      GO BRUINS', '', '', '']);
});

test('long text word-wraps without splitting words', () => {
  const { rows } = layout('Dinner is ready in the kitchen come and get it before it is gone');
  const lines = text(rows).filter(Boolean).map((l) => l.trim());
  assert.deepStrictEqual(lines, ['DINNER IS READY IN THE', 'KITCHEN COME AND GET', 'IT BEFORE IT IS GONE']);
});

test('| and line breaks start new lines; left align keeps the left edge', () => {
  const { rows } = layout('Line one|Line two\nThree', 'left');
  assert.deepStrictEqual(text(rows).filter(Boolean), ['LINE ONE', 'LINE TWO', 'THREE']);
});

test('color codes take one tile each, unknown characters become blanks', () => {
  assert.deepStrictEqual(cells('{red}A~{Blue}{nope}'), ['red', 'A', ' ', 'blue', '{', 'N', 'O', 'P', 'E', '}'].map((c) => (c === '{' || c === '}' ? ' ' : c)));
});

test('more than six lines is cut and flagged', () => {
  const { rows, overflow } = layout('1|2|3|4|5|6|7|8');
  assert.strictEqual(overflow, true);
  assert.deepStrictEqual(text(rows).map((l) => l.trim()), ['1', '2', '3', '4', '5', '6']);
});

test('a word wider than the board is split across lines', () => {
  const { rows } = layout('A'.repeat(30));
  assert.deepStrictEqual(text(rows).filter(Boolean).map((l) => l.trim().length), [22, 8]);
});
