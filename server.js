// Game Day: reads the games you follow, holds them for your TV delay,
// and streams them to the screens in the lounge.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { nextShow } = require('./lib/newyear');
const { fetchRoster, matchesOf, normalizeField, fetchTeams, fetchScoreboard, fetchTeamSchedule, normalizeEvent, pickFollowed, pickFromSchedule } = require('./lib/espn');
const { DelayBuffer, diffGame } = require('./lib/delay');
const { Momentum } = require('./lib/momentum');
const momentum = new Momentum();
const { fetchNhlScores, NhlOverlay, espnAbbr } = require('./lib/nhl');
const { fetchNhlGames, fetchPlayByPlay, NhlBoardFeed, stillThere, goalFlash, penaltyFlash, periodFlash, finalFlash } = require('./lib/nhlboard');
const nhlOverlay = new NhlOverlay();
const { fetchSummary, fetchGamelog, fetchStandings, pickStats } = require('./lib/stats');
const { pickScoring, pickTimeouts, pickStars, pickBox, pickStandings, pickLastFive, pickMatchup, pickForm, pickLeaders, pickPeople, pickDrives } = require('./lib/summary');
const preview = require('./lib/preview');
const espnPreview = require('./lib/preview-espn');
const { LEAGUES, SPORTS, league: leagueInfo } = require('./lib/leagues');
const { Scroller, cleanSeconds, DEFAULT_SECONDS } = require('./lib/scroll');
const { cleanPick, describe: describePick, grade: gradePick } = require('./lib/bets');
const { Kalshi } = require('./lib/kalshi');
const { PolymarketUS } = require('./lib/polymarket');

// The sport for a league key: your teams' leagues first, then the calendar's catalog.
function sportOf(lg) {
  return (config.teams.find((t) => t.league === lg) || leagueInfo(lg) || {}).sport;
}

const ROOT = __dirname;
const LOCAL_CONFIG = path.join(ROOT, 'config.local.json'); // per-house settings, never in git

function loadConfig() {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  if (fs.existsSync(LOCAL_CONFIG)) {
    try {
      Object.assign(base, JSON.parse(fs.readFileSync(LOCAL_CONFIG, 'utf8')));
    } catch (err) {
      console.error('config.local.json is not valid JSON, ignoring it:', err.message);
    }
  }
  return base;
}

function saveLocal(patch) {
  let local = {};
  if (fs.existsSync(LOCAL_CONFIG)) {
    try { local = JSON.parse(fs.readFileSync(LOCAL_CONFIG, 'utf8')); } catch { local = {}; }
  }
  Object.assign(local, patch);
  fs.writeFileSync(LOCAL_CONFIG, JSON.stringify(local, null, 2));
}

const config = loadConfig();
require('./lib/pwhl').configure(config.pwhl);
// A team's key: what its game, slot, follow switch and events go by. It's the abbreviation unless two
// of your teams share one (the Bruins, the Boston Fleet and the Celtics are all BOS), then the team sets "key".
const keyOf = (t) => t.key || t.abbr;
const teamByKey = (k) => config.teams.find((t) => keyOf(t) === k) || null;
const abbrOfKey = (k) => (teamByKey(k) || {}).abbr || k;
const port = Number(process.env.PORT || config.port || 80);

// ---- feed -------------------------------------------------------------

const buffer = new DelayBuffer(180);
let live = { at: null, games: {} }; // newest feed data, not delayed
let lastFeedError = null;

function leagues() {
  const map = new Map();
  for (const t of config.teams) {
    const key = `${t.sport}/${t.league}`;
    if (!map.has(key)) map.set(key, { sport: t.sport, league: t.league, abbrs: [], teams: [] });
    map.get(key).abbrs.push(t.abbr);
    map.get(key).teams.push({ abbr: t.abbr, key: keyOf(t) });
  }
  return [...map.values()];
}

const scheduleCache = new Map(); // league:abbr -> { t, game }

// League team lists (colors, logos), refreshed once a day, to fill gaps in schedule data.
const teamDirs = new Map(); // league -> { t, map }
async function teamDirectory(lg) {
  const cached = teamDirs.get(lg.league);
  if (cached && Date.now() - cached.t < 24 * 3600 * 1000) return cached.map;
  try {
    const map = await fetchTeams(lg.sport, lg.league);
    teamDirs.set(lg.league, { t: Date.now(), map });
    return map;
  } catch (err) {
    console.error('teams error:', err.message);
    if (cached) return cached.map;
    teamDirs.set(lg.league, { t: Date.now() - 23 * 3600 * 1000, map: {} }); // try again in an hour
    return {};
  }
}

function fillTeam(t, dir) {
  const d = t && dir[t.abbr];
  if (!d) return;
  t.color = t.color || d.color;
  t.altColor = t.altColor || d.altColor;
  t.name = t.name || d.name;
  t.fullName = t.fullName || d.fullName;
  if (d.logo && (!t.logo || /\/500\/[a-z]+\.png$/.test(t.logo))) t.logo = d.logo;
}

// A team's next games after a given one, with each opponent's record (from the standings when we
// have them). Schedules are kept 6 hours.
const fullSchedCache = new Map(); // league:abbr -> { t, games }
async function seasonGames(lg, abbr) {
  const key = `${lg.league}:${abbr}`;
  let c = fullSchedCache.get(key);
  if (!c || Date.now() - c.t > 6 * 3600 * 1000) {
    try {
      const sched = await fetchTeamSchedule(lg.sport, lg.league, abbr);
      c = { t: Date.now(), games: (sched.events || []).map((ev) => normalizeEvent(ev, lg.league)).filter((g) => g.start && g.home && g.away) };
    } catch (err) {
      console.error('schedule error:', err.message);
      c = { t: Date.now() - 5 * 3600 * 1000, games: c ? c.games : [] };
    }
    fullSchedCache.set(key, c);
  }
  return c.games;
}
async function upcomingFor(lg, abbr, after, count, standingRows) {
  const games = await seasonGames(lg, abbr);
  const from = Date.parse(after.start || 0);
  const rec = (a) => ((standingRows || []).find((r) => r.abbr === a) || {}).record || null;
  return games
    .filter((g) => g.id !== after.id && Date.parse(g.start) > from && g.state !== 'post')
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, count)
    .map((g) => {
      const home = g.home.abbr === abbr;
      const opp = home ? g.away : g.home;
      return { start: g.start, home, broadcast: g.broadcast, opp: { abbr: opp.abbr, name: opp.name, logo: opp.logo, record: rec(opp.abbr) || opp.record || null } };
    });
}

async function nextFromSchedule(lg, abbr) {
  const cacheKey = `${lg.league}:${abbr}`;
  const cached = scheduleCache.get(cacheKey);
  if (cached && Date.now() - cached.t < 15 * 60 * 1000) return cached.game;
  try {
    const game = pickFromSchedule(await fetchTeamSchedule(lg.sport, lg.league, abbr), lg.league);
    if (game) { const dir = await teamDirectory(lg); fillTeam(game.home, dir); fillTeam(game.away, dir); }
    scheduleCache.set(cacheKey, { t: Date.now(), game });
    return game;
  } catch (err) {
    console.error('schedule error:', err.message);
    return cached ? cached.game : null;
  }
}

// Leagues shown on the ticker without following a team in them (config.tickerLeagues). Read at most
// every 15 s: the ticker doesn't need the 2-second game-time pace, and it's one more ESPN request.
const tickerBoards = new Map(); // league -> { t, items }
const tickerOnlyLeagues = () => {
  const followed = new Set(leagues().map((l) => l.league));
  return (Array.isArray(config.tickerLeagues) ? config.tickerLeagues : []).filter((k) => !followed.has(k) && leagueInfo(k));
};
async function tickerOnly() {
  const out = [];
  await Promise.all(tickerOnlyLeagues().map(async (key) => {
    const c = tickerBoards.get(key);
    if (!c || Date.now() - c.t > 15000) {
      const lg = leagueInfo(key);
      try { tickerBoards.set(key, { t: Date.now(), items: tickerItems(await fetchScoreboard(lg.sport, key, { groups: lg.groups }), key) }); }
      catch (err) { console.error(`ticker ${key}:`, err.message); if (c) c.t = Date.now(); else tickerBoards.set(key, { t: Date.now(), items: [] }); }
    }
  }));
  for (const key of tickerOnlyLeagues()) out.push(...(tickerBoards.get(key)?.items || []));
  return out;
}

// Every game in the leagues we follow, for the scrolling ticker.
function tickerItems(sb, league) {
  return (sb.events || []).map((ev) => {
    const g = normalizeEvent(ev, league);
    return {
      id: g.id, league, state: g.state, detail: g.detail, start: g.start, period: g.period, clock: g.clock,
      away: g.away ? { abbr: g.away.abbr, name: g.away.name, location: g.away.location, score: g.away.score } : null,
      home: g.home ? { abbr: g.home.abbr, name: g.home.name, location: g.home.location, score: g.home.score } : null,
    };
  }).filter((t) => t.away && t.home);
}

// The NHL feed is read only while an NHL game is on or about to start (config "nhlFeed": false turns it off).
// It is started at the same moment as the ESPN scoreboards, so it never slows the poll down.
let nhlFeedError = null;
let nhlLastSeenFirst = null; // the last goal the NHL feed had before ESPN, for the status page
function nhlWanted() {
  if (config.nhlFeed === false) return false;
  const soon = Date.now() + 30 * 60 * 1000;
  return Object.values(live.games || {}).some((g) => g.league === 'nhl' && (g.state === 'in' || (g.state === 'pre' && g.start && Date.parse(g.start) < soon)));
}
function readNhl() {
  return fetchNhlScores().then((m) => { nhlFeedError = null; return m; }, (err) => {
    if (!nhlFeedError) console.error('nhl feed error:', err.message);
    nhlFeedError = `${new Date().toISOString()} ${err.message}`;
    return null;
  });
}

async function pollOnce() {
  const games = {};
  const ticker = [];
  // Every league's scoreboard at once, so a goal never waits for another league's answer.
  const boards = await Promise.all(leagues().map((lg) => fetchScoreboard(lg.sport, lg.league).then((sb) => ({ sb }), (err) => ({ err }))));
  const nhlRead = nhlWanted() ? readNhl() : null;
  for (const [i, lg] of leagues().entries()) {
    const { sb, err } = boards[i];
    try {
      if (err) throw err;
      const picked = pickFollowed(sb, lg.league, lg.abbrs);
      for (const t of lg.teams) if (picked[t.abbr]) games[t.key] = picked[t.abbr];
      ticker.push(...tickerItems(sb, lg.league));
      // Teams with no game today: show their next game from the season schedule.
      for (const t of lg.teams) {
        if (games[t.key]) continue;
        const next = await nextFromSchedule(lg, t.abbr);
        if (next) games[t.key] = next;
      }
      lastFeedError = null;
    } catch (err) {
      lastFeedError = `${new Date().toISOString()} ${err.message}`;
      console.error('feed error:', err.message);
      // Keep showing the last good data for this league rather than blanking the screen.
      for (const t of lg.teams) if (live.games[t.key]) games[t.key] = live.games[t.key];
      ticker.push(...(live.ticker || []).filter((t) => t.league === lg.league));
    }
  }
  // Leagues on the ticker only (config.tickerLeagues, e.g. NBA): their scores scroll along the bottom.
  ticker.push(...(await tickerOnly()));
  // Games picked on the calendar come first, so on game day they win the screens.
  const watched = await pollWatched();
  const all = { ...watched, ...games };
  // A picked game that one of your teams is playing in: the calendar pick wins, so it isn't shown or celebrated twice.
  const watchedIds = new Set(Object.values(watched).map((g) => g.id));
  for (const [k, g] of Object.entries(games)) if (watchedIds.has(g.id)) delete all[k];
  // Hockey: the NHL's own feed, read alongside ESPN, raises a score as soon as either one has the goal.
  if (nhlRead) {
    const nhl = await nhlRead;
    for (const a of nhlOverlay.apply(all, nhl)) {
      nhlLastSeenFirst = { ...a, at: new Date().toISOString() };
      console.log(`nhl feed: ${a.team} goal (${a.espn} -> ${a.nhl}) seen before ESPN`);
    }
  }
  // Fast path: the scores go out now, with the last poll's stats and panels, so a goal (its takeover
  // and the lights) never waits on summary, standings or game log downloads. Those come right after.
  carryExtras(live.games, all);
  noteScores(live.games, all);
  noteFinals(live.games, all);
  live = { at: new Date().toISOString(), games: all, ticker };
  pushLive();
  await addStats(all);
  live = { at: new Date().toISOString(), games: all, ticker };
  pushLive();
}

// What addStats puts on a game. The fast snapshot borrows these from the last poll so panels don't blink.
const EXTRAS = ['stats', 'form', 'leaders', 'matchup', 'spotlight', 'standings', 'box', 'scoring', 'upcoming', 'stars', 'drives', 'preview'];
function carryExtras(before, after) {
  const prev = new Map(Object.values(before || {}).map((g) => [g.id, g]));
  for (const g of Object.values(after)) {
    const old = prev.get(g.id);
    if (!old || old === g || old.state !== g.state) continue;
    for (const k of EXTRAS) if (g[k] === undefined && old[k] !== undefined) g[k] = old[k];
  }
}

