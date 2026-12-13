// Bets picked from a game on the status page (DraftKings or any book): what they say on the scroll,
// what they pay, and whether they won once the game is final.

const KINDS = ['ml', 'spread', 'total', 'prop'];

// American odds to profit on a stake: +145 on $20 wins $29, -110 on $22 wins $20.
function toWin(odds, stake) {
  const o = Number(odds), s = Number(stake);
  if (!Number.isFinite(o) || !Number.isFinite(s) || s <= 0 || (o > -100 && o < 100)) return null;
  return Math.round((o > 0 ? (s * o) / 100 : (s * 100) / -o) * 100) / 100;
}

const signed = (n) => (n > 0 ? `+${n}` : `${n}`);
const money = (x) => `$${(Math.round(x * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;

// The scroll text for a picked bet: "DK · BOS ML +145 · $20 to win $29".
function describe(b) {
  const team = b.side === 'home' ? b.home : b.away;
  let pick;
  if (b.kind === 'ml') pick = `${team} ML`;
  else if (b.kind === 'spread') pick = `${team} ${signed(Number(b.line))}`;
  else if (b.kind === 'total') pick = `${b.away}/${b.home} ${b.side === 'under' ? 'under' : 'over'} ${b.line}`;
  else pick = b.prop || 'Prop';
  const parts = [pick + (b.odds != null && b.odds !== '' ? ` ${signed(Number(b.odds))}` : '')];
  if (b.stake) parts.push(b.toWin != null ? `${money(b.stake)} to win ${money(b.toWin)}` : money(b.stake));
  return parts.join(' · ');
}

// won / lost / push from the final score, or null while the game is on (props are marked by hand).
function grade(b, game) {
  if (!game || game.state !== 'post' || !game.away || !game.home) return null;
  const a = Number(game.away.score), h = Number(game.home.score);
  const mine = b.side === 'home' ? h - a : a - h; // my team's margin
  let v;
  if (b.kind === 'ml') v = mine;
  else if (b.kind === 'spread') v = mine + Number(b.line);
  else if (b.kind === 'total') v = b.side === 'under' ? Number(b.line) - (a + h) : (a + h) - Number(b.line);
  else return null;
  if (!Number.isFinite(v)) return null;
  return v > 0 ? 'won' : v < 0 ? 'lost' : 'push';
}

// Picked-bet fields kept from what the status page sends (anything else is dropped).
function cleanPick(l) {
  if (!l || !KINDS.includes(l.kind) || !l.gameId || !l.league) return null;
  const str = (v, n = 40) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const p = {
    book: str(l.book, 20) || 'DraftKings', kind: l.kind, league: str(l.league), gameId: str(l.gameId),
    date: /^\d{8}$/.test(String(l.date || '')) ? String(l.date) : null, start: str(l.start, 30) || null,
    away: str(l.away, 8), home: str(l.home, 8),
    side: ['away', 'home', 'over', 'under'].includes(l.side) ? l.side : 'away',
    line: num(l.line), odds: num(l.odds), stake: num(l.stake), prop: l.kind === 'prop' ? str(l.prop, 80) : null,
  };
  if ((p.kind === 'spread' || p.kind === 'total') && p.line == null) return null;
  p.toWin = toWin(p.odds, p.stake);
  return p;
}

module.exports = { toWin, describe, grade, cleanPick, KINDS };
