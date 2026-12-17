// Hockey flashes for the message board: goals, penalties, period summaries and the final, read
// from the NHL's own play-by-play (api-web.nhle.com/v1/gamecenter/<id>/play-by-play).
// This file only turns plays into board text. server.js reads the feed, holds each flash for the
// hockey TV delay, and puts it on the board.

const NHL_BASE = process.env.NHL_BASE || 'https://api-web.nhle.com';

async function fetchJson(path) {
  const res = await fetch(`${NHL_BASE}${path}`, { headers: { 'User-Agent': 'game-day/1.0' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`NHL feed answered ${res.status}`);
  return res.json();
}

// Today's NHL games: [{ id, state, away, home }] in NHL team codes.
async function fetchNhlGames() {
  const body = await fetchJson('/v1/score/now');
  return (body.games || []).map((g) => ({ id: g.id, state: g.gameState || '', away: (g.awayTeam || {}).abbrev, home: (g.homeTeam || {}).abbrev }));
}

const fetchPlayByPlay = (id) => fetchJson(`/v1/gamecenter/${encodeURIComponent(id)}/play-by-play`);

// ---- text helpers ---------------------------------------------------------
const name = (o) => (o && (o.default || Object.values(o)[0])) || '';
const PERIOD = { 1: '1ST', 2: '2ND', 3: '3RD' };
function periodLabel(pd) {
  if (!pd) return '';
  if (pd.periodType === 'SO') return 'SHOOTOUT';
  if (pd.periodType === 'OT') return pd.number > 4 ? `${pd.number - 3}OT` : 'OT';
  return PERIOD[pd.number] || `${pd.number}TH`;
}
const clockOf = (p) => String(p.timeInPeriod || '').replace(/^0(\d:)/, '$1');
// "{green}{green} BRUINS GOAL {green}{green}", with fewer color tiles when the words are long.
function banner(words, color) {
  const tile = `{${color}}`;
  if (words.length <= 16) return `${tile}${tile} ${words} ${tile}${tile}`;
  if (words.length <= 18) return `${tile} ${words} ${tile}`;
  return words;
}
const pad = (s, n) => String(s).padEnd(n).slice(0, n);
const padL = (s, n) => String(s).padStart(n).slice(-n);

function rosterOf(pbp) {
  const map = new Map();
  for (const r of pbp.rosterSpots || []) map.set(r.playerId, { last: name(r.lastName), first: name(r.firstName), num: r.sweaterNumber, team: r.teamId });
  return map;
}
const lastName = (roster, id) => (roster.get(id) || {}).last || '';

function teams(pbp) {
  const a = pbp.awayTeam || {}, h = pbp.homeTeam || {};
  return { away: { id: a.id, abbr: a.abbrev, name: name(a.commonName) || a.abbrev }, home: { id: h.id, abbr: h.abbrev, name: name(h.commonName) || h.abbrev } };
}

// Skaters on the ice from situationCode "1551" (away goalie, away skaters, home skaters, home goalie).
function strength(p, ownerIsHome) {
  const s = String(p.situationCode || '');
  if (!/^\d{4}$/.test(s)) return '';
  const [ag, as, hs, hg] = s.split('').map(Number);
  const mine = ownerIsHome ? hs : as, theirs = ownerIsHome ? as : hs, theirGoalie = ownerIsHome ? ag : hg;
  if (!theirGoalie) return 'EMPTY NET';
  if (mine > theirs) return 'POWER PLAY';
  if (mine < theirs) return 'SHORTHANDED';
  return '';
}

// ---- totals up to a period -------------------------------------------------
// Goals, shots on goal and penalty minutes per team, counting plays up to and including `period`.
function totals(pbp, period = Infinity) {
  const t = teams(pbp);
  const out = { [t.away.id]: { G: 0, SOG: 0, PIM: 0 }, [t.home.id]: { G: 0, SOG: 0, PIM: 0 } };
  for (const p of pbp.plays || []) {
    const pd = p.periodDescriptor || {};
    if ((pd.number || 0) > period || pd.periodType === 'SO') continue;
    const d = p.details || {};
    const row = out[d.eventOwnerTeamId];
    if (!row) continue;
    if (p.typeDescKey === 'goal') { row.G++; row.SOG++; }
    else if (p.typeDescKey === 'shot-on-goal') row.SOG++;
    else if (p.typeDescKey === 'penalty') row.PIM += Number(d.duration) || 0;
  }
  return out;
}

// A small table that lines up: "      G SOG PIM" / "BOS   2  18   4".
function table(pbp, period, finalScore) {
  const t = teams(pbp), tot = totals(pbp, period);
  const row = (team) => {
    const r = tot[team.id];
    const g = finalScore ? finalScore[team.id] ?? r.G : r.G;
    return `${pad(team.abbr, 4)}${padL(g, 3)}${padL(r.SOG, 5)}${padL(r.PIM, 5)}`;
  };
  return [`${pad('', 4)}${padL('G', 3)}${padL('SOG', 5)}${padL('PIM', 5)}`, row(t.away), row(t.home)];
}

// ---- flashes ---------------------------------------------------------------
// Each flash: { kind, eventId, pages: [text], seconds (per page), hold (seconds the whole thing stays) }

function goalFlash(pbp, p, roster) {
  const t = teams(pbp), d = p.details || {};
  const isHome = d.eventOwnerTeamId === t.home.id;
  const team = isHome ? t.home : t.away;
  const scorer = lastName(roster, d.scoringPlayerId);
  const helpers = [d.assist1PlayerId, d.assist2PlayerId].filter(Boolean).map((id) => lastName(roster, id)).filter(Boolean);
  const str = strength(p, isHome);
  const lines = [
    banner(`${team.name} GOAL`, 'green'),
    scorer ? `${scorer}${d.scoringPlayerTotal ? ` (${d.scoringPlayerTotal})` : ''}` : '',
    helpers.length ? `FROM ${helpers.join(', ')}` : scorer ? 'UNASSISTED' : '',
    '',
    `${t.away.abbr} ${d.awayScore ?? ''}   ${t.home.abbr} ${d.homeScore ?? ''}`,
    [periodLabel(p.periodDescriptor), clockOf(p), str].filter(Boolean).join(' '),
  ];
  return { kind: 'goal', eventId: p.eventId, pages: [lines.join('\n')], seconds: 30 };
}

const PENALTY_TYPE = { MIN: '2 MIN', MAJ: '5 MIN MAJOR', MIS: '10 MIN MISCONDUCT', GMIS: 'GAME MISCONDUCT', MAT: 'MATCH', BEN: 'BENCH MINOR', PS: 'PENALTY SHOT' };
function penaltyFlash(pbp, p, roster) {
  const t = teams(pbp), d = p.details || {};
  const isHome = d.eventOwnerTeamId === t.home.id;
  const team = isHome ? t.home : t.away, other = isHome ? t.away : t.home;
  const who = lastName(roster, d.committedByPlayerId) || (d.servedByPlayerId ? `BENCH (${lastName(roster, d.servedByPlayerId)})` : 'BENCH');
  const what = String(d.descKey || 'penalty').replace(/-/g, ' ');
  const mins = d.typeCode === 'MIN' && Number(d.duration) === 4 ? '4 MIN' : PENALTY_TYPE[d.typeCode] || (d.duration ? `${d.duration} MIN` : '');
  const pp = ['MIN', 'MAJ', 'BEN', 'MAT'].includes(d.typeCode) ? `${other.abbr} POWER PLAY` : '';
  const lines = [
    banner(`PENALTY ${team.abbr}`, 'orange'),
    who,
    what,
    mins,
    pp,
    [periodLabel(p.periodDescriptor), clockOf(p)].filter(Boolean).join(' '),
  ];
  return { kind: 'penalty', eventId: p.eventId, pages: [lines.join('\n')], seconds: 20 };
}

function periodGoals(pbp, period, roster) {
  const t = teams(pbp);
  const abbr = (id) => (id === t.home.id ? t.home.abbr : t.away.abbr);
  return (pbp.plays || []).filter((p) => p.typeDescKey === 'goal' && (period == null || (p.periodDescriptor || {}).number === period))
    .map((p) => `${abbr((p.details || {}).eventOwnerTeamId)} ${lastName(roster, (p.details || {}).scoringPlayerId)} ${clockOf(p)}`.trim());
}

function periodFlash(pbp, p, roster) {
  const n = (p.periodDescriptor || {}).number;
  const page1 = [`END OF ${periodLabel(p.periodDescriptor)}`, '', ...table(pbp, n)].join('\n');
  const goals = periodGoals(pbp, n, roster);
  const pages = [page1];
  if (goals.length) pages.push([`${periodLabel(p.periodDescriptor)} PERIOD GOALS`, ...goals.slice(0, 5)].join('\n'));
  else pages.push([`${periodLabel(p.periodDescriptor)} PERIOD`, '', 'NO GOALS'].join('\n'));
  // Stays up through the intermission; the next period's first play takes it down (period-start).
  return { kind: 'period', eventId: p.eventId, pages, seconds: 15, hold: 20 * 60 };
}

function finalFlash(pbp, p, roster) {
  const t = teams(pbp);
  const a = Number((pbp.awayTeam || {}).score), h = Number((pbp.homeTeam || {}).score);
  const last = (pbp.plays || []).filter((x) => x.typeDescKey !== 'game-end').slice(-1)[0];
  const lastPd = (last && last.periodDescriptor) || (p && p.periodDescriptor) || {};
  const suffix = lastPd.periodType === 'SO' ? '/SO' : lastPd.periodType === 'OT' ? '/OT' : '';
  const winner = a > h ? t.away : h > a ? t.home : null;
  const score = { [t.away.id]: a, [t.home.id]: h };
  const page1 = [`FINAL${suffix}`, ...table(pbp, Infinity, score), '', winner ? banner(`${winner.name} WIN`, 'green') : ''].join('\n');
  // Goal scorers for the night, with how many each.
  const count = new Map();
  for (const x of pbp.plays || []) {
    if (x.typeDescKey !== 'goal' || (x.periodDescriptor || {}).periodType === 'SO') continue;
    const d = x.details || {};
    const key = `${d.eventOwnerTeamId === t.home.id ? t.home.abbr : t.away.abbr} ${lastName(roster, d.scoringPlayerId)}`;
    count.set(key, (count.get(key) || 0) + 1);
  }
  const scorers = [...count].map(([k, c]) => (c > 1 ? `${k} ${c}` : k));
  const pages = [page1];
  if (scorers.length) pages.push(['GOAL SCORERS', ...scorers.slice(0, 5)].join('\n'));
  return { kind: 'final', eventId: p ? p.eventId : 'final', pages, seconds: 15, hold: 20 * 60 };
}

// Tracks one game's plays and returns the new flashes since the last read. The first read of a game
// only learns what already happened (a restart mid-game doesn't replay old goals).
class NhlBoardFeed {
  constructor() { this.games = new Map(); this.periods = new Map(); } // gameId -> Set of eventIds seen; gameId -> last period ended

  update(pbp) {
    if (!pbp || !pbp.id) return [];
    const first = !this.games.has(pbp.id);
    const seen = this.games.get(pbp.id) || new Set();
    this.games.set(pbp.id, seen);
    if (this.games.size > 20) this.games.delete(this.games.keys().next().value);
    const roster = rosterOf(pbp);
    const out = [];
    const plays = pbp.plays || [];
    const ended = plays.some((x) => x.typeDescKey === 'game-end');
    for (const p of plays) {
      if (seen.has(p.eventId)) continue;
      seen.add(p.eventId);
      if (first) continue;
      const pd = p.periodDescriptor || {};
      const endedPeriod = this.periods.get(pbp.id);
      if (endedPeriod && pd.number > endedPeriod && p.typeDescKey !== 'period-end') {
        this.periods.delete(pbp.id);
        out.push({ kind: 'period-start', eventId: p.eventId, pages: [], seconds: 0 });
      }
      if (p.typeDescKey === 'period-end') this.periods.set(pbp.id, pd.number);
      if (p.typeDescKey === 'goal' && pd.periodType !== 'SO') out.push(goalFlash(pbp, p, roster));
      else if (p.typeDescKey === 'penalty') out.push(penaltyFlash(pbp, p, roster));
      else if (p.typeDescKey === 'period-end' && pd.periodType === 'REG') {
        // The end of the 3rd with a winner is the final, which follows right after.
        const tot = totals(pbp, pd.number), t = teams(pbp);
        const tied = tot[t.away.id].G === tot[t.home.id].G;
        if (pd.number < 3 || (tied && !ended)) out.push(periodFlash(pbp, p, roster));
      } else if (p.typeDescKey === 'game-end' && !seen.has('final')) { seen.add('final'); out.push(finalFlash(pbp, p, roster)); }
    }
    // Final without a game-end play (the feed skipped it): the state says it's over.
    if (/^(FINAL|OFF)$/.test(pbp.gameState || '') && !seen.has('final')) {
      seen.add('final');
      if (!first) out.push(finalFlash(pbp, null, roster));
    }
    if (first && ended) seen.add('final');
    return out;
  }
}

// Is the play still in the feed? (A goal taken back on review disappears.)
const stillThere = (pbp, eventId) => !pbp || (pbp.plays || []).some((p) => p.eventId === eventId);

module.exports = { fetchNhlGames, fetchPlayByPlay, NhlBoardFeed, stillThere, goalFlash, penaltyFlash, periodFlash, finalFlash, totals };
