// Pregame preview panels: starting goalies, NHL ranks, last 10, injuries, projected lines and a
// "number to know". Everything comes from free feeds:
//   api-web.nhle.com        goalie numbers, team stats with league ranks, last 10, season series
//   forge-dapi.d3.nhle.com  NHL.com's "projected lineups" article for the game (lines, injuries)
//   ESPN                    who is starting in net, and injuries for every league
// Whatever a feed leaves out is simply missing, and its panel doesn't show.

const { espnAbbr } = require('./nhl');

const NHL_BASE = process.env.NHL_BASE || 'https://api-web.nhle.com';
const NHL_CONTENT = process.env.NHL_CONTENT || 'https://forge-dapi.d3.nhle.com/v2/content/en-us';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'game-day/1.0' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`NHL preview feed answered ${res.status}`);
  return res.json();
}

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (o) => (typeof o === 'string' ? o : (o && (o.default || Object.values(o)[0])) || '');
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// ---- reading the feeds ------------------------------------------------------

// The NHL's id for an ESPN game: same two teams, on the same day in the east.
async function findNhlId(game) {
  const day = new Date(game.start).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const body = await getJson(`${NHL_BASE}/v1/score/${day}`);
  const g = arr(body.games).find((x) => espnAbbr((x.awayTeam || {}).abbrev) === game.away.abbr && espnAbbr((x.homeTeam || {}).abbrev) === game.home.abbr);
  return g ? g.id : null;
}
const fetchLanding = (id) => getJson(`${NHL_BASE}/v1/gamecenter/${encodeURIComponent(id)}/landing`);
const fetchRightRail = (id) => getJson(`${NHL_BASE}/v1/gamecenter/${encodeURIComponent(id)}/right-rail`);

// NHL.com's lineup article for the game, as text. Null until it's published (usually late morning).
async function fetchLineupArticle(id) {
  const list = await getJson(`${NHL_CONTENT}/stories?tags.slug=gameid-${encodeURIComponent(id)}&context.slug=nhl&$limit=10`);
  const item = arr(list.items).find((x) => /projected lineups/i.test(x.headline || ''));
  if (!item || !item.slug) return null;
  const story = await getJson(`${NHL_CONTENT}/stories/${encodeURIComponent(item.slug)}`);
  return arr(story.parts).filter((p) => p.type === 'markdown').map((p) => p.content || '').join('\n\n') || null;
}

// ---- people -----------------------------------------------------------------

// Everyone on both teams, from the landing page: { team: 'away'|'home', last, initial, num, pos, id }.
function peopleOf(landing) {
  const m = (landing && landing.matchup) || {};
  const homeId = ((landing && landing.homeTeam) || {}).id;
  const one = (p, pos) => {
    const [, initial = '', last = ''] = /^(\S+)\s+(.+)$/.exec(text(p.name)) || [];
    return { side: p.teamId === homeId ? 'home' : 'away', id: p.playerId, last, initial: plain(initial)[0] || '', num: p.sweaterNumber ?? null, pos };
  };
  return [
    ...arr((m.skaterSeasonStats || {}).skaters).map((p) => one(p, p.position || '')),
    ...arr((m.goalieSeasonStats || {}).goalies).map((p) => one(p, 'G')),
  ];
}
// "Joel Eriksson Ek" -> J. Eriksson Ek. `want` settles two players with the same name (D or not).
function findPerson(people, side, full, want) {
  const f = plain(full);
  const hits = people.filter((p) => p.side === side && p.last && f.endsWith(` ${plain(p.last)}`) && p.initial === f[0]);
  return (want && hits.find(want)) || hits[0] || null;
}
const lastWord = (full) => String(full).trim().split(/\s+/).slice(1).join(' ') || String(full).trim();

// ---- the lineup article -------------------------------------------------------

