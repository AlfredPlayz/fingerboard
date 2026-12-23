// Run: node violin/test.js
const assert = require('assert');
const { solveFingering, solveBowing, candidates, moveCost, STYLES } = require('./solver');

const n = midis => midis.map(midi => ({ midi }));
const fmt = r => r.map(x => `${x.stringName}${x.finger}p${x.pos}`).join(' ');

// D major, two octaves: first octave in 1st position with open strings, top needs a shift up.
const scale = n([62, 64, 66, 67, 69, 71, 73, 74, 76, 78, 79, 81, 83, 85, 86]);
const r = solveFingering(scale);
console.log('scale:', fmt(r));
assert.deepStrictEqual(r.slice(0, 8).map(x => x.pos), [1, 1, 1, 1, 1, 1, 1, 1]);
assert.strictEqual(r[0].finger, 0);           // D4 open
assert.strictEqual(r[4].finger, 0);           // A4 open
assert.ok(r[14].pos >= 3, 'D6 needs a higher position');
assert.strictEqual(r[14].stringName, 'E');

// Printed fingering is respected: A4 marked "4" must be 4th finger on D string.
const marked = n([66, 67, 69]); marked[2].finger = 4;
const m = solveFingering(marked);
assert.deepStrictEqual([m[2].stringName, m[2].finger], ['D', 4]);

// Impossible printed marking falls back instead of crashing.
const bad = n([55]); bad[0].finger = 3;
assert.strictEqual(solveFingering(bad)[0].finger, 0);

// Printed string marking (MusicXML 1=E..4=G): A4 on G string forces a high position.
const onG = n([69]); onG[0].string = 4;
assert.strictEqual(solveFingering(onG)[0].stringName, 'G');

// Bowing: alternate, slur keeps bow, tie keeps bow.
const b = [{}, { slurStart: true }, {}, { slurStop: true }, {}, { tieStop: true }];
assert.deepStrictEqual(solveBowing(b), ['down', 'up', 'up', 'up', 'down', 'down']);

// Advanced style: fewer open strings on the same scale, still a valid fingering for every note.
const adv = solveFingering(scale, 'advanced');
console.log('advanced:', fmt(adv));
const opens = r => r.filter(x => x.finger === 0).length;
assert.ok(opens(adv) < opens(r), 'advanced uses fewer open strings');
assert.strictEqual(adv.length, scale.length);

// Hand frame: B4 C#5 D5 on the A string in 1st position climbs 1-2-3, never crosses fingers.
const climb = solveFingering(n([71, 73, 74]), 'advanced');
console.log('climb:', fmt(climb));
assert.ok(climb[0].finger < climb[1].finger && climb[1].finger < climb[2].finger);

// A forced finger can't be followed by a lower finger on a higher note in the same position.
const forced = n([73, 74]); forced[0].finger = 3; forced[0].string = 2; // C#5 3rd finger on D string (3rd pos)
const fr = solveFingering(forced, 'advanced');
assert.ok(!(fr[1].pos === fr[0].pos && fr[1].finger <= 3), 'no crossed fingers: ' + fmt(fr));

// Same finger across a fifth (B4 on A, F#5 on E, both finger 1) is normal, not a "slide".
const a = { string: 2, finger: 1, pos: 1, d: 2, dev: 0 }, e = { string: 3, finger: 1, pos: 1, d: 2, dev: 0 };
const why = []; moveCost(a, e, { midi: 78, dur: 0.3 }, { midi: 71, dur: 0.3 }, true, STYLES.advanced, why);
assert.ok(!why.some(([t]) => t.includes('slide')), JSON.stringify(why));

// Shifts cost more inside a fast slur than after a long note at a bow change.
const p1 = { string: 3, finger: 2, pos: 1, d: 3, dev: 0 }, p3 = { string: 3, finger: 2, pos: 3, d: 7, dev: 0.5 };
const fast = moveCost(p1, p3, { midi: 83, dur: 0.12 }, { midi: 79, dur: 0.12 }, false, STYLES.advanced);
const slow = moveCost(p1, p3, { midi: 83, dur: 0.8 }, { midi: 79, dur: 0.8 }, true, STYLES.advanced);
assert.ok(fast > 2 * slow, `fast ${fast} vs slow ${slow}`);

// Every note explains itself, and costs add up to the total.
const ex = solveFingering(scale, 'advanced');
assert.ok(ex.some(x => x.why.some(([t]) => t.startsWith('shift'))));
assert.ok(Math.abs(ex.reduce((s, x) => s + x.cost, 0) - ex.total) < 1e-6);

// Avoiding the current choices yields a different fingering; every style gives a full answer.
const alt = solveFingering(scale, 'advanced', { avoid: Object.fromEntries(ex.map((x, i) => [i, x])) });
assert.ok(alt.some((x, i) => x.finger !== ex[i].finger || x.string !== ex[i].string));
for (const st of Object.keys(STYLES)) assert.strictEqual(solveFingering(scale, st).length, scale.length);

// Trill on a note that could be 4th finger prefers another finger.
const trillNote = n([69]); trillNote[0].orn = { trill: true };
assert.notStrictEqual(solveFingering([...n([66]), ...trillNote], 'advanced')[1].finger, 4);

// A run repeated before a lower passage keeps the same fingering and shifts at the next group,
// not in the middle of the run (Vivaldi Winter bar 14).
const run = [79, 91, 89, 87, 86, 84, 83, 81], low = [79, 75, 79, 84, 79, 75, 79, 84];
const w14 = [run, run, low, low].flatMap((g, k) => g.map(midi => ({ midi, dur: 0.075, group: k })));
const r14 = solveFingering(w14, 'advanced').map(x => x.pos);
console.log('bar 14:', r14.join(''));
assert.deepStrictEqual(r14.slice(8, 16), r14.slice(0, 8), 'repeated run fingered the same');
assert.ok(new Set(r14.slice(8, 16)).size === 1, 'no shift inside the run');

// Double stops: lower note on the next string down, same position, workable hand shape.
const ds = solveFingering([{ midi: 78, chord: [{ midi: 74 }] }], 'advanced')[0];       // F#5 over D5: a sixth
assert.strictEqual(ds.lower.length, 1);
assert.strictEqual(ds.lower[0].string, ds.string - 1, 'adjacent string');
assert.strictEqual(ds.lower[0].pos, ds.pos, 'same position');
assert.ok(ds.lower[0].finger !== ds.finger || ds.lower[0].finger === 0, 'no single finger on a sixth');
const fifth = solveFingering([{ midi: 74, chord: [{ midi: 67 }] }], 'advanced')[0];   // D5 over G4: a fifth
assert.strictEqual(fifth.lower[0].string, fifth.string - 1);
// G major chord G3 D4 B4 G5: four strings, G and D open.
const g4 = solveFingering([{ midi: 79, chord: [{ midi: 71 }, { midi: 62 }, { midi: 55 }] }], 'advanced')[0];
console.log('chord:', g4.finger + 'GDAE'[g4.string] + g4.pos, g4.lower.map(o => o.finger + 'GDAE'[o.string]).join(' '));
assert.deepStrictEqual([g4.string, ...g4.lower.map(o => o.string)], [3, 2, 1, 0]);
assert.ok(g4.why.some(([t]) => t.includes('4-note chord')));
// A printed finger on the lower note is respected.
const pf = solveFingering([{ midi: 76, chord: [{ midi: 72, finger: 3 }] }], 'advanced')[0];
assert.strictEqual(pf.lower[0].finger, 3);

console.log('all tests passed');
