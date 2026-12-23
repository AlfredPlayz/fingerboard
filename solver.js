// Violin fingering + position solver. Pure functions; used by app.js and test.js.
// A note is {midi, chord?: [{midi, finger?}] (lower notes, highest first), dur?, group?, finger?, string?, afterRest?, slurStart?, slurStop?, tieStop?, bow?, orn?}
// finger/string are printed markings or user fixes (MusicXML <fingering>/<string>, string 1 = E).
// Every option gets a cost; the cheapest path through the whole piece wins (Viterbi). Each cost comes
// with a plain-language reason so the app can answer "why this fingering?".

const OPEN = [55, 62, 69, 76];                 // G3 D4 A4 E5, index 0..3
const POS_BASE = [0, 2, 4, 5, 7, 9, 10, 12];  // semitones above open string where finger 1 sits, by position 1..7
const FINGER_NOM = [0, 0, 1.5, 3, 5];         // finger 1..4 offset from finger 1 (whole/half steps averaged)
const MAX_POS = 7;
const IMPOSSIBLE = 50;                         // "hard" constraint: only chosen if nothing else fits
const POS_LABEL = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th'];

// Cost weights per fingering personality. Each shift has a fixed cost (the act of moving) plus a
// per-position cost, so one clean shift beats creeping up a position at a time.
const STYLES = {
  // low positions, open strings
  beginner: { pos: 0.4, open: 0.1, fourth: 0.3, shiftBase: 2, shiftPer: 1.5, cross: 0.2 },
  // positions are cheap; open strings and crossings cost more (even tone on one string); shifting is routine
  advanced: { pos: 0.12, open: 0.6, fourth: 0.15, shiftBase: 1.4, shiftPer: 0.8, cross: 0.5 },
  // keep the hand still: shifting is expensive, even if that means sitting in a high position
  minimal: { pos: 0.05, open: 0.3, fourth: 0.15, shiftBase: 3.5, shiftPer: 1.5, cross: 0.3 },
  // stay on one string for a phrase: crossings are expensive
  onestring: { pos: 0.08, open: 0.7, fourth: 0.15, shiftBase: 1.2, shiftPer: 0.7, cross: 1.6 },
};

function candidates(note) {
  const all = [];
  for (let s = 0; s < 4; s++) {
    const d = note.midi - OPEN[s];
    if (d < 0) continue;
    if (d === 0) for (let pos = 1; pos <= MAX_POS; pos++) all.push({ string: s, finger: 0, pos, dev: 0, d });
    for (let pos = 1; pos <= MAX_POS; pos++)
      for (let f = 1; f <= 4; f++) {
        const dev = Math.abs(d - (POS_BASE[pos] + FINGER_NOM[f]));
        if (dev <= 1) all.push({ string: s, finger: f, pos, dev, d });
      }
  }
  // Printed markings and user fixes win; if they can't be satisfied (bad OCR, odd edition) fall back to free choice.
  let c = all;
  if (note.finger != null) c = c.filter(x => x.finger === note.finger);
  if (note.string != null) c = c.filter(x => x.string === 4 - note.string);
  if (!c.length) c = all;
  if (!note.chord?.length) return c;
  const fitted = c.map(x => chordFit(x, note)).filter(Boolean);
  return fitted.length ? fitted : c;   // unplayable chord (bad OCR?): fall back to the top note alone
}

