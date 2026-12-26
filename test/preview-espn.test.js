const test = require('node:test');
const assert = require('node:assert');
const { buildEspnPreview, pickStarters, pickRecords } = require('../lib/preview-espn');
const { normalizeEvent } = require('../lib/espn');
// Cavaliers at Celtics and Patriots at Jets, late December 2026, trimmed from ESPN's own
// answers (Maye is put back at the top of the depth chart, to test skipping him).
const fx = require('./fixtures/espn-preview.json');
const team = (id, abbr, name) => ({ id, abbr, name });
const GAMES = {
  nba: { id: '1', league: 'nba', start: '2026-12-29T01:00Z', away: team('5', 'CLE', 'Cavaliers'), home: team('2', 'BOS', 'Celtics') },
  nfl: { id: '2', league: 'nfl', start: '2026-12-27T18:00Z', away: team('17', 'NE', 'Patriots'), home: team('20', 'NYJ', 'Jets') },
};
const roster = Object.entries(fx.jerseys).map(([id, n]) => ({ id, jersey: String(n), headshot: null }));
const build = (lg, over = {}) => {
  const g = GAMES[lg], both = [g.away.abbr, g.home.abbr];
  return buildEspnPreview(g, {
    stats: fx.stats[lg], injuries: fx.injuries[lg], depth: fx.depth, players: fx.players, records: fx.records,
    rosters: Object.fromEntries(both.map((a) => [a, roster])),
    schedules: Object.fromEntries(both.map((a) => [a, fx.schedules[a].events.map((e) => normalizeEvent(e, lg))])),
    standings: [...both.map((abbr) => ({ abbr, conf: lg === 'nfl' ? 'American Football Conference' : 'Eastern Conference' }))], ...over,
  });
};

test('NBA: starting five with averages, and the top scorers head to head', () => {
  const { BOS, CLE } = build('nba').teams;
  assert.deepStrictEqual(BOS.five.map((p) => `${p.pos} ${p.num} ${p.name} ${p.pts}`), ['PG 9 White 13.9', 'SG 27 Walsh 5.8', 'SF 0 Tatum 27.8', 'PF 13 George 18.5', 'C 88 Queta 11.1']);
  assert.deepStrictEqual([BOS.duel.last, BOS.duel.sub, CLE.duel.last], ['Tatum', '#0 · 28 games', 'Mitchell']);
  assert.deepStrictEqual(BOS.duel.rows.map((r) => r.value), ['27.8', '7.0', '6.9', '43.3']);
});

test('NFL: a quarterback who is out is passed over, and questionable players are marked', () => {
  const { NE, NYJ } = build('nfl').teams;
  assert.deepStrictEqual([NE.duel.last, NE.duel.sub, NYJ.duel.last, NYJ.duel.sub], ['DeVito', '#16 · Projected starter, questionable', 'Smith', '#7 · Projected starter']);
  assert.deepStrictEqual(NE.duel.rows.map((r) => r.value), ['1,003', '7', '4', '86.1']);
  assert.deepStrictEqual([NE.starters.offense.length, NE.starters.defense.length, NYJ.starters.defense.length], [11, 11, 11]);
  assert.deepStrictEqual(NE.starters.offense.filter((p) => p.doubt).map((p) => p.name), ['DeVito', 'Stevenson']);
  assert.deepStrictEqual(NE.starters.defense.filter((p) => / Jones$/.test(p.name)).map((p) => p.name), ['Da. Jones', 'Dr. Jones']);
  assert.ok(NE.starters.defense.some((p) => p.name === 'Davis'), 'no III');
});

test('a backup listed at two spots starts at only one', () => {
  const a = (id, s) => ({ id, displayName: `A B${id}`, injuries: s ? [{ status: s }] : [] });
  const depth = { depthchart: [{ positions: { qb: { athletes: [a(1)] }, c: { athletes: [a(2, 'Out'), a(9)] }, rg: { athletes: [a(3, 'Injured Reserve'), a(9), a(4)] } } }] };
  assert.deepStrictEqual(pickStarters(depth, 'nfl').offense.map((p) => p.id), ['1', '9', '4']);
});

test('injuries: the whole list, most pressing first, without healthy players', () => {
  const { NE } = build('nfl').teams;
  assert.strictEqual(NE.injuriesFull, true);
  assert.deepStrictEqual(NE.injuries.map((x) => x.status), ['Out', 'Questionable', 'Questionable', 'Questionable', 'IR', 'IR', 'IR']);
  assert.strictEqual(build('nfl', { injuries: null }).teams.NE.injuriesFull, false);
});

test('ranks come from the numbers, best first, out of the whole league', () => {
  const rank = (t) => t.ranks.map((r) => `${r.value} ${r.rank}/${r.of}`);
  assert.deepStrictEqual(rank(build('nba').teams.BOS), ['114.2 12/30', '103.9 1/30', '45.4 5/30', '37.7 2/30', '14.1 13/30']);
  assert.deepStrictEqual(rank(build('nfl').teams.NE), ['22.4 17/32', '21.9 12/32', '335 13/32', '336 18/32', '-7 25/32']);
});

test('last 10, the whole streak, and the last meeting', () => {
  const nba = build('nba'), nfl = build('nfl');
  assert.deepStrictEqual([nba.teams.BOS.last10.record, nba.teams.BOS.last10.streak, nba.teams.CLE.last10.record, nba.teams.CLE.last10.streak], ['10-0', 12, '5-5', 3]);
  assert.deepStrictEqual([nba.lastMeeting, nba.firstMeeting], [null, true]);
  assert.deepStrictEqual([nfl.teams.NE.last10.record, nfl.teams.NYJ.last10.record], ['6-4', '4-6']);
  assert.deepStrictEqual(nfl.lastMeeting, { date: '2026-10-18', winner: { abbr: 'NE', score: 26 }, loser: { abbr: 'NYJ', score: 19 } });
});

test('number to know', () => {
  const nba = build('nba').teams, nfl = build('nfl').teams;
  assert.deepStrictEqual([nba.BOS.facts[0].n, nba.BOS.facts[0].of], ['12', 'straight wins']);
  assert.deepStrictEqual([nfl.NE.facts[0].n, nfl.NE.facts[0].of, nfl.NE.facts[0].line], ['8-1', 'against the AFC', 'The Patriots have won 8 of 9 against the AFC.']);
  assert.deepStrictEqual([nfl.NYJ.facts[0].n, nfl.NYJ.facts[0].of], ['1-5', 'at home']);
  assert.deepStrictEqual(pickRecords({ header: { competitions: [{ competitors: [{ team: { abbreviation: 'NE' }, record: [{ type: 'vsconf', summary: '8-1' }] }] }] } }), { NE: { vsconf: '8-1' } });
});

test('nothing from the feeds: no panels, no crash', () => {
  for (const g of Object.values(GAMES)) {
    const t = buildEspnPreview(g).teams[g.home.abbr];
    assert.deepStrictEqual([t.duel, t.five, t.starters, t.last10, t.injuries, t.ranks, t.facts], [null, null, null, null, null, [], []]);
  }
});