// Into the delay buffer, and a tick timed for the moment it is due, instead of waiting for the next
// once-a-second tick (at a 0 delay that is the moment it arrives).
function pushLive() {
  buffer.push(live);
  for (const d of delaysInUse()) setTimeout(tick, Math.max(0, d) * 1000 + 20);
}

// When each game went final, so the screens can hold the postgame (stats, stars, what's next)
// before moving on. A game already final when the app started counts as ending 3 hours after its start.
const finalAt = new Map();
function noteFinals(before, after) {
  const prev = new Map(Object.values(before || {}).map((g) => [g.id, g]));
  for (const g of Object.values(after)) {
    if (g.state !== 'post' || finalAt.has(g.id)) continue;
    const old = prev.get(g.id);
    finalAt.set(g.id, old && old.state !== 'post' ? Date.now() : Math.min(Date.now(), Date.parse(g.start || 0) + 3 * 3600 * 1000));
  }
  if (finalAt.size > 200) finalAt.delete(finalAt.keys().next().value);
}

// What update.sh last did (written by the script, newest first).
function readUpdateLog() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'update-log.json'), 'utf8')).slice(0, 5); } catch { return []; }
}

// ---- Sync to a score ---------------------------------------------------------
// When each score first showed up in ESPN's feed (before the delay). Tapping "Sync" the moment
// a score happens on your TV sets the delay to how long ago the app saw it, so the screens and
// lights land with the TV. The score is the anchor; the clock is not (ESPN's clock lags in chunks).
const scoreLog = []; // newest first: { id, key, team, score, at }
function noteScores(before, after) {
  const prev = new Map(Object.values(before || {}).map((g) => [g.id, g]));
  for (const [key, g] of Object.entries(after)) {
    const old = prev.get(g.id);
    if (!old || g.state !== 'in') continue;
    for (const side of ['home', 'away']) {
      if (g[side] && old[side] && Number(g[side].score) > Number(old[side].score)) {
        if (scoreLog.some((x) => x.id === g.id && x.team === g[side].abbr && x.score === g[side].score)) continue;
        scoreLog.unshift({ id: g.id, key, league: g.league, team: g[side].abbr, score: g[side].score, at: Date.now() });
        // Read the summary again on the next poll, so the scorer is known before the delayed takeover.
        const c = summaryCache.get(g.id); if (c) c.t = 0;
      }
    }
  }
  scoreLog.length = Math.min(scoreLog.length, 30);
}

// The score to sync to: the newest one in the game on the screens, else the newest anywhere,
// as long as it's within the delay buffer.
function syncTarget(gameId) {
  const fresh = scoreLog.filter((x) => Date.now() - x.at <= 175 * 1000);
  if (gameId) return fresh.find((x) => x.id === gameId || x.key === gameId) || null;
  const pick = slotPick(shown ? followedGames(shown.games) : {});
  const mainId = pick && shown && shown.games[pick.mode === 'break' ? pick.main : pick.key]?.id;
  const feat = featured() && live.games[featured()]?.id;
  return fresh.find((x) => x.id === mainId) || fresh.find((x) => x.id === feat) || fresh[0] || null;
}

function setDelay(seconds) {
  config.delaySeconds = seconds;
  saveLocal({ delaySeconds: seconds });
  broadcast('state', screenState());
}

// ---- Delay by stream and sport --------------------------------------------
// The main delay (delaySeconds) comes from the stream you picked in Home Assistant (YouTube TV,
// Fubo...). Each sport can add or take off seconds on top of it (e.g. {"hockey": 8}), because the
// feeds differ: hockey goals come from the NHL's faster feed, football from ESPN. Those per-sport
// seconds are kept per stream (config.streamSportOffsets, e.g. {"Fubo": {"hockey": 8}}), since each
// service lags differently per sport. Home Assistant says which stream is on with ?stream= on its
// delay call (or POST /api/stream). A stream with nothing saved yet starts from the default set
// (config.sportOffsets, also used while no stream is known).
const SPORTS_WITH_DELAY = ['football', 'hockey', 'basketball', 'baseball', 'soccer'];
function cleanOffsets(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (Number.isFinite(v) && v !== 0) out[k] = v;
  return out;
}
function currentStream() {
  return typeof config.stream === 'string' && config.stream.trim() ? config.stream.trim() : null;
}
function sportOffsets() {
  const st = currentStream();
  const per = config.streamSportOffsets || {};
  return cleanOffsets(st && per[st] ? per[st] : config.sportOffsets);
}
function delayFor(sport) {
  return Math.min(175, Math.max(0, config.delaySeconds + (sportOffsets()[sport] || 0)));
}
function delaysInUse() {
  return [...new Set([config.delaySeconds, ...SPORTS_WITH_DELAY.map(delayFor)])];
}
function setSportOffset(sport, seconds) {
  const all = sportOffsets();
  if (!seconds) delete all[sport]; else all[sport] = seconds;
  const st = currentStream();
  if (st) {
    config.streamSportOffsets = { ...(config.streamSportOffsets || {}), [st]: all };
    saveLocal({ streamSportOffsets: config.streamSportOffsets });
  } else {
    config.sportOffsets = all;
    saveLocal({ sportOffsets: all });
  }
  broadcast('state', screenState());
}
// Returns true when the stream changed.
function setStream(name) {
  const next = String(name || '').trim().slice(0, 60) || null;
  if (next === currentStream()) return false;
  config.stream = next;
  saveLocal({ stream: next });
  console.log(`stream: ${next || '(none)'}, by sport ${JSON.stringify(sportOffsets())}`);
  broadcast('state', screenState());
  return true;
}
function delayInfo() {
  return {
    delaySeconds: config.delaySeconds,
    stream: currentStream(),
    sportOffsets: sportOffsets(),
    sportDelays: Object.fromEntries(SPORTS_WITH_DELAY.map((sp) => [sp, delayFor(sp)])),
  };
}

// ---- the watch list (games picked on the calendar) ---------------------
// Each one: { id, league, date: 'YYYYMMDD', start, cheer: 'home'|'away'|'both'|'none', away, home, label }.
// Its game joins the screens from 3 hours before the start until 90 minutes after the final,
// under the key G<id> so it never mixes with your own teams.

const finalSeen = new Map(); // id -> when the final was first seen

// Every game on a scoreboard, in the shape its kind of league needs.
function gamesFromBoard(sb, lgKey) {
  const kind = (leagueInfo(lgKey) || {}).kind || 'team';
  const events = sb.events || [];
  if (kind === 'field') return events.map((ev) => normalizeField(ev, lgKey));
  if (kind === 'match') return events.flatMap((ev) => matchesOf(ev, lgKey));
  return events.map((ev) => normalizeEvent(ev, lgKey)).filter((g) => g.home && g.away);
}

// When a pick is over: its end (golf and racing run for days), else 12 hours after the start.
const watchEnd = (w) => (w.end ? Date.parse(w.end) + 12 * 3600 * 1000 : Date.parse(w.start) + 12 * 3600 * 1000);

function watchList() {
  // Drop picks that ended more than two days ago.
  const cutoff = Date.now() - 2 * 24 * 3600 * 1000;
  const list = (config.watch || []).filter((w) => watchEnd(w) > cutoff);
  if (list.length !== (config.watch || []).length) { config.watch = list; saveLocal({ watch: list }); }
  return list;
}

async function pollWatched() {
  const now = Date.now();
  const out = {};
  const boards = new Map();
  for (const w of watchList()) {
    const start = Date.parse(w.start);
    if (now < start - 3 * 3600 * 1000 || now > watchEnd(w)) continue;
    const lg = leagueInfo(w.league);
    if (!lg) continue;
    // Golf and racing run for days: read today's board for them, not the day they were picked.
    const dates = lg.kind === 'field' ? null : w.date;
    const key = `${w.league}:${dates || 'now'}`;
    if (!boards.has(key)) {
      try { boards.set(key, gamesFromBoard(await fetchScoreboard(lg.sport, w.league, { dates, groups: lg.groups }), w.league)); }
      catch (err) { console.error('watch feed error:', err.message); boards.set(key, null); }
    }
    const found = (boards.get(key) || []).find((g) => String(g.id) === String(w.id));
    const game = found || live.games[`G${w.id}`];
    if (!game) continue;
    if (game.state === 'post') {
      if (!finalSeen.has(w.id)) finalSeen.set(w.id, now);
      if (now - finalSeen.get(w.id) > 90 * 60 * 1000) continue;
    }
    game.watch = { cheer: w.cheer };
    out[`G${w.id}`] = game;
  }
  return out;
}

// Calendar: every game in a league on one day.
const calendarCache = new Map(); // league:date -> { t, games }

async function calendarDay(lgKey, date) {
  const lg = leagueInfo(lgKey);
  if (!lg) throw new Error('unknown league');
  const key = `${lgKey}:${date}`;
  const cached = calendarCache.get(key);
  if (cached && Date.now() - cached.t < 60 * 1000) return cached.games;
  const games = gamesFromBoard(await fetchScoreboard(lg.sport, lgKey, { dates: date, groups: lg.groups }), lgKey);
  calendarCache.set(key, { t: Date.now(), games });
  return games;
}

const brief = (t) => (t ? { abbr: t.abbr, name: t.name, fullName: t.fullName, logo: t.logo, color: t.color, record: t.record } : null);

// From ESPN's game summary: box score stats (live), recent form and players to watch (pregame),
// drives and headshots (live football). Live games refresh every 10s, pregame within 36 hours every
// 10 minutes, a final once.
const summaryCache = new Map(); // eventId -> { t, state, extra, raw }
const HEADSHOT_PATH = { nfl: 'nfl', nhl: 'nhl', nba: 'nba', mlb: 'mlb', wnba: 'wnba', 'college-football': 'college-football', 'mens-college-basketball': 'mens-college-basketball' };

function summaryDue(game, cached) {
  if (!cached) return true;
  if (cached.state === 'post' && game.state === 'post') return false;
  const age = Date.now() - cached.t;
  if (game.state === 'in') return age > 10000;
  if (game.state === 'post') return true; // the final, once
  return age > 10 * 60 * 1000;
}

function readSummary(summary, game) {
  const sportPath = HEADSHOT_PATH[game.league] || null;
  const people = pickPeople(summary, sportPath);
  const box = pickBox(summary, sportPath);
  return {
    stars: game.state === 'post' ? pickStars(summary, game, box) : null,
    stats: pickStats(summary, game.league, game.away?.id, game.home?.id),
    form: pickForm(summary),
    leaders: pickLeaders(summary, sportPath),
    matchup: pickMatchup(summary),
    box: pickBox(summary, sportPath),
    injuries: preview.pickInjuries(summary),
    records: game.state === 'pre' ? espnPreview.pickRecords(summary) : null,
    drives: /football|nfl|cfl|ufl/.test(game.league) ? pickDrives(summary, people) : null,
    scoring: pickScoring(summary, game, people, sportPath),
    timeouts: game.league === 'nba' ? pickTimeouts(summary) : null,
  };
}

// Standings for pregame screens, per league, refreshed every 30 minutes.
const standingsCache = new Map(); // league -> { t, rows }
async function standingsFor(lg) {
  const c = standingsCache.get(lg);
  if (c && Date.now() - c.t < 30 * 60 * 1000) return c.rows;
  try {
    const rows = pickStandings(await fetchStandings(sportOf(lg), lg));
    standingsCache.set(lg, { t: Date.now(), rows });
    return rows;
  } catch (err) {
    console.error('standings error:', err.message);
    standingsCache.set(lg, { t: Date.now() - 25 * 60 * 1000, rows: c ? c.rows : null }); // retry in 5 minutes
    return c ? c.rows : null;
  }
}

// Spotlight (pregame): each team's top player in its first leader category (goals, passing yards...),
// game by game over their last five. Game logs change once a game, so they're kept for 6 hours.
const gamelogCache = new Map(); // athleteId -> { t, data }
// Spotlights, last five games each. Hockey: a forward (the team's top scorer), the defenseman with
// the most points lately, and the goalie who has been starting. Other sports: the top leader.
const rosterCache = new Map(); // "league:abbr" -> { t, list }
async function gamelogOf(game, id) {
  let c = gamelogCache.get(id);
  if (!c || Date.now() - c.t > 6 * 3600 * 1000) {
    try { c = { t: Date.now(), data: await fetchGamelog(sportOf(game.league), game.league, id) }; }
    catch (err) { console.error('game log error:', err.message); c = { t: Date.now() - 5 * 3600 * 1000, data: null }; } // retry in an hour
    gamelogCache.set(id, c);
  }
  return c.data;
}
async function rosterOf(game, abbr) {
  const key = `${game.league}:${abbr}`;
  let c = rosterCache.get(key);
  if (!c || Date.now() - c.t > 12 * 3600 * 1000) {
    try { c = { t: Date.now(), list: await fetchRoster(sportOf(game.league), game.league, abbr) }; }
    catch (err) { console.error('roster error:', err.message); c = { t: Date.now() - 11 * 3600 * 1000, list: [] }; }
    rosterCache.set(key, c);
  }
  return c.list;
}
const lastFive = (data, ...stats) => { for (const st of stats) { const g = data && pickLastFive(data, st); if (g && g.length) return { stat: st, games: g }; } return null; };
const recent = (games, days = 21) => games.filter((x) => x.date && Date.now() - Date.parse(x.date) < days * 86400 * 1000).length;
const sum = (games) => games.reduce((a, x) => a + x.value, 0);

