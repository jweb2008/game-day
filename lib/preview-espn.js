// Pregame preview panels for the NBA and NFL, from ESPN's free feeds: star or quarterback matchup,
// projected starters, injuries, last 10, league ranks and the "number to know".
// The NHL's are in preview.js. A feed that's missing just leaves its panel out.

const { cleanInjury, rankFacts, streakFact } = require('./preview');

const ESPN_BASE = process.env.ESPN_BASE || 'https://site.api.espn.com/apis/site/v2/sports';
const ESPN_WEB = process.env.ESPN_WEB || 'https://site.web.api.espn.com/apis/common/v3/sports';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'game-day/1.0' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`ESPN preview feed answered ${res.status}`);
  return res.json();
}
const fetchDepth = (sport, league, abbr) => getJson(`${ESPN_BASE}/${sport}/${league}/teams/${encodeURIComponent(abbr.toLowerCase())}/depthcharts`);
const fetchInjuries = (sport, league) => getJson(`${ESPN_BASE}/${sport}/${league}/injuries`);
const fetchTeamStats = (sport, league) => getJson(`${ESPN_WEB}/${sport}/${league}/statistics/byteam?region=us&lang=en&contentorigin=espn&limit=50`);
const fetchPlayer = (sport, league, id) => getJson(`${ESPN_WEB}/${sport}/${league}/athletes/${encodeURIComponent(id)}/overview`);

const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const LEAGUES = { nba: 'NBA', nfl: 'NFL' };
const covers = (league) => !!LEAGUES[league];

// ---- projected starters ---------------------------------------------------------

const lastName = (full) => { const s = String(full || '').trim().replace(/,?\s+(jr\.?|sr\.?|ii|iii|iv|v)$/i, ''); return s.split(/\s+/).slice(1).join(' ') || s; };
const statusOf = (a) => String((arr(a.injuries)[0] || {}).status || '');
const sitsOut = (a) => /^(out|doubtful|injured reserve|suspen|physically|non-football|reserve)/i.test(statusOf(a));
const inDoubt = (a) => /^(questionable|day-to-day|probable)/i.test(statusOf(a));

const OFFENSE = ['qb', 'rb', 'te', 'wr1', 'wr2', 'wr3', 'lt', 'lg', 'c', 'rg', 'rt'];
const DEFENSE = ['lde', 'ldt', 'nt', 'rdt', 'rde', 'wlb', 'lilb', 'mlb', 'rilb', 'slb', 'lcb', 'rcb', 'ss', 'fs'];
const FIVE = ['pg', 'sg', 'sf', 'pf', 'c'];
const POS = { wr1: 'WR', wr2: 'WR', wr3: 'WR', lde: 'DE', rde: 'DE', ldt: 'DT', rdt: 'DT', wlb: 'LB', lilb: 'LB', mlb: 'LB', rilb: 'LB', slb: 'LB', lcb: 'CB', rcb: 'CB', ss: 'S', fs: 'S' };

// The first player at each spot on the depth chart who isn't ruled out and isn't starting elsewhere.
function pickStarters(depth, league, roster = []) {
  const charts = arr(depth && depth.depthchart).map((c) => c.positions || {});
  const from = (key, spots) => {
    const chart = charts.find((p) => p[key]);
    if (!chart) return [];
    const used = new Set();
    const list = spots.map((spot) => {
      const a = arr((chart[spot] || {}).athletes).find((x) => !sitsOut(x) && !used.has(String(x.id)));
      if (!a) return null;
      used.add(String(a.id));
      const r = roster.find((p) => p.id === String(a.id)) || {};
      return { id: String(a.id), full: a.displayName || '', name: lastName(a.displayName), pos: POS[spot] || spot.toUpperCase(), num: r.jersey || null, headshot: r.headshot || null, doubt: inDoubt(a) ? statusOf(a) : '' };
    }).filter(Boolean);
    // Two starters with one last name: add the initial, or more of the first name if that's the same too.
    return list.map((p) => {
      const same = list.filter((x) => x !== p && x.name === p.name);
      if (!same.length) return p;
      const n = [1, 2, 3].find((k) => !same.some((x) => x.full.slice(0, k) === p.full.slice(0, k))) || 1;
      return { ...p, name: `${p.full.slice(0, n)}. ${p.name}` };
    });
  };
  if (league === 'nba') return { five: from('pg', FIVE) };
  return { offense: from('qb', OFFENSE), defense: from('lcb', DEFENSE) };
}
// Whose season numbers the panels need.
const playersToRead = (s) => (s.five || arr(s.offense).slice(0, 1).filter((p) => p.pos === 'QB')).map((p) => p.id);