// Double stops and chords: each lower note goes on the next string down, in the same hand position,
// with a hand shape that works for all of them at once. Picks the cheapest such shape for top choice `c`.
function chordFit(c, note) {
  const lower = note.chord;
  let best = null;
  const place = (k, placed, cost, why) => {
    if (k === lower.length) { if (!best || cost < best.cost) best = { placed, cost, why }; return; }
    const s = c.string - 1 - k, d = lower[k].midi - OPEN[s];
    if (s < 0 || d < 0) return;                        // no string left that low
    let opts = [];
    if (d === 0) opts.push({ string: s, finger: 0, pos: c.pos, d, dev: 0 });
    for (let f = 1; f <= 4; f++) {
      const dev = Math.abs(d - (POS_BASE[c.pos] + FINGER_NOM[f]));
      if (dev <= 1) opts.push({ string: s, finger: f, pos: c.pos, d, dev });
    }
    if (lower[k].finger != null && opts.some(o => o.finger === lower[k].finger)) opts = opts.filter(o => o.finger === lower[k].finger);
    for (const o of opts) {
      const w = [], [add, total] = adder(w);
      if (o.dev) add(o.dev * 0.3, 'chord finger reaches off its usual spot');
      for (const p of [c, ...placed]) if (p.finger && o.finger) {
        if (p.finger === o.finger && p.d === o.d) add(0.4, 'one finger across two strings (a fifth)');
        else frameCost(p, o, add);
      }
      if (total() < IMPOSSIBLE) place(k + 1, [...placed, o], cost + total(), why.concat(w));
    }
  };
  place(0, [], 0, [[lower.length === 1 ? 'double stop' : `${lower.length + 1}-note chord`, 0.3 * lower.length]]);
  return best && { ...c, lower: best.placed, chordWhy: best.why };
}

// add(): sums the cost and, when a `why` list is given, records the reason.
const adder = why => {
  let total = 0;
  const add = (cost, text) => { if (cost) { total += cost; if (why) why.push([text, cost]); } };
  return [add, () => total];
};

function nodeCost(c, note, w, why) {
  const [add, total] = adder(why);
  if (c.pos > 1) add((c.pos - 1) * w.pos, `${POS_LABEL[c.pos]} position`);
  if (c.dev) add(c.dev * 0.3, 'finger reaches off its usual spot');
  if (c.finger === 0) add(w.open, 'open string (can\'t vibrate; tone stands out)');
  if (c.finger === 4) add(w.fourth, '4th finger (weakest)');
  if (c.finger === 4 && note.orn?.trill) add(1.5, 'trill on the 4th finger');
  for (const [text, cost] of c.chordWhy || []) add(cost, text);
  return total();
}

// Hand frame: in one position the fingers keep their order and spacing on every string.
// d = semitones above the open string, so it compares across strings too.
function frameCost(a, b, add) {
  const df = b.finger - a.finger, dd = b.d - a.d;
  if (df === 0) { if (dd) add(3, 'same finger has to slide to a new note'); return; }
  if (Math.sign(dd) !== Math.sign(df) || Math.abs(dd) < Math.abs(df)) return add(IMPOSSIBLE, 'fingers would cross (impossible hand shape)');
  const span = 2 * Math.abs(df) + 1;
  if (Math.abs(dd) > span) return add(IMPOSSIBLE, 'stretch too wide for one hand position');
  if (Math.abs(dd) === span) add(1, 'extension (finger stretches past the hand frame)');
}

// newBow: this note starts a new bow stroke (not inside a slur or tie with the previous one).
function moveCost(a, b, note, prev, newBow, w, why) {
  const [add, total] = adder(why);
  const shift = Math.abs(a.pos - b.pos);
  if (shift) {
    let s = w.shiftBase + shift * w.shiftPer;
    const ctx = [];
    if (a.finger === 0 || b.finger === 0 || note.afterRest) { s *= 0.2; ctx.push('during an open string or rest: easy'); }
    else {
      if (prev.dur >= 0.6) { s *= 0.6; ctx.push('long note before it: time to shift'); }
      else if (prev.dur < 0.18) { s *= 1.6; ctx.push('fast notes: harder'); }
      if (newBow) { s *= 0.85; ctx.push('at a bow change'); } else { s *= 1.4; ctx.push('inside a slur: harder'); }
      if (a.finger === b.finger && a.string === b.string) { s *= 0.85; ctx.push('same-finger guide shift'); }
      // Shift between note groups (beats), not in the middle of a run: the beat is where the hand has a landmark.
      if (note.group != null) {
        if (note.group !== prev.group) { s *= 0.75; ctx.push('at the start of a note group'); }
        else { s *= 1.3; ctx.push('in the middle of a run: harder'); }
      }
    }
    add(s, `shift ${POS_LABEL[a.pos]} → ${POS_LABEL[b.pos]} position` + (ctx.length ? ` (${ctx.join(', ')})` : ''));
  } else if (a.finger && b.finger) frameCost(a, b, add);
  const cross = Math.abs(a.string - b.string);
  if (cross === 1) add(w.cross, 'string crossing');
  if (cross > 1) add((cross - 1) * 2, `skips ${cross - 1} string${cross > 2 ? 's' : ''}`);
  return total();
}