async function spotlight(game, leaders) {
  const hockey = /hockey|nhl/.test(game.league);
  const out = {};
  for (const [abbr, list] of Object.entries(leaders || {})) {
    const cards = [];
    // Forward (or, outside hockey, the team's first leader).
    const top = (list || []).find((p) => p.id && p.stat && (!hockey || !/^(D|G)$/.test(p.pos))) || (list || [])[0];
    if (top && top.id && top.stat) {
      const data = await gamelogOf(game, top.id);
      const games = data ? pickLastFive(data, top.stat) : null;
      if (games && games.length) cards.push({ role: hockey ? 'Forward' : '', name: top.name, short: top.short, pos: top.pos, headshot: top.headshot, label: top.label, games });
    }
    if (hockey) {
      const roster = await rosterOf(game, abbr);
      const isD = (p) => /^D$/i.test(p.pos) || /defen/i.test(p.group) || /defen/i.test(p.pos);
      const isG = (p) => /^G$/i.test(p.pos) || /goal/i.test(p.group) || /goal/i.test(p.pos);
      const logs = async (people, ...stats) => (await Promise.all(people.map(async (p) => {
        const f = lastFive(await gamelogOf(game, p.id), ...stats);
        return f ? { p, ...f } : null;
      }))).filter((x) => x && recent(x.games) > 0);
      // Defenseman: most points over his last five.
      const ds = await logs(roster.filter(isD), 'points', 'PTS');
      ds.sort((a, b) => sum(b.games) - sum(a.games) || recent(b.games) - recent(a.games));
      if (ds[0]) cards.push({ role: 'Defense', name: ds[0].p.name, short: ds[0].p.short, pos: 'D', headshot: ds[0].p.headshot, label: 'Points', games: ds[0].games });
      // Goalie: the one with the most starts lately, by save percentage (saves if that's missing).
      const gs = await logs(roster.filter(isG), 'savePct', 'SV%', 'saves', 'SV');
      gs.sort((a, b) => recent(b.games, 14) - recent(a.games, 14) || Date.parse(b.games[b.games.length - 1].date || 0) - Date.parse(a.games[a.games.length - 1].date || 0));
      if (gs[0]) {
        const pct = /pct|%/i.test(gs[0].stat);
        cards.push({ role: 'Goalie', name: gs[0].p.name, short: gs[0].p.short, pos: 'G', headshot: gs[0].p.headshot, label: pct ? 'Save %' : 'Saves', avg: pct, games: gs[0].games });
      }
    }
    if (cards.length) out[abbr] = cards;
  }
  return out;
}

// Pregame previews (goalies, ranks, last 10, injuries, lines). The NHL's pages are read every 10
// minutes, each on its own, so one that fails keeps its last good copy and never hides the others.
const nhlPreviewCache = new Map(); // ESPN game id -> { t, nhlId, landing, rail, article }
async function nhlPreview(game) {
  let c = nhlPreviewCache.get(game.id);
  if (c && Date.now() - c.t < 10 * 60 * 1000) return c;
  c = { ...(c || {}), t: Date.now() };
  nhlPreviewCache.set(game.id, c);
  try {
    if (!c.nhlId) c.nhlId = await preview.findNhlId(game);
    if (c.nhlId) {
      const parts = { landing: preview.fetchLanding, rail: preview.fetchRightRail, article: preview.fetchLineupArticle };
      await Promise.all(Object.entries(parts).map(async ([k, read]) => {
        try { c[k] = (await read(c.nhlId)) || c[k] || null; }
        catch (err) { console.error(`preview ${k} error:`, err.message); }
      }));
    }
  } catch (err) { console.error('preview error:', err.message); }
  if (nhlPreviewCache.size > 60) nhlPreviewCache.delete(nhlPreviewCache.keys().next().value);
  return c;
}
// NBA and NFL: ESPN's depth charts, injury list, team stats and season numbers. Each answer is kept
// for its own while; a failed read keeps the last good one and tries again in 5 minutes.
const previewParts = new Map(); // what -> { until, v }
async function previewPart(what, minutes, read) {
  let c = previewParts.get(what);
  if (c && Date.now() < c.until) return c.v;
  try { c = { until: Date.now() + minutes * 60000, v: await read() }; }
  catch (err) { console.error(`preview ${what} error:`, err.message); c = { until: Date.now() + 5 * 60000, v: c ? c.v : null }; }
  previewParts.delete(what);
  previewParts.set(what, c);
  if (previewParts.size > 400) previewParts.delete(previewParts.keys().next().value);
  return c.v;
}
async function espnPreviewParts(game, records) {
  const lg = game.league, sport = sportOf(lg), depth = {}, rosters = {}, schedules = {}, players = {};
  const both = [game.away, game.home].map((t) => t.abbr);
  const [stats, injuries] = await Promise.all([
    previewPart(`${lg} team stats`, 60, () => espnPreview.fetchTeamStats(sport, lg)),
    previewPart(`${lg} injuries`, 10, () => espnPreview.fetchInjuries(sport, lg)),
    ...both.map(async (abbr) => {
      depth[abbr] = await previewPart(`${lg} ${abbr} depth chart`, 10, () => espnPreview.fetchDepth(sport, lg, abbr));
      rosters[abbr] = await rosterOf(game, abbr);
      schedules[abbr] = await seasonGames({ sport, league: lg }, abbr);
      const ids = espnPreview.playersToRead(espnPreview.pickStarters(depth[abbr], lg));
      await Promise.all(ids.map(async (id) => { players[id] = await previewPart(`${lg} player ${id}`, 180, () => espnPreview.fetchPlayer(sport, lg, id)); }));
    }),
  ]);
  return { stats, injuries, depth, rosters, schedules, players, records: records || {}, standings: game.standings };
}
async function addPreview(game, injuries, records) {
  if (!game.away || !game.home) return;
  const p = espnPreview.covers(game.league)
    ? espnPreview.buildEspnPreview(game, await espnPreviewParts(game, records), injuries)
    : preview.buildPreview(game, game.league === 'nhl' && config.nhlFeed !== false ? await nhlPreview(game) : {}, injuries);
  // A number typed on the status page leads; the automatic facts follow it.
  for (const [abbr, note] of Object.entries((config.previewNotes || {})[game.id] || {})) if (p.teams[abbr]) p.teams[abbr].facts.unshift(note);
  game.preview = p;
}

async function addStats(games) {
  const seen = new Set();
  for (const game of Object.values(games)) {
    if (game.kind === 'field' || game.kind === 'match') continue; // no box score to show
    const soon = game.state !== 'pre' || (game.start && Date.parse(game.start) - Date.now() < 36 * 3600 * 1000);
    if (!soon) continue;
    // Leagues without an ESPN game summary (the PWHL): no box score, just what's next.
    const noSummary = (leagueInfo(game.league) || {}).summary === false;
    if (noSummary) { await addUpcoming(game, null); continue; }
    if (!seen.has(game.id)) {
      seen.add(game.id);
      const cached = summaryCache.get(game.id);
      if (summaryDue(game, cached)) {
        try {
          const raw = await fetchSummary(sportOf(game.league), game.league, game.id);
          summaryCache.set(game.id, { t: Date.now(), state: game.state, extra: readSummary(raw, game), raw });
        } catch (err) {
          console.error('summary error:', err.message);
          // Don't hammer ESPN while it's failing (the feed is checked every 2 seconds in a game).
          if (cached) cached.t = Date.now();
          else summaryCache.set(game.id, { t: Date.now(), state: game.state, extra: null, raw: null });
        }
      }
    }
    const extra = summaryCache.get(game.id)?.extra;
    if (!extra) continue;
    game.stats = game.state === 'pre' ? [] : extra.stats;
    if (game.state === 'pre') {
      game.form = extra.form; game.leaders = extra.leaders; game.matchup = extra.matchup;
      game.spotlight = await spotlight(game, extra.leaders);
      game.standings = await standingsFor(game.league);
      await addPreview(game, extra.injuries, extra.records);
    }
    if (game.state !== 'pre' && extra.box && Object.keys(extra.box).length) game.box = extra.box;
    if (game.state !== 'pre' && extra.scoring && extra.scoring.length) game.scoring = extra.scoring;
    // Upcoming games: the next five for each team before this game, the very next one after it.
    if (game.state === 'pre' || game.state === 'post') await addUpcoming(game, game.state === 'post' ? await standingsFor(game.league) : game.standings);
    if (game.state === 'post' && extra.stars && extra.stars.length) game.stars = extra.stars;
    if (game.state === 'in' && extra.timeouts) game.timeouts = extra.timeouts;
    if (game.state === 'in' && extra.drives) game.drives = extra.drives;
    if (game.state === 'post' && extra.drives) game.drives = { lastScore: extra.drives.lastScore };
  }
  // Forget games that have dropped off the board.
  const current = new Set(Object.values(games).map((g) => g.id));
  for (const id of summaryCache.keys()) if (!current.has(id)) summaryCache.delete(id);
}

async function addUpcoming(game, rows) {
  if (game.state !== 'pre' && game.state !== 'post') return;
  const lg = { sport: sportOf(game.league), league: game.league };
  game.upcoming = {};
  for (const t of [game.away, game.home]) {
    if (t && t.abbr) game.upcoming[t.abbr] = await upcomingFor(lg, t.abbr, game, game.state === 'pre' ? 5 : 1, rows);
  }
}

function busy() {
  const soon = Date.now() + 30 * 60 * 1000;
  return Object.values(live.games).some(
    (g) => g.state === 'in' || (g.state === 'pre' && g.start && Date.parse(g.start) < soon)
  );
}

async function pollLoop() {
  // One bad poll (odd data from ESPN) must never take the server, and the screens, down with it.
  try { await pollOnce(); } catch (err) { lastFeedError = `${new Date().toISOString()} ${err.message}`; console.error('poll failed:', err.stack || err.message); }
  const wait = busy() ? config.pollSeconds : config.idlePollSeconds;
  setTimeout(pollLoop, Math.max(2, wait) * 1000);
}

// ---- delayed view + events -------------------------------------------

let shown = null; // the delayed snapshot the screens are showing
const recentEvents = [];
const recentTD = new Map(); // "gameId:abbr" -> time of their last touchdown, to tell a 2-point try from a safety

// What kind of score it was, so the screens know which takeover to run.
function scoreKind(ev, game) {
  const scoring = game.league === 'nhl' ? 'goals' : game.league === 'nfl' ? 'football' : (leagueInfo(game.league) || {}).scoring;
  if (scoring === 'goals') return 'goal';
  if (scoring !== 'football') return 'point'; // basketball and baseball: no score takeover
  const key = `${game.id}:${ev.team}`;
  if (ev.points >= 6) { recentTD.set(key, Date.now()); return 'touchdown'; }
  if (ev.points === 3) return 'fieldgoal';
  if (ev.points === 2) return Date.now() - (recentTD.get(key) || 0) < 5 * 60 * 1000 ? 'twopoint' : 'safety';
  return 'extrapoint';
}

// The scoring play behind a score event: the newest play for that team whose score is at or under
// the score the screens now show. The summary is read ahead of the delay, so it's usually there.
function scoringPlayFor(game, ev) {
  const c = summaryCache.get(game.id);
  const list = (c && c.extra && c.extra.scoring) || game.scoring || [];
  const side = game.home && game.home.abbr === ev.team ? 'home' : 'away';
  const mine = list.filter((p) => p.team === ev.team || p.side === side);
  // A touchdown's play already counts the try after it (ESPN lists 7, the screens may still show 6).
  const room = ev.points >= 6 ? 2 : 0;
  const fits = mine.filter((p) => !Number.isFinite(p[side]) || p[side] <= Number(ev.score) + room);
  const p = fits[fits.length - 1];
  if (!p || (Number.isFinite(p[side]) && p[side] <= Number(ev.score) - Number(ev.points || 0))) return null; // older than this score
  return { scorer: p.scorer, how: p.how, type: p.type };
}

