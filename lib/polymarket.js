// Polymarket US: your open positions and recent results, read with your own API key (read only:
// this file never places, changes or cancels an order). Key ID and secret key are made at
// polymarket.us/developer and set on the status page; they're kept on this box only
// (config.local.json and polymarket-key.txt, both outside git).
//
// Docs: docs.polymarket.us. Requests are signed with Ed25519: base64 signature of
// "<ms timestamp><METHOD><path>" in X-PM-Access-Key / X-PM-Timestamp / X-PM-Signature.

const crypto = require('crypto');

const BASE = process.env.POLYMARKET_BASE || 'https://api.polymarket.us';
const GATEWAY = process.env.POLYMARKET_GATEWAY || 'https://gateway.polymarket.us';

// The secret key is base64: a 32-byte Ed25519 seed, or 64 bytes whose first 32 are the seed.
function loadSecret(secret) {
  const raw = Buffer.from(String(secret || '').trim(), 'base64');
  if (raw.length !== 32 && raw.length !== 64) throw new Error("that doesn't look like a Polymarket US secret key");
  const seed = raw.subarray(0, 32);
  // Wrap the bare seed as a PKCS#8 key so Node can sign with it.
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function sign(key, ts, method, path) {
  return crypto.sign(null, Buffer.from(`${ts}${method}${path}`, 'utf8'), key).toString('base64');
}

const amt = (a) => (a && typeof a === 'object' ? Number(a.value) : Number(a));
const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);
const money = (x) => `$${(Math.round(x * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
const qtyOf = (p) => num(p && (p.netPositionDecimal ?? p.netPosition));

class PolymarketUS {
  constructor(keyId, secret) {
    this.keyId = String(keyId || '').trim();
    if (!this.keyId) throw new Error('the API key ID is missing');
    this.key = loadSecret(secret);
  }

  async get(path, query = {}, signed = true, base = BASE) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (Array.isArray(v)) v.forEach((x) => q.append(k, x)); else if (v != null && v !== '') q.append(k, v);
    }
    const headers = { 'User-Agent': 'game-day/1.0', Accept: 'application/json' };
    if (signed) {
      const ts = String(Date.now());
      headers['X-PM-Access-Key'] = this.keyId;
      headers['X-PM-Timestamp'] = ts;
      headers['X-PM-Signature'] = sign(this.key, ts, 'GET', path);
    }
    const res = await fetch(`${base}${path}${q.toString() ? '?' + q : ''}`, { headers });
    if (res.status === 401 || res.status === 403) throw new Error(`Polymarket refused the key (${res.status}). Check the key ID and secret key.`);
    if (!res.ok) throw new Error(`Polymarket answered ${res.status}`);
    return res.json();
  }

  // Proves the key works (used before it's saved).
  check() { return this.get('/v1/account/balances'); }

  // The market's price now, as the chance the long side wins (0 to 1). Public read.
  async price(slug) {
    const d = ((await this.get(`/v1/markets/${encodeURIComponent(slug)}/bbo`, {}, false, GATEWAY)) || {}).marketData || {};
    const bid = amt(d.bestBid), ask = amt(d.bestAsk);
    let p = bid > 0 && ask > 0 && ask >= bid ? (bid + ask) / 2 : amt(d.currentPx);
    if (!Number.isFinite(p) || p <= 0) p = amt(d.lastTradePx);
    return Number.isFinite(p) && p >= 0 && p <= 1 ? p : null;
  }

  // What the bet is, in words: the market's question and the name of each side, from Polymarket's
  // public market page. Never shows the market's ID code: a parlay with no name reads "Parlay".
  // Kept a day.
  async describe(slug, meta = {}) {
    this.names = this.names || new Map();
    const c = this.names.get(slug);
    if (c && Date.now() - c.t < 24 * 3600 * 1000) return c;
    let m = {};
    try { m = ((await this.get(`/v1/market/slug/${encodeURIComponent(slug)}`, {}, false, GATEWAY)) || {}).market || {}; }
    catch (err) { console.error(`polymarket: no market page for ${slug} (${err.message})`); }
    const sides = Array.isArray(m.marketSides) ? m.marketSides : [];
    const sideName = (x) => x && (x.description || (x.team && (x.team.safeName || x.team.name)) || x.identifier) || null;
    const long = sides.find((x) => x.long === true), short = sides.find((x) => x.long === false);
    const title = clean(m.question) || clean([m.title, m.subtitle].filter(Boolean).join(' ')) || clean(meta && meta.title)
      || humanize(meta && meta.eventSlug) || humanize(slug) || 'Polymarket bet';
    if (!clean(m.question) && !clean(m.title) && !clean(meta && meta.title)) console.log(`polymarket: no title for ${slug}; market fields: ${Object.keys(m).join(',') || 'none'}`);
    const d = { t: Date.now(), title, yes: sideName(long) || clean(meta && meta.outcome) || null, no: sideName(short) || null };
    this.names.set(slug, d);
    return d;
  }

  // Open positions and anything resolved in the last 36 hours, as betting-sheet lines.
  async bets(now = Date.now()) {
    const out = [];
    const pos = await this.get('/v1/portfolio/positions', { limit: 100 });
    for (const [slug, p] of Object.entries(pos.positions || {})) {
      const n = qtyOf(p);
      if (!n || p.expired) continue;
      out.push(line(await this.describe(slug, p.marketMetadata), slug, n, amt(p.cost) || 0, null));
    }
    let acts = {};
    try {
      acts = await this.get('/v1/portfolio/activities', { types: ['ACTIVITY_TYPE_POSITION_RESOLUTION'], limit: 50 });
    } catch (err) { if (/refused/.test(err.message)) throw err; }
    for (const a of acts.activities || []) {
      const r = a.positionResolution;
      if (!r || now - Date.parse(r.updateTime || 0) > 36 * 3600 * 1000) continue;
      const before = r.beforePosition || {}, after = r.afterPosition || {};
      const n = qtyOf(before) || (r.side === 'POSITION_RESOLUTION_SIDE_SHORT' ? -1 : 1) * num(before.qtyBoughtDecimal);
      if (!n) continue;
      const cost = amt(before.cost) || 0;
      const pnl = (amt(after.realized) || 0) - (amt(before.realized) || 0);
      const result = pnl > 0.005 ? 'won' : pnl < -0.005 ? 'lost' : 'push';
      out.push(line(await this.describe(r.marketSlug, before.marketMetadata || after.marketMetadata), r.marketSlug, n, cost, result, cost + pnl));
    }
    return out;
  }
}

const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
// A slug in words, without ID codes ("nba-bos-nyk-2026-12-31" -> "NBA BOS NYK 2026 12 31").
// Combined bets (slugs starting "cross" or "combo") are parlays; their slugs carry no words.
function humanize(slug) {
  const s = clean(slug);
  if (!s) return '';
  if (/^(cross|combo|parlay)/i.test(s)) return 'Parlay';
  const words = s.split(/[-_]+/).filter((w) => w && !/^[0-9a-f]{8,}$/i.test(w) && !/^\d{6,}$/.test(w));
  return words.length ? words.map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ') : '';
}

// Long holds the market's outcome ("Celtics"); short is against it.
function line(d, slug, qty, cost, result, paid) {
  const side = qty > 0 ? 'yes' : 'no';
  const outcome = d.yes || 'Yes';
  const pick = side === 'yes' ? outcome : (d.no || (/^yes$/i.test(outcome) ? 'No' : `not ${outcome}`));
  const n = Math.round(Math.abs(qty) * 100) / 100;
  const tail = result ? (result === 'won' ? `paid ${money(paid)} on ${money(cost)}` : result === 'lost' ? `lost ${money(cost)}` : 'push')
    : `${n} for ${money(cost)}, pays ${money(n)}`;
  return {
    source: 'polymarket', book: 'Polymarket', ref: slug, side, contracts: n,
    text: `${d.title} · ${pick} · ${tail}`,
    stake: Math.round(cost * 100) / 100, toWin: Math.round((n - cost) * 100) / 100, result,
  };
}

module.exports = { PolymarketUS, sign, loadSecret };
