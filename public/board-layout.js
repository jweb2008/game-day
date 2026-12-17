// Message board layout: turns typed text into the 6 x 22 grid of flaps.
// Shared by the server (lib) and the board pages (browser), so the phone preview matches the wall.
//
// Text rules:
//   Letters are shown in capitals. A line break (or |) starts a new line.
//   {red} {orange} {yellow} {green} {blue} {violet} {white} {black} fill one tile with that color.
//   Anything the flaps can't show becomes a blank tile.
(function (root) {
  const ROWS = 6;
  const COLS = 22;
  const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white', 'black'];
  // The order the flaps turn through, like a real split-flap drum. Blank first.
  const CHARSET = " ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890!@#$()-+&=;:'\"%,./?°";

  // One cell per tile: a single character, or a color name.
  function cells(text) {
    const out = [];
    // Accents off (Pastrňák -> PASTRNAK): the flaps only have plain letters.
    const s = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '{') {
        const end = s.indexOf('}', i);
        const name = end > i ? s.slice(i + 1, end).toLowerCase().trim() : '';
        if (COLORS.includes(name)) { out.push(name); i = end; continue; }
      }
      let ch = s[i].toUpperCase();
      if (ch === '’' || ch === '‘') ch = "'";
      if (ch === '“' || ch === '”') ch = '"';
      if (ch === '\t') ch = ' ';
      out.push(CHARSET.includes(ch) ? ch : ' ');
    }
    return out;
  }

  // Word-wraps one paragraph (an array of cells) into lines no wider than the board.
  function wrap(row) {
    // A line that fits keeps its spacing as typed (lined-up tables); only long lines are re-wrapped.
    if (row.length <= COLS) { while (row.length && row[row.length - 1] === ' ') row = row.slice(0, -1); return [row]; }
    const words = [];
    let word = [];
    for (const c of row) {
      if (c === ' ') { if (word.length) words.push(word); word = []; } else word.push(c);
    }
    if (word.length) words.push(word);
    const lines = [];
    let line = [];
    for (let w of words) {
      while (w.length > COLS) { // a word longer than the board is split
        if (line.length) { lines.push(line); line = []; }
        lines.push(w.slice(0, COLS));
        w = w.slice(COLS);
      }
      if (!w.length) continue;
      if (line.length && line.length + 1 + w.length > COLS) { lines.push(line); line = []; }
      line = line.length ? [...line, ' ', ...w] : [...w];
    }
    if (line.length || !lines.length) lines.push(line);
    return lines;
  }

  // text -> { rows: 6 arrays of 22 cells, overflow: true if some lines didn't fit }
  // align: 'center' (default) or 'left'. Lines are always centered top to bottom.
  function layout(text, align) {
    const paragraphs = String(text || '').replace(/\r/g, '').split(/\n|\|/);
    let lines = [];
    for (const p of paragraphs) lines.push(...wrap(cells(p)));
    // Drop blank lines at the start and end, keep the ones in between.
    while (lines.length && !lines[0].length) lines.shift();
    while (lines.length && !lines[lines.length - 1].length) lines.pop();
    const overflow = lines.length > ROWS;
    lines = lines.slice(0, ROWS);
    const top = Math.floor((ROWS - lines.length) / 2);
    const rows = [];
    for (let r = 0; r < ROWS; r++) {
      const line = lines[r - top] || [];
      const pad = align === 'left' ? 0 : Math.floor((COLS - line.length) / 2);
      const row = new Array(COLS).fill(' ');
      line.forEach((c, i) => { row[pad + i] = c; });
      rows.push(row);
    }
    return { rows, overflow };
  }

  const api = { ROWS, COLS, COLORS, CHARSET, cells, layout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoardLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