// ---- Player card at replay time ---------------------------------------------
// A score's takeover goes out the moment the score shows, with no wait for who scored. The scorer
// card follows about when the broadcast runs its first replay (scorerCardSeconds, default 20 s
// after the delayed score), so it lands with the replay rather than holding up the goal.
const CARD_KINDS = ['goal', 'touchdown', 'fieldgoal', 'safety'];
function queueScorerCard(event) {
  if (event.type !== 'score' || !CARD_KINDS.includes(event.kind)) return;
  const after = Math.max(0, Number(config.scorerCardSeconds ?? 20)) * 1000;
  const started = Date.now();
  const attempt = () => {
    const game = (shown && shown.games[event.follow]) || (live.games && live.games[event.follow]);
    const play = event.test ? event.play : game && String(game.id) === String(event.game) ? scoringPlayFor(game, event) : null;
    if (play && play.scorer) {
      const card = { type: 'scorer', follow: event.follow, game: event.game, league: event.league, team: event.team, kind: event.kind,
        cheerTeams: event.cheerTeams, test: event.test || undefined, play, line: game ? statLine(game, event.team, play.scorer) : '', at: new Date().toISOString() };
      console.log('scorer card:', play.scorer.name, card.line);
      return broadcast('game', card); // screens only: Home Assistant's lights already fired on the score
    }
    // ESPN hasn't named the scorer yet: keep looking for another minute, then let it go.
    if (Date.now() - started < after + 60000) setTimeout(attempt, 3000);
  };
  setTimeout(attempt, after);
}

// The scorer's game so far, from the box score: "2 G · 1 A · 5 SOG", "14 car · 82 yds · 1 TD".
function statLine(game, team, scorer) {
  const box = game.box && game.box[team];
  if (!box || !scorer) return '';
  const same = (p) => p.name === scorer.name || (p.short && p.short === scorer.short);
  const rows = (box.skaters || []).filter(same);
  if (!rows.length) return '';
  const n = (v) => (v == null || v === '' ? null : v);
  if (game.league === 'nhl' || /hockey/.test(sportOf(game.league) || '')) {
    const p = rows[0];
    return [n(p.G) != null && `${p.G} G`, n(p.A) != null && `${p.A} A`, n(p.SOG) != null && `${p.SOG} SOG`].filter(Boolean).join(' · ');
  }
  const parts = [];
  for (const r of rows) {
    const s = r.s || {};
    if (s['C/ATT'] != null) parts.push(`${s['C/ATT']} · ${s.YDS ?? 0} pass yds${s.TD ? ` · ${s.TD} TD` : ''}`);
    else if (s.CAR != null) parts.push(`${s.CAR} car · ${s.YDS ?? 0} yds${s.TD ? ` · ${s.TD} TD` : ''}`);
    else if (s.REC != null) parts.push(`${s.REC} rec · ${s.YDS ?? 0} yds${s.TD ? ` · ${s.TD} TD` : ''}`);
    else if (s.FG != null) parts.push(`${s.FG} FG${s.LONG ? ` · long ${s.LONG}` : ''}`);
  }
  return parts.slice(0, 2).join('  ·  ');
}

function publish(event) {
  queueScorerCard(event);
  recentEvents.unshift(event);
  recentEvents.length = Math.min(recentEvents.length, 50);
  console.log('event:', JSON.stringify(event));
  broadcast('game', event);
  if (event.type !== 'anthem' && event.type !== 'clear') sendToHA(event);
}

// ---- Home Assistant ------------------------------------------------------
// Each event goes to a Home Assistant webhook the moment the screens show it (already on the delay),
// so the lights fire off the same data at the same time as the takeovers.
const haLink = { lastOk: null, lastError: null };

async function sendToHA(event) {
  const ha = config.homeAssistant;
  if (!ha || !ha.url || !ha.webhook) return;
  const url = `${ha.url.replace(/\/$/, '')}/api/webhook/${encodeURIComponent(ha.webhook)}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    haLink.lastOk = new Date().toISOString();
    haLink.lastError = null;
  } catch (err) {
    haLink.lastError = `${new Date().toISOString()} ${err.message}`;
    console.error('home assistant:', err.message);
  }
}
const clients = new Set();

function send(res, type, data) {
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(type, data) {
  for (const res of clients) send(res, type, data);
}

// ---- Doorbell ------------------------------------------------------------
// Home Assistant saves a camera snapshot to /config/www/doorbell.jpg and calls POST /api/doorbell.
// Game Day fetches that picture once (so the TVs never need to reach Home Assistant) and tells
// every screen to show it in a corner card. It sits on top of the game; nothing else stops.
// Turn it off with "doorbell": { "enabled": false } in config.local.json, or ?doorbell=0 on a screen.
const doorbell = { image: null, type: 'image/jpeg', v: 0, at: null, lastError: null };

async function ringDoorbell(imageUrl, label) {
  const cfg = config.doorbell || {};
  if (cfg.enabled === false) return { shown: false, reason: 'doorbell is turned off in config' };
  // A second press within 10 seconds only refreshes the picture already on screen.
  const src = imageUrl || cfg.image || (config.homeAssistant && config.homeAssistant.url
    ? `${config.homeAssistant.url.replace(/\/$/, '')}/local/doorbell.jpg` : null);
  let picture = false;
  if (src && src !== 'none') {
    try {
      const r = await fetch(`${src}${src.includes('?') ? '&' : '?'}t=${Date.now()}`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`picture answered ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 8 * 1024 * 1024) throw new Error('picture is over 8 MB');
      doorbell.image = buf;
      doorbell.type = r.headers.get('content-type') || 'image/jpeg';
      doorbell.v += 1;
      doorbell.lastError = null;
      picture = true;
    } catch (err) {
      doorbell.lastError = `${new Date().toISOString()} ${err.message}`;
      console.error('doorbell picture:', err.message);
    }
  }
  doorbell.at = new Date().toISOString();
  const event = {
    label: String(label || cfg.label || 'Front door').slice(0, 40),
    picture: picture ? `/api/doorbell.jpg?v=${doorbell.v}` : null,
    seconds: Math.max(5, Math.min(120, Number(cfg.seconds) || 30)),
    at: doorbell.at,
  };
  broadcast('doorbell', event);
  return { shown: true, screens: clients.size, ...event, pictureError: picture ? null : doorbell.lastError };
}

// Follow switches (set from Home Assistant): a team switched off is left off the screens and
// sends no events. Teams never mentioned are followed.
const following = (abbr) => abbr.startsWith('G') || !config.follow || config.follow[abbr] !== false;
// Game picker: which followed team the screens feature; null means automatic.
const featured = () => (config.featured && following(config.featured) ? config.featured : null);

function followedGames(games) {
  return Object.fromEntries(Object.entries(games || {}).filter(([abbr]) => following(abbr)));
}

// ---- Game slots -----------------------------------------------------------
// Fifteen slots in priority order, each holding one of your teams (its current or next game) or a
// calendar pick (G<id>). Live slots take turns on the screens every few minutes; with none live
// the highest slot with a game coming up shows, then the highest with a final. Empty slots: the
// screens choose on their own, as before.
const SLOT_COUNT = 15;
const slots = () => {
  const list = Array.isArray(config.slots) ? config.slots.slice(0, SLOT_COUNT) : [];
  while (list.length < SLOT_COUNT) list.push(null);
  return list;
};
const slotCycleMs = () => Math.max(1, Number(config.slotCycleMinutes) || 5) * 60 * 1000;

// A game at a stoppage long enough to look elsewhere: halftime, an intermission, the end of a period.
function onBreak(g) {
  return /STATUS_HALFTIME|STATUS_END_PERIOD|INTERMISSION/i.test(g.statusName || '') || /halftime|intermission|^end\b|end of/i.test(g.detail || '');
}

// Auto-scroll (slots page): instead of staying on the highest live slot, the screens step through
// every live slot, except the ones unticked there. config.scroll = { on, seconds, skip: [slot keys] }.
const scroller = new Scroller();
const scrollSettings = () => {
  const c = config.scroll || {};
  return { on: !!c.on, seconds: cleanSeconds(c.seconds) || DEFAULT_SECONDS, skip: Array.isArray(c.skip) ? c.skip : [] };
};
let scrollShown = null;
// Scores and clocks already push the screens; this moves them on when a game's time is up between pushes.
function scrollTick() {
  if (!scrollSettings().on || !shown) return;
  const key = (slotPick(followedGames(shown.games)) || {}).key || null;
  if (key !== scrollShown) { scrollShown = key; broadcast('state', screenState()); }
}

const POST_HOLD_MS = 90 * 60 * 1000;
const NEXT_GAP_MS = 15 * 60 * 1000;
function slotPick(games) {
  // "Show now" from the dashboard holds one game until it's cleared.
  if (config.pin && games[config.pin]) return { key: config.pin, pinned: true, live: 0 };
  const filled = slots().filter((k) => k && games[k]);
  if (!filled.length) return null;
  const live = filled.filter((k) => games[k].state === 'in');
  const scroll = scrollSettings();
  if (scroll.on) {
    const turns = live.filter((k) => !scroll.skip.includes(k));
    const key = scroller.pick(turns, scroll.seconds);
    if (key) return { key, live: turns.length, turn: turns.indexOf(key), mode: 'scroll' };
  }
  if (live.length) {
    // The main game (highest live slot) stays up. Only while it's on a break do the other live
    // games take turns, every few minutes; when play resumes the screens go straight back.
    const main = live[0];
    if (!onBreak(games[main])) return { key: main, live: live.length, turn: 0, mode: 'main' };
    const others = live.slice(1).filter((k) => !onBreak(games[k]));
    if (!others.length) return { key: main, live: live.length, turn: 0, mode: 'main' };
    const turn = Math.floor(Date.now() / slotCycleMs()) % others.length;
    return { key: others[turn], live: live.length, turn: live.indexOf(others[turn]), mode: 'break', main };
  }
  // Nothing live. A game that just ended keeps the screens (postgame stats, stars, and a teaser for
  // the next game) as long as the next game is at least 15 minutes away, for up to 90 minutes.
  // Back to back (next one under 15 minutes out): straight to the next game.
  const next = filled.filter((k) => games[k].state === 'pre').sort((a, b) => Date.parse(games[a].start || 0) - Date.parse(games[b].start || 0))[0] || null;
  const lead = next ? Date.parse(games[next].start || 0) - Date.now() : Infinity;
  const ended = (k) => finalAt.get(games[k].id) || Date.parse(games[k].start || 0) + 3 * 3600 * 1000;
  const recent = filled.filter((k) => games[k].state === 'post' && Date.now() - ended(k) < POST_HOLD_MS).sort((a, b) => ended(b) - ended(a))[0];
  if (recent && lead >= NEXT_GAP_MS) return { key: recent, live: 0, mode: 'post', upNext: next };
  const final = filled.find((k) => games[k].state === 'post');
  return { key: next || final || filled[0], live: 0 };
}

// Your followed teams always have a slot, so their games show up without a daily calendar pick.
// A team slot holds that team's current or next game, so it never needs updating. Empty a team's
// slot on the dashboard and it stays out until you add it back.
function ensureFavorites() {
  const list = slots();
  const removed = new Set(config.slotsRemoved || []);
  let changed = false;
  for (const t of config.teams) {
    const k = keyOf(t);
    if (!following(k) || removed.has(k) || list.includes(k)) continue;
    const free = list.indexOf(null);
    if (free < 0) break;
    list[free] = k; changed = true;
  }
  if (changed) saveSlots(list);
}

function saveSlots(list) {
  config.slots = list.slice(0, SLOT_COUNT).map((k) => k || null);
  saveLocal({ slots: config.slots });
  broadcast('state', screenState());
}

function screenState() {
  const games = shown ? followedGames(shown.games) : {};
  const slot = slotPick(games);
  return {
    delaySeconds: config.delaySeconds,
    stream: currentStream(),
    sportOffsets: sportOffsets(),
    sportDelays: delayInfo().sportDelays,
    timeZone: config.timeZone || null,
    buffering: shown === null,
    at: shown ? shown.at : null,
    games,
    featured: slot && slot.mode === 'scroll' ? null : featured(), // auto-scroll runs the screens, not the Featured game
    favorites: config.teams.map((t) => ({ league: t.league, abbr: t.abbr })), // projector: a game without one of these is a two-logo battle
    teamKeys: Object.fromEntries(config.teams.filter((t) => keyOf(t) !== t.abbr).map((t) => [keyOf(t), t.abbr])), // FLEET -> BOS
    slot,
    ticker: shown ? shown.ticker || [] : [],
    bets: betsForScreens(),
  };
}

// Per game (and ticker line): the newest snapshot events were worked out from. It only moves
// forward, so making a delay longer (the screens step back in time) never replays a score.
const eventBase = { games: new Map(), ticker: new Map() };
let shownSig = null;

// Who the room cheers for in a game: your team, or the side(s) you picked on the calendar.
function cheerTeams(key, game) {
  if (!key.startsWith('G')) return [abbrOfKey(key)];
  const c = (game.watch || {}).cheer;
  return [(c === 'away' || c === 'both') && game.away?.abbr, (c === 'home' || c === 'both') && game.home?.abbr].filter(Boolean);
}

