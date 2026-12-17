// The PWHL isn't on ESPN's free feed. Its own site reads HockeyTech (LeagueStat), so this does too,
// and hands the games back shaped like ESPN's, so normalizeEvent and the rest of the app treat a
// Boston Fleet game like any other hockey game. Box scores, standings and player stats stay
// ESPN-only, so PWHL games show scores, clock, records and what's next, without those panels.

const BASE = process.env.PWHL_BASE || 'https://lscluster.hockeytech.com/feed/index.php';
// The public key the league's own website uses (it is in every page of thepwhl.com).
const DEFAULT_KEY = '694cfeed58c932ee';

let settings = { key: DEFAULT_KEY };
function configure(cfg) { settings = { key: (cfg && cfg.key) || DEFAULT_KEY }; }

// Colors are our pick from each club's logo (the feed has none). A team missing here still works,
// it just gets the default colors. Logos are the full-size ones from the league's team list.
const TEAMS = {
  BOS: { id: '1', color: '173f35', alt: 'c8c9c7', logo: 'https://assets.leaguestat.com/pwhl/logos/1.png' },
  MIN: { id: '2', color: '2e1a47', alt: 'a7a8aa', logo: 'https://assets.leaguestat.com/pwhl/logos/2.jpg' },
  MTL: { id: '3', color: '862633', alt: 'd9c89e', logo: 'https://assets.leaguestat.com/pwhl/logos/3.png' },
  NY: { id: '4', color: '0f2d52', alt: '00a3ad', logo: 'https://assets.leaguestat.com/pwhl/logos/4.png' },
  OTT: { id: '5', color: 'a6192e', alt: '1d1d1b', logo: 'https://assets.leaguestat.com/pwhl/logos/5.png' },
  TOR: { id: '6', color: '307fe2', alt: '0b1f41', logo: 'https://assets.leaguestat.com/pwhl/logos/6.png' },
  SEA: { id: '8', color: '0c4c5e', alt: 'e4e1d3', logo: 'https://assets.leaguestat.com/pwhl/logos/8.png' },
  VAN: { id: '9', color: '0a2240', alt: 'd4a52b', logo: 'https://assets.leaguestat.com/pwhl/logos/9.png' },
  DET: { id: '10', logo: 'https://assets.leaguestat.com/pwhl/logos/10.png' },
  HAM: { id: '11', logo: 'https://assets.leaguestat.com/pwhl/logos/11.png' },
  VGS: { id: '12', logo: 'https://assets.leaguestat.com/pwhl/logos/12.png' },
  SJ: { id: '13', logo: 'https://assets.leaguestat.com/pwhl/logos/13.png' },
};

async function scorebar(back, ahead) {
  const q = new URLSearchParams({
    feed: 'modulekit', view: 'scorebar', key: settings.key, client_code: 'pwhl',
    numberofdaysback: String(back), numberofdaysahead: String(ahead), fmt: 'json', lang: 'en',
  });
  const res = await fetch(`${BASE}?${q}`, { headers: { 'User-Agent': 'game-day/1.0' } });
  if (!res.ok) throw new Error(`PWHL feed answered ${res.status}`);
  const data = await res.json();
  const list = data && data.SiteKit && data.SiteKit.Scorebar;
  if (!Array.isArray(list)) throw new Error('PWHL feed sent no scorebar');
  return list;
}

// GameStatus: 1 scheduled, 2 in progress, 3 and 4 final (4 once it's official).
function stateOf(g) {
  const s = String(g.GameStatus);
  if (s === '1') return 'pre';
  if (s === '2') return 'in';
  return 'post';
}

