// Auto-scroll: the screens step through the live games in the slots, one after another.
// `keys` is always the live games to go through, in slot order. A game that ends drops out of the
// list and the next one takes over; one that starts joins at its place in the order.
class Scroller {
  constructor() { this.key = null; this.until = 0; this.order = []; }

  // The game to show now. Moves on only when this one's time is up (or it's gone from the list).
  pick(keys, seconds, now = Date.now()) {
    if (!keys.length) { this.key = null; return null; }
    if (!keys.includes(this.key)) this.show(this.after(keys), seconds, now);
    else if (now >= this.until) this.show(keys[(keys.indexOf(this.key) + 1) % keys.length], seconds, now);
    this.order = keys.slice();
    return this.key;
  }

  // The current game just left the list: carry on from where it was, not from the top.
  after(keys) {
    const at = this.order.indexOf(this.key);
    if (at < 0) return keys[0];
    const rest = [...this.order.slice(at + 1), ...this.order.slice(0, at)];
    return rest.find((k) => keys.includes(k)) || keys[0];
  }

  show(key, seconds, now) { this.key = key; this.until = now + seconds * 1000; }

  // Keep the game on screen a little longer (it just scored, and the scorer's card is on its way).
  hold(key, seconds, now = Date.now()) {
    if (key === this.key) this.until = Math.max(this.until, now + seconds * 1000);
  }
}

const MIN = 10, MAX = 600, DEFAULT = 30;
const cleanSeconds = (v) => { const n = Math.round(Number(v)); return n >= MIN && n <= MAX ? n : null; };

module.exports = { Scroller, cleanSeconds, DEFAULT_SECONDS: DEFAULT };