// Which notes start a new bow stroke: slurred or tied notes share a bow with the one before.
function bowStarts(notes) {
  let inSlur = false;
  return notes.map((n, i) => {
    const start = i === 0 || !(inSlur || n.tieStop);
    if (n.slurStart) inSlur = true;
    if (n.slurStop) inSlur = false;
    return start;
  });
}

const sameChoice = (a, b) => a && b && a.string === b.string && a.finger === b.finger && a.pos === b.pos;

// Viterbi over every (string, finger, position) choice per note. Chords: pass the top note only.
// opts.avoid: {index: choice} adds a penalty for repeating those choices (used to find alternatives).
// Returns one entry per note: {string, finger, pos, stringName, cost, why}; the array has .total.
function solveFingering(notes, style = 'beginner', opts = {}) {
  if (!notes.length) return Object.assign([], { total: 0 });
  const w = STYLES[style] || STYLES.beginner;
  const avoid = opts.avoid || {};
  const newBow = bowStarts(notes);
  const node = (c, i) => nodeCost(c, notes[i], w) + (sameChoice(c, avoid[i]) ? 2 : 0);
  const layers = notes.map(candidates);
  let best = layers[0].map(c => ({ cost: node(c, 0), back: -1 }));
  const backs = [best];
  for (let i = 1; i < notes.length; i++) {
    best = layers[i].map(c => {
      let min = Infinity, back = -1;
      layers[i - 1].forEach((p, j) => {
        const v = backs[i - 1][j].cost + moveCost(p, c, notes[i], notes[i - 1], newBow[i], w);
        if (v < min) { min = v; back = j; }
      });
      return { cost: min + node(c, i), back };
    });
    backs.push(best);
  }
  let j = best.reduce((bi, x, k, arr) => (x.cost < arr[bi].cost ? k : bi), 0);
  const total = best[j].cost, picks = [];
  for (let i = notes.length - 1; i >= 0; i--) { picks[i] = layers[i][j]; j = backs[i][j].back; }
  // Explain only the chosen path (cheap), not every option the search tried.
  const out = picks.map((c, i) => {
    const why = [];
    nodeCost(c, notes[i], w, why);
    if (i) moveCost(picks[i - 1], c, notes[i], notes[i - 1], newBow[i], w, why);
    return { string: c.string, finger: c.finger, pos: c.pos, stringName: 'GDAE'[c.string], cost: why.reduce((s, x) => s + x[1], 0), why,
      lower: (c.lower || []).map(o => ({ string: o.string, finger: o.finger, pos: o.pos })) };
  });
  return Object.assign(out, { total });
}

// Down/up bow: alternate per stroke; printed marks win.
function solveBowing(notes) {
  const starts = bowStarts(notes);
  let dir = 'up';
  return notes.map((n, i) => {
    if (starts[i]) dir = dir === 'down' ? 'up' : 'down';
    if (n.bow) dir = n.bow;
    return dir;
  });
}

if (typeof module !== 'undefined') module.exports = { solveFingering, solveBowing, bowStarts, candidates, moveCost, STYLES, OPEN, POS_BASE };