// { avgPoints: 27.8, ... } for the regular season.
function seasonOf(overview) {
  const st = (overview && overview.statistics) || {};
  const split = arr(st.splits).find((x) => /^regular season$/i.test(x.displayName || ''));
  return split ? Object.fromEntries(arr(st.names).map((n, i) => [n, num(split.stats[i])])) : null;
}

// ---- head to head -----------------------------------------------------------------

const one = (v) => v.toFixed(1), whole = (v) => Math.round(v).toLocaleString('en-US');
// Label, field, how to show it, and which way is better.
const DUEL = {
  nba: [['Points', 'avgPoints', one, 1], ['Rebounds', 'avgRebounds', one, 1], ['Assists', 'avgAssists', one, 1], ['Field goal %', 'fieldGoalPct', one, 1]],
  nfl: [['Passing yards', 'passingYards', whole, 1], ['Touchdowns', 'passingTouchdowns', whole, 1], ['Interceptions', 'interceptions', whole, -1], ['Passer rating', 'QBRating', one, 1]],
};
function pickDuel(league, starters, seasons) {
  const list = playersToRead(starters).map((id) => ({ p: (starters.five || starters.offense).find((x) => x.id === id), s: seasons[id] || {} }));
  // Basketball: the starter who scores the most.
  const top = league === 'nba' ? list.filter((x) => x.s.avgPoints != null).sort((a, b) => b.s.avgPoints - a.s.avgPoints)[0] : list[0];
  if (!top) return null;
  const { p, s } = top;
  const about = league === 'nba' ? (s.gamesPlayed ? `${s.gamesPlayed} game${s.gamesPlayed === 1 ? '' : 's'}` : '') : 'Projected starter';
  return {
    title: league === 'nba' ? 'Star matchup' : 'Quarterback matchup', name: p.full, last: p.name, num: p.num, headshot: p.headshot,
    sub: [p.num != null ? `#${p.num}` : '', [about, p.doubt.toLowerCase().replace(/-/g, ' ')].filter(Boolean).join(', ')].filter(Boolean).join(' · '),
    rows: DUEL[league].filter(([, k]) => s[k] != null).map(([label, k, show, dir]) => ({ label, value: show(s[k]), n: s[k] * dir })),
  };
}

// ---- injuries ----------------------------------------------------------------------

const ORDER = { Out: 0, Doubtful: 1, Questionable: 2, 'Day to day': 2, IR: 3 };
// The whole league's list, which (unlike the game summary's) has everyone. Null if it isn't there.
function pickTeamInjuries(all, team) {
  if (!all || !Array.isArray(all.injuries)) return null;
  const t = all.injuries.find((x) => String(x.id) === String(team.id));
  return arr(t && t.injuries).filter((x) => !/^active$/i.test(x.status || '')).map(cleanInjury).filter(Boolean)
    .sort((a, b) => (ORDER[a.status] ?? 1) - (ORDER[b.status] ?? 1));
}

// ---- ranks --------------------------------------------------------------------------

