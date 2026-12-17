// Run: node --test test/nhlboard.test.js
const test = require('node:test');
const assert = require('node:assert');
const { NhlBoardFeed, totals } = require('../lib/nhlboard');
const { layout } = require('../public/board-layout');
const full = require('./fixtures/nhl-pbp.json');

// Feeds the sample game one play at a time and lists the flashes in order.
function replay() {
  const f = new NhlBoardFeed();
  f.update({ ...full, plays: [] });
  const out = [];
  full.plays.forEach((_, i) => {
    const last = i === full.plays.length - 1;
    out.push(...f.update({ ...full, plays: full.plays.slice(0, i + 1), gameState: last ? 'OFF' : 'LIVE' }));
  });
  return out;
}
const lines = (page) => layout(page).rows.map((r) => r.map((c) => (c.length > 1 ? '#' : c)).join('').trim()).filter(Boolean);

test('flashes come in game order: goals and penalties both sides, period ends, one final', () => {
  assert.deepStrictEqual(replay().map((x) => x.kind), ['penalty', 'goal', 'goal', 'period', 'period-start', 'penalty', 'goal', 'period', 'period-start', 'goal', 'goal', 'final']);
});

test('a goal names scorer, assists, score and strength; accents come off', () => {
  const goal = replay().find((x) => x.kind === 'goal');
  assert.deepStrictEqual(lines(goal.pages[0]), ['## BRUINS GOAL ##', 'PASTRNAK (18)', 'FROM MCAVOY, ZACHA', 'TOR 0   BOS 1', '1ST 6:41 POWER PLAY']);
});

test('a penalty names the player, the call and who goes on the power play', () => {
  const pen = replay().find((x) => x.kind === 'penalty');
  assert.deepStrictEqual(lines(pen.pages[0]), ['## PENALTY TOR ##', 'RIELLY', 'HIGH STICKING', '2 MIN', 'BOS POWER PLAY', '1ST 5:23']);
});

test('end of the 3rd with a winner skips the period summary and goes to the final, which fits the board', () => {
  const out = replay();
  const fin = out.find((x) => x.kind === 'final');
  assert.strictEqual(out.filter((x) => x.kind === 'period').length, 2);
  for (const p of fin.pages) assert.strictEqual(layout(p).overflow, false);
  assert.deepStrictEqual(lines(fin.pages[0]).slice(-1), ['## BRUINS WIN ##']);
  assert.deepStrictEqual(lines(fin.pages[1]), ['GOAL SCORERS', 'BOS PASTRNAK 2', 'TOR MATTHEWS 2', 'BOS ZACHA']);
});

test('starting mid-game never replays what already happened', () => {
  const f = new NhlBoardFeed();
  assert.deepStrictEqual(f.update(full), []);
  assert.deepStrictEqual(f.update({ ...full, gameState: 'OFF' }), []);
});

test('the table lines up: shots and penalty minutes by period', () => {
  const t = totals(full, 1);
  assert.deepStrictEqual(t[10], { G: 1, SOG: 1, PIM: 2 });
  assert.deepStrictEqual(t[6], { G: 1, SOG: 2, PIM: 0 });
});
