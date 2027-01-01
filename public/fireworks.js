// Midnight fireworks for the projector (loaded by scoreboard.html on the logo page only).
// Covers the page with black, which a projector shows as nothing, so only the sparks reach the ceiling.
// Runs for 2 minutes from midnight on January 1, then takes itself away. ?fireworks=0 turns it off.
window.Fireworks = (function () {
  let offset = 0, next = null, running = false; // offset: server clock minus this device's clock
  const serverNow = () => Date.now() + offset;

  async function sync() {
    try {
      const t0 = Date.now();
      const j = await (await fetch('/api/fireworks', { cache: 'no-store' })).json();
      offset = j.now - (t0 + Date.now()) / 2; next = j;
    } catch { /* keep the last answer: the show still runs if the server is away at midnight */ }
  }
  function start() {
    sync(); setInterval(sync, 60000);
    setInterval(() => { if (next && serverNow() >= next.at && serverNow() < next.at + next.seconds * 1000) show((next.at + next.seconds * 1000 - serverNow()) / 1000); }, 50);
  }

  function show(seconds) {
    if (running) return;
    running = true;
    const c = document.createElement('canvas'), g = c.getContext('2d');
    c.id = 'fireworks';
    c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;background:#000;z-index:9999;opacity:0;transition:opacity .6s';
    document.body.appendChild(c);
    requestAnimationFrame(() => { c.style.opacity = 1; });
    const H = 1000;
    let W, s;
    const fit = () => { // drawn at 1280 across at most: light work for a projector
      const k = Math.min(devicePixelRatio || 1, 1280 / Math.max(innerWidth, innerHeight));
      c.width = Math.round(innerWidth * k); c.height = Math.round(innerHeight * k);
      s = c.height / H; W = c.width / s;
    };
    addEventListener('resize', fit); fit();

    const COLORS = ['#ff4d5e', '#ffb52e', '#ffe45c', '#4dff9d', '#4dc8ff', '#7d7bff', '#ff62d8', '#ffffff'];
    const R = Math.random, pick = (a) => a[Math.floor(R() * a.length)];
    const glow = document.createElement('canvas'); glow.width = glow.height = 128;
    { const x = glow.getContext('2d'), r = x.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,250,225,1)'); r.addColorStop(.25, 'rgba(255,225,160,.45)'); r.addColorStop(1, 'rgba(255,190,90,0)'); x.fillStyle = r; x.fillRect(0, 0, 128, 128); }

    let bursts = [], quality = 1, slow = 0, t0 = null, prev = 0, nextAt = 0;
    function launch(now, x, y, size, rise) {
      const kind = pick(['peony', 'peony', 'ring', 'willow', 'double', 'glitter']), willow = kind === 'willow';
      const n = Math.round((kind === 'ring' ? 44 : 84) * quality), sparks = [], tilt = R() * 3.14, sq = .35 + R() * .5;
      for (let i = 0; i < n; i++) {
        const a = i / n * 6.283 + R() * .05, v = size * (kind === 'ring' ? 1 : Math.sqrt(R()) * .95 + .08);
        let vx = Math.cos(a) * v, vy = Math.sin(a) * v;
        if (kind === 'ring') { vy *= sq; [vx, vy] = [vx * Math.cos(tilt) - vy * Math.sin(tilt), vx * Math.sin(tilt) + vy * Math.cos(tilt)]; }
        sparks.push([vx, vy, kind === 'double' && v < size * .55 ? 1 : i % 2]);
      }
      bursts.push({ x, y, t: now + rise, rise, sparks, kind, c: willow ? ['#ffcf70', '#ffcf70'] : [pick(COLORS), pick(COLORS)], life: willow ? 3.1 : 2.1, sway: (R() - .5) * 140 });
    }
    // Every spark's path is a formula of its age and a burst is two strokes, so a busy sky stays cheap.
    function draw(now) {
      g.globalCompositeOperation = 'lighter'; g.lineCap = 'round';
      bursts = bursts.filter((b) => now - b.t < b.life);
      for (const b of bursts) {
        const t = now - b.t, willow = b.kind === 'willow';
        if (t < 0) { // climbing
          const p = 1 + t / b.rise, ease = (v) => 1 - (1 - v) * (1 - v), e = ease(p), e0 = ease(Math.max(0, p - .09)), y0 = H + 20;
          g.strokeStyle = '#ffdf9a'; g.globalAlpha = .85; g.lineWidth = 5; g.beginPath();
          g.moveTo(b.x + b.sway * (1 - e0), y0 + (b.y - y0) * e0); g.lineTo(b.x + b.sway * (1 - e), y0 + (b.y - y0) * e); g.stroke();
          continue;
        }
        if (t < .35) { g.globalAlpha = .8 * (1 - t / .35); g.drawImage(glow, b.x - 260, b.y - 260, 520, 520); }
        const drag = willow ? 1.5 : 2.1, grav = willow ? 85 : 55, t1 = Math.max(0, t - (willow ? .34 : .16)), fade = 1 - t / b.life;
        const at = (T, sp) => { const d = (1 - Math.exp(-drag * T)) / drag; return [b.x + sp[0] * d, b.y + sp[1] * d + grav * T * T]; };
        for (let k = 0; k < 2; k++) {
          g.strokeStyle = b.c[k]; g.globalAlpha = Math.min(1, fade * 1.5); g.lineWidth = 3 + 4 * fade; g.beginPath();
          for (const sp of b.sparks) {
            if (sp[2] !== k || (b.kind === 'glitter' && t > .7 && R() < .5)) continue;
            g.moveTo(...at(t1, sp)); g.lineTo(...at(t, sp));
          }
          g.stroke();
        }
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    }
    function frame(ts) {
      const now = ts / 1000; if (t0 === null) t0 = prev = now;
      const left = seconds - (now - t0), dt = now - prev; prev = now;
      if (left <= 0) { // done: fade away, back to the logo page
        removeEventListener('resize', fit); c.style.opacity = 0;
        setTimeout(() => { c.remove(); running = false; }, 700);
        return;
      }
      requestAnimationFrame(frame);
      if (dt < 1) { slow = slow * .95 + (dt > .055 ? .05 : 0); if (slow > .5 && quality > .5) { quality -= .2; slow = 0; } } // slow projector: fewer sparks
      if (now >= nextAt && left > 3) {
        const big = now - t0 < 8 || left < 16; // opening and grand finale
        launch(now, W * (.08 + R() * .84), H * (.14 + R() * .56), 420 + R() * 420, big ? .5 : .9);
        nextAt = now + (big ? .16 : .34 + R() * .32) / quality;
      }
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); g.setTransform(s, 0, 0, s, 0, 0);
      draw(now);
    }
    requestAnimationFrame(frame);
  }
  return { start, show };
})();
