const test = require('node:test');
const assert = require('node:assert');
const { pickTimeouts } = require('../lib/summary');

const summary = (home, away, more) => ({
  header: { competitions: [{ ...more, competitors: [{ homeAway: 'home', timeoutsRemaining: home }, { homeAway: 'away', timeoutsRemaining: away }] }] },
});

test('NBA timeouts left are read by side, zero included', () => {
  assert.deepStrictEqual(pickTimeouts(summary(4, 0)), { home: 4, away: 0 });
});

test('no timeouts when ESPN leaves them out or says it has none', () => {
  assert.strictEqual(pickTimeouts({}), null);
  assert.strictEqual(pickTimeouts(summary(undefined, undefined)), null);
  assert.strictEqual(pickTimeouts(summary(0, 0, { timeoutsAvailable: false })), null);
});