// Team colors as [r, g, b] for the lights; a near-black first color gives way to the second.
function rgb(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : null;
}
function teamColors(t) {
  if (!t) return {};
  let c1 = rgb(t.color), c2 = rgb(t.altColor);
  if (c1 && c1[0] + c1[1] + c1[2] < 60 && c2) [c1, c2] = [c2, c1];
  // A bulb can't show black: it would just switch off. Dark seconds become white.
  if (!c2 || (c1 && c2.join() === c1.join()) || c2[0] + c2[1] + c2[2] < 60) c2 = [255, 255, 255];
  return { color_1: c1 || [255, 255, 255], color_2: c2 };
}

// ---- message board (board.html) ----------------------------------------
// A split-flap style board on any screen. One message at a time; with none, the board shows the clock and next game.
// Kept in board.json so a restart or the nightly update doesn't wipe it.
const { layout: boardLayout } = require('./public/board-layout');
const BOARD_FILE = path.join(ROOT, 'board.json');
const board = (() => {
  try { return { message: null, recent: [], ...JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')) }; } catch { return { message: null, recent: [] }; }
})();

// Flashes (hockey goals, penalties, period and final summaries) cover the board for a while, then
// it goes back to your message or the clock. Short ones (goal, penalty) take turns; a summary
// stays up (pages taking turns) until the next period starts, a short flash interrupts it, then it resumes.
const flashes = { queue: [], current: null, sticky: null, pending: [], key: '' };

function addFlash(f) {
  const now = Date.now();
  if (f.hold) flashes.sticky = { ...f, start: now, until: now + f.hold * 1000 };
  else flashes.queue.push(f);
  flashes.queue = flashes.queue.slice(-6); // a pile-up never runs minutes behind
  boardFlashTick();
}

// What the board shows right now: { text, align, kind } or null for the clock.
function boardShowing(now = Date.now()) {
  const f = flashes.current || flashes.sticky;
  if (f) {
    const page = f.pages.length > 1 ? Math.floor((now - f.start) / (f.seconds * 1000)) % f.pages.length : 0;
    return { text: f.pages[page], align: 'center', kind: f.kind };
  }
  return board.message ? { text: board.message.text, align: board.message.align, kind: 'message' } : null;
}

function boardFlashTick() {
  const now = Date.now();
  // Flashes held for the hockey delay come due. A goal taken back on review never shows.
  const due = flashes.pending.filter((p) => p.releaseAt <= now);
  if (due.length) {
    flashes.pending = flashes.pending.filter((p) => p.releaseAt > now);
    for (const p of due) {
      const pbp = nhlBoard.pbp.get(p.gameId);
      if ((p.flash.kind === 'goal' || p.flash.kind === 'penalty') && !stillThere(pbp, p.flash.eventId)) continue;
      if (p.flash.kind === 'period-start') { if (flashes.sticky && flashes.sticky.kind === 'period') flashes.sticky = null; continue; }
      console.log('board flash:', p.flash.kind, p.flash.pages[0].split('\n').filter(Boolean).slice(0, 2).join(' / '));
      if (p.flash.hold) flashes.sticky = { ...p.flash, start: now, until: now + p.flash.hold * 1000 };
      else flashes.queue.push(p.flash);
    }
  }
  if (flashes.current && now >= flashes.current.end) flashes.current = null;
  if (!flashes.current && flashes.queue.length) { const f = flashes.queue.shift(); flashes.current = { ...f, start: now, end: now + f.seconds * f.pages.length * 1000 }; }
  if (flashes.sticky && now >= flashes.sticky.until) flashes.sticky = null;
  const show = boardShowing(now);
  const key = show ? `${show.kind}|${show.text}` : '';
  if (key !== flashes.key) { flashes.key = key; broadcast('board', boardState()); }
}

function boardState() {
  const m = board.message;
  const show = boardShowing();
  return {
    message: m ? { ...m, ...boardLayout(m.text, m.align) } : null,
    showing: show ? { ...show, ...boardLayout(show.text, show.align) } : null,
    recent: board.recent,
    hockey: { enabled: config.boardFlashes !== false, games: [...nhlBoard.following.values()], lastRead: nhlBoard.lastRead, lastError: nhlBoard.lastError, waiting: flashes.pending.length },
  };
}

// ---- hockey flashes from the NHL play-by-play --------------------------------
// Your NHL teams' games (config.teams), read every 5 s while live and held for the hockey delay,
// so a goal flashes with your TV, not ahead of it. config.boardFlashes = false turns it off.
const nhlBoard = { feed: new NhlBoardFeed(), pbp: new Map(), ids: new Map(), idsAt: 0, following: new Map(), lastRead: null, lastError: null };

async function nhlBoardPoll() {
  if (config.boardFlashes === false) return;
  const mine = config.teams.filter((t) => t.league === 'nhl').map((t) => t.abbr);
  const recent = (g) => g.state === 'in' || (g.state === 'post' && Date.now() - (finalAt.get(g.id) || 0) < 30 * 60000);
  const games = Object.values(live.games || {}).filter((g) => g.league === 'nhl' && g.away && g.home && recent(g) && (mine.includes(g.away.abbr) || mine.includes(g.home.abbr)));
  nhlBoard.following = new Map();
  if (!games.length) return;
  const keyOf = (g) => `${g.away.abbr}@${g.home.abbr}`;
  if (games.some((g) => !nhlBoard.ids.has(keyOf(g))) && Date.now() - nhlBoard.idsAt > 30000) {
    nhlBoard.idsAt = Date.now();
    for (const g of await fetchNhlGames()) nhlBoard.ids.set(`${espnAbbr(g.away)}@${espnAbbr(g.home)}`, g.id);
  }
  for (const g of games) {
    const id = nhlBoard.ids.get(keyOf(g));
    if (!id) continue;
    nhlBoard.following.set(id, keyOf(g));
    const pbp = await fetchPlayByPlay(id);
    nhlBoard.pbp.set(id, pbp);
    if (nhlBoard.pbp.size > 10) nhlBoard.pbp.delete(nhlBoard.pbp.keys().next().value);
    const releaseAt = Date.now() + delayFor('hockey') * 1000;
    for (const flash of nhlBoard.feed.update(pbp)) flashes.pending.push({ releaseAt, gameId: id, flash });
  }
  nhlBoard.lastRead = new Date().toISOString();
  nhlBoard.lastError = null;
}

function nhlBoardLoop() {
  nhlBoardPoll().catch((err) => {
    if (!nhlBoard.lastError) console.error('board nhl feed:', err.message);
    nhlBoard.lastError = `${new Date().toISOString()} ${err.message}`;
  }).finally(() => setTimeout(nhlBoardLoop, 5000));
}

// Test flashes from a sample game (test/fixtures/nhl-pbp.json): POST /api/board/test?kind=goal|penalty|period|final
function testFlash(kind) {
  const pbp = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'nhl-pbp.json'), 'utf8'));
  const roster = new Map((pbp.rosterSpots || []).map((r) => [r.playerId, { last: r.lastName.default }]));
  const find = (type, n = 0) => pbp.plays.filter((p) => p.typeDescKey === type)[n];
  if (kind === 'goal') return goalFlash(pbp, find('goal'), roster);
  if (kind === 'penalty') return penaltyFlash(pbp, find('penalty'), roster);
  if (kind === 'period') return { ...periodFlash(pbp, find('period-end'), roster), hold: 60 };
  if (kind === 'final') return { ...finalFlash(pbp, find('game-end'), roster), hold: 60 };
  return null;
}

function saveBoard() {
  try { fs.writeFileSync(BOARD_FILE, JSON.stringify(board, null, 2)); } catch (err) { console.error('board save:', err.message); }
  broadcast('board', boardState());
}

// text: the message ('' clears it). minutes: how long to keep it up (0 or missing = until changed).
function setBoard(text, minutes, align) {
  text = String(text || '').slice(0, 400).trim();
  // Your own message (or Back to clock) clears any hockey summary that is up.
  flashes.sticky = null; flashes.current = null; flashes.queue = [];
  if (!text) { board.message = null; saveBoard(); return boardState(); }
  const mins = Math.max(0, Math.min(7 * 24 * 60, Number(minutes) || 0));
  board.message = { text, align: align === 'left' ? 'left' : 'center', at: new Date().toISOString(), until: mins ? new Date(Date.now() + mins * 60000).toISOString() : null };
  board.recent = [text, ...board.recent.filter((t) => t !== text)].slice(0, 12);
  saveBoard();
  return boardState();
}

function boardExpiry() {
  if (board.message && board.message.until && Date.parse(board.message.until) <= Date.now()) { board.message = null; saveBoard(); }
}

function tick() {
  try { boardExpiry(); boardFlashTick(); } catch (err) { console.error('board:', err.message); }
  try { tickInner(); } catch (err) { console.error('tick failed:', err.stack || err.message); }
  try { scrollTick(); } catch (err) { console.error('scroll:', err.message); }
}

function tickInner() {
  // One delayed snapshot per delay in use; each game (and ticker line) comes from its sport's.
  const snaps = new Map(delaysInUse().map((d) => [d, buffer.at(d * 1000)]));
  const sig = [...snaps.values()].map((x) => (x ? x.at : '-')).join('|');
  if (![...snaps.values()].some(Boolean) || sig === shownSig) return;
  shownSig = sig;
  const games = {}, src = {}, ticker = [];
  for (const [d, snap] of snaps) {
    if (!snap) continue;
    for (const [key, game] of Object.entries(snap.games)) {
      if (delayFor(sportOf(game.league)) !== d) continue;
      games[key] = game; src[key] = snap.at;
    }
    for (const t of snap.ticker || []) if (delayFor(sportOf(t.league)) === d) ticker.push({ ...t, srcAt: snap.at });
  }
  const main = snaps.get(config.delaySeconds) || [...snaps.values()].find(Boolean);
  const next = { at: main.at, games, ticker };
  // Events: a game's (or ticker line's) snapshot is compared with the last one it was compared to,
  // and only when this one is newer, so a longer delay (stepping back in time) never replays a score.
  for (const [abbr, game] of Object.entries(games)) {
    const base = eventBase.games.get(abbr);
    if (base && Date.parse(src[abbr]) <= Date.parse(base.at)) continue;
    eventBase.games.set(abbr, { at: src[abbr], game });
    if (!base || !following(abbr)) continue;
    for (const ev of diffGame(base.game, game)) {
      const event = { ...ev, follow: abbr, game: game.id, league: game.league, at: new Date().toISOString() };
      if (ev.type === 'score') { event.kind = scoreKind(ev, game); event.play = scoringPlayFor(game, ev); }
      // Basketball and baseball: a single basket or run is not an event. It would set off the lights
      // all night and push everything else out of the recent events list.
      if (event.kind === 'point') continue;
      const cheer = cheerTeams(abbr, game);
      const who = ev.type === 'score' ? ev.team : ev.type === 'final' ? ev.winner : ev.type === 'third' ? ev.offense : cheer[0];
      event.cheerTeams = cheer;
      event.cheer = !!who && cheer.includes(who);
      Object.assign(event, teamColors([game.home, game.away].find((t) => t && t.abbr === (event.cheer ? who : cheer[0])) || game.home));
      if (abbr.startsWith('G')) event.label = game.name;
      // A score in the game on screen: auto-scroll waits until its scorer card has been up.
      if (ev.type === 'score') scroller.hold(abbr, (Number(config.scorerCardSeconds) || 20) + 15);
      publish(event);
    }
  }
  // Score alerts for the ticker: any other game whose score went up since the last snapshot.
  for (const t of ticker) {
    const prev = eventBase.ticker.get(t.id);
    if (prev && Date.parse(t.srcAt) <= Date.parse(prev.at)) continue;
    eventBase.ticker.set(t.id, { at: t.srcAt, item: t });
    if (!prev) continue;
    const b = prev.item;
    // Basketball: no alert per basket, only a big run or a late lead change (lib/momentum.js).
    if ((leagueInfo(t.league) || {}).sport === 'basketball') {
      for (const m of momentum.update(t)) {
        console.log(`ticker ${m.kind}: ${m.text} (${t.away.abbr} ${t.away.score}, ${t.home.abbr} ${t.home.score}, ${t.detail})`);
        broadcast('alert', { id: t.id, league: t.league, detail: t.detail, away: t.away, home: t.home, scorer: m.team, tag: m.kind === 'run' ? 'RUN' : 'LEAD', note: m.text });
      }
      continue;
    }
    if (!b || !b.away || !b.home || !t.away || !t.home) continue;
    // Baseball scores too often for an alert on every run; it just scrolls.
    if (((leagueInfo(t.league) || {}).scoring || 'none') === 'none') continue;
    const da = t.away.score - b.away.score, dh = t.home.score - b.home.score;
    if (da > 0 || dh > 0) broadcast('alert', { id: t.id, league: t.league, detail: t.detail, away: t.away, home: t.home, scorer: da > 0 ? t.away.abbr : t.home.abbr });
  }
  if (eventBase.games.size > 300) eventBase.games.delete(eventBase.games.keys().next().value);
  if (eventBase.ticker.size > 600) eventBase.ticker.delete(eventBase.ticker.keys().next().value);
  shown = next;
  broadcast('state', screenState());
}

