const test = require('node:test');
const assert = require('node:assert');
const { toEvent, todayish } = require('../lib/pwhl');
const { normalizeEvent, pickFollowed } = require('../lib/espn');

// Trimmed from the real scorebar on 6 Dec 2026: the Fleet at New York, live in the 1st.
const live = {
  ID: '369', Date: '2026-12-06', GameDateISO8601: '2026-12-06T15:00:00-05:00',
  HomeID: '4', HomeCode: 'NY', HomeCity: 'New York', HomeNickname: 'Sirens', HomeLongName: 'New York Sirens', HomeGoals: '2',
  VisitorID: '1', VisitorCode: 'BOS', VisitorCity: 'Boston', VisitorNickname: 'Fleet', VisitorLongName: 'Boston Fleet', VisitorGoals: '1',
  Period: '1', PeriodNameLong: '1st', GameClock: '08:00', GameStatus: '2', Intermission: '0', GameStatusString: '08:00 1st', GameStatusStringLong: '08:00 1st',
  HomeWins: '1', HomeRegulationLosses: '0', HomeOTLosses: '0', HomeShootoutLosses: '0', VisitorWins: '0', VisitorRegulationLosses: '1', VisitorOTLosses: '0', VisitorShootoutLosses: '1',
  HomeLogo: 'https://assets.leaguestat.com/pwhl/logos/50x50/4.png', VisitorLogo: 'https://assets.leaguestat.com/pwhl/logos/50x50/1.png',
};

test('a live PWHL game reads like an ESPN hockey game', () => {
  const g = normalizeEvent(toEvent(live), 'pwhl');
  assert.strictEqual(g.id, 'pwhl369');
  assert.strictEqual(g.state, 'in');
  assert.strictEqual(g.period, 1);
  assert.strictEqual(g.clock, '08:00');
  assert.strictEqual(g.away.abbr, 'BOS');
  assert.strictEqual(g.away.name, 'Fleet');
  assert.strictEqual(g.away.fullName, 'Boston Fleet');
  assert.strictEqual(g.away.score, 1);
  assert.strictEqual(g.home.score, 2);
  assert.strictEqual(g.away.record, '0-1-1');
  assert.strictEqual(g.away.color, '#173f35');
  assert.match(g.away.logo, /logos\/1\.png$/);
  assert.strictEqual(g.start, '2026-12-06T15:00:00-05:00');
});

test('intermission counts as a break, final and scheduled map over', () => {
  const brk = normalizeEvent(toEvent({ ...live, Intermission: '1', GameStatusString: 'Intermission' }), 'pwhl');
  assert.strictEqual(brk.statusName, 'STATUS_INTERMISSION');
  assert.strictEqual(brk.detail, 'End of 1st');
  const fin = normalizeEvent(toEvent({ ...live, GameStatus: '4', GameStatusString: 'Final', GameStatusStringLong: 'Final SO' }), 'pwhl');
  assert.strictEqual(fin.state, 'post');
  assert.strictEqual(fin.detail, 'Final SO');
  assert.strictEqual(fin.clock, '');
  const pre = normalizeEvent(toEvent({ ...live, GameStatus: '1', GameStatusString: '7:00PM', GameStatusStringLong: '7:00 PM EST' }), 'pwhl');
  assert.strictEqual(pre.state, 'pre');
});

test('pickFollowed finds the Fleet on a PWHL board', () => {
  const board = { events: [toEvent(live), toEvent({ ...live, ID: '368', HomeCode: 'OTT', VisitorCode: 'TOR' })] };
  const picked = pickFollowed(board, 'pwhl', ['BOS']);
  assert.strictEqual(picked.BOS.id, 'pwhl369');
});

test("today's board: yesterday's final is left off, a live game always stays", () => {
  const now = Date.parse('2026-12-07T18:00:00Z');
  const yesterday = toEvent({ ...live, GameStatus: '4', GameDateISO8601: '2026-12-06T15:00:00-05:00' });
  const tonight = toEvent({ ...live, GameStatus: '1', GameDateISO8601: '2026-12-07T19:00:00-05:00' });
  const stillOn = toEvent({ ...live, GameDateISO8601: '2026-12-06T15:00:00-05:00' });
  assert.strictEqual(todayish(yesterday, now), false);
  assert.strictEqual(todayish(tonight, now), true);
  assert.strictEqual(todayish(stillOn, now), true);
});
