// Turns one written note into the notes actually played: ornaments, articulations, grace notes.
// Pure functions; used by app.js and test-ornaments.js.
//
// note.orn: { trill, mordent, invMordent, turn, invTurn, tremolo (slashes), gliss, accMark (alter for the
//             ornament's neighbour note), staccato, staccatissimo, spiccato, tenuto, detached, accent, strongAccent }
// note.graces: [{midi}] played just before the note.  note.fifths: key signature.  note.gain: dynamic level.
// Returns [{midi, at, len, gain, glideTo?}] with at/len in real seconds from the note's start.

const LETTERS = 'CDEFGAB';
const STEP_SEMIS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// Alteration the key signature gives a letter: F major (-1) flattens B, D major (2) sharpens F and C...
function keyAlter(letter, fifths) {
  if (fifths > 0) return 'FCGDAEB'.indexOf(letter) < fifths ? 1 : 0;
  if (fifths < 0) return 'BEADGCF'.indexOf(letter) < -fifths ? -1 : 0;
  return 0;
}

// The scale step above (dir 1) or below (dir -1) a spelled note, in the key; an accidental printed on the
// ornament (accMark) overrides the key.
function neighbour(spell, dir, fifths, accMark) {
  let i = LETTERS.indexOf(spell.step) + dir, octave = spell.octave;
  if (i > 6) { i = 0; octave++; }
  if (i < 0) { i = 6; octave--; }
  const step = LETTERS[i], alter = accMark ?? keyAlter(step, fifths);
  return (octave + 1) * 12 + STEP_SEMIS[step] + alter;
}

const ORN_NOTE = 0.07;   // seconds per ornament note (a quick, clear trill: ~7 notes a second)
const GRACE_NOTE = 0.06;

function expandNote(note, len, next) {
  const o = note.orn || {}, gain = (note.gain ?? 0.8) * (o.strongAccent ? 1.6 : o.accent ? 1.35 : 1);
  const out = [];
  let at = 0;
  // Grace notes take their time from the start of the note (on the beat), never more than half of it.
  const gl = Math.min(GRACE_NOTE, (len * 0.5) / Math.max(1, (note.graces || []).length));
  for (const gr of note.graces || []) { out.push({ midi: gr.midi, at, len: gl, gain: gain * 0.9 }); at += gl; }
  const rest = len - at, m = note.midi;
  const up = () => (note.spell ? neighbour(note.spell, 1, note.fifths || 0, o.accMark) : m + 2);
  const down = () => (note.spell ? neighbour(note.spell, -1, note.fifths || 0, o.accMark) : m - 1);
  const run = (midis, each) => { for (const x of midis) { out.push({ midi: x, at, len: each, gain }); at += each; } };

  if (o.trill) {
    // Alternate main/upper for the whole note, at least main-upper-main; always end on the main note.
    const each = Math.min(ORN_NOTE, rest / 3), count = Math.max(3, Math.floor(rest / each) | 1); // odd count ends on main
    const u = up();
    run(Array.from({ length: count }, (_, k) => (k % 2 ? u : m)), rest / count);
    return out;
  }
  if (o.tremolo) {
    // Bowed tremolo: re-articulate the same note; 1 slash = 8ths, 2 = 16ths, 3+ = as fast as possible.
    const each = o.tremolo >= 3 ? ORN_NOTE * 0.8 : (note.quarterSec || 0.5) / 2 ** o.tremolo;
    const count = Math.max(1, Math.round(rest / each));
    run(Array(count).fill(m), rest / count);
    return out;
  }
  const quick = Math.min(ORN_NOTE, rest / 4);
  if (o.mordent) run([m, down()], quick);
  else if (o.invMordent) run([m, up()], quick);
  else if (o.turn) run([up(), m, down()], quick);
  else if (o.invTurn) run([down(), m, up()], quick);

  // Articulation shortens the sounding part; the beat it occupies stays the same.
  const remain = len - at;
  const sound = o.staccatissimo ? 0.3 : o.staccato || o.spiccato ? 0.5 : o.detached ? 0.75 : 1;
  const seg = { midi: m, at, len: Math.max(0.04, remain * sound), gain: gain * (o.tenuto ? 1.1 : 1) };
  if (o.gliss && next) seg.glideTo = next.midi;
  out.push(seg);
  return out;
}

// Every pitch expandNote may ask for, so the samples can be loaded before playing.
function pitchesUsed(note) {
  const set = new Set([note.midi, ...(note.chord || []).map(c => c.midi), ...(note.graces || []).map(g => g.midi)]);
  const o = note.orn || {};
  if (o.trill || o.invMordent || o.turn || o.invTurn) set.add(note.spell ? neighbour(note.spell, 1, note.fifths || 0, o.accMark) : note.midi + 2);
  if (o.mordent || o.turn || o.invTurn) set.add(note.spell ? neighbour(note.spell, -1, note.fifths || 0, o.accMark) : note.midi - 1);
  return [...set];
}

// Short label for the screen.
function ornamentLabel(note) {
  const o = note.orn || {};
  return [o.trill && 'trill', o.mordent && 'mordent', o.invMordent && 'upper mordent', o.turn && 'turn', o.invTurn && 'inverted turn',
    o.tremolo && 'tremolo', o.gliss && 'glissando', note.graces?.length && 'grace note', o.staccatissimo && 'staccatissimo',
    o.staccato && 'staccato', o.spiccato && 'spiccato', o.tenuto && 'tenuto', o.detached && 'portato',
    o.strongAccent && 'marcato', o.accent && 'accent', o.fermata && 'fermata'].filter(Boolean).join(' · ');
}

if (typeof module !== 'undefined') module.exports = { expandNote, neighbour, keyAlter, pitchesUsed, ornamentLabel };