// ---- sounds and videos -------------------------------------------------
// Files are named for the moment they play on, optionally for one team:
// touchdown.mp4, KC-touchdown.mp3, BOS-win.mp3 (Dirty Water), anthem.mp3 ...
// BOS-logo.webp replaces ESPN's logo for that team on every screen.
// They live outside the code folder, so updates never touch them.

const MEDIA_DIR = path.resolve(ROOT, config.mediaDir || 'media');
const MOMENTS = ['touchdown', 'fieldgoal', 'safety', 'twopoint', 'goal', 'win', 'defense', 'anthem', 'logo'];
const AUDIO = ['mp3', 'm4a', 'wav', 'ogg'];
const VIDEO = ['mp4', 'webm'];
const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
const MAX_UPLOAD = 150 * 1024 * 1024;

// Names: [league_][TEAM-]moment.ext, e.g. nhl_BOS-logo.webp, nhl_BOS-win.mp3, touchdown.mp4.
// The league keeps the Bruins' files off the Celtics (both are BOS).
function mediaName(name) {
  const m = /^(?:([a-z0-9.\-]+)_)?(?:([A-Z]{2,4})-)?([a-z]+)\.([a-z0-9]+)$/.exec(name || '');
  if (!m || !MOMENTS.includes(m[3]) || ![...AUDIO, ...VIDEO, ...IMAGE].includes(m[4])) return null;
  const type = VIDEO.includes(m[4]) ? 'video' : IMAGE.includes(m[4]) ? 'image' : 'audio';
  return { league: m[1] || null, team: m[2] || null, moment: m[3], ext: m[4], type, video: type === 'video' };
}

// Files saved before leagues were part of the name (BOS-logo.webp): give each the league of the
// team you follow with that abbreviation, once, at start-up.
function migrateMedia() {
  if (!fs.existsSync(MEDIA_DIR)) return;
  for (const f of fs.readdirSync(MEDIA_DIR)) {
    const info = mediaName(f);
    if (!info || !info.team || info.league) continue;
    const owners = config.teams.filter((t) => t.abbr === info.team);
    if (owners.length !== 1) continue;
    const to = `${owners[0].league}_${f}`;
    if (!fs.existsSync(path.join(MEDIA_DIR, to))) fs.renameSync(path.join(MEDIA_DIR, f), path.join(MEDIA_DIR, to));
    console.log(`media: ${f} is now ${to}`);
  }
}

function listMedia() {
  if (!fs.existsSync(MEDIA_DIR)) return [];
  return fs.readdirSync(MEDIA_DIR)
    .filter((f) => mediaName(f))
    .map((f) => { const st = fs.statSync(path.join(MEDIA_DIR, f)); return { name: f, size: st.size, v: Math.round(st.mtimeMs), ...mediaName(f) }; });
}

function saveMedia(req, res, name) {
  const info = mediaName(name);
  if (!info) return json(res, 400, { error: `Name must look like touchdown.mp3 or KC-touchdown.mp4 (moments: ${MOMENTS.join(', ')})` });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const tmp = path.join(MEDIA_DIR, `.upload-${Date.now()}`);
  const out = fs.createWriteStream(tmp);
  let bytes = 0;
  let failed = false;
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > MAX_UPLOAD && !failed) {
      failed = true;
      out.destroy();
      fs.rm(tmp, { force: true }, () => {});
      json(res, 413, { error: 'File is over 150 MB' });
      req.destroy();
    }
  });
  req.pipe(out);
  out.on('finish', () => {
    if (failed) return;
    // One sound, one video and one picture per moment: replace the old one of the same kind.
    for (const f of listMedia()) {
      if (f.team === info.team && f.league === info.league && f.moment === info.moment && f.type === info.type) fs.rmSync(path.join(MEDIA_DIR, f.name), { force: true });
    }
    fs.renameSync(tmp, path.join(MEDIA_DIR, name));
    broadcast('media', listMedia());
    json(res, 200, { saved: name, bytes });
  });
  out.on('error', (err) => { if (!failed) json(res, 500, { error: err.message }); });
}

// Streams a file, with byte ranges so TV browsers can play video smoothly.
function serveMedia(req, res, name) {
  if (!mediaName(name)) return json(res, 404, { error: 'not found' });
  const file = path.join(MEDIA_DIR, name);
  fs.stat(file, (err, st) => {
    if (err) return json(res, 404, { error: 'not found' });
    const type = TYPES['.' + mediaName(name).ext] || 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}

// ---- takeovers on demand ----------------------------------------------
// For testing from the status page, and for Home Assistant (anthem on and off).

const POINTS = { touchdown: 6, fieldgoal: 3, safety: 2, twopoint: 2, goal: 1 };

function takeover(type, team) {
  const at = new Date().toISOString();
  const follow = (team || keyOf(config.teams[0])).toUpperCase();
  const abbr = abbrOfKey(follow); // the Fleet's key is FLEET, its side of the game is BOS
  const game = shown && shown.games[follow];
  const us = game && [game.home, game.away].find((t) => t && t.abbr === abbr);
  const base = { follow, game: game ? game.id : null, league: game ? game.league : null, at, test: true, cheerTeams: [abbr], cheer: true, ...teamColors(us) };
  if (POINTS[type]) {
    // Test buttons show your team's most recent real scorer when there is one (today's game, or the last).
    const last = game && (game.scoring || []).filter((p) => p.team === abbr && p.scorer).slice(-1)[0];
    return { ...base, type: 'score', kind: type, team: abbr, points: POINTS[type], play: last ? { scorer: last.scorer, how: last.how, type: last.type } : null };
  }
  if (type === 'win') return { ...base, type: 'final', winner: abbr };
  if (type === 'third' || type === 'defense') {
    const other = game && [game.home, game.away].find((t) => t && t.abbr !== abbr);
    return { ...base, type: 'third', offense: type === 'third' ? abbr : (other ? other.abbr : 'OPP'), text: '3rd & 4' };
  }
  if (type === 'anthem') return { type: 'anthem', at };
  if (type === 'clear') return { type: 'clear', at };
  return null;
}

// ---- Betting sheet ---------------------------------------------------
// Picks uploaded from the status page scroll along the bottom of the screens with the other games.
// One line per bet; each can be marked won, lost or push. Saved in bets.json (never in git).
const BETS_FILE = path.join(ROOT, 'bets.json');
const MAX_BETS = 60, MAX_BET_CHARS = 140;
const BET_RESULTS = ['won', 'lost', 'push'];
let bets = { lines: [], at: null };
try { bets = { lines: [], ...JSON.parse(fs.readFileSync(BETS_FILE, 'utf8')) }; } catch {}

// A line is free text, a bet picked from a game (DraftKings or another book: graded from the final
// score), or a Kalshi or Polymarket position (source "kalshi" / "polymarket", replaced on every sync).
function cleanBets(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((l) => (typeof l === 'string' ? { text: l } : l || {}))
    .map((l) => {
      const result = BET_RESULTS.includes(l.result) ? l.result : null;
      const pick = cleanPick(l);
      if (pick) return { ...pick, text: describePick(pick).slice(0, MAX_BET_CHARS), result };
      const out = { text: String(l.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_BET_CHARS), result };
      if (EXCHANGES[l.source]) Object.assign(out, { source: l.source, book: EXCHANGES[l.source].name, ref: String(l.ref || '').slice(0, 80), stake: Number(l.stake) || 0, toWin: Number(l.toWin) || 0, side: l.side === 'no' ? 'no' : 'yes', contracts: Number(l.contracts) || 0 });
      // A parlay's legs (Polymarket): name and won / lost / open, and the count that have hit.
      if (fromExchange(l) && Array.isArray(l.legs) && l.legs.length) {
        out.legs = l.legs.slice(0, 50).map((x) => ({ name: String(x.name || '').slice(0, 40), status: ['won', 'lost'].includes(x.status) ? x.status : 'open', chance: Number.isFinite(x.chance) ? Math.round(x.chance * 1000) / 1000 : null }));
        out.legsTotal = out.legs.length;
        out.legsHit = out.legs.filter((x) => x.status === 'won').length;
        out.legsLost = out.legs.filter((x) => x.status === 'lost').length;
      }
      return out;
    })
    .filter((l) => l.text)
    .slice(0, MAX_BETS);
}

// Picked bets grade themselves once their game is final (checked every minute).
async function gradeBets() {
  const open = bets.lines.filter((l) => l.gameId && !l.result && l.kind !== 'prop' && l.date && (!l.start || Date.parse(l.start) < Date.now()));
  if (!open.length) return;
  let changed = false;
  const lines = bets.lines.slice();
  for (const l of open) {
    let games;
    try { games = await calendarDay(l.league, l.date); } catch (err) { console.error('bet grading:', err.message); continue; }
    const r = gradePick(l, games.find((g) => String(g.id) === String(l.gameId)));
    if (r) { lines[lines.indexOf(l)] = { ...l, result: r }; changed = true; console.log(`bet ${r}: ${l.text}`); }
  }
  if (changed) saveBets(lines, { keepAt: true });
}

// ---- Kalshi and Polymarket ---------------------------------------------------
// With a key set on the status page, open positions and results from the last 36 hours scroll with
// the bets, refreshed every minute. Read only: neither client can place an order. Each key stays
// on this box (kalshi-key.pem / polymarket-key.txt, mode 600, outside git); config.local.json keeps
// only the key ID.
const EXCHANGES = {
  kalshi: { name: 'Kalshi', file: path.join(ROOT, 'kalshi-key.pem'), make: (id, secret) => new Kalshi(id, secret) },
  polymarket: { name: 'Polymarket', file: path.join(ROOT, 'polymarket-key.txt'), make: (id, secret) => new PolymarketUS(id, secret) },
};
const exchange = Object.fromEntries(Object.keys(EXCHANGES).map((k) => [k, { client: null, status: { lastSync: null, error: null, count: 0 } }]));
const fromExchange = (l) => !!EXCHANGES[l.source];
function startExchange(src) {
  const ex = exchange[src], def = EXCHANGES[src];
  ex.client = null;
  const k = config[src] || {};
  if (!k.keyId || !fs.existsSync(def.file)) return;
  try { ex.client = def.make(k.keyId, fs.readFileSync(def.file, 'utf8')); }
  catch (err) { ex.status.error = err.message; }
}
async function syncExchange(src) {
  const ex = exchange[src];
  if (!ex.client) return;
  try {
    const fresh = await ex.client.bets();
    Object.assign(ex.status, { lastSync: new Date().toISOString(), error: null, count: fresh.length });
    const others = bets.lines.filter((l) => l.source !== src);
    const before = JSON.stringify(bets.lines.filter((l) => l.source === src));
    const after = cleanBets(fresh);
    if (JSON.stringify(after) !== before) saveBets([...others, ...after], { keepAt: true });
  } catch (err) {
    if (ex.status.error !== err.message) console.error(`${src}:`, err.message);
    ex.status.error = err.message;
  }
}
const syncExchanges = () => Promise.all(Object.keys(EXCHANGES).map(syncExchange));

// Chance for each open market bet: the market's price, read every 20 seconds and kept 15 minutes,
// so the screens can show the price from as far back as the TV delay (a price jump never gives a
// goal away before the stream shows it).
const marketPrices = new Map(); // "source:ref" -> [{ t, yes }]
async function readMarketPrices() {
  const now = Date.now();
  for (const l of bets.lines) {
    const ex = exchange[l.source];
    if (!ex || !ex.client || l.result || !l.ref) continue;
    let yes;
    try { yes = await ex.client.price(l.ref); } catch { continue; }
    if (yes == null) continue;
    const key = `${l.source}:${l.ref}`;
    const hist = (marketPrices.get(key) || []).filter((x) => now - x.t < 15 * 60 * 1000);
    hist.push({ t: now, yes });
    marketPrices.set(key, hist);
  }
  for (const k of marketPrices.keys()) if (!bets.lines.some((l) => `${l.source}:${l.ref}` === k && !l.result)) marketPrices.delete(k);
}
function priceAt(key, at) {
  let pick = null;
  for (const x of marketPrices.get(key) || []) if (x.t <= at) pick = x;
  return pick ? pick.yes : null;
}
// The sheet as the screens get it: open market bets carry their chance and what they're worth now.
function betsForScreens() {
  const at = Date.now() - (Number(config.delaySeconds) || 0) * 1000;
  return bets.lines.map((l) => {
    if (!fromExchange(l) || l.result) return l;
    const yes = priceAt(`${l.source}:${l.ref}`, at);
    if (yes == null) return l;
    const chance = l.side === 'no' ? 1 - yes : yes;
    return { ...l, chance: Math.round(chance * 1000) / 1000, value: Math.round(chance * (l.contracts || 0) * 100) / 100 };
  });
}

Object.keys(EXCHANGES).forEach(startExchange);
setInterval(() => { readMarketPrices().catch(() => {}); }, 20 * 1000);
setInterval(() => { syncExchanges(); gradeBets().catch((err) => console.error('bet grading:', err.message)); }, 60 * 1000);
setTimeout(() => { syncExchanges(); gradeBets().catch(() => {}); }, 5000);

function saveBets(lines, { keepAt } = {}) {
  bets = { lines: cleanBets(lines), at: keepAt && bets.at ? bets.at : new Date().toISOString() };
  if (bets.lines.length) fs.writeFileSync(BETS_FILE, JSON.stringify(bets, null, 2));
  else fs.rmSync(BETS_FILE, { force: true });
  broadcast('state', screenState());
  return bets;
}

function readJsonBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('not valid JSON')); } });
    req.on('error', reject);
  });
}