// Label, category ("Own ..." or "Opponent ..."), field, which way is better, how to show it.
// ESPN's own rank fields are wrong for the NBA, so the ranks are worked out here.
const RANKS = {
  nba: [
    ['Points per game', 'Own Offensive', 'avgPoints', 1, one],
    ['Points allowed', 'Opponent Offensive', 'avgPoints', -1, one],
    ['Rebounds', 'Own General', 'avgRebounds', 1, one],
    ['3-point %', 'Own Offensive', 'threePointFieldGoalPct', 1, one],
    ['Turnovers', 'Own Offensive', 'avgTurnovers', -1, one],
  ],
  nfl: [
    ['Points per game', 'Own Passing', 'totalPointsPerGame', 1, one],
    ['Points allowed', 'Opponent Passing', 'totalPointsPerGame', -1, one],
    ['Yards per game', 'Own Passing', 'netYardsPerGame', 1, whole],
    ['Yards allowed', 'Opponent Passing', 'netYardsPerGame', -1, whole],
    ['Turnover margin', 'Own Miscellaneous', 'turnOverDifferential', 1, (v) => (v > 0 ? `+${v}` : String(v))],
  ],
};
function pickTeamRanks(stats, league, abbr) {
  const teams = arr(stats && stats.teams);
  const read = (t, cat, field) => {
    const c = arr(t.categories).find((x) => x.displayName === cat);
    const names = c && arr((arr(stats.categories).find((x) => x.name === c.name && arr(x.names).length) || {}).names);
    const i = c ? names.indexOf(field) : -1;
    return i < 0 ? null : num(arr(c.values)[i]);
  };
  const me = teams.find((t) => (t.team || {}).abbreviation === abbr);
  if (!me) return [];
  return RANKS[league].map(([label, cat, field, dir, show]) => {
    const v = read(me, cat, field);
    if (v == null) return null;
    const all = teams.map((t) => read(t, cat, field)).filter((x) => x != null);
    return { label, value: show(v), rank: 1 + all.filter((x) => (x - v) * dir > 0).length, of: all.length };
  }).filter(Boolean);
}

// ---- last 10 and the last meeting, from the season schedule ----------------------------

const finished = (games, before) => arr(games).filter((g) => g.state === 'post' && g.home && g.away && Date.parse(g.start) < Date.parse(before) && (g.home.winner || g.away.winner || g.home.score != null))
  .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
function pickSeasonForm(games, abbr, before) {
  const all = finished(games, before).map((g) => {
    const [us, them] = g.home.abbr === abbr ? [g.home, g.away] : [g.away, g.home];
    return { r: us.winner ? 'W' : them.winner ? 'L' : 'T', opp: them.abbr };
  });
  if (!all.length) return null;
  const last = all.slice(-10), type = all[all.length - 1].r, n = (r) => last.filter((x) => x.r === r).length;
  const other = all.slice().reverse().findIndex((x) => x.r !== type);
  return { record: [n('W'), n('L'), ...(n('T') ? [n('T')] : [])].join('-'), streakType: type, streak: other < 0 ? all.length : other, games: last };
}
function pickMeeting(games, a, b, before) {
  const g = finished(games, before).filter((x) => [x.home.abbr, x.away.abbr].includes(a) && [x.home.abbr, x.away.abbr].includes(b)).pop();
  if (!g) return null;
  const [w, l] = [g.home, g.away].map((t) => ({ abbr: t.abbr, score: Number(t.score) })).sort((x, y) => y.score - x.score);
  return { date: new Date(g.start).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), winner: w, loser: l };
}

// ---- number to know -------------------------------------------------------------------