function side(g, which) {
  const p = which === 'home' ? 'Home' : 'Visitor';
  const code = g[`${p}Code`] || '';
  const known = TEAMS[code] || {};
  const otl = (Number(g[`${p}OTLosses`]) || 0) + (Number(g[`${p}ShootoutLosses`]) || 0);
  return {
    homeAway: which,
    score: String(Number(g[`${p}Goals`]) || 0),
    records: [{ summary: `${Number(g[`${p}Wins`]) || 0}-${Number(g[`${p}RegulationLosses`]) || 0}-${otl}` }],
    team: {
      id: String(g[`${p}ID`] || known.id || ''),
      abbreviation: code,
      shortDisplayName: g[`${p}Nickname`] || code,
      displayName: g[`${p}LongName`] || `${g[`${p}City`] || ''} ${g[`${p}Nickname`] || ''}`.trim(),
      logo: known.logo || g[`${p}Logo`] || null,
      color: known.color || null,
      alternateColor: known.alt || null,
    },
  };
}

// One scorebar game as an ESPN scoreboard event.
function toEvent(g) {
  const state = stateOf(g);
  const intermission = state === 'in' && String(g.Intermission) === '1';
  const detail = state === 'pre' ? (g.GameStatusStringLong || g.GameStatusString || '')
    : state === 'post' ? (g.GameStatusStringLong || 'Final')
      : intermission ? `End of ${g.PeriodNameLong || 'period'}` : (g.GameStatusString || '');
  return {
    id: `pwhl${g.ID}`,
    date: g.GameDateISO8601 || null,
    name: `${g.VisitorLongName || g.VisitorCode} at ${g.HomeLongName || g.HomeCode}`,
    shortName: `${g.VisitorCode} @ ${g.HomeCode}`,
    gameDate: g.Date || null, // the day at the rink, for the calendar
    status: {
      period: Number(g.Period) || 0,
      displayClock: state === 'in' ? String(g.GameClock || '') : '',
      type: {
        state,
        name: state === 'post' ? 'STATUS_FINAL' : intermission ? 'STATUS_INTERMISSION' : state === 'in' ? 'STATUS_IN_PROGRESS' : 'STATUS_SCHEDULED',
        shortDetail: detail,
        detail,
      },
    },
    competitions: [{ competitors: [side(g, 'home'), side(g, 'away')], broadcasts: [] }],
  };
}

const ymd = (d) => d.replace(/-/g, '');
function daysFromToday(yyyymmdd) {
  const d = Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8));
  const t = new Date();
  return Math.round((d - Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) / 86400000);
}

// Like ESPN's scoreboard: today's games (a game on now always counts), or one day's with opts.dates.
async function fetchScoreboard(opts = {}, now = Date.now()) {
  if (opts.dates) {
    const n = daysFromToday(opts.dates);
    const list = await scorebar(Math.max(1, -n + 1), Math.max(1, n + 1));
    return { events: list.filter((g) => ymd(g.Date || '') === opts.dates).map(toEvent) };
  }
  const list = await scorebar(1, 1);
  return { events: list.map(toEvent).filter((ev) => todayish(ev, now)) };
}

// A game that's on, or starts between 12 hours ago and 20 hours from now: today's slate, wherever
// the rink is, without yesterday's final outranking tonight's game.
function todayish(ev, now) {
  if (ev.status.type.state === 'in') return true;
  const t = Date.parse(ev.date || 0);
  return t > now - 12 * 3600 * 1000 && t < now + 20 * 3600 * 1000;
}

// A team's games from the last month and the next two, like ESPN's team schedule.
async function fetchTeamSchedule(abbr) {
  const list = await scorebar(30, 60);
  return { events: list.filter((g) => g.HomeCode === abbr || g.VisitorCode === abbr).map(toEvent) };
}

// Every team with colors and logo, like ESPN's teams list.
async function fetchTeams() {
  const out = {};
  for (const [abbr, t] of Object.entries(TEAMS)) {
    out[abbr] = { color: t.color ? `#${t.color}` : null, altColor: t.alt ? `#${t.alt}` : null, logo: t.logo, name: '', fullName: '' };
  }
  return out;
}

module.exports = { configure, fetchScoreboard, fetchTeamSchedule, fetchTeams, toEvent, todayish, TEAMS };