// ---- web --------------------------------------------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveStatic(req, res, urlPath) {
  const publicDir = path.join(ROOT, 'public');
  // No extension needed (/garage-left): easier to type with a TV remote.
  const rel = urlPath === '/' ? '/index.html' : path.extname(urlPath) ? urlPath : urlPath + '.html';
  const file = path.normalize(path.join(publicDir, rel));
  if (!file.startsWith(publicDir)) return json(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'not found' });
    // no-cache: browsers check for a newer page every load, so updates show up without a hard refresh.
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    clients.add(res);
    send(res, 'state', screenState());
    send(res, 'media', listMedia());
    send(res, 'board', boardState());
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url.pathname === '/api/state') return json(res, 200, screenState());

  // Midnight fireworks on the projector (public/fireworks.js). The rehearsal plays 40 seconds of them now.
  if (url.pathname === '/api/fireworks' && req.method === 'GET') return json(res, 200, nextShow(Date.now(), config.timeZone));
  if (url.pathname === '/api/fireworks/test' && req.method === 'POST') {
    broadcast('fireworks', { seconds: 40 });
    return json(res, 200, { ok: true });
  }

  // For troubleshooting: the raw ESPN summary behind a game, e.g. /api/debug/summary?game=401772938
  if (url.pathname === '/api/debug/summary') {
    const c = summaryCache.get(String(url.searchParams.get('game') || ''));
    if (!c) return json(res, 404, { error: 'no summary for that game yet', games: [...summaryCache.keys()] });
    return json(res, 200, url.searchParams.get('raw') ? c.raw : { at: new Date(c.t).toISOString(), state: c.state, read: c.extra, topKeys: Object.keys(c.raw || {}) });
  }

  // For the nightly update: true while a game you follow (or picked) is on or starts within 90 minutes.
  if (url.pathname === '/api/busy') {
    const soon = Date.now() + 90 * 60 * 1000;
    const games = Object.values(live.games || {});
    const busyNow = games.some((g) => g.state === 'in' || (g.state === 'pre' && g.start && Date.parse(g.start) < soon));
    return json(res, 200, { busy: busyNow });
  }

  if (url.pathname === '/api/status') {
    return json(res, 200, {
      ...delayInfo(),
      streamSportOffsets: config.streamSportOffsets || {},
      teams: config.teams.map((t) => ({ ...t, key: keyOf(t), following: following(keyOf(t)) })),
      featured: featured(),
      liveAt: live.at,
      shownAt: shown ? shown.at : null,
      live: live.games,
      feedError: lastFeedError,
      nhlFeed: { on: config.nhlFeed !== false, error: nhlFeedError, lastAheadOfEspn: nhlLastSeenFirst },
      screens: clients.size,
      homeAssistant: { url: config.homeAssistant?.url || null, ...haLink },
      events: recentEvents,
      updates: readUpdateLog(),
    });
  }

  // Which stream is on (Home Assistant's Stream select). Each stream keeps its own seconds by sport.
  if (url.pathname === '/api/stream' && req.method === 'POST') {
    setStream(url.searchParams.get('name'));
    return json(res, 200, delayInfo());
  }

  if (url.pathname === '/api/delay' && req.method === 'POST') {
    // ?stream=Fubo (from Home Assistant) switches the by-sport seconds to that stream's first.
    if (url.searchParams.has('stream')) setStream(url.searchParams.get('stream'));
    const sport = url.searchParams.get('sport');
    const seconds = Number(url.searchParams.get(sport ? 'offset' : 'seconds') || 0);
    if (sport) {
      // ?sport=hockey&offset=8: hockey runs 8 s behind the main delay (negative is ahead; 0 clears it).
      if (!SPORTS_WITH_DELAY.includes(sport)) return json(res, 400, { error: `sport must be one of ${SPORTS_WITH_DELAY.join(', ')}` });
      if (!Number.isFinite(seconds) || Math.abs(seconds) > 120) return json(res, 400, { error: 'offset must be -120 to 120' });
      setSportOffset(sport, Math.round(seconds));
      return json(res, 200, delayInfo());
    }
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 120) return json(res, 400, { error: 'seconds must be 0 to 120' });
    setDelay(seconds);
    return json(res, 200, delayInfo());
  }

  // Tap the moment a score happens on your TV. ?game=<id> picks the game; otherwise the one on the screens.
  if (url.pathname === '/api/sync' && req.method === 'POST') {
    const hit = syncTarget(url.searchParams.get('game'));
    if (!hit) return json(res, 404, { error: 'No score in the last 3 minutes to sync to. Tap right after a score shows on your TV.' });
    const seconds = Math.min(120, Math.max(0, Math.round((Date.now() - hit.at) / 1000)));
    const sport = sportOf(hit.league);
    // "This sport only" (?sport=1): the main delay (and HA's slider) stay put, and this sport's
    // difference from it is set so its delay lands on this score.
    if (url.searchParams.get('sport') === '1') {
      setSportOffset(sport, seconds - config.delaySeconds);
      console.log(`sync: ${hit.team} ${hit.score} seen ${seconds}s ago, ${sport} is now ${seconds - config.delaySeconds}s off the ${currentStream() || 'main'} delay`);
      return json(res, 200, { ...delayInfo(), sport, sportDelay: delayFor(sport), team: hit.team, score: hit.score });
    }
    setDelay(seconds);
    // Home Assistant's Goal delay slider follows, which also saves it for the stream you picked.
    sendToHA({ type: 'delay', seconds, team: hit.team, league: hit.league });
    console.log(`sync: ${hit.team} ${hit.score} seen ${seconds}s ago, delay is now ${seconds}s`);
    return json(res, 200, { delaySeconds: seconds, stream: currentStream(), team: hit.team, score: hit.score });
  }
  if (url.pathname === '/api/sync') return json(res, 200, { scores: scoreLog.filter((x) => Date.now() - x.at <= 175 * 1000).map((x) => ({ ...x, ago: Math.round((Date.now() - x.at) / 1000) })) });

  if (url.pathname === '/api/leagues') return json(res, 200, { sports: SPORTS.map(([key, name]) => ({ key, name })), leagues: LEAGUES.map(({ key, name, sport, kind }) => ({ key, name, sport, kind })) });

  if (url.pathname === '/api/calendar') {
    const lg = url.searchParams.get('league');
    const date = String(url.searchParams.get('date') || '').replace(/-/g, '');
    if (!leagueInfo(lg) || !/^\d{8}$/.test(date)) return json(res, 400, { error: 'need league and date=YYYYMMDD' });
    calendarDay(lg, date).then((games) => {
      const watching = new Map(watchList().map((w) => [String(w.id), w.cheer]));
      json(res, 200, games.map((g) => (g.kind === 'field' ? {
        id: g.id, league: lg, kind: 'field', name: g.name, start: g.start, end: g.end, state: g.state, detail: g.detail, broadcast: g.broadcast,
        leaders: g.state === 'pre' ? [] : g.leaders.slice(0, 3), watch: watching.get(g.id) || null,
      } : {
        id: g.id, league: lg, kind: g.kind || 'team', name: g.name, event: g.event, round: g.round, start: g.start, state: g.state,
        detail: g.sets ? `${g.detail} · ${g.sets}` : g.detail, broadcast: g.broadcast,
        away: { ...brief(g.away), score: g.away.score }, home: { ...brief(g.home), score: g.home.score }, watch: watching.get(g.id) || null,
      })));
    }).catch((err) => json(res, 502, { error: err.message }));
    return;
  }

  if (url.pathname === '/api/watch' && req.method === 'GET') return json(res, 200, watchList());

  if (url.pathname === '/api/watch' && req.method === 'POST') {
    const lg = url.searchParams.get('league');
    const date = String(url.searchParams.get('date') || '').replace(/-/g, '');
    const id = String(url.searchParams.get('id') || '');
    const cheer = String(url.searchParams.get('cheer') || 'none');
    if (!['home', 'away', 'both', 'none'].includes(cheer)) return json(res, 400, { error: 'cheer must be home, away, both or none' });
    if (!leagueInfo(lg) || !/^\d{8}$/.test(date) || !id) return json(res, 400, { error: 'need league, date and id' });
    calendarDay(lg, date).then((games) => {
      const g = games.find((x) => x.id === id);
      if (!g) return json(res, 404, { error: 'game not found on that day' });
      const entry = g.kind === 'field'
        ? { id, league: lg, date, kind: 'field', start: g.start, end: g.end, cheer: 'none', label: g.name }
        : { id, league: lg, date, kind: g.kind || 'team', start: g.start, cheer, label: g.event ? `${g.event}: ${g.away.fullName || g.away.name} vs ${g.home.fullName || g.home.name}` : g.name, away: brief(g.away), home: brief(g.home) };
      config.watch = [...watchList().filter((w) => String(w.id) !== id), entry].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
      // A new pick goes into the first empty slot, if there is one.
      const list = slots();
      if (!list.includes(`G${id}`)) { const free = list.indexOf(null); if (free >= 0) { list[free] = `G${id}`; saveSlots(list); } }
      saveLocal({ watch: config.watch });
      json(res, 200, config.watch);
    }).catch((err) => json(res, 502, { error: err.message }));
    return;
  }

  if (url.pathname === '/api/watch' && req.method === 'DELETE') {
    const id = String(url.searchParams.get('id') || '');
    config.watch = watchList().filter((w) => String(w.id) !== id);
    if (slots().includes(`G${id}`)) saveSlots(slots().map((k) => (k === `G${id}` ? null : k)));
    saveLocal({ watch: config.watch });
    return json(res, 200, config.watch);
  }

  // Game slots: what's in each, what can go in one, and which is on the screens now.
  if (url.pathname === '/api/slots' && req.method === 'GET') {
    const games = live.games || {};
    const watch = watchList();
    const describe = (key) => {
      if (!key) return null;
      const g = games[key];
      const team = teamByKey(key);
      const w = key.startsWith('G') ? watch.find((x) => `G${x.id}` === key) : null;
      const label = team ? `${team.name} (your team)` : w ? `${(leagueInfo(w.league) || {}).name || w.league} · calendar pick` : key;
      if (g) {
        return { key, label, state: g.state, start: g.start, detail: g.detail, kind: g.kind || 'team', name: g.name,
          away: g.away ? { ...brief(g.away), score: g.away.score } : null, home: g.home ? { ...brief(g.home), score: g.home.score } : null,
          following: following(key) };
      }
      if (w) return { key, label, state: 'pre', start: w.start, detail: '', kind: w.kind || 'team', name: w.label, away: w.away, home: w.home, following: true };
      return { key, label, state: 'none', detail: team ? 'No game found' : 'Ended', following: following(key) };
    };
    const list = slots();
    const candidates = [...config.teams.map(keyOf), ...watch.map((w) => `G${w.id}`)].filter((k) => !list.includes(k)).map(describe);
    return json(res, 200, {
      slots: list.map(describe), candidates, cycleMinutes: Math.max(1, Number(config.slotCycleMinutes) || 5),
      showing: (slotPick(shown ? followedGames(shown.games) : {}) || {}).key || null, featured: featured(),
      pin: config.pin && (live.games || {})[config.pin] ? config.pin : null,
      pinned: config.pin ? describe(config.pin) : null,
      scroll: scrollSettings(),
      breakMode: (slotPick(shown ? followedGames(shown.games) : {}) || {}).mode === 'break',
    });
  }

  if (url.pathname === '/api/slots' && req.method === 'POST') {
    if (url.searchParams.has('cycle')) {
      const m = Number(url.searchParams.get('cycle'));
      if (!(m >= 1 && m <= 60)) return json(res, 400, { error: 'cycle must be 1 to 60 minutes' });
      config.slotCycleMinutes = m;
      saveLocal({ slotCycleMinutes: m });
      broadcast('state', screenState());
    }
    if (['scroll', 'seconds', 'skip'].some((k) => url.searchParams.has(k))) {
      const next = scrollSettings();
      if (url.searchParams.has('seconds')) {
        next.seconds = cleanSeconds(url.searchParams.get('seconds'));
        if (!next.seconds) return json(res, 400, { error: 'seconds must be 10 to 600' });
      }
      if (url.searchParams.has('skip')) next.skip = [...new Set(String(url.searchParams.get('skip')).split(',').filter((k) => slots().includes(k)))];
      if (url.searchParams.has('scroll')) {
        next.on = !/^(0|off|false|)$/i.test(url.searchParams.get('scroll'));
        if (next.on && config.pin) { config.pin = null; saveLocal({ pin: null }); } // a held game would keep it from moving
      }
      config.scroll = next;
      saveLocal({ scroll: next });
      broadcast('state', screenState());
    }
    if (url.searchParams.has('pin')) {
      const k = String(url.searchParams.get('pin') || '');
      config.pin = k && (live.games || {})[k] ? k : null;
      saveLocal({ pin: config.pin });
      broadcast('state', screenState());
    }
    if (url.searchParams.has('set')) {
      const valid = new Set([...config.teams.map(keyOf), ...watchList().map((w) => `G${w.id}`)]);
      const list = String(url.searchParams.get('set')).split(',').map((k) => (valid.has(k) ? k : null));
      const before = slots();
      const after = list.map((k, i) => (k && list.indexOf(k) === i ? k : null)).concat(Array(SLOT_COUNT).fill(null)).slice(0, SLOT_COUNT);
      const removed = new Set(config.slotsRemoved || []);
      for (const t of config.teams.map(keyOf)) {
        if (before.includes(t) && !after.includes(t)) removed.add(t);
        if (after.includes(t)) removed.delete(t);
      }
      config.slotsRemoved = [...removed];
      saveLocal({ slotsRemoved: config.slotsRemoved });
      saveSlots(after);
    }
    return json(res, 200, { slots: slots(), cycleMinutes: Math.max(1, Number(config.slotCycleMinutes) || 5) });
  }

  if (url.pathname === '/api/follow' && req.method === 'POST') {
    const team = String(url.searchParams.get('team') || '').toUpperCase();
    if (!teamByKey(team)) return json(res, 400, { error: `team must be one of ${config.teams.map(keyOf).join(', ')}` });
    const on = !/^(0|off|false)$/i.test(url.searchParams.get('on') || '1');
    config.follow = { ...(config.follow || {}), [team]: on };
    saveLocal({ follow: config.follow });
    if (on) ensureFavorites();
    broadcast('state', screenState());
    return json(res, 200, { follow: config.follow });
  }

  if (url.pathname === '/api/featured' && req.method === 'POST') {
    const team = String(url.searchParams.get('team') || 'auto').toUpperCase();
    if (team !== 'AUTO' && !teamByKey(team)) return json(res, 400, { error: 'team must be auto or a followed team' });
    config.featured = team === 'AUTO' ? null : team;
    saveLocal({ featured: config.featured });
    broadcast('state', screenState());
    return json(res, 200, { featured: config.featured });
  }

  if (url.pathname === '/api/takeover' && req.method === 'POST') {
    const type = String(url.searchParams.get('type') || '').toLowerCase();
    const off = /^(0|off|false)$/i.test(url.searchParams.get('on') || '');
    const event = takeover(type === 'anthem' && off ? 'clear' : type, url.searchParams.get('team'));
    if (!event) return json(res, 400, { error: 'type must be one of touchdown, fieldgoal, safety, twopoint, goal, win, third, defense, anthem, clear' });
    publish(event);
    return json(res, 200, event);
  }

  // Doorbell (Home Assistant calls this on a press): POST /api/doorbell, optional ?image=<url>&label=Front%20door.
  // ?image=none shows the card without a picture (for a quick test).
  if (url.pathname === '/api/doorbell' && req.method === 'POST') {
    ringDoorbell(url.searchParams.get('image'), url.searchParams.get('label'))
      .then((out) => json(res, 200, out))
      .catch((err) => json(res, 500, { error: err.message }));
    return;
  }
  if (url.pathname === '/api/doorbell.jpg') {
    if (!doorbell.image) return json(res, 404, { error: 'no doorbell picture yet' });
    res.writeHead(200, { 'Content-Type': doorbell.type, 'Cache-Control': 'no-store' });
    return res.end(doorbell.image);
  }
  if (url.pathname === '/api/doorbell') return json(res, 200, { at: doorbell.at, picture: !!doorbell.image, lastError: doorbell.lastError, enabled: (config.doorbell || {}).enabled !== false });

  // Message board: POST /api/board?text=Dinner%20is%20ready&minutes=30 (Home Assistant or the /board-edit.html page).
  // | or a line break starts a new line; {red} {green} etc. are color tiles. text= empty, or DELETE, clears it.
  if (url.pathname === '/api/board' && req.method === 'POST') {
    return json(res, 200, setBoard(url.searchParams.get('text'), url.searchParams.get('minutes'), url.searchParams.get('align')));
  }
  if (url.pathname === '/api/board/test' && req.method === 'POST') {
    const f = testFlash(String(url.searchParams.get('kind') || '').toLowerCase());
    if (!f) return json(res, 400, { error: 'kind must be goal, penalty, period or final' });
    addFlash(f);
    return json(res, 200, boardState());
  }
  if (url.pathname === '/api/board' && req.method === 'DELETE') return json(res, 200, setBoard(''));
  if (url.pathname === '/api/board') return json(res, 200, boardState());
  // Number to know (pregame): your own number for one team in one game, ahead of the automatic ones.
  // GET the upcoming games and what's typed, POST {game, team, n, of, line}, DELETE ?game=&team=.
  if (url.pathname === '/api/preview-note') {
    const games = Object.values(live.games || {}).filter((g) => g.state === 'pre' && g.preview);
    const listed = () => ({ games: games.map((g) => ({ id: g.id, start: g.start, teams: [g.away, g.home].map((t) => ({ abbr: t.abbr, name: t.name, note: ((config.previewNotes || {})[g.id] || {})[t.abbr] || null })) })) });
    const save = (id, abbr, note) => {
      const g = games.find((x) => x.id === id && [x.away.abbr, x.home.abbr].includes(abbr));
      if (!g) return json(res, 404, { error: 'that game is not coming up on your screens' });
      const notes = config.previewNotes || {};
      const old = (notes[id] || {})[abbr];
      // Notes for games that have come and gone are dropped here.
      const kept = Object.fromEntries(Object.entries(notes).filter(([k]) => games.some((x) => x.id === k)));
      kept[id] = { ...(kept[id] || {}) };
      if (note) kept[id][abbr] = note; else delete kept[id][abbr];
      config.previewNotes = kept;
      saveLocal({ previewNotes: kept });
      const team = g.preview.teams[abbr];
      const facts = team.facts.filter((f) => f !== old);
      team.facts = note ? [note, ...facts] : facts;
      pushLive();
      return json(res, 200, listed());
    };
    if (req.method === 'GET') return json(res, 200, listed());
    if (req.method === 'DELETE') return save(url.searchParams.get('game'), url.searchParams.get('team'), null);
    if (req.method === 'POST') {
      readJsonBody(req, 4096).then((b) => {
        const note = preview.cleanNote(b);
        if (!note) return json(res, 400, { error: 'type a number and a sentence' });
        return save(String(b.game || ''), String(b.team || ''), note);
      }).catch((err) => json(res, 400, { error: err.message }));
      return;
    }
  }

  // Betting sheet: GET it, POST {lines: ["Bills -3.5", ...]} to replace it, POST ?line=0&result=won|lost|push|none
  // to mark one bet, DELETE to clear it.
  if (url.pathname === '/api/bets' && req.method === 'GET') return json(res, 200, { ...bets, lines: betsForScreens() });
  // DELETE clears your own bets; Kalshi's and Polymarket's stay while connected (they come back on the next sync).
  if (url.pathname === '/api/bets' && req.method === 'DELETE') return json(res, 200, saveBets(bets.lines.filter(fromExchange)));
  // Add one bet (a pick from a game, or a line of text) to the end of the sheet.
  if (url.pathname === '/api/bets/add' && req.method === 'POST') {
    readJsonBody(req)
      .then((b) => {
        const [one] = cleanBets([b]);
        if (!one) return json(res, 400, { error: 'pick a game, a bet type and a side (spreads and totals need the line)' });
        return json(res, 200, saveBets([...bets.lines, one]));
      })
      .catch((err) => json(res, 400, { error: err.message }));
    return;
  }
  // Remove one line (?line=3).
  if (url.pathname === '/api/bets/remove' && req.method === 'POST') {
    const i = Number(url.searchParams.get('line'));
    if (!bets.lines[i] || fromExchange(bets.lines[i])) return json(res, 404, { error: 'no bet of yours on that line' });
    return json(res, 200, saveBets(bets.lines.filter((_, j) => j !== i)));
  }

  // Kalshi and Polymarket: GET the connection, POST {keyId, pem} (Kalshi's key file) or
  // {keyId, secret} (Polymarket's secret key) to connect, checked with one read before it's kept;
  // DELETE to disconnect. The key is never sent back.
  const exMatch = url.pathname.match(/^\/api\/(kalshi|polymarket)$/);
  if (exMatch) {
    const src = exMatch[1], ex = exchange[src], def = EXCHANGES[src];
    const view = () => ({ connected: !!ex.client, keyId: ex.client ? ex.client.keyId.slice(0, 8) + '…' : null, ...ex.status });
    if (req.method === 'GET') return json(res, 200, view());
    if (req.method === 'POST') {
      readJsonBody(req, 64 * 1024)
        .then(async (b) => {
          const secret = String(b.pem || b.secret || '').trim();
          const client = def.make(b.keyId, secret);
          await client.check(); // proves the key works before it's saved
          fs.writeFileSync(def.file, secret + '\n', { mode: 0o600 });
          config[src] = { keyId: client.keyId };
          saveLocal({ [src]: config[src] });
          ex.status.error = null;
          startExchange(src);
          await syncExchange(src);
          readMarketPrices().catch(() => {});
          json(res, 200, view());
        })
        .catch((err) => json(res, 400, { error: err.message }));
      return;
    }
    if (req.method === 'DELETE') {
      fs.rmSync(def.file, { force: true });
      config[src] = null; saveLocal({ [src]: null });
      ex.client = null; Object.assign(ex.status, { lastSync: null, error: null, count: 0 });
      saveBets(bets.lines.filter((l) => l.source !== src));
      return json(res, 200, view());
    }
  }
  if (url.pathname === '/api/bets' && req.method === 'POST') {
    if (url.searchParams.has('line')) {
      const i = Number(url.searchParams.get('line'));
      const result = String(url.searchParams.get('result') || '').toLowerCase();
      if (!bets.lines[i]) return json(res, 404, { error: 'no bet on that line' });
      if (result !== 'none' && !BET_RESULTS.includes(result)) return json(res, 400, { error: 'result must be won, lost, push or none' });
      if (fromExchange(bets.lines[i])) return json(res, 400, { error: `${bets.lines[i].book} results come from ${bets.lines[i].book}` });
      const lines = bets.lines.map((l, j) => (j === i ? { ...l, result: result === 'none' ? null : result } : l));
      return json(res, 200, saveBets(lines));
    }
    // The sheet's text box: replaces your typed lines, and keeps picked bets and market ones.
    readJsonBody(req)
      .then((b) => {
        const structured = (l) => l.gameId || fromExchange(l);
        return json(res, 200, saveBets([...bets.lines.filter(structured), ...cleanBets(b.lines).filter((l) => !structured(l))]));
      })
      .catch((err) => json(res, 400, { error: err.message }));
    return;
  }

  if (url.pathname === '/api/media') return json(res, 200, { moments: MOMENTS, files: listMedia() });
  if (url.pathname.startsWith('/api/media/')) {
    const name = decodeURIComponent(url.pathname.slice('/api/media/'.length));
    if (req.method === 'PUT') return saveMedia(req, res, name);
    if (req.method === 'DELETE') {
      if (!mediaName(name)) return json(res, 404, { error: 'not found' });
      fs.rmSync(path.join(MEDIA_DIR, name), { force: true });
      broadcast('media', listMedia());
      return json(res, 200, { deleted: name });
    }
  }
  if (url.pathname.startsWith('/media/') && req.method === 'GET') return serveMedia(req, res, decodeURIComponent(url.pathname.slice(7)));

  if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
  return serveStatic(req, res, url.pathname);
});

// Last line of defense: log anything unexpected and keep serving the screens.
process.on('uncaughtException', (err) => console.error('uncaught:', err.stack || err.message));
process.on('unhandledRejection', (err) => console.error('unhandled:', (err && err.stack) || err));

// Keep idle connections from timing out behind TV browsers.
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000);
setInterval(tick, 1000);

try { migrateMedia(); } catch (err) { console.error('media migration:', err.message); }
try { ensureFavorites(); } catch (err) { console.error('favorite slots:', err.message); }

server.listen(port, () => {
  console.log(`Game Day running on port ${port}, delay ${config.delaySeconds}s${currentStream() ? ` on ${currentStream()}` : ''}${Object.keys(sportOffsets()).length ? ` (by sport: ${JSON.stringify(sportOffsets())})` : ''}, following ${config.teams.map((t) => t.name).join(', ')}`);
  pollLoop();
  nhlBoardLoop();
});
