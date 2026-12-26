const test = require('node:test');
const assert = require('node:assert');
const { parseLineups, peopleOf, pickInjuries, buildPreview, cleanNote } = require('../lib/preview');
// Islanders at Bruins, 26 Dec 2026, trimmed from the NHL's and ESPN's own answers.
const fx = require('./fixtures/nhl-preview.json');
const starter = (name, confirmed = true) => ({ name, confirmed, headshot: null });
const game = () => ({ id: '1', league: 'nhl', away: { abbr: 'NYI', name: 'Islanders', starter: starter('Semyon Varlamov') }, home: { abbr: 'BOS', name: 'Bruins', starter: starter('Michael DiPietro') } });
const build = (over = {}, g = game()) => buildPreview(g, { ...fx, ...over }, pickInjuries(fx.espnSummary));

test('projected lines: four lines and three pairs, with numbers', () => {
  const { BOS, NYI } = build().teams;
  assert.deepStrictEqual(BOS.lines.f[0].map((p) => `${p.num} ${p.name}`), ['39 Geekie', '18 Zacha', '88 Pastrnak']);
  assert.deepStrictEqual([BOS.lines.f.length, BOS.lines.d.length], [4, 3]);
  // A defenseman playing wing stays on the line he's listed on.
  assert.deepStrictEqual(NYI.lines.f[3].map((p) => p.num), [32, 53, 77]);
  assert.deepStrictEqual([NYI.lines.f.length, NYI.lines.d.length], [4, 3]);
});

test('lineup article: en dashes, two-word last names, 11 forwards and 7 defensemen', () => {
  const person = (num, name, position) => ({ teamId: 1, sweaterNumber: num, name: { default: name }, position });
  const people = peopleOf({ homeTeam: { id: 2 }, matchup: { skaterSeasonStats: { skaters: [person(14, 'J. Eriksson Ek', 'C'), person(1, 'A. One', 'L'), person(2, 'B. Two', 'R'), person(3, 'C. Three', 'D'), person(4, 'D. Four', 'D'), person(5, 'E. Five', 'D'), person(25, 'E. Pettersson', 'D'), person(40, 'E. Pettersson', 'C')] } } });
  const md = '**Wild projected lineup**\n\nAl One -- Joel Eriksson Ek -- Elias Pettersson\n\nAl One -- Bo Two\n\nCy Three – Elias Pettersson\n\nEd Five\n\nSome Goalie\n\n***Injured:** None*';
  const w = parseLineups(md, people).away;
  assert.deepStrictEqual(w.f.map((r) => r.map((p) => p.num)), [[1, 14, 40], [1, 2]]);
  assert.strictEqual(w.f[0][1].name, 'Eriksson Ek');
  assert.deepStrictEqual(w.d.map((r) => r.map((p) => p.num)), [[3, 25], [5]]);
  assert.deepStrictEqual(w.g.map((p) => p.name), ['Goalie']);
  assert.deepStrictEqual(w.injured, []);
});

test('starting goalie: ESPN first, then the lineup article, then nobody', () => {
  let gk = build().teams.BOS.goalie;
  assert.deepStrictEqual([gk.last, gk.num, gk.record, gk.gaa, gk.sv, gk.confirmed], ['DiPietro', 30, '6-4-0', 2.37, 0.92, true]);
  assert.strictEqual(build().teams.NYI.goalie.note, 'Ilya Sorokin is out (lower body).');
  const g = game(); delete g.home.starter;
  gk = build({}, g).teams.BOS.goalie;
  assert.deepStrictEqual([gk.last, gk.confirmed], ['DiPietro', false]);
  assert.strictEqual(build({ article: null }, g).teams.BOS.goalie, null);
});

test('injuries: the article has everyone, ESPN adds the status and fixes a name', () => {
  const { NYI, BOS } = build().teams;
  assert.strictEqual(NYI.injuries.length, 7);
  assert.strictEqual(NYI.injuriesFull, true);
  assert.deepStrictEqual(NYI.injuries[2], { name: 'Mitchell Chaffee', pos: 'RW', why: 'lower body', status: 'Out' });
  assert.strictEqual(NYI.injuries[5].why, 'right ACL, right meniscus');
  assert.deepStrictEqual(BOS.injuries.map((x) => x.status), ['IR', 'IR', 'IR', 'Out']);
  const espnOnly = build({ article: null }).teams.NYI;
  assert.strictEqual(espnOnly.injuries.length, 3);
  assert.strictEqual(espnOnly.injuriesFull, false);
});

test("ESPN injuries: a coach's decision isn't an injury", () => {
  const x = (name, type) => ({ status: 'Out', athlete: { displayName: name }, details: { type } });
  const out = pickInjuries({ injuries: [{ team: { abbreviation: 'NE' }, injuries: [x('A B', "Coach's Decision"), x('C D', 'Ankle')] }, { team: { abbreviation: 'KC' }, injuries: [x('E F', "Coach's Decision")] }] });
  assert.deepStrictEqual(out.NE.map((p) => p.name), ['C D']);
  assert.strictEqual(out.KC, undefined);
});

test('ranks, last 10 (oldest first) and the last meeting', () => {
  const p = build(), { NYI } = p.teams;
  assert.deepStrictEqual(NYI.ranks[2], { label: 'Power play', value: '17.3%', rank: 28 });
  assert.strictEqual(NYI.last10.games.length, 10);
  assert.deepStrictEqual(NYI.last10.games.slice(0, 3), [{ r: 'W', opp: 'PHI' }, { r: 'L', opp: 'SJ' }, { r: 'OTL', opp: 'COL' }]);
  assert.deepStrictEqual(p.lastMeeting, { date: '2026-12-22', winner: { abbr: 'NYI', score: 5 }, loser: { abbr: 'BOS', score: 2 } });
});

test('number to know: the strongest fact leads', () => {
  const { NYI, BOS } = build().teams;
  assert.strictEqual(NYI.facts[0].n, '9');
  assert.match(NYI.facts[0].line, /Matthew Schaefer/);
  assert.deepStrictEqual([BOS.facts[0].n, BOS.facts[0].of], ['4', 'straight losses']);
  assert.strictEqual(cleanNote({ n: '94', of: '', line: '' }), null);
  assert.deepStrictEqual(cleanNote({ n: ' 94 ', of: 'points', line: 'One away.' }), { n: '94', of: 'points', line: 'One away.' });
});

test('nothing from the feeds: no panels, no crash', () => {
  const p = buildPreview({ away: { abbr: 'A' }, home: { abbr: 'B' } });
  assert.deepStrictEqual(p.teams.A, { goalie: null, ranks: [], last10: null, injuries: null, injuriesFull: false, lines: null, facts: [] });
});
