// Run: node test-ornaments.js
const assert = require('assert');
const { expandNote, neighbour, keyAlter, pitchesUsed } = require('./ornaments');

// Neighbours follow the key: in F minor (4 flats) the note above G is A-flat, above B-flat is C.
assert.strictEqual(keyAlter('A', -4), -1);
assert.strictEqual(keyAlter('F', 2), 1);
assert.strictEqual(neighbour({ step: 'G', alter: 0, octave: 5 }, 1, -4), 80);   // Ab5
assert.strictEqual(neighbour({ step: 'B', alter: -1, octave: 5 }, 1, -4), 84);  // C6, octave wraps
assert.strictEqual(neighbour({ step: 'C', alter: 0, octave: 5 }, -1, 0), 71);   // B4
assert.strictEqual(neighbour({ step: 'G', alter: 0, octave: 5 }, 1, -4, 0), 81); // printed natural: A5

const bb5 = { midi: 82, spell: { step: 'B', alter: -1, octave: 5 }, fifths: -4, gain: 1 };
const sum = segs => segs.reduce((s, x) => s + x.len, 0);

// Trill: alternates main/upper, fills the note, starts and ends on the main note.
const tr = expandNote({ ...bb5, orn: { trill: true } }, 0.6);
assert.ok(tr.length >= 3 && tr.length % 2 === 1);
assert.deepStrictEqual([...new Set(tr.map(s => s.midi))].sort(), [82, 84]);
assert.strictEqual(tr[0].midi, 82); assert.strictEqual(tr[tr.length - 1].midi, 82);
assert.ok(Math.abs(sum(tr) - 0.6) < 1e-9);

// Upper mordent: main, upper, then main for the rest.
const im = expandNote({ ...bb5, orn: { invMordent: true } }, 0.5);
assert.deepStrictEqual(im.map(s => s.midi), [82, 84, 82]);

// Staccato sounds half the note; staccatissimo less; accent is louder.
assert.ok(Math.abs(expandNote({ ...bb5, orn: { staccato: true } }, 0.4)[0].len - 0.2) < 1e-9);
assert.ok(expandNote({ ...bb5, orn: { staccatissimo: true } }, 0.4)[0].len < 0.2);
assert.ok(expandNote({ ...bb5, orn: { accent: true } }, 0.4)[0].gain > 1);

// Grace notes come first, on the beat; the main note keeps the remainder.
const gr = expandNote({ ...bb5, graces: [{ midi: 84 }] }, 0.5);
assert.deepStrictEqual(gr.map(s => s.midi), [84, 82]);
assert.ok(gr[1].at > 0);

// Glissando slides to the next note; samples needed include ornament neighbours.
assert.strictEqual(expandNote({ ...bb5, orn: { gliss: true } }, 0.5, { midi: 89 })[0].glideTo, 89);
assert.deepStrictEqual(pitchesUsed({ ...bb5, orn: { trill: true } }).sort(), [82, 84]);

console.log('ornament tests passed');
