// New Year's fireworks on the projector: when midnight is, in the configured time zone.
const SECONDS = 120; // same 2 minutes as the room lights and the side TVs

// Midnight (ms) at the start of January 1 of `year` in `timeZone`.
function newYear(year, timeZone) {
  const utc = Date.UTC(year, 0, 1);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(utc)).map((x) => [x.type, Number(x.value)]));
  return utc - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utc);
}

// The next show, or the one that is on right now.
function nextShow(now, timeZone) {
  const y = new Date(now).getUTCFullYear();
  const at = [y - 1, y, y + 1, y + 2].map((v) => newYear(v, timeZone)).find((t) => now < t + SECONDS * 1000);
  return { now, at, seconds: SECONDS };
}

module.exports = { nextShow, newYear };