// "Ondrej Palat -- Mathew Barzal -- Simon Holmstrom" lines, then pairs, then goalies, then
// Scratched and Injured, once per team (away first).
function parseLineups(md, people = []) {
  const clean = String(md || '').replace(/[*#_]/g, '');
  const parts = clean.split(/^\s*(.+?) projected lineup\s*$/im).slice(1); // [name, body, name, body]
  const out = {};
  ['away', 'home'].forEach((side, i) => {
    const body = parts[i * 2 + 1];
    if (!body) return;
    const team = { name: parts[i * 2].trim(), f: [], d: [], g: [], injured: null };
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      if (/^status report/i.test(line)) break;
      const inj = /^injured:\s*(.*)$/i.exec(line);
      if (inj) {
        team.injured = [...inj[1].matchAll(/([^,;(]+)\(([^)]*)\)/g)].map((m) => ({ full: m[1].replace(/^[\s.]+/, '').trim(), why: m[2].trim() }));
        continue;
      }
      if (team.injured || /^[a-z ]+:/i.test(line)) continue;
      const names = line.split(/\s+(?:--|–|—)\s+/).map((s) => s.trim()).filter(Boolean);
      if (names.length > 3 || names.some((n) => n.split(/\s+/).length > 4)) continue;
      const pairSized = names.length < 3;
      const found = names.map((n) => findPerson(people, side, n, (p) => (p.pos === 'D') === pairSized));
      const row = names.map((n, k) => ({ name: (found[k] && found[k].last) || lastWord(n), num: found[k] ? found[k].num : null, full: n }));
      const known = found.filter(Boolean);
      const allD = known.length > 0 && known.every((p) => p.pos === 'D');
      const allF = known.length > 0 && known.every((p) => p.pos !== 'D' && p.pos !== 'G');
      // Twelve forwards and six defensemen is the rule, but teams also dress 11 and 7.
      if (names.length === 3) team.f.push(row);
      else if (names.length === 2) (allF && !team.d.length ? team.f : team.d).push(row);
      else (allD ? team.d : allF && !team.d.length ? team.f : team.g).push(names.length === 1 && !allD && !allF ? row[0] : row);
    }
    if (team.f.length || team.injured) out[side] = team;
  });
  return out;
}

// ---- injuries -------------------------------------------------------------------

const STATUS = { 'injured reserve': 'IR', 'day-to-day': 'Day to day' };
const statusWord = (s) => STATUS[String(s || '').toLowerCase()] || s || 'Out';
// One ESPN injury entry. Healthy players left out by the coach are on the same list: null for them.
function cleanInjury(x) {
  if (!x.athlete || /coach|personal|rest|suspen/i.test((x.details || {}).type || '')) return null;
  return {
    name: x.athlete.displayName || x.athlete.shortName || '', pos: (x.athlete.position || {}).abbreviation || '',
    why: String((x.details || {}).type || '').toLowerCase(), status: statusWord(x.status),
  };
}
// ESPN's game summary lists injuries for every league, but only the first few per team.
function pickInjuries(summary) {
  const out = {};
  for (const t of arr(summary && summary.injuries)) {
    const abbr = (t.team || {}).abbreviation;
    if (!abbr) continue;
    const list = arr(t.injuries).map(cleanInjury).filter(Boolean);
    if (list.length) out[abbr] = list;
  }
  return out;
}
// The article's list is complete; ESPN's adds the status and spells some names better.
function mergeInjuries(side, injured, espn, people) {
  if (!injured) return null;
  return injured.map(({ full, why }) => {
    const p = findPerson(people, side, full);
    const f = plain(full).split(/\s+/);
    const e = arr(espn).find((x) => { const n = plain(x.name).split(/\s+/); return n[0] === f[0] && n.slice(-1)[0].slice(0, 5) === f.slice(-1)[0].slice(0, 5); });
    return { name: (e && e.name) || full, pos: (e && e.pos) || (p && p.pos) || '', why, status: e ? e.status : 'Out' };
  });
}

// ---- team numbers -----------------------------------------------------------------

const RANKS = [
  ['goalsForPerGamePlayed', 'Goals per game', (v) => v.toFixed(2)],
  ['goalsAgainstPerGamePlayed', 'Goals allowed', (v) => v.toFixed(2)],
  ['ppPctg', 'Power play', (v) => `${(v * 100).toFixed(1)}%`],
  ['pkPctg', 'Penalty kill', (v) => `${(v * 100).toFixed(1)}%`],
  ['faceoffWinningPctg', 'Faceoffs', (v) => `${(v * 100).toFixed(1)}%`],
];
function pickRanks(rail, side) {
  const s = ((rail && rail.teamSeasonStats) || {})[`${side}Team`] || {};
  return RANKS.filter(([k]) => Number.isFinite(s[k]) && Number.isFinite(s[`${k}Rank`]))
    .map(([k, label, show]) => ({ label, value: show(s[k]), rank: s[`${k}Rank`] }));
}
function pickLast10(rail, side) {
  const s = ((rail && rail.last10Record) || {})[`${side}Team`];
  if (!s || !arr(s.pastGameResults).length) return null;
  const word = (r) => (/^(OT|SO)L$/.test(r) ? 'OTL' : /W$/.test(r) ? 'W' : 'L');
  return {
    record: s.record || '', streakType: s.streakType || '', streak: Number(s.streak) || 0,
    games: arr(s.pastGameResults).map((x) => ({ r: word(String(x.gameResult || '')), opp: espnAbbr(x.opponentAbbrev || '') })).reverse(), // oldest first
  };
}
// The last time these two met this season.
function pickLastMeeting(rail) {
  const done = arr(rail && rail.seasonSeries).filter((g) => /^(OFF|FINAL)$/.test(g.gameState || '') && (g.awayTeam || {}).score != null);
  const g = done[done.length - 1];
  if (!g) return null;
  const t = [g.awayTeam, g.homeTeam].map((x) => ({ abbr: espnAbbr(x.abbrev), score: x.score })).sort((a, b) => b.score - a.score);
  return { date: g.gameDate, winner: t[0], loser: t[1] };
}

// ---- goalies --------------------------------------------------------------------------

// `starter` is ESPN's probable goalie; without one, the first goalie in the lineup article.
function pickGoalie(landing, side, starter, lineup, injuries) {
  const full = (starter && starter.name) || (lineup && lineup.g[0] && lineup.g[0].full);
  if (!full) return null;
  const f = plain(full);
  const list = arr((((landing && landing.matchup) || {}).goalieComparison || {})[`${side}Team`]?.leaders);
  const s = list.find((x) => f === plain(`${text(x.firstName)} ${text(x.lastName)}`)) || list.find((x) => f.endsWith(` ${plain(text(x.lastName))}`));
  const p = findPerson(peopleOf(landing), side, full);
  const hurt = arr(injuries).find((x) => x.pos === 'G');
  return {
    name: full, last: s ? text(s.lastName) : (p && p.last) || lastWord(full),
    num: (s && s.sweaterNumber) ?? (p ? p.num : null), headshot: (s && s.headshot) || (starter && starter.headshot) || null,
    confirmed: !!(starter && starter.confirmed),
    record: (s && s.record) || null, gp: s ? s.gamesPlayed : null, gaa: s ? s.gaa : null, sv: s ? s.savePctg : null, so: s ? s.shutouts : null,
    note: hurt ? `${hurt.name} is out${hurt.why ? ` (${hurt.why})` : ''}.` : '',
  };
}

// ---- number to know --------------------------------------------------------------------

const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
// A streak of three or more, and top five or bottom five in the league (`of` is how many teams, 32
// unless it says so). `w` is how striking it is.
function streakFact(team, last10) {
  if (!last10 || last10.streak < 3 || !/^(W|L)$/.test(last10.streakType)) return [];
  const win = last10.streakType === 'W';
  return [{ w: last10.streak * 15, n: String(last10.streak), of: `straight ${win ? 'wins' : 'losses'}`, line: `The ${team} are ${last10.record} over their last ${arr(last10.games).length || 10}.`, small: `The ${team} have ${win ? 'won' : 'lost'} ${last10.streak} in a row.` }];
}
function rankFacts(team, ranks, league) {
  return arr(ranks).map((r) => {
    const fromLast = (r.of || 32) - r.rank; // 0 is last
    if (r.rank > 5 && fromLast > 4) return null;
    return { w: 45 + (r.rank <= 5 ? 6 - r.rank : 5 - fromLast) * 5, n: ordinal(r.rank), of: `in the ${league} in ${r.label.toLowerCase()}`, line: `The ${team} are at ${r.value}.`, small: `${r.label}: ${r.value}, ${ordinal(r.rank)} in the ${league}.` };
  }).filter(Boolean);
}
// The most striking things about a team, strongest first: { n, of, line, small }.
// `small` is the same fact as one sentence, for the lines under the big number.
function pickFacts(landing, side, team, ranks, last10) {
  const out = [];
  const pts = arr((((landing && landing.matchup) || {}).skaterComparison || {}).leaders).find((x) => x.category === 'points');
  const hot = pts && pts[`${side}Leader`];
  if (hot && hot.value >= 4) {
    const who = `${text(hot.firstName)} ${text(hot.lastName)}`.trim();
    out.push({ w: hot.value * 10, n: String(hot.value), of: 'points in the last 5 games', line: `${who} leads the ${team} over that stretch.`, small: `${who} has ${hot.value} points in the last 5 games.` });
  }
  out.push(...streakFact(team, last10), ...rankFacts(team, ranks, 'NHL'));
  return out.sort((a, b) => b.w - a.w).slice(0, 3).map(({ w, ...x }) => x);
}

// Your own number, typed on the status page, goes first.
function cleanNote(b) {
  const cut = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const note = { n: cut(b && b.n, 6), of: cut(b && b.of, 40), line: cut(b && b.line, 110) };
  return note.n && note.line ? note : null;
}

// ---- all together -----------------------------------------------------------------------

function buildPreview(game, { landing = null, rail = null, article = null } = {}, espnInjuries = null) {
  const people = peopleOf(landing);
  const lineups = article ? parseLineups(article, people) : {};
  const out = { teams: {}, lastMeeting: pickLastMeeting(rail) };
  for (const side of ['away', 'home']) {
    const t = game[side];
    if (!t || !t.abbr) continue;
    const lineup = lineups[side] || null;
    const espn = (espnInjuries || {})[t.abbr] || null;
    const full = mergeInjuries(side, lineup && lineup.injured, espn, people);
    const injuries = full || espn;
    const ranks = pickRanks(rail, side), last10 = pickLast10(rail, side);
    out.teams[t.abbr] = {
      goalie: pickGoalie(landing, side, t.starter, lineup, injuries), ranks, last10, injuries, injuriesFull: !!full,
      lines: lineup && lineup.f.length ? { f: lineup.f, d: lineup.d } : null,
      facts: pickFacts(landing, side, t.name || t.abbr, ranks, last10),
    };
  }
  return out;
}

module.exports = { findNhlId, fetchLanding, fetchRightRail, fetchLineupArticle, parseLineups, peopleOf, pickInjuries, cleanInjury, streakFact, rankFacts, pickFacts, cleanNote, buildPreview };
