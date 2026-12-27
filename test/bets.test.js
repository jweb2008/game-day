// Run: node --test test/bets.test.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const { toWin, describe, grade, cleanPick } = require('../lib/bets');

const final = (a, h) => ({ state: 'post', away: { abbr: 'NYR', score: a }, home: { abbr: 'BOS', score: h } });

test('American odds pay out right', () => {
  assert.strictEqual(toWin(145, 20), 29);
  assert.strictEqual(toWin(-110, 22), 20);
  assert.strictEqual(toWin(-110, 20), 18.18);
  assert.strictEqual(toWin(50, 20), null);
  assert.strictEqual(toWin(null, 20), null);
});

test('a picked bet reads like a bet slip', () => {
  const b = cleanPick({ kind: 'ml', league: 'nhl', gameId: '1', away: 'NYR', home: 'BOS', side: 'home', odds: '+145', stake: '20' });
  assert.strictEqual(describe(b), 'BOS ML +145 · $20 to win $29');
  const s = cleanPick({ kind: 'spread', league: 'nfl', gameId: '2', away: 'BUF', home: 'KC', side: 'away', line: '-3.5', odds: '-110', stake: '22' });
  assert.strictEqual(describe(s), 'BUF -3.5 -110 · $22 to win $20');
  const t = cleanPick({ kind: 'total', league: 'nfl', gameId: '2', away: 'BUF', home: 'KC', side: 'under', line: '47.5' });
  assert.strictEqual(describe(t), 'BUF/KC under 47.5');
});

test('spreads and totals need a line; junk is dropped', () => {
  assert.strictEqual(cleanPick({ kind: 'spread', league: 'nfl', gameId: '2', away: 'A', home: 'B' }), null);
  assert.strictEqual(cleanPick({ kind: 'parlay', league: 'nfl', gameId: '2' }), null);
  assert.strictEqual(cleanPick({ kind: 'ml', league: 'nfl' }), null);
  assert.strictEqual(cleanPick({ kind: 'ml', league: 'nfl', gameId: '2', book: '' }).book, 'DraftKings');
});

test('grades from the final score', () => {
  const ml = { kind: 'ml', side: 'home' };
  assert.strictEqual(grade(ml, final(2, 3)), 'won');
  assert.strictEqual(grade(ml, final(4, 3)), 'lost');
  assert.strictEqual(grade(ml, { ...final(2, 3), state: 'in' }), null);
  assert.strictEqual(grade({ kind: 'spread', side: 'away', line: 1.5 }, final(2, 3)), 'won');
  assert.strictEqual(grade({ kind: 'spread', side: 'home', line: -1.5 }, final(2, 3)), 'lost');
  assert.strictEqual(grade({ kind: 'spread', side: 'home', line: -1 }, final(2, 3)), 'push');
  assert.strictEqual(grade({ kind: 'total', side: 'over', line: 5.5 }, final(2, 4)), 'won');
  assert.strictEqual(grade({ kind: 'total', side: 'under', line: 5.5 }, final(2, 4)), 'lost');
  assert.strictEqual(grade({ kind: 'total', side: 'under', line: 6 }, final(2, 4)), 'push');
  assert.strictEqual(grade({ kind: 'prop', prop: 'Pastrnak goal' }, final(2, 4)), null);
});

test('Kalshi: signed reads, open bets and settled results (mock server)', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const seen = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const ts = req.headers['kalshi-access-timestamp'], sig = req.headers['kalshi-access-signature'];
    const signed = !!sig;
    if (signed) {
      const ok = crypto.verify('sha256', Buffer.from(`${ts}GET${u.pathname}`), { key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(sig, 'base64'));
      if (!ok || req.headers['kalshi-access-key'] !== 'kid-1') { res.writeHead(401); return res.end('{}'); }
    }
    seen.push(`${signed ? 'S' : 'P'} ${u.pathname}`);
    const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const p = u.pathname.replace('/trade-api/v2', '');
    if (p === '/portfolio/positions') return send({ market_positions: [{ ticker: 'KXNHLGAME-BOS', position_fp: '10.00', market_exposure_dollars: '6.2000' }] });
    if (p === '/portfolio/settlements') return send({ settlements: [{ ticker: 'KXNFLGAME-KC', yes_count_fp: '0.00', no_count_fp: '20.00', no_total_cost_dollars: '9.0000', yes_total_cost_dollars: '0', revenue: 2000 }] });
    if (p === '/markets/KXNHLGAME-BOS') return send({ market: { event_ticker: 'EV-NHL', yes_sub_title: 'Boston', no_sub_title: 'NY Rangers' } });
    if (p === '/markets/KXNFLGAME-KC') return send({ market: { event_ticker: 'EV-NFL', yes_sub_title: 'Kansas City', no_sub_title: 'Buffalo' } });
    if (p === '/events/EV-NHL') return send({ event: { title: 'NY Rangers at Boston' } });
    if (p === '/events/EV-NFL') return send({ event: { title: 'Buffalo at Kansas City' } });
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => srv.listen(0, r));
  process.env.KALSHI_BASE = `http://127.0.0.1:${srv.address().port}/trade-api/v2`;
  delete require.cache[require.resolve('../lib/kalshi')];
  const { Kalshi } = require('../lib/kalshi');
  try {
    const lines = await new Kalshi('kid-1', pem).bets();
    assert.deepStrictEqual(lines.map((l) => [l.text, l.result]), [
      ['NY Rangers at Boston · YES Boston · 10 for $6.20, pays $10', null],
      ['Buffalo at Kansas City · NO Buffalo · paid $20 on $9', 'won'],
    ]);
    assert.ok(seen.includes('S /trade-api/v2/portfolio/positions'));
    assert.ok(seen.includes('P /trade-api/v2/markets/KXNHLGAME-BOS'), 'market names are public reads');
    await assert.rejects(new Kalshi('wrong', pem).bets(), /refused the key/);
    assert.throws(() => new Kalshi('kid-1', 'not a key'));
  } finally {
    srv.close();
    delete process.env.KALSHI_BASE;
  }
});

