// How a picked bet is doing in a live game: progress ("up 2", "covering by 1.5", "5 so far,
// needs 2 more") and a rough chance it wins. Runs on the screens, from the same (TV-delayed) score
// they show, so it never gives away a goal before the stream does. Also loaded by the tests.
//
// The chance is an estimate, not a sportsbook price: before the game it is the odds you took
// (-150 is 60%); once the game starts it moves with the score and the time left, using how much
// final scores usually swing in that sport.
(function (root) {
  // Full-game spread of the final margin (sd) and of the total, periods and minutes per period.
  const SPORTS = {
    football: { m: 13.5, t: 13.5, p: 4, len: 15 },
    'college-football': { m: 16, t: 16, p: 4, len: 15 },
    basketball: { m: 13, t: 18, p: 4, len: 12 },
    wnba: { m: 12, t: 16, p: 4, len: 10 },
    'mens-college-basketball': { m: 12, t: 16, p: 2, len: 20 },
    'womens-college-basketball': { m: 13, t: 16, p: 4, len: 10 },
    hockey: { m: 2.3, t: 2.4, p: 3, len: 20, goals: 6.2, tieHalf: true }, // a tie goes to OT: about a coin flip
    baseball: { m: 4.3, t: 4.4, p: 9, len: 0 },
    soccer: { m: 1.6, t: 1.6, p: 2, len: 45, goals: 2.7, tieHalf: false }, // a draw loses a moneyline
  };
  function params(league, sport) {
    return SPORTS[league] || SPORTS[sport] || (/hockey|nhl|pwhl/.test(league) ? SPORTS.hockey
      : /basketball|nba/.test(league) ? SPORTS.basketball : /football|nfl/.test(league) ? SPORTS.football
        : /baseball|mlb/.test(league) ? SPORTS.baseball : /^[a-z]+\.[a-z0-9.]+$|soccer/.test(league) ? SPORTS.soccer : null);
  }

  // Share of the game still to play: 1 before it starts, 0 at the final.
  function fracLeft(g, P) {
    if (!g || g.state === 'pre') return 1;
    if (g.state === 'post') return 0;
    const period = Number(g.period) || 1;
    const detail = String(g.detail || '');
    if (!P.len) { // baseball: innings, no clock
      const half = /^(bot|mid)/i.test(detail) ? 0.5 : /^end/i.test(detail) ? 1 : 0;
      return Math.max(0.02, (P.p - (period - 1) - half) / P.p);
    }
    const m = String(g.clock || '').match(/^(\d+)(?::(\d+))?/);
    const clockMin = m ? Number(m[1]) + (Number(m[2]) || 0) / 60 : 0;
    const full = P.p * P.len;
    if (P === SPORTS.soccer) return Math.max(0.02, (full - clockMin) / full); // soccer clocks count up
    if (period > P.p) return 0.02; // overtime
    return Math.max(0.02, Math.min(1, ((P.p - period) * P.len + clockMin) / full));
  }

  // Normal curve: chance a value lands below z standard deviations.
  function cdf(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
    return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }
  function inv(p) {
    let lo = -8, hi = 8;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (cdf(mid) < p) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  // American odds to the chance they imply: -150 is 60%, +150 is 40%.
  function implied(odds) {
    const o = Number(odds);
    if (odds == null || odds === '' || !Number.isFinite(o) || (o > -100 && o < 100)) return null;
    return o > 0 ? 100 / (o + 100) : -o / (-o + 100);
  }

  // Hockey and soccer: goals are few, so count them (Poisson) rather than use the smooth curve.
  function pois(l) { const out = []; let p = Math.exp(-l); for (let k = 0; k <= 20; k++) { out.push(p); p *= l / (k + 1); } return out; }
  // Chance my final margin (+ line) beats zero, given the margin now and goals still to come.
  function marginChance(d, L, lm, lo, tieHalf) {
    const A = pois(lm), B = pois(lo);
    let p = 0;
    for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) {
      const v = d + i - j + L;
      if (v > 0) p += A[i] * B[j]; else if (v === 0 && tieHalf) p += A[i] * B[j] / 2;
    }
    return p;
  }
  function overChance(tot, L, lam) { const A = pois(lam); let p = 0; for (let k = 0; k < A.length; k++) if (tot + k > L) p += A[k]; return p; }
  // Find x in [lo, hi] where fn(x) = target (fn rising).
  function solve(fn, target, lo, hi) { for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (fn(m) < target) lo = m; else hi = m; } return (lo + hi) / 2; }

  function goalChance(b, g, P, p0, f) {
    const a = Number(g.away.score) || 0, h = Number(g.home.score) || 0;
    if (b.kind === 'total') {
      const L = Number(b.line);
      if (!Number.isFinite(L)) return null;
      const over0 = b.side === 'under' ? 1 - p0 : p0;
      const T = solve((t) => overChance(0, L, t), over0, 0.2, 20); // full-game goals the odds expect
      const over = overChance(a + h, L, T * f);
      return b.side === 'under' ? 1 - over : over;
    }
    const L = b.kind === 'ml' ? 0 : Number(b.line);
    if (!Number.isFinite(L)) return null;
    const tieHalf = b.kind === 'ml' && P.tieHalf;
    // My share of the expected goals, set so the odds you took were fair before the game.
    const share = solve((s) => marginChance(0, L, P.goals * s, P.goals * (1 - s), tieHalf), p0, 0.05, 0.95);
    return marginChance(mine(b, g), L, P.goals * share * f, P.goals * (1 - share) * f, tieHalf);
  }

  const mine = (b, g) => (b.side === 'home' ? g.home.score - g.away.score : g.away.score - g.home.score);
  const fmt = (n) => String(Math.round(n * 10) / 10);

  // Progress text for a live or final game, from the bettor's side.
  function progress(b, g) {
    if (!g || !g.away || !g.home || g.state === 'pre' || b.kind === 'prop') return null;
    const a = Number(g.away.score) || 0, h = Number(g.home.score) || 0;
    if (b.kind === 'ml') { const d = mine(b, g); return d > 0 ? `up ${d}` : d < 0 ? `down ${-d}` : 'tied'; }
    if (b.kind === 'spread') {
      const v = mine(b, g) + Number(b.line);
      return v > 0 ? `covering by ${fmt(v)}` : v < 0 ? `${fmt(-v)} short of covering` : 'on the number';
    }
    if (b.kind === 'total') {
      const tot = a + h, L = Number(b.line);
      if (b.side === 'under') {
        if (tot > L) return `${tot}, under is gone`;
        const room = Math.ceil(L - tot) - 1;
        return tot === L ? `${tot}, on the number` : `${tot} so far, room for ${room} more`;
      }
      if (tot > L) return `${tot}, over hit`;
      return `${tot} so far, needs ${Math.floor(L - tot) + 1} more`;
    }
    return null;
  }

  // Rough chance (0 to 1) the bet wins, or null when there's nothing to go on.
  function chance(b, g, league, sport) {
    if (!b || b.kind === 'prop' || !g || !g.away || !g.home || g.state === 'post') return null;
    const P = params(league || g.league || b.league || '', sport || '');
    if (!P) return null;
    const p0 = implied(b.odds) ?? (b.kind === 'ml' ? null : 0.5);
    if (p0 == null && g.state === 'pre') return null;
    const z0 = inv(p0 ?? 0.5);
    const f = fracLeft(g, P), sq = Math.sqrt(f);
    const a = Number(g.away.score) || 0, h = Number(g.home.score) || 0;
    let p;
    if (P.goals && b.kind !== 'total' || P.goals && !(a + h > Number(b.line))) {
      p = goalChance(b, g, P, p0 ?? 0.5, f);
      if (p == null) return null;
    } else if (b.kind === 'ml' || b.kind === 'spread') {
      const L = b.kind === 'ml' ? 0 : Number(b.line);
      if (!Number.isFinite(L)) return null;
      const mu = P.m * z0 - L; // expected full-game margin that makes the odds fair
      p = cdf((mine(b, g) + mu * f + L) / (P.m * sq));
    } else if (b.kind === 'total') {
      const L = Number(b.line);
      if (!Number.isFinite(L)) return null;
      const tot = a + h;
      if (tot > L) return b.side === 'under' ? 0 : 1;
      const T = b.side === 'under' ? L - P.t * z0 : L + P.t * z0;
      const over = cdf((tot + T * f - L) / (P.t * sq));
      p = b.side === 'under' ? 1 - over : over;
    } else return null;
    return Math.min(0.99, Math.max(0.01, p));
  }

  const api = { progress, chance, implied, fracLeft, params, cdf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BetOdds = api;
})(typeof window !== 'undefined' ? window : globalThis);
