// Kalshi: your open positions and recent results, read with your own API key (read only: this file
// never places, changes or cancels an order). The key ID and the private key file are set on the
// status page and kept on this box only (config.local.json and kalshi-key.pem, both outside git).

const crypto = require('crypto');

const BASE = process.env.KALSHI_BASE || 'https://external-api.kalshi.com/trade-api/v2';
const PREFIX = new URL(BASE).pathname.replace(/\/$/, ''); // /trade-api/v2, part of what gets signed

function loadKey(pem) {
  const key = crypto.createPrivateKey(pem);
  if (!['rsa', 'ed25519'].includes(key.asymmetricKeyType)) throw new Error('that key is not an RSA or Ed25519 private key');
  return key;
}

// Kalshi signs "<ms timestamp><METHOD><path without query>": RSA-PSS SHA-256, or Ed25519 as is.
function sign(key, ts, method, path) {
  const msg = Buffer.from(`${ts}${method}${path}`, 'utf8');
  const sig = key.asymmetricKeyType === 'ed25519'
    ? crypto.sign(null, msg, key)
    : crypto.sign('sha256', msg, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
  return sig.toString('base64');
}

class Kalshi {
  constructor(keyId, pem) {
    this.keyId = String(keyId || '').trim();
    if (!this.keyId) throw new Error('the API key ID is missing');
    this.key = loadKey(pem);
    this.names = new Map(); // ticker -> { t, title, side names }
  }

  async get(path, query = {}, signed = true) {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''));
    const headers = { 'User-Agent': 'game-day/1.0', Accept: 'application/json' };
    if (signed) {
      const ts = String(Date.now());
      headers['KALSHI-ACCESS-KEY'] = this.keyId;
      headers['KALSHI-ACCESS-TIMESTAMP'] = ts;
      headers['KALSHI-ACCESS-SIGNATURE'] = sign(this.key, ts, 'GET', PREFIX + path);
    }
    const res = await fetch(`${BASE}${path}${q.toString() ? '?' + q : ''}`, { headers });
    if (res.status === 401 || res.status === 403) throw new Error(`Kalshi refused the key (${res.status}). Check the key ID and file.`);
    if (!res.ok) throw new Error(`Kalshi answered ${res.status}`);
    return res.json();
  }

  // Proves the key works (used before it's saved).
  check() { return this.get('/portfolio/balance'); }

  // A market's name for the scroll: its event's title and the side's short name. Kept a day.
  async describe(ticker) {
    const c = this.names.get(ticker);
    if (c && Date.now() - c.t < 24 * 3600 * 1000) return c;
    let m = {}, ev = {};
    try { m = (await this.get(`/markets/${encodeURIComponent(ticker)}`, {}, false)).market || {}; } catch {}
    if (m.event_ticker) { try { ev = (await this.get(`/events/${encodeURIComponent(m.event_ticker)}`, {}, false)).event || {}; } catch {} }
    const d = { t: Date.now(), title: ev.title || m.title || ticker, yes: m.yes_sub_title || 'Yes', no: m.no_sub_title || 'No', closes: m.expected_expiration_time || m.close_time || null };
    this.names.set(ticker, d);
    return d;
  }

  // The market's YES price now, as a chance from 0 to 1 (midpoint of bid and ask, else the last
  // trade). Public read, no key needed.
  async price(ticker) {
    const m = (await this.get(`/markets/${encodeURIComponent(ticker)}`, {}, false)).market || {};
    const d = (k) => { const v = m[`${k}_dollars`]; if (v != null && v !== '') return Number(v); return m[k] != null ? Number(m[k]) / 100 : NaN; };
    const bid = d('yes_bid'), ask = d('yes_ask'), last = d('last_price');
    const p = bid > 0 && ask > 0 && ask >= bid ? (bid + ask) / 2 : last;
    return Number.isFinite(p) && p >= 0 && p <= 1 ? p : null;
  }

  // Open positions and anything settled in the last 36 hours, as betting-sheet lines.
  async bets(now = Date.now()) {
    const [pos, set] = await Promise.all([
      this.get('/portfolio/positions', { count_filter: 'position', settlement_status: 'unsettled', limit: 200 }),
      this.get('/portfolio/settlements', { min_ts: Math.floor((now - 36 * 3600 * 1000) / 1000), limit: 200 }),
    ]);
    const out = [];
    for (const p of pos.market_positions || []) {
      const n = Number(p.position_fp ?? p.position) || 0;
      if (!n) continue;
      const d = await this.describe(p.ticker);
      out.push(line(d, p.ticker, n > 0 ? 'yes' : 'no', Math.abs(n), Number(p.market_exposure_dollars) || 0, null));
    }
    for (const s of set.settlements || []) {
      const yes = Number(s.yes_count_fp ?? s.yes_count) || 0, no = Number(s.no_count_fp ?? s.no_count) || 0;
      if (!yes && !no) continue;
      const d = await this.describe(s.ticker);
      const side = yes >= no ? 'yes' : 'no';
      const cost = (Number(s.yes_total_cost_dollars) || 0) + (Number(s.no_total_cost_dollars) || 0);
      const paid = (Number(s.revenue) || 0) / 100; // cents
      const result = paid > cost + 0.005 ? 'won' : paid < cost - 0.005 ? 'lost' : 'push';
      out.push(line(d, s.ticker, side, Math.max(yes, no), cost, result, paid));
    }
    return out;
  }
}

const money = (x) => `$${(Math.round(x * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
function line(d, ticker, side, contracts, cost, result, paid) {
  const pick = side === 'yes' ? d.yes : d.no;
  const n = Math.round(contracts * 100) / 100;
  const tail = result ? (result === 'won' ? `paid ${money(paid)} on ${money(cost)}` : result === 'lost' ? `lost ${money(cost)}` : 'push')
    : `${n} for ${money(cost)}, pays ${money(n)}`;
  return {
    source: 'kalshi', book: 'Kalshi', ref: ticker, side, contracts: n,
    text: `${d.title} · ${side.toUpperCase()} ${pick} · ${tail}`,
    stake: Math.round(cost * 100) / 100, toWin: Math.round((n - cost) * 100) / 100, result,
  };
}

module.exports = { Kalshi, sign, loadKey };