// Home, road and conference records, from the game summary: { ABBR: { home, road, vsconf } }.
function pickRecords(summary) {
  const comp = arr(((summary && summary.header) || {}).competitions)[0] || {};
  return Object.fromEntries(arr(comp.competitors).filter((c) => (c.team || {}).abbreviation)
    .map((c) => [c.team.abbreviation, Object.fromEntries(arr(c.record).map((r) => [r.type, r.summary || r.displayValue || '']))]));
}
const confName = (s) => (/american football/i.test(s) ? 'AFC' : /national football/i.test(s) ? 'NFC' : String(s || '').replace(/\s*conference$/i, '').replace(/ern$/, ''));
function pickEspnFacts(league, team, ctx) {
  const { ranks, last10, records = {}, atHome, conf, duel, season } = ctx;
  const out = [...streakFact(team, last10), ...rankFacts(team, ranks, LEAGUES[league])];
  const split = (rec, of, say) => {
    const [w, l, t = 0] = String(rec || '').split('-').map(Number), gp = w + l + t;
    if (!(gp >= 5) || (w / gp < 0.8 && w / gp > 0.2)) return;
    out.push({ w: 40 + Math.abs(w / gp - 0.5) * 60, n: rec, of, line: `The ${team} have won ${w} of ${gp} ${say}.`, small: `The ${team} are ${rec} ${of}.` });
  };
  split(atHome ? records.home : records.road, atHome ? 'at home' : 'on the road', atHome ? 'at home' : 'on the road');
  if (conf) split(records.vsconf, `against the ${conf}`, `against the ${conf}`);
  if (duel && season && league === 'nba' && season.avgPoints >= 20) {
    out.push({ w: season.avgPoints * 1.6, n: one(season.avgPoints), of: 'points a game', line: `${duel.name} leads the ${team}.`, small: `${duel.name} averages ${one(season.avgPoints)} points a game.` });
  }
  if (duel && season && league === 'nfl' && season.passingTouchdowns != null && season.interceptions != null && season.QBRating != null) {
    const s = `${season.passingTouchdowns} touchdown${season.passingTouchdowns === 1 ? '' : 's'} and ${season.interceptions} interception${season.interceptions === 1 ? '' : 's'}`;
    out.push({ w: season.QBRating >= 100 ? 50 : 20, n: one(season.QBRating), of: 'passer rating', line: `${duel.name} has ${s}.`, small: `${duel.name} has ${s}.` });
  }
  return out.sort((a, b) => b.w - a.w).slice(0, 3).map(({ w, ...x }) => x);
}

// ---- all together ------------------------------------------------------------------------

// parts: { stats, injuries, depth: {ABBR}, rosters: {ABBR}, players: {id: overview}, schedules: {ABBR: games}, records, standings }
function buildEspnPreview(game, parts = {}, summaryInjuries = null) {
  const { stats = null, injuries = null, depth = {}, rosters = {}, players = {}, schedules = {}, records = {}, standings = null } = parts;
  const lg = game.league, seasons = Object.fromEntries(Object.entries(players).map(([id, o]) => [id, seasonOf(o)]).filter(([, s]) => s));
  const confOf = (t) => (arr(standings).find((r) => r.abbr === t.abbr) || {}).conf || null;
  const { away, home } = game;
  const lastMeeting = pickMeeting(schedules[home.abbr], away.abbr, home.abbr, game.start) || pickMeeting(schedules[away.abbr], away.abbr, home.abbr, game.start);
  const out = { teams: {}, lastMeeting, firstMeeting: !lastMeeting && arr(schedules[home.abbr]).length > 0 };
  for (const t of [away, home]) {
    const starters = pickStarters(depth[t.abbr], lg, rosters[t.abbr] || []);
    const duel = pickDuel(lg, starters, seasons);
    const star = duel && (starters.five || starters.offense).find((p) => p.full === duel.name);
    const full = pickTeamInjuries(injuries, t);
    const ranks = pickTeamRanks(stats, lg, t.abbr), last10 = pickSeasonForm(schedules[t.abbr], t.abbr, game.start);
    const slim = (p) => ({ name: p.name, pos: p.pos, num: p.num, doubt: !!p.doubt });
    out.teams[t.abbr] = {
      duel, ranks, last10, injuries: full || (summaryInjuries || {})[t.abbr] || null, injuriesFull: !!full,
      five: starters.five && starters.five.length === 5 ? starters.five.map((p) => { const s = seasons[p.id] || {}; return { ...slim(p), pts: s.avgPoints ?? null, reb: s.avgRebounds ?? null, ast: s.avgAssists ?? null }; }) : null,
      starters: starters.offense && starters.offense.length ? { offense: starters.offense.map(slim), defense: starters.defense.map(slim) } : null,
      facts: pickEspnFacts(lg, t.name || t.abbr, { ranks, last10, records: records[t.abbr], atHome: t === home, conf: confOf(t) && confOf(home) === confOf(away) ? confName(confOf(t)) : null, duel, season: star && seasons[star.id] }),
    };
  }
  return out;
}

module.exports = { covers, fetchDepth, fetchInjuries, fetchTeamStats, fetchPlayer, pickStarters, playersToRead, pickRecords, buildEspnPreview };