test('progress and chance on a live game', () => {
  const B = require('../public/betodds.js');
  const g = (state, a, h, period, clock, league = 'nhl') => ({ state, league, period, clock, away: { abbr: 'NYR', score: a }, home: { abbr: 'BOS', score: h } });
  const ml = { kind: 'ml', side: 'home', odds: -150 };
  assert.strictEqual(Math.round(B.chance(ml, g('pre', 0, 0)) * 100), 60, 'before the game: the odds taken');
  assert.strictEqual(B.progress(ml, g('in', 1, 2, 2, '10:00')), 'up 1');
  const late = B.chance(ml, g('in', 1, 2, 3, '2:00'));
  assert.ok(late > 0.9 && late < 0.99, `up 1 with 2:00 left is likely, not certain (${late})`);
  assert.ok(Math.abs(B.chance(ml, g('in', 2, 2, 3, '0:30')) - 0.5) < 0.05, 'tied at the end: OT coin flip');
  assert.ok(B.chance(ml, g('in', 3, 2, 3, '3:00')) < 0.15);

  const over = { kind: 'total', side: 'over', line: 5.5, odds: -110 };
  assert.strictEqual(B.progress(over, g('in', 2, 1, 2, '20:00')), '3 so far, needs 3 more');
  assert.strictEqual(B.chance(over, g('in', 4, 2, 3, '5:00')), 1, 'over already hit');
  assert.strictEqual(B.progress({ ...over, side: 'under' }, g('in', 3, 1, 3, '5:00')), '4 so far, room for 1 more');
  assert.strictEqual(B.chance({ ...over, side: 'under' }, g('in', 4, 2, 3, '5:00')), 0);

  const spread = { kind: 'spread', side: 'away', line: -3.5, odds: -110 };
  const nfl = g('in', 14, 7, 3, '8:00', 'nfl');
  assert.strictEqual(B.progress(spread, nfl), 'covering by 3.5');
  const c = B.chance(spread, nfl);
  assert.ok(c > 0.6 && c < 0.85, `NFL cover up 7 in the 3rd (${c})`);
  assert.strictEqual(B.progress({ ...spread, line: -10.5 }, nfl), '3.5 short of covering');

  assert.strictEqual(B.chance({ kind: 'prop', prop: 'x' }, nfl), null);
  assert.strictEqual(B.chance(ml, { ...g('post', 1, 2) }), null, 'final: the result shows instead');
  assert.strictEqual(B.fracLeft({ state: 'in', period: 5, detail: 'Bot 5th' }, B.params('mlb')), 4.5 / 9);
});

test('Kalshi price: midpoint of bid and ask, else the last trade', async () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const srv = http.createServer((req, res) => {
    const m = req.url.includes('A') ? { yes_bid_dollars: '0.6100', yes_ask_dollars: '0.6300', last_price_dollars: '0.5000' } : { yes_bid: 0, yes_ask: 0, last_price: 42 };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ market: m }));
  });
  await new Promise((r) => srv.listen(0, r));
  process.env.KALSHI_BASE = `http://127.0.0.1:${srv.address().port}/trade-api/v2`;
  delete require.cache[require.resolve('../lib/kalshi')];
  const { Kalshi } = require('../lib/kalshi');
  try {
    const k = new Kalshi('kid', pem);
    assert.strictEqual(await k.price('A'), 0.62);
    assert.strictEqual(await k.price('B'), 0.42);
  } finally { srv.close(); delete process.env.KALSHI_BASE; }
});
