// Violin fingering player: MusicXML -> fingering (solver.js) -> sheet, fingerboard, bow, sound.
const $ = id => document.getElementById(id);
const NAMES = { letter: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  solfege: ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'] };
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const POS_NAME = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th'];
const FINGER_COLORS = ['#e6e6e6', '#4da3ff', '#45d483', '#ffb02e', '#ff5d8a']; // open, 1, 2, 3, 4

// ---------- Settings (saved in this browser) ----------
const DEFAULTS = { speed: 0.75, style: 'advanced', countIn: true, metronome: false, showSheet: true, sheetFing: 'all', heat: false, showBow: true, hand: 'off', leftHanded: false, fingerColors: true, names: 'letter', volume: 0.8, reverb: 0.18 };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('violinSettings') || '{}') };
const save = () => localStorage.setItem('violinSettings', JSON.stringify(settings));
const SOLFEGE = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const ACC = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' };
// Spelled as printed (B♭ in flat keys, not A♯); falls back to sharps when a note has no spelling.
const noteName = n => n.spell
  ? (settings.names === 'solfege' ? SOLFEGE[n.spell.step] : n.spell.step) + (ACC[n.spell.alter] ?? '') + n.spell.octave
  : NAMES[settings.names][n.midi % 12] + (Math.floor(n.midi / 12) - 1);
const fcol = f => (settings.fingerColors ? FINGER_COLORS[f] : '#c8873a');
const fingerText = f => (f === 0 ? 'open' : 'finger ' + f);

let song = [], rests = [], measures = [];

// ---------- MusicXML -> notes, rests, bars (first part, voice 1, top note of chords) ----------
const positive = (v, fallback) => (Number.isFinite(+v) && +v > 0 ? +v : fallback);
const num = v => (Number.isFinite(+v) ? +v : 0);

const DYNAMICS = { pppp: 0.2, ppp: 0.28, pp: 0.38, p: 0.5, mp: 0.65, mf: 0.8, f: 1, ff: 1.2, fff: 1.35, ffff: 1.45 };
const ACCENT_DYN = new Set(['sf', 'sfz', 'sffz', 'fz', 'rf', 'rfz', 'sfp', 'sfzp', 'fp']);   // one-off accents
const ACC_MARK = { sharp: 1, flat: -1, natural: 0, 'double-sharp': 2, 'flat-flat': -2 };

function parseMusicXML(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Not valid XML');
  const part = doc.querySelector('part');
  if (!part) throw new Error('No <part> found: is this MusicXML?');
  let divisions = 1, tempo = 100, beats = 4, beatType = 4, prevRest = false, time = 0, measureNo = 0;
  let fifths = 0, dyn = DYNAMICS.mf, sforzando = false, graces = [];
  const notes = [], rs = [], ms = [], wedges = [];
  const sec = div => (div / divisions) * 60 / tempo;
  for (const measure of part.querySelectorAll(':scope > measure')) {
    const bar = { no: ++measureNo, t: time, end: time };
    ms.push(bar);
    for (const el of measure.children) {
      const tag = el.tagName;
      if (tag === 'attributes') {
        // OMR output can contain nonsense (Audiveris wrote <divisions>0</divisions> for Vivaldi's final rest):
        // keep the last good value instead of dividing by zero.
        divisions = positive(el.querySelector('divisions')?.textContent, divisions);
        beats = positive(el.querySelector('time beats')?.textContent, beats);
        beatType = positive(el.querySelector('time beat-type')?.textContent, beatType);
        const k = el.querySelector('key fifths'); if (k && Number.isFinite(+k.textContent)) fifths = +k.textContent;
      }
      if (tag === 'sound') tempo = positive(el.getAttribute('tempo'), tempo);
      if (tag === 'direction') {
        tempo = positive(el.querySelector('sound[tempo]')?.getAttribute('tempo'), tempo);
        const d = el.querySelector('dynamics > *')?.tagName;
        if (d in DYNAMICS) dyn = DYNAMICS[d];
        if (ACCENT_DYN.has(d)) { sforzando = true; if (d.endsWith('p')) dyn = DYNAMICS.p; }
        const w = el.querySelector('wedge')?.getAttribute('type');
        if (w === 'crescendo' || w === 'diminuendo') wedges.push({ type: w, t0: time, t1: null });
        if (w === 'stop' && wedges.length && wedges[wedges.length - 1].t1 == null) wedges[wedges.length - 1].t1 = time;
      }
      if (tag === 'backup') time -= sec(num(el.querySelector('duration')?.textContent));
      if (tag === 'forward') time += sec(num(el.querySelector('duration')?.textContent));
      bar.end = Math.max(bar.end, time);
      if (tag !== 'note') continue;
      if (el.querySelector('grace')) {   // grace notes: played just before the next real note
        const gp = el.querySelector('pitch');
        const gm = gp && (+gp.querySelector('octave')?.textContent + 1) * 12 + STEP[gp.querySelector('step')?.textContent.trim()] + Math.round(num(gp.querySelector('alter')?.textContent));
        if ((el.querySelector('voice')?.textContent || '1') === '1' && Number.isFinite(gm)) graces.push({ midi: gm });
        continue;
      }
      const dur = sec(Math.max(0, num(el.querySelector('duration')?.textContent)));
      const voice = el.querySelector('voice')?.textContent || '1';
      const isChord = !!el.querySelector('chord');
      if (!isChord) time += dur;
      bar.end = Math.max(bar.end, time);
      if (voice !== '1') continue;
      if (el.querySelector('rest')) { prevRest = true; rs.push({ t: time - dur, dur, measure: measureNo }); continue; }
      const p = el.querySelector('pitch');
      const spell = p && { step: p.querySelector('step')?.textContent.trim(), alter: Math.round(num(p.querySelector('alter')?.textContent)), octave: +p.querySelector('octave')?.textContent };
      const midi = spell && (spell.octave + 1) * 12 + STEP[spell.step] + spell.alter;
      if (!Number.isFinite(midi) || midi < 40 || midi > 108) continue; // unpitched/garbled note: skip, don't break playback
      const tech = el.querySelector('technical');
      const q = sel => !!el.querySelector(sel);
      const trem = el.querySelector('tremolo');
      const orn = {
        trill: q('trill-mark') || q('wavy-line[type=start]'), mordent: q('mordent'), invMordent: q('inverted-mordent'),
        turn: q('turn'), invTurn: q('inverted-turn'),
        tremolo: trem && !['start', 'stop'].includes(trem.getAttribute('type')) ? positive(trem.textContent, 3) : 0,
        gliss: q('glissando[type=start]') || q('slide[type=start]'),
        accMark: ACC_MARK[el.querySelector('ornaments accidental-mark')?.textContent.trim()],
        staccato: q('staccato'), staccatissimo: q('staccatissimo'), spiccato: q('spiccato'), tenuto: q('tenuto'),
        detached: q('detached-legato'), accent: q('accent') || sforzando, strongAccent: q('strong-accent'), fermata: q('fermata'),
      };
      const n = {
        midi, spell, t: time - dur, dur,
        finger: tech?.querySelector('fingering') ? +tech.querySelector('fingering').textContent : null,
        string: tech?.querySelector('string') ? +tech.querySelector('string').textContent : null,
        bow: tech?.querySelector('up-bow') ? 'up' : tech?.querySelector('down-bow') ? 'down' : null,
        slurStart: !!el.querySelector('slur[type=start]'), slurStop: !!el.querySelector('slur[type=stop]'),
        tieStop: !!el.querySelector('tie[type=stop]'), afterRest: prevRest,
        measure: measureNo, beam: el.querySelector('beam[number="1"]')?.textContent || null,
        orn, graces, fifths, gain: dyn, quarterSec: sec(divisions),
      };
      if (n.finger != null && !(n.finger >= 0 && n.finger <= 4)) n.finger = null; // thumb/garbage markings
      if (isChord) { // double stop / chord: the top note leads (fingering, ornaments); the rest go in .chord, highest first
        const last = notes[notes.length - 1];
        if (!last || midi === last.midi || last.chord?.some(c => c.midi === midi)) continue;
        last.chord ||= [];
        if (midi > last.midi) {
          last.chord.push({ midi: last.midi, spell: last.spell, finger: last.finger });
          Object.assign(last, { midi, spell, finger: n.finger, string: n.string });
        } else last.chord.push({ midi, spell, finger: n.finger });
        last.chord.sort((a, b) => b.midi - a.midi);
        continue;
      }
      prevRest = false; graces = []; sforzando = false;
      if (orn.fermata) { const hold = dur * 0.75; n.dur += hold; time += hold; bar.end = Math.max(bar.end, time); }  // a held pause stretches the timeline
      notes.push(n);
    }
    time = bar.end;   // next bar starts where this one ended, even if voices or a fermata disagreed
    Object.assign(bar, { beats, beatSec: (60 / tempo) * (4 / beatType) });
  }
  if (!notes.length) throw new Error('No notes found in the first part');
  // Hairpins: ramp the level across the wedge (to about one dynamic step louder/softer).
  for (const w of wedges) {
    const t1 = w.t1 ?? w.t0 + 2, f = w.type === 'crescendo' ? 1.35 : 1 / 1.35;
    for (const n of notes) if (n.t >= w.t0 && n.t <= t1) n.gain *= 1 + (f - 1) * ((n.t - w.t0) / Math.max(0.01, t1 - w.t0));
  }
  // Groups shown together: a beam group, or a bar's run of unbeamed notes. Rests split groups.
  let group = 0;
  notes.forEach((n, i) => {
    const p = notes[i - 1];
    const same = p && !n.afterRest && (n.beam ? n.beam !== 'begin' && p.beam && p.beam !== 'end' : !p.beam && p.measure === n.measure);
    if (i && !same) group++;
    n.group = group;
  });
  return { notes, rests: rs, measures: ms };
}

const measureAt = t => measures.findLast(m => m.t <= t + 1e-6) || measures[0];
const songEnd = () => Math.max(0, ...[...song, ...rests].map(e => e.t + e.dur).filter(Number.isFinite));

// meta = a library entry {id, title, fixes, loop}; without an id (the demo) nothing is saved.
function load(text, meta = {}) {
  try {
    ({ notes: song, rests, measures } = parseMusicXML(text));
    song.forEach(n => { n.printed = { finger: n.finger, string: n.string }; });
    for (const [i, f] of Object.entries(meta.fixes || {})) if (song[i]) Object.assign(song[i], f);
    piece = meta.id ? { ...meta, xml: text } : null;
    loop = meta.loop || null; loopPick = 0;
    pos = 0;
    solve();
    renderSheet(text);
    return true;
  } catch (e) { $('msg').textContent = 'Could not read sheet: ' + e.message; return false; }
}

// Re-solves the whole piece: a user fix is treated like a printed marking, so neighbours adapt to it.
// Where on the bow (0 = frog, 1 = tip) each note starts and ends. Louder, accented and longer notes use more bow;
// short articulations use only the sounding part; a stroke after a rest starts from a sensible end of the bow.
const soundFrac = o => (o.staccatissimo ? 0.3 : o.staccato || o.spiccato ? 0.5 : o.detached ? 0.75 : 1);
function planBow() {
  const amount = n => {
    const o = n.orn || {}, loud = ((n.gain ?? 0.8) / 0.8) * (o.strongAccent ? 1.5 : o.accent ? 1.3 : 1);
    return o.tremolo ? 0.02 : 0.05 + 0.45 * loud * n.dur * soundFrac(o);
  };
  let b = 0.5;
  for (let i = 0; i < song.length;) {
    let j = i; while (j + 1 < song.length && song[j + 1].bow === song[i].bow && !song[j + 1].afterRest) j++;
    let total = 0; for (let k = i; k <= j; k++) total += amount(song[k]);
    const dir = song[i].bow === 'down' ? 1 : -1;
    if (i === 0 || song[i].afterRest) b = total > 0.5 ? (dir > 0 ? 0.1 : 0.9) : 0.5;
    if ((dir > 0 ? 0.95 - b : b - 0.05) < 0.1) b = dir > 0 ? 0.1 : 0.9;      // out of bow in this direction: retake
    const o = song[i].orn || {};
    if (o.spiccato && (b < 0.3 || b > 0.6)) b = 0.45;   // spiccato bounces near the middle of the bow (its balance point)
    if (o.tremolo && b < 0.6) b = 0.75;                 // tremolo is played in the upper half
    const room = dir > 0 ? 0.95 - b : b - 0.05, scale = Math.min(1, room / total);
    for (let k = i; k <= j; k++) { song[k].bowFrom = b; b += dir * amount(song[k]) * scale; song[k].bowTo = b; }
    i = j + 1;
  }
}
function solve() {
  const fing = solveFingering(song, settings.style), bows = solveBowing(song);
  song.forEach((n, i) => { n.fing = fing[i]; n.bow = bows[i]; });
  fingTotal = fing.total; solveVersion++;
  planBow();
  $('msg').textContent = piece ? `${piece.title} · ${song.length} notes · saved in library` : `${song.length} notes`;
  renderStrip();
  applyHeat(); labelSheet();
  lastKey = ''; draw(pos);
}

function renderStrip() {
  $('notes').innerHTML = song.map((n, i) => {
    const fixed = n.finger !== n.printed.finger || n.string !== n.printed.string;
    const first = i && song[i - 1].group !== n.group;
    return `<button class="n ${fixed ? 'fixed' : ''} ${first ? 'gstart' : ''}" id="n${i}" data-i="${i}"><b>${noteName(n)}</b><br>
      <span class="${n.finger != null ? 'printed' : ''}" style="color:${fcol(n.fing.finger)}">${n.fing.finger === 0 ? 'open' : 'f' + n.fing.finger}</span> ${n.fing.stringName}<br>
      ${POS_NAME[n.fing.pos]} ${n.bow === 'down' ? 'Π' : 'V'}</button>`;
  }).join('');
}

// ---------- Edit mode: note strip + fix panel, only while paused ----------
let fixing = -1;
function setEditing(on) {
  if (on && out) pause();
  document.body.classList.toggle('editing', on);
  $('edit').textContent = on ? '✓ Done editing' : '✎ Edit fingering';
  if (!on) { $('fix').hidden = true; fixing = -1; }
  lastKey = ''; draw(pos);
}
function openFix(i) {
  fixing = i; pos = song[i].t;
  const n = song[i];
  $('fixwhat').textContent = `${noteName(n)} (note ${i + 1}): now ${fingerText(n.fing.finger)} on ${n.fing.stringName}`;
  $('fix').hidden = false;
  lastKey = ''; draw(pos);
}
$('notes').onclick = e => { const b = e.target.closest('.n'); if (b) openFix(+b.dataset.i); };
$('fix').onclick = e => {
  const b = e.target.closest('button'); if (!b || fixing < 0) return;
  const n = song[fixing];
  if (b.dataset.f != null) n.finger = +b.dataset.f;
  if (b.dataset.s != null) n.string = 4 - 'GDAE'.indexOf(b.dataset.s); // MusicXML numbering: 1 = E
  if (b.dataset.reset != null) { n.finger = n.printed.finger; n.string = n.printed.string; }
  if (b.dataset.close != null) { $('fix').hidden = true; fixing = -1; return; }
  solve();
  const ok = (n.finger == null || n.fing.finger === n.finger) && (n.string == null || n.fing.string === 4 - n.string);
  $('fixwhat').textContent = ok ? `${noteName(n)}: ${fingerText(n.fing.finger)} on ${n.fing.stringName}, ${POS_NAME[n.fing.pos]} position`
    : `${noteName(n)} can't be played that way, so that choice was ignored`;
  if (!ok) { n.finger = n.printed.finger; n.string = n.printed.string; solve(); }
  savePiece();
};

// ---------- Demo sheet: D major 2 octaves, slurs, a printed "4", a rest; then chords and bowings ----------
function demoXML() {
  const seq = 'D4 E4 F#4 G4 A4:f4 B4 C#5 D5 E5( F#5 G5) A5 B5 C#6 D6:h R:h D6 C#6 B5 A5 G5 F#5 E5 D5( C#5 B5 A5) G4 F#4 E4 D4:h'.split(' ');
  const dur = { q: 2, h: 4, e: 1 };
  let body = '', inMeasure = 0, m = 1;
  body += `<measure number="1"><attributes><divisions>2</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction><sound tempo="96"/></direction>`;
  for (const tok of seq) {
    const [, name, slur, opt] = tok.match(/^([A-GR]#?\d?)([()]?)(?::(\w+))?$/);
    const d = dur[opt === 'f4' ? 'q' : opt || 'q'];
    if (inMeasure + d > 8) { body += `</measure><measure number="${++m}">`; inMeasure = 0; }
    inMeasure += d;
    if (name === 'R') { body += `<note><rest/><duration>${d}</duration><voice>1</voice></note>`; continue; }
    const step = name[0], alter = name.includes('#') ? '<alter>1</alter>' : '', oct = name.slice(-1);
    const nota = (slur ? `<slur type="${slur === '(' ? 'start' : 'stop'}"/>` : '') + (opt === 'f4' ? '<technical><fingering>4</fingering></technical>' : '');
    body += `<note><pitch><step>${step}</step>${alter}<octave>${oct}</octave></pitch><duration>${d}</duration><voice>1</voice>${nota ? `<notations>${nota}</notations>` : ''}</note>`;
  }
  // Two more bars to show double stops, a chord and bowing articulations.
  const nt = (pitch, d, { chord = false, art = '', orn = '' } = {}) => {
    const [, st, sh, oc] = pitch.match(/^([A-G])(#?)(\d)$/);
    const nota = (art ? `<articulations>${art}</articulations>` : '') + (orn ? `<ornaments>${orn}</ornaments>` : '');
    return `<note>${chord ? '<chord/>' : ''}<pitch><step>${st}</step>${sh ? '<alter>1</alter>' : ''}<octave>${oc}</octave></pitch><duration>${d}</duration><voice>1</voice>${nota ? `<notations>${nota}</notations>` : ''}</note>`;
  };
  const extra = `<measure number="${++m}">` + nt('D4', 2, { art: '<accent/>' }) + nt('F#4', 2, { chord: true })
    + nt('A4', 2, { art: '<staccato/>' }) + nt('F#5', 2, { chord: true, art: '<staccato/>' })
    + nt('G3', 4) + nt('D4', 4, { chord: true }) + nt('B4', 4, { chord: true }) + nt('G5', 4, { chord: true }) + '</measure>'
    + `<measure number="${++m}">` + ['A4', 'B4', 'C#5', 'D5'].map(x => nt(x, 1, { art: '<spiccato/>' })).join('')
    + nt('D5', 4, { orn: '<tremolo type="single">3</tremolo>' }) + '</measure>';
  return `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list><part id="P1">${body}</measure>${extra}</part></score-partwise>`;
}

// ---------- Audio: recorded violin samples (FluidR3 GM, one per semitone), metronome, count-in ----------
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const buffers = {};
let ctx = null, out = null, t0 = 0, from = 0, playSpeed = 0.75, raf = 0, pos = 0, playId = 0, feeder = 0, roomIR = null;
const audio = () => (ctx ||= new AudioContext());

async function loadSamples(midis) {
  const c = audio();
  await Promise.all([...new Set(midis)].filter(m => !buffers[m]).map(async m => {
    const url = MIDI.Soundfont.violin[FLAT[m % 12] + (Math.floor(m / 12) - 1)];
    if (url) buffers[m] = await c.decodeAudioData(await (await fetch(url)).arrayBuffer());
  }));
}

function makeOut(c) {
  if (!roomIR) {   // built once: making it on every restart cost ~0.5M random samples
    const len = c.sampleRate * 1.6; roomIR = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) { const d = roomIR.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3; }
  }
  const ir = roomIR;
  const input = c.createGain(), master = new GainNode(c, { gain: settings.volume }), wet = new GainNode(c, { gain: settings.reverb });
  input.connect(master); input.connect(new ConvolverNode(c, { buffer: ir })).connect(wet).connect(master);
  master.connect(c.destination);
  return { input, master };
}

function click(c, at, accent) {
  const o = new OscillatorNode(c, { frequency: accent ? 1800 : 1200 }), env = new GainNode(c, { gain: 0 });
  env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(accent ? 0.5 : 0.3, at + 0.002); env.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
  o.connect(env).connect(out.master); o.start(at); o.stop(at + 0.06);
}

const latency = () => ctx.outputLatency || ctx.baseLatency || 0; // speaker delay (big on Bluetooth); without it sound trails the picture
const nowT = () => (out ? from + (ctx.currentTime - t0 - latency()) * playSpeed : pos);
let countInLen = 0;   // song-seconds of count-in before `from`

async function play(start = pos, countIn = settings.countIn) {
  if (!song.length) return;
  pause();
  if (start >= songEnd() - 0.01) start = 0;
  if (loop && (start < loopStart() || start >= loopEnd() - 0.01)) start = loopStart();
  const stopAt = loop ? loopEnd() : Infinity;
  setEditing(false);
  $('play').textContent = '…';
  const id = ++playId;
  const c = audio(); await c.resume(); await loadSamples(song.flatMap(pitchesUsed));
  if (id !== playId) return;   // a newer play/pause happened while samples loaded: don't start a second copy
  out = makeOut(c); from = start; playSpeed = settings.speed;
  const m0 = measureAt(start);
  countInLen = countIn ? m0.beats * m0.beatSec : 0;
  t0 = c.currentTime + 0.1 + countInLen / playSpeed;
  for (let k = 0; countInLen && k < m0.beats; k++) click(c, t0 + (k * m0.beatSec - countInLen) / playSpeed, k === 0);
  const beats = !settings.metronome ? [] : measures.flatMap(m => Array.from({ length: m.beats }, (_, k) => ({ t: m.t + k * m.beatSec, k, end: m.end })))
    .filter(b => b.t >= from - 1e-6 && b.t < b.end - 1e-6 && b.t < stopAt - 1e-6);
  // Schedule only ~2 s ahead, topped up on a timer: queuing a whole piece made thousands of audio nodes at once.
  let ni = song.findIndex(n => n.t + n.dur > from), bi = 0;
  if (ni < 0) ni = song.length;
  const feed = () => {
    if (!out) return;
    const horizon = from + (c.currentTime + 2 - t0) * playSpeed;   // song time 2 s of real time from now
    for (; bi < beats.length && beats[bi].t < horizon; bi++) click(c, t0 + (beats[bi].t - from) / playSpeed, beats[bi].k === 0);
    for (; ni < song.length && song[ni].t < horizon; ni++) {
      const n = song[ni];
      if (n.t >= stopAt) { ni = song.length; break; }
      const st = t0 + Math.max(0, n.t - from) / playSpeed, len = (Math.min(n.t + n.dur, stopAt) - Math.max(n.t, from)) / playSpeed;
      // Starting mid-note: just the plain remainder. Otherwise ornaments/articulation/dynamics (ornaments.js).
      const segs = n.t < from ? [{ midi: n.midi, at: 0, len, gain: n.gain }] : expandNote(n, len, song[ni + 1]);
      if (n.chord) {
        // 3-4 note chords are rolled low to high (a bow can't hold more than two strings); only the top two ring on.
        const main = segs[segs.length - 1], roll = n.chord.length >= 2 && n.t >= from ? Math.min(0.04, len / 8) : 0;
        n.chord.forEach((cn, k) => {
          const at = roll ? roll * (n.chord.length - 1 - k) : main.at;
          playSegment(c, { midi: cn.midi, at, len: roll && k > 0 ? Math.min(main.len, 0.2) : main.len, gain: (main.gain ?? 0.8) * 0.8 }, st);
        });
        if (roll) segs.forEach(sg => { sg.at += roll * n.chord.length; });
      }
      for (const sg of segs) playSegment(c, sg, st);
    }
  };
  feed(); feeder = setInterval(feed, 250);   // a timer, not the animation frame: keeps going in a background tab
  $('play').textContent = '❚❚ Pause';
  const end = loop ? loopEnd() : songEnd();
  const tick = () => {
    const t = nowT(); draw(t);
    if (t < end) raf = requestAnimationFrame(tick);
    else if (loop) play(loopStart(), false);   // go round again, no count-in
    else { pause(); pos = 0; draw(0); }
  };
  tick();
}
function playSegment(c, sg, noteStart) {
  const buf = buffers[sg.midi]; if (!buf) return;
  const st = noteStart + sg.at;
  const tail = sg.len > 0.2 ? 0.15 : 0.03;                       // long notes overlap (legato); quick ornament notes stay clean
  const end = Math.min(st + sg.len + tail, st + buf.duration);
  const src = new AudioBufferSourceNode(c, { buffer: buf }), env = new GainNode(c, { gain: sg.gain ?? 0.8 });
  env.gain.setValueAtTime(sg.gain ?? 0.8, Math.max(st, end - tail)); env.gain.linearRampToValueAtTime(0, end);
  if (sg.glideTo != null) { src.detune.setValueAtTime(0, st); src.detune.linearRampToValueAtTime((sg.glideTo - sg.midi) * 100, st + sg.len); }
  src.connect(env).connect(out.input); src.start(st); src.stop(end + 0.01);
}

function pause() {
  playId++; cancelAnimationFrame(raf); clearInterval(feeder);
  if (out) { pos = Math.max(from, nowT()); out.master.disconnect(); out = null; } // already-scheduled sounds go nowhere
  $('play').textContent = '▶ Play';
  lastKey = ''; if (song.length) draw(pos);
}
function seek(t) {
  pos = Math.max(0, t);
  if (out) play(pos); else { lastKey = ''; draw(pos); }
}

// ---------- Sheet music (OpenSheetMusicDisplay): highlight + click to jump ----------
// Each note/rest gets .els = its drawn <g> elements.
let sheetXml = '';
async function renderSheet(text, print = false) {
  sheetXml = text;
  $('sheet').innerHTML = ''; $('hl').hidden = true;
  if ($('sheetwrap').hidden) return;   // no width to lay out in; applySettings draws it once shown
  try {
    const osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay('sheet', { autoResize: false, drawTitle: print, drawPartNames: false, backend: 'svg', ...(print && { pageFormat: 'A4_P' }) });
    osmd.EngravingRules.MinSkyBottomDistBetweenSystems = 4;   // room for chord fingerings between staves
    osmd.EngravingRules.RenderFingerings = false;   // labelSheet draws them, printed ones included
    await osmd.load(text);
    if (print && piece) osmd.Sheet.TitleString = piece.title;   // scans often have no title of their own
    osmd.render();
    // Pair our events with drawn ones: same bar, voice 1, same order (chords once, grace notes skipped), as parseMusicXML does.
    const byMeasure = {};
    [...song, ...rests].forEach(ev => (byMeasure[ev.measure] ||= []).push(ev));
    osmd.GraphicSheet.MeasureList.forEach((staves, mi) => {
      const ours = (byMeasure[mi + 1] || []).sort((a, b) => a.t - b.t); let k = 0;
      for (const se of staves[0]?.staffEntries || []) for (const gve of se.graphicalVoiceEntries) {
        const ve = gve.parentVoiceEntry;
        if (ve.ParentVoice.VoiceId !== 1 || ve.IsGrace) continue;
        if (k >= ours.length) continue;
        const ev = ours[k++]; ev.els = gve.notes.map(x => x.getSVGGElement()).filter(Boolean);
        if (!ev.fing || !ev.els.length) continue;
        const box = ev.els[0].getBBox(), head = (ev.els[0].querySelector('.vf-notehead') || ev.els[0]).getBBox();
        ev.label = { svg: ev.els[0].ownerSVGElement, x: head.x + head.width / 2, y: Math.min(box.y, staves[0].getVFStave().getYForLine(0)) - 5 };
      }
    });
    // Beams are drawn apart from their notes: lift numbers that would land on one.
    const beams = [...document.querySelectorAll('#sheet .vf-beam')].map(e => ({ svg: e.ownerSVGElement, q: e.getBBox() }));
    for (const { label: l } of song) if (l) for (const { svg, q } of beams)
      if (svg === l.svg && l.x > q.x - 4 && l.x < q.x + q.width + 4 && l.y > q.y - 5 && l.y - 12 < q.y + q.height) l.y = q.y - 5;
  } catch (e) { $('sheet').textContent = 'Could not draw the sheet: ' + e.message; }
  renderLoop();
  applyHeat(); labelSheet();
  lastKey = ''; draw(pos);
}

// Finger numbers above the notes; string letter and position only where they change.
// Darker than FINGER_COLORS: those are for the dark fingerboard and vanish on white paper.
const PAPER_COLORS = ['#555', '#1565c0', '#1b7f3b', '#a85f00', '#c2185b'];
function labelSheet() {
  document.querySelectorAll('#sheet .fl').forEach(e => e.remove());
  let lastPos = 0, lastString = -1;
  song.forEach((n, i) => {
    if (!n.label || n.tieStop) return;   // a tied note keeps the finger already down
    const parts = chordParts(n), fingered = parts.some(p => p.f.finger);   // open strings say nothing about the hand
    const newPos = fingered && n.fing.pos !== lastPos, newString = n.fing.string !== lastString;
    if (fingered) lastPos = n.fing.pos;
    lastString = n.fing.string;
    const marked = n.finger != null, groupStart = !i || song[i - 1].group !== n.group;
    if (settings.sheetFing === 'off' ? n.printed.finger == null : settings.sheetFing === 'key' && !(marked || groupStart || newPos || newString)) return;
    let y = n.label.y;
    const put = (text, color, size) => {
      const e = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      e.textContent = text; e.setAttribute('class', 'fl'); e.setAttribute('x', n.label.x); e.setAttribute('y', y);
      e.style.fill = color; e.style.fontSize = size + 'px';
      n.label.svg.append(e); y -= size;
    };
    if (settings.sheetFing === 'off') return put(n.printed.finger, '#000', 12);
    for (const p of parts) put(p.f.finger, settings.fingerColors ? PAPER_COLORS[p.f.finger] : '#000', 12);
    if (newString) put('GDAE'[n.fing.string], '#666', 9);
    if (newPos) put(POS_NAME[n.fing.pos], '#000', 10);
  });
}

// Re-lay the sheet as A4 pages so page breaks fall between staves, print, then restore the screen version.
$('print').onclick = async () => {
  if (!sheetXml) return;
  pause();
  const title = document.title;
  $('print').disabled = true; $('sheetwrap').hidden = false; document.body.classList.add('printing');
  try {
    if (piece) document.title = piece.title;   // becomes the PDF's file name
    await renderSheet(sheetXml, true);
    document.querySelectorAll('#sheet .cur').forEach(e => e.classList.remove('cur'));
    window.print();   // blocks until the dialog closes
  } finally {
    document.title = title; document.body.classList.remove('printing'); $('sheetwrap').hidden = !settings.showSheet; $('print').disabled = false;
    await renderSheet(sheetXml);
  }
};

function unionRect(els) {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const e of els) { const q = e.getBoundingClientRect(); l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); }
  return { l, t, r, b };
}
// Box in #sheetwrap content coordinates, tall enough to cover the staff.
function placeBox(el, els, pad) {
  const wrap = $('sheetwrap'), w = wrap.getBoundingClientRect(), u = unionRect(els);
  const h = Math.max(u.b - u.t + 16, 90), top = (u.t + u.b) / 2 - h / 2 - w.top + wrap.scrollTop;
  Object.assign(el.style, { left: u.l - w.left + wrap.scrollLeft - pad + 'px', top: top + 'px', width: u.r - u.l + 2 * pad + 'px', height: h + 'px' });
  return { top, h };
}

function highlightSheet(evs, cur) {
  const hl = $('hl'), wrap = $('sheetwrap');
  document.querySelectorAll('#sheet .cur').forEach(e => e.classList.remove('cur'));
  const els = evs.flatMap(ev => ev.els || []);
  if (!els.length) { hl.hidden = true; return; }
  for (const e of cur?.els || []) { e.classList.add('cur'); e.style.setProperty('--fc', !cur.fing ? '#c8873a' : cur.fing.finger === 0 && settings.fingerColors ? '#777' : fcol(cur.fing.finger)); }
  const { top, h } = placeBox(hl, els, 8);
  hl.hidden = false;
  if (top < wrap.scrollTop || top + h > wrap.scrollTop + wrap.clientHeight) wrap.scrollTop = top - 30;
}

$('sheetwrap').onclick = e => {
  // Nearest drawn note/rest to the click (forgiving: you don't have to hit the notehead).
  let best = null, bestD = Infinity;
  for (const ev of [...song, ...rests]) for (const el of ev.els || []) {
    const q = el.getBoundingClientRect(), dx = Math.max(q.left - e.clientX, 0, e.clientX - q.right), dy = Math.max(q.top - e.clientY, 0, e.clientY - q.bottom);
    const d = dx * dx + dy * dy * 4; // a click is far more likely off vertically (other staff) than sideways
    if (d < bestD) { bestD = d; best = ev; }
  }
  if (!best || bestD > 60 ** 2) return;
  if (loopPick) return pickLoopBar(best.measure);
  if (document.body.classList.contains('editing') && best.fing) openFix(song.indexOf(best)); else seek(best.t);
};

// ---------- Loop a range of bars ----------
let loop = null, loopPick = 0, loopFirst = 0;   // loop = {a, b} bar numbers; loopPick: 1/2 = waiting for first/last bar click
const loopStart = () => measures[loop.a - 1].t, loopEnd = () => measures[loop.b - 1].end;
function setLoop(l) {
  loop = l; loopPick = 0; renderLoop(); savePiece();
  if (loop && out) play(loopStart());
}
function pickLoopBar(m) {
  if (loopPick === 1) { loopFirst = m; loopPick = 2; renderLoop(); }
  else setLoop({ a: Math.min(loopFirst, m), b: Math.max(loopFirst, m) });
}
function renderLoop() {
  $('loop').textContent = loop ? `⟲ Bars ${loop.a}–${loop.b} ✕` : loopPick === 1 ? 'Click the first bar…' : loopPick === 2 ? 'Click the last bar…' : '⟲ Loop';
  $('loop').classList.toggle('on', !!(loop || loopPick));
  document.querySelectorAll('.loopbox').forEach(e => e.remove());
  const [a, b] = loop ? [loop.a, loop.b] : loopPick === 2 ? [loopFirst, loopFirst] : [1, 0];
  for (let m = a; m <= b; m++) {
    const els = [...song, ...rests].filter(ev => ev.measure === m).flatMap(ev => ev.els || []);
    if (!els.length) continue;
    const box = document.createElement('div'); box.className = 'loopbox';
    $('sheetwrap').append(box); placeBox(box, els, 12);
  }
}
$('loop').onclick = () => { if (loop || loopPick) setLoop(null); else { loopPick = 1; renderLoop(); } };

// ---------- Library: pieces with your fingering fixes and loop ----------
// Saved by server.py in library/ when it is running; on a static host (GitHub Pages) in this browser's cache storage.
const hasServer = fetch('/library').then(r => r.ok && (r.headers.get('Content-Type') || '').includes('json')).catch(() => false);
const LIB = 'violin-library', libKey = id => new URL('library/' + id, location.href).href;
async function serverLib(path, opts) {
  const r = await fetch('/library' + path, opts);
  if (!r.ok) throw new Error(await r.text());
  return r;
}
const libStore = {
  async list() {
    if (await hasServer) return (await serverLib('')).json();
    const c = await caches.open(LIB);
    return Promise.all((await c.keys()).map(async k => (await c.match(k)).json()));
  },
  async get(id) { return ((await hasServer) ? await serverLib('/' + id) : await (await caches.open(LIB)).match(libKey(id))).json(); },
  async put(p) {
    const body = JSON.stringify(p);
    if (await hasServer) await serverLib('/' + p.id, { method: 'PUT', body });
    else await (await caches.open(LIB)).put(libKey(p.id), new Response(body));
  },
  async del(id) { if (await hasServer) await serverLib('/' + id, { method: 'DELETE' }); else await (await caches.open(LIB)).delete(libKey(id)); },
};
hasServer.then(ok => {   // reading photos and PDFs runs Audiveris, which a static site can't do
  if (ok) return;
  $('file').accept = '.xml,.musicxml'; $('filelabel').textContent = 'Sheet (MusicXML):';
});
let piece = null;   // {id, title, xml, fixes, loop}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function newPiece(text, filename) {
  let title = '';
  try { title = new DOMParser().parseFromString(text, 'application/xml').querySelector('work-title, movement-title')?.textContent.trim(); } catch {}
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  if (load(text, { id, title: title || filename.replace(/\.[^.]+$/, ''), fixes: {} })) savePiece();
}
async function savePiece() {
  if (!piece) return;
  piece.fixes = Object.fromEntries(song.flatMap((n, i) =>
    n.finger !== n.printed.finger || n.string !== n.printed.string ? [[i, { finger: n.finger, string: n.string }]] : []));
  Object.assign(piece, { loop, updated: Date.now(), notes: song.length });
  try {
    await libStore.put(piece);
  } catch (e) { $('msg').textContent = 'Could not save to library: ' + e.message; }
}
async function renderLibrary() {
  let list = [];
  try { list = await libStore.list(); } catch (e) { $('libList').textContent = 'Could not open the library: ' + e.message; return; }
  $('libList').innerHTML = list.length ? list.sort((a, b) => b.updated - a.updated).map(p => `<div class="lib" data-id="${esc(p.id)}">
      <input value="${esc(p.title)}" aria-label="Title"><small>${p.notes} notes · ${new Date(p.updated).toLocaleDateString()}</small>
      <button data-open>Open</button><button class="ghost" data-del>Delete</button></div>`).join('')
    : '<p>No pieces yet. Upload a sheet and it is saved here automatically.</p>';
}
$('libraryBtn').onclick = async () => { await renderLibrary(); $('library').showModal(); };
$('libList').onclick = async e => {
  const row = e.target.closest('.lib'); if (!row) return;
  const id = row.dataset.id;
  if (e.target.dataset.open != null) {
    const p = await libStore.get(id);
    pause(); load(p.xml, p); $('library').close();
  }
  if (e.target.dataset.del != null && confirm(`Delete "${row.querySelector('input').value}" from the library? This can't be undone.`)) {
    await libStore.del(id);
    if (piece?.id === id) piece = null;
    renderLibrary();
  }
};
$('libList').onchange = async e => {   // rename
  const row = e.target.closest('.lib'); if (!row || e.target.tagName !== 'INPUT') return;
  const p = await libStore.get(row.dataset.id);
  p.title = e.target.value.trim() || p.title;
  await libStore.put(p);
  if (piece?.id === p.id) { piece.title = p.title; solve(); }
};

// ---------- Drawing ----------
const cv = $('c'), g = cv.getContext('2d');
// Fingerboard: nut at top, strings G D A E left to right (player's view). y of a stopped note follows string physics.
const FB = { top: 60, len: 430, nutX: 150, nutW: 70, endW: 120 };
const SCALE = FB.len / 0.76;                  // fingerboard ends ~ where the string is 76% shortened (2 octaves)
const yAt = d => FB.top + SCALE * (1 - 2 ** (-d / 12));
const xAt = (s, y) => { const w = FB.nutW + (FB.endW - FB.nutW) * (y - FB.top) / FB.len, i = settings.leftHanded ? 3 - s : s; return FB.nutX - w / 2 + w * (i + 0.5) / 4; };
const dotXY = (string, finger, midi) => finger === 0 ? [xAt(string, FB.top), FB.top - 30] : (y => [xAt(string, y), y])(yAt(midi - OPEN[string]));
const fingerXY = n => dotXY(n.fing.string, n.fing.finger, n.midi);
// Chord members low to high, each with its fingering: [{midi, spell, f}]
const chordParts = n => [...(n.chord || []).map((c, k) => ({ ...c, f: n.fing.lower?.[k] })).filter(c => c.f).reverse(), { midi: n.midi, spell: n.spell, f: n.fing }];

let lastKey = '';
function draw(t) {
  g.clearRect(0, 0, cv.width, cv.height);
  const countingIn = out && t < from;           // clock runs before `from` during the count-in: show no note then
  const i = countingIn ? -1 : song.findIndex(n => t >= n.t && t < n.t + n.dur), n = song[i];
  const rest = !n && !countingIn ? rests.find(r => t >= r.t && t < r.t + r.dur) : null;
  const next = n ? null : song.find(m => m.t >= (countingIn ? from : t));
  const shown = n || next;                     // group on the fingerboard: current one, or the coming one while resting
  const grp = shown ? song.filter(m => m.group === shown.group) : [];

  const key = `${i}|${rest ? rests.indexOf(rest) : ''}|${next ? song.indexOf(next) : ''}`;
  if (key !== lastKey) {  // DOM work only when something changes, not every frame
    lastKey = key;
    if (settings.showSheet) highlightSheet(rest ? [rest] : grp, rest || n);
    updateWhy(out ? null : n);   // explanations only while paused: nothing extra moves during play
    if (document.body.classList.contains('editing')) {
      document.querySelectorAll('.n.on, .n.grp').forEach(e => e.classList.remove('on', 'grp'));
      grp.forEach(m => $('n' + song.indexOf(m))?.classList.add('grp'));
      if (n) { const el = $('n' + i); el.classList.add('on'); el.scrollIntoView({ block: 'nearest', inline: 'center' }); }
    }
  }

  if (shown) updateHand(shown);
  // fingerboard
  g.fillStyle = '#111';
  g.beginPath();
  g.moveTo(FB.nutX - FB.nutW / 2, FB.top); g.lineTo(FB.nutX + FB.nutW / 2, FB.top);
  g.lineTo(FB.nutX + FB.endW / 2, FB.top + FB.len); g.lineTo(FB.nutX - FB.endW / 2, FB.top + FB.len); g.fill();
  g.fillStyle = '#ddd'; g.fillRect(FB.nutX - FB.nutW / 2 - 2, FB.top - 6, FB.nutW + 4, 6);
  g.font = '11px system-ui'; g.textAlign = side() > 0 ? 'right' : 'left';   // position labels on the thumb side, away from the palm
  for (let p = 1; p <= 7; p++) {
    g.fillStyle = shown && shown.fing.pos === p ? '#c8873a' : '#777';
    g.fillText(POS_NAME[p], FB.nutX - side() * (FB.endW / 2 + 22), yAt(POS_BASE[p]) + 4);
  }
  if (shown) { // hand: shaded band over the 4 fingers of the current position
    const p = shown.fing.pos, y1 = yAt(POS_BASE[p] - 0.6), y2 = yAt(POS_BASE[p] + 5.6);
    g.fillStyle = n ? 'rgba(200,135,58,0.18)' : 'rgba(200,135,58,0.08)'; g.fillRect(FB.nutX - FB.endW / 2 - 4, y1, FB.endW + 8, y2 - y1);
  }
  const onStr = n ? Object.fromEntries(chordParts(n).map(p => [p.f.string, p.f.finger])) : {};
  for (let s = 0; s < 4; s++) {
    const active = s in onStr;
    g.strokeStyle = active ? fcol(onStr[s]) : '#aaa'; g.lineWidth = active ? 2.5 : 1.2 + (3 - s) * 0.4;
    g.beginPath(); g.moveTo(xAt(s, FB.top), FB.top - 6); g.lineTo(xAt(s, FB.top + FB.len), FB.top + FB.len + 40); g.stroke();
    g.fillStyle = '#ccc'; g.textAlign = 'center'; g.font = 'bold 13px system-ui'; g.fillText('GDAE'[s], xAt(s, FB.top), FB.top - 46);
  }
  if (settings.hand === 'always' || (settings.hand === 'playing' && out)) drawHand(n, shown);
  // the group: path through the fingers in order; played faded, coming outlined, current filled. All dim while resting.
  if (grp.length > 1) {
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 2; g.beginPath();
    grp.forEach((m, k) => { const [x, y] = fingerXY(m); k ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
  }
  [...grp.filter(m => m !== n), ...(n ? [n] : [])].forEach(m => {
    const [x, y] = fingerXY(m), cur = m === n, done = n && m.t < n.t, c = fcol(m.fing.finger);
    g.globalAlpha = cur ? 1 : done ? 0.3 : n ? 0.9 : 0.6;
    if (m.chord) for (const p of chordParts(m).slice(0, -1)) {   // chord notes: joined to the top note by a bar
      const [px, py] = dotXY(p.f.string, p.f.finger, p.midi), pc = fcol(p.f.finger);
      g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 4; g.beginPath(); g.moveTo(px, py); g.lineTo(x, y); g.stroke();
      g.beginPath(); g.arc(px, py, cur ? 12 : 9, 0, 7);
      if (cur) { g.fillStyle = pc; g.fill(); } else { g.fillStyle = '#1d1a17'; g.fill(); g.strokeStyle = pc; g.lineWidth = 2.5; g.stroke(); }
      g.fillStyle = cur ? '#111' : pc; g.font = `bold ${cur ? 13 : 11}px system-ui`; g.textAlign = 'center'; g.fillText(p.f.finger, px, py + 5);
    }
    g.beginPath(); g.arc(x, y, cur ? 13 : 10, 0, 7);
    if (cur) { g.fillStyle = c; g.fill(); } else { g.fillStyle = '#1d1a17'; g.fill(); g.strokeStyle = c; g.lineWidth = 2.5; g.stroke(); }
    g.fillStyle = cur ? '#111' : c; g.font = `bold ${cur ? 14 : 12}px system-ui`; g.textAlign = 'center';
    g.fillText(m.fing.finger, x, y + 5);
    g.globalAlpha = 1;
  });

  // info panel
  g.textAlign = 'left'; g.fillStyle = '#eee';
  if (n) {
    const title = chordParts(n).map(noteName).join(' + ');
    g.font = `bold ${n.chord ? 34 : 44}px system-ui`; g.fillText(title, 330, 100);
    const orn = ornamentLabel(n);
    if (orn) { const w = g.measureText(title).width; g.font = 'italic 18px system-ui'; g.fillStyle = '#ffd27a'; g.fillText(orn, 330 + w + 16, 98); g.fillStyle = '#eee'; }
    g.font = '20px system-ui'; g.fillStyle = fcol(n.fing.finger);
    g.fillText(n.chord ? `${n.chord.length === 1 ? 'Double stop' : 'Chord (rolled)'}: ${chordParts(n).map(p => `${p.f.finger || 'open'} on ${'GDAE'[p.f.string]}`).join(', ')}`
      : `${n.fing.finger === 0 ? 'Open string' : 'Finger ' + n.fing.finger}${n.finger !== n.printed.finger ? ' (your fix)' : n.finger != null ? ' (printed)' : ''}`, 330, 135);
    g.fillStyle = '#eee';
    g.fillText(`${n.fing.stringName} string · ${POS_NAME[n.fing.pos]} position · ${n.bow === 'down' ? 'Π down bow' : 'V up bow'}`, 330, 163);
    drawGroupBoxes(grp, n);
  } else if (countingIn || rest) {
    // Count the beats of the bar, like a player counts through a rest.
    const m = countingIn ? measureAt(from) : measureAt(t);
    const startT = countingIn ? from - countInLen : m.t;
    const beat = Math.min(m.beats, Math.floor((t - startT) / m.beatSec + 1e-6) + 1);
    g.font = 'bold 30px system-ui'; g.fillText(countingIn ? 'Count in' : 'Rest', 330, 70);
    for (let k = 1; k <= m.beats; k++) {
      const on = k === beat, x = 330 + (k - 1) * 62;
      g.fillStyle = on ? '#ffd27a' : '#3a332c'; g.beginPath(); g.arc(x + 24, 118, on ? 26 : 22, 0, 7); g.fill();
      g.fillStyle = on ? '#111' : '#999'; g.font = `bold ${on ? 28 : 22}px system-ui`; g.textAlign = 'center'; g.fillText(k, x + 24, 128);
      g.textAlign = 'left';
    }
    if (next) { g.fillStyle = '#bbb'; g.font = '18px system-ui'; g.fillText(`Next: ${noteName(next)}, ${fingerText(next.fing.finger)} on ${next.fing.stringName}`, 330, 175); drawGroupBoxes(grp, null); }
  } else {
    g.font = '20px system-ui'; g.fillText(song.length ? 'Press Play, or click the sheet to start from there' : 'Load a sheet or the demo', 330, 100);
    if (next) drawGroupBoxes(grp, null);
  }

  if (settings.showBow) drawBow(t, n);
}

// Bow, seen by the player: bridge arc with strings on top, frog (right hand) on the RIGHT, stick ABOVE the hair.
function drawBow(t, n) {
  const BX = 640, BY = 400, R = 150;
  const strAng = s => Math.PI * (1.5 + ((settings.leftHanded ? 3 - s : s) - 1.5) * 0.12);
  g.strokeStyle = '#8a6a48'; g.lineWidth = 3; g.beginPath(); g.arc(BX, BY + R, R, strAng(-0.3), strAng(3.3)); g.stroke();
  for (let s = 0; s < 4; s++) {
    const a = strAng(s), x = BX + R * Math.cos(a), y = BY + R + R * Math.sin(a);
    g.fillStyle = n && chordParts(n).some(p => p.f.string === s) ? '#ffd27a' : '#aaa'; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill();
    g.fillStyle = '#ccc'; g.textAlign = 'center'; g.font = '12px system-ui'; g.fillText('GDAE'[s], x, y + 22);
  }
  if (n) {
    const o = n.orn || {}, x01 = Math.min(1, Math.max(0, (t - n.t) / n.dur)), el = t - n.t;
    // Which string(s) the bow rests on: between two for a double stop; a 3-4 note chord rolls from the low pair to the high pair.
    const strs = chordParts(n).map(p => p.f.string);
    let sAt = strs[strs.length - 1];
    if (strs.length === 2) sAt = (strs[0] + strs[1]) / 2;
    if (strs.length > 2) {
      const r = Math.min(1, el / Math.min(0.15, n.dur * 0.4)), lo = (strs[0] + strs[1]) / 2, hi = (strs[strs.length - 2] + strs[strs.length - 1]) / 2;
      sAt = lo + (hi - lo) * r;
    }
    // Spiccato (and quick staccato) bounces: the bow leaves the string between notes.
    const bounce = o.spiccato || ((o.staccato || o.staccatissimo) && n.dur < 0.16) ? 16 * Math.sin(Math.PI * x01) : 0;
    const a = strAng(sAt), nx = Math.cos(a), ny = Math.sin(a);              // outward normal (up)
    const ux = -Math.sin(a) * side(), uy = Math.cos(a) * side();             // along the bow, toward the frog (bow hand side)
    const cx = BX + R * nx + nx * (6 + bounce), cy = BY + R + R * ny + ny * (6 + bounce); // contact point (lifted when bouncing)
    // Bow motion within the note: short articulations move only while sounding, then the bow stops;
    // accents start fast and slow down; tremolo shakes back and forth in a small part of the bow.
    const f = soundFrac(o), sx = Math.min(1, x01 / f);
    const p = o.strongAccent || o.accent ? 1 - (1 - sx) ** 3 : f < 1 ? 1 - (1 - sx) ** 2 : sx;
    let b = n.bowFrom + (n.bowTo - n.bowFrom) * p;
    if (o.tremolo) {
      const each = o.tremolo >= 3 ? 0.056 : (n.quarterSec || 0.5) / 2 ** o.tremolo, ph = (el / each) % 2;
      b += (ph < 1 ? ph : 2 - ph) * 0.06 * (n.bow === 'down' ? 1 : -1);
    }
    const L = 320, along = L * (0.05 + 0.9 * b);
    const fx = cx + ux * along, fy = cy + uy * along, tx = fx - ux * L, ty = fy - uy * L;
    g.strokeStyle = '#e9dfc9'; g.lineWidth = 3; g.beginPath(); g.moveTo(fx, fy); g.lineTo(tx, ty); g.stroke();          // hair
    g.strokeStyle = '#5b3a1e'; g.lineWidth = 5; g.beginPath(); g.moveTo(fx + nx * 14, fy + ny * 14); g.lineTo(tx + nx * 4, ty + ny * 4); g.stroke(); // stick
    g.strokeStyle = '#5b3a1e'; g.lineWidth = 3; g.beginPath(); g.moveTo(tx, ty); g.lineTo(tx + nx * 5, ty + ny * 5); g.stroke(); // tip
    g.fillStyle = '#222'; g.save(); g.translate(fx + nx * 8, fy + ny * 8); g.rotate(a + Math.PI / 2); g.fillRect(-4, -8, 24, 16); g.restore(); // frog
    g.fillStyle = '#eee'; g.font = '14px system-ui'; g.textAlign = 'center';
    g.fillText(o.tremolo ? 'tremolo: quick small strokes' : side() > 0 ? (n.bow === 'down' ? 'Π down bow: pull →' : '← push: V up bow') : (n.bow === 'down' ? '← pull: Π down bow' : 'V up bow: push →'), BX, BY + R + 60);
    const how = bounce ? 'bounce off the string' : o.staccatissimo || o.staccato ? 'short, stop the bow' : o.strongAccent ? 'heavy bite, fast start'
      : o.accent ? 'accent: fast start' : o.detached ? 'portato: gentle pulses' : o.tenuto ? 'full value, even bow' : strs.length > 2 ? 'roll across the strings' : strs.length === 2 ? 'bow on two strings' : '';
    if (how) { g.fillStyle = '#ffd27a'; g.font = 'italic 13px system-ui'; g.fillText(how, BX, BY + R + 80); }
  }
}

// ---------- Left hand: 2D cartoon, player's view ----------
// The base of the index finger touches the neck on the E-string side, so the palm sits there and the fingers
// curl over toward the G string. Drawn as a faint outline of the four fingers only.
// Left-handed mode mirrors everything (side = -1).
const hand = { base: 2, last: 0 };
const side = () => (settings.leftHanded ? -1 : 1);                         // +1: palm/E string on the right
const fbHalf = y => (FB.nutW + (FB.endW - FB.nutW) * (y - FB.top) / FB.len) / 2;
const fbEdge = (y, sgn) => FB.nutX + sgn * fbHalf(y);

function updateHand(shown) {
  const now = performance.now(), dt = Math.min(0.1, (now - hand.last) / 1000); hand.last = now;
  const target = POS_BASE[shown.fing.pos];
  hand.base = out ? hand.base + (target - hand.base) * Math.min(1, dt * 14) : target;  // glide through shifts while playing
}

// One tapered, rounded finger from base to tip, shaded across its width, with creases and a nail.
function finger(bx, by, tx, ty, wb, wt, lifted, nail = true) {
  const ang = Math.atan2(ty - by, tx - bx), px = Math.cos(ang - Math.PI / 2), py = Math.sin(ang - Math.PI / 2);
  const len = Math.hypot(tx - bx, ty - by), dx = Math.cos(ang), dy = Math.sin(ang), r = wt / 2;
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.4)'; g.shadowBlur = lifted ? 12 : 4; g.shadowOffsetX = lifted ? 8 : 2; g.shadowOffsetY = lifted ? 9 : 2;
  const grad = g.createLinearGradient(bx + px * wb / 2, by + py * wb / 2, bx - px * wb / 2, by - py * wb / 2);
  grad.addColorStop(0, '#c98d68'); grad.addColorStop(0.3, '#f3c7a4'); grad.addColorStop(0.55, '#f8d6ba'); grad.addColorStop(1, '#d39a75');
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(bx + px * wb / 2, by + py * wb / 2);
  g.lineTo(tx + px * r, ty + py * r);
  g.arc(tx, ty, r, ang - Math.PI / 2, ang + Math.PI / 2);
  g.lineTo(bx - px * wb / 2, by - py * wb / 2);
  g.closePath(); g.fill();
  g.shadowColor = 'transparent';
  g.strokeStyle = 'rgba(140,85,55,0.55)'; g.lineWidth = 1; g.stroke();
  g.strokeStyle = 'rgba(150,95,65,0.35)'; g.lineWidth = 1.2;       // knuckle creases
  for (const f of [0.45, 0.72]) {
    if (len < 30 && f < 0.7) continue;
    const cx = bx + dx * len * f, cy = by + dy * len * f, w = (wb + (wt - wb) * f) * 0.32;
    g.beginPath(); g.moveTo(cx + px * w, cy + py * w); g.quadraticCurveTo(cx + dx * 2, cy + dy * 2, cx - px * w, cy - py * w); g.stroke();
  }
  if (nail) {
    g.fillStyle = 'rgba(255,236,224,0.9)'; g.strokeStyle = 'rgba(175,120,90,0.5)';
    g.beginPath(); g.ellipse(tx - dx * r * 0.55, ty - dy * r * 0.55, r * 0.62, r * 0.48, ang, 0, 7); g.fill(); g.stroke();
  }
  g.restore();
}

function drawHand(n, shown) {
  if (!shown) return;
  const sd = side(), s = shown.fing.string;
  const yF = k => yAt(hand.base + FINGER_NOM[k]);
  const y1 = yF(1), y4 = yF(4), mid = (y1 + y4) / 2, gap = (y4 - y1) / 3;
  const wf = Math.max(13, Math.min(24, gap * 0.62));                 // finger width follows finger spacing
  const kx = k => fbEdge(yF(k), sd) + sd * 14;                        // knuckles just off the E side of the neck
  const ky = k => mid + (yF(k) - mid) * 0.85;

  // fingers: lifted ones hover just above the string being played, the playing one presses its note
  const pressed = n && n.fing.finger ? n.fing.finger : 0;
  g.save(); g.globalAlpha = 0.4;   // faint: shows the hand shape without hiding the strings or finger dots
  for (const k of [4, 3, 2, 1].filter(k => k !== pressed).concat(pressed ? [pressed] : [])) {
    const down = k === pressed, w = k === 4 ? wf * 0.85 : wf;
    let [tx, ty] = down ? fingerXY(n) : [xAt(s, yF(k)) + sd * 5, yF(k) - 3];
    if (!down && sd * (kx(k) - tx) < 52) tx = kx(k) - sd * 52;       // lifted fingers keep a natural length
    finger(kx(k), ky(k), tx, ty, w * 0.75, w * 0.6, false);
  }
  g.restore();
}

function drawGroupBoxes(grp, n) {
  const w = Math.min(56, 600 / grp.length);
  grp.forEach((m, k) => {
    const x = 330 + k * w, cur = m === n, c = fcol(m.fing.finger);
    g.globalAlpha = n && m.t < n.t ? 0.4 : n ? 1 : 0.6;
    g.fillStyle = cur ? c : '#2f2a25'; g.fillRect(x, 195, w - 4, 52);
    g.fillStyle = c; g.fillRect(x, 243, w - 4, 4);
    g.fillStyle = cur ? '#111' : '#eee'; g.textAlign = 'center';
    g.font = `bold ${w < 40 ? 11 : 13}px system-ui`; g.fillText(noteName(m) + (m.chord ? '+' + m.chord.length : ''), x + (w - 4) / 2, 214);
    g.fillStyle = cur ? '#111' : c;
    g.font = `bold ${w < 40 ? 11 : 13}px system-ui`; g.fillText((m.fing.finger || 'o') + ' ' + m.fing.stringName, x + (w - 4) / 2, 236);
    g.globalAlpha = 1;
  });
  g.textAlign = 'left';
}

// ---------- Difficulty heatmap, "Why this fingering?", passage alternatives ----------
let fingTotal = 0, solveVersion = 0;
const HEAT = c => (c >= 3 ? '#d8343a' : c >= 1.3 ? '#d99a00' : null);   // amber = moderate, red = hard
const choiceText = c => `${c.finger === 0 ? 'open' : 'finger ' + c.finger} on ${'GDAE'[c.string]}, ${POS_NAME[c.pos]} position`;

function applyHeat() {
  $('heat').classList.toggle('on', settings.heat);
  for (const n of song) for (const e of n.els || []) {
    const col = settings.heat && HEAT(n.fing.cost);
    e.classList.toggle('hm', !!col);
    if (col) e.style.setProperty('--hm', col);
  }
}
$('heat').onclick = () => { settings.heat = !settings.heat; save(); applyHeat(); };

let whyFor = null;
function updateWhy(n) {
  const box = $('why');
  if (!n) { box.hidden = true; whyFor = null; return; }
  const i = song.indexOf(n), key = i + ':' + solveVersion;
  box.hidden = false;
  if (whyFor === key) return;
  whyFor = key;
  const reasons = [...n.fing.why].sort((a, b) => b[1] - a[1]);
  const fixed = n.finger !== n.printed.finger || n.string !== n.printed.string;
  box.innerHTML = `<b>Why ${choiceText(n.fing)}?</b>
    <span class="diff" style="color:${HEAT(n.fing.cost) || '#7c7'}">${n.fing.cost < 1.3 ? 'easy' : n.fing.cost < 3 ? 'moderate' : 'hard'}</span>
    <ul>${reasons.length ? reasons.map(([t, c]) => `<li>${esc(t)} <small>+${c.toFixed(1)}</small></li>`).join('')
      : '<li>Nothing hard about it: no shift, no crossing, a comfortable finger.</li>'}</ul>
    ${n.finger != null ? `<small>${fixed ? 'This is your fix' : 'This fingering is printed on the sheet'}, so it is kept.</small>`
      : '<div id="whyAlt"><small>Looking for the next best option…</small></div>'}`;
  if (n.finger != null) return;
  setTimeout(() => {   // a second full solve: after the frame that drew the note
    if (whyFor !== key) return;
    const alt = solveFingering(song, settings.style, { avoid: { [i]: n.fing } }), c = alt[i];
    const same = c.string === n.fing.string && c.finger === n.fing.finger && c.pos === n.fing.pos;
    $('whyAlt').innerHTML = same ? '<small>No reasonable alternative for this note.</small>'
      : `Next best: <b>${choiceText(c)}</b>, makes the piece ${(alt.total - fingTotal).toFixed(1)} harder overall <button id="useAlt" class="ghost">Use it</button>`;
    if (!same) $('useAlt').onclick = () => { n.finger = c.finger; n.string = 4 - c.string; solve(); savePiece(); };
  }, 30);
}

const STYLE_NAMES = { advanced: 'Advanced', beginner: 'Comfortable', minimal: 'Minimal movement', onestring: 'Stay on one string' };
function passageRange() {
  if (loop) return [loop.a, loop.b];
  const m = (song.find(n => n.t + n.dur > pos) || song[song.length - 1]).measure;
  return [m, m];
}
function passageStats(seq) {
  let shifts = 0, crosses = 0, lastPos = null;
  seq.forEach((c, k) => {
    if (c.finger) { if (lastPos != null && lastPos !== c.pos) shifts++; lastPos = c.pos; }
    if (k && seq[k - 1].string !== c.string) crosses++;
  });
  const positions = [...new Set(seq.filter(c => c.finger).map(c => POS_NAME[c.pos]))].join(', ') || 'open strings';
  return `${shifts} shift${shifts === 1 ? '' : 's'} · ${crosses} string crossing${crosses === 1 ? '' : 's'} · ${positions}`;
}
$('altBtn').onclick = () => {
  const [a, b] = passageRange();
  const idx = song.flatMap((n, i) => (n.measure >= a && n.measure <= b ? [i] : []));
  if (!idx.length) return;
  const inside = new Set(idx);
  // Outside the passage every note stays as it is, so each alternative joins up with the music around it.
  const pinned = song.map((n, i) => (inside.has(i) ? n : { ...n, finger: n.fing.finger, string: 4 - n.fing.string }));
  const options = [];
  const addOpt = (label, res) => {
    const seq = idx.map(i => res[i]), sig = seq.map(c => `${c.string}${c.finger}${c.pos}`).join();
    if (!options.some(o => o.sig === sig)) options.push({ label, seq, sig });
  };
  addOpt(`Current (${STYLE_NAMES[settings.style]})`, song.map(n => n.fing));
  for (const st of Object.keys(STYLE_NAMES)) addOpt(STYLE_NAMES[st], solveFingering(pinned, st));
  addOpt('Something different', solveFingering(pinned, settings.style, { avoid: Object.fromEntries(idx.map(i => [i, song[i].fing])) }));
  $('altList').innerHTML = `<p>Bars ${a}${b > a ? '–' + b : ''}${options.length === 1 ? ': every style agrees on this passage.' : ''}</p>`
    + options.map((o, k) => `<div class="alt"><b>${o.label}</b> <small>${passageStats(o.seq)}</small>
      <div class="seq">${o.seq.map(c => `<span style="color:${fcol(c.finger)}">${c.finger || 'o'}${'GDAE'[c.string]}</span>`).join(' ')}</div>
      ${k ? `<button data-k="${k}">Use this</button>` : ''}</div>`).join('');
  $('altList').onclick = e => {
    const k = e.target.dataset.k; if (k == null) return;
    options[k].seq.forEach((c, j) => { const n = song[idx[j]]; n.finger = c.finger; n.string = 4 - c.string; });
    solve(); savePiece();
    $('altList').innerHTML = '<p>Applied. Those notes now count as your fixes ("Reset to sheet" on a note undoes it).</p>';
  };
};

// ---------- Settings panel ----------
function applySettings() {
  FB.nutX = settings.leftHanded ? 205 : 150;   // leave room for the palm on whichever side it sits
  $('sheetwrap').hidden = !settings.showSheet;
  if (settings.showSheet && sheetXml && !$('sheet').firstChild) renderSheet(sheetXml);
  $('speed').value = settings.speed; $('speedv').textContent = settings.speed + '×';
  if (out) out.master.gain.value = settings.volume;
  if (song.length) solve();   // style or colours may have changed
  lastKey = ''; draw(nowT());
}
$('settingsBtn').onclick = () => {
  for (const [k, v] of Object.entries(settings)) {
    const el = $('s-' + k); if (!el) continue;
    el.type === 'checkbox' ? (el.checked = v) : (el.value = v);
  }
  $('settings').showModal();
};
$('settings').oninput = e => {
  const el = e.target, k = el.id.slice(2);
  if (!(k in DEFAULTS)) return;
  settings[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
  save(); applySettings();
};
$('s-reset').onclick = () => { Object.assign(settings, DEFAULTS); save(); $('settings').close(); applySettings(); };

// ---------- Controls ----------
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  pause();
  if (/\.(xml|musicxml)$/i.test(f.name)) return newPiece(await f.text(), f.name);
  if (!await hasServer) { $('msg').textContent = 'This online version opens MusicXML files only (.musicxml or .xml). Photos and PDFs need the version that runs on your computer.'; return; }
  recognizeFile(f);
};

// Photos, PDFs and .mxl go to server.py, which runs Audiveris and returns MusicXML.
let reading = false;
async function recognizeFile(f) {
  if (reading) return;   // one at a time: a second click would only queue a duplicate run
  reading = true; $('retry').hidden = true;
  const started = Date.now();
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    $('msg').textContent = `Reading ${f.name}… ${s}s (a few seconds per page; keep this tab open)`;
  }, 500);
  try {
    const r = await fetch('/omr', { method: 'POST', body: f, headers: { 'X-Filename': f.name } });
    const text = await r.text();
    if (!r.ok) throw new Error(text);
    newPiece(text, f.name);
    const mv = +r.headers.get('X-Movements') || 1;
    if (mv > 1) $('msg').textContent += ` · this file has ${mv} movements, only the first was loaded`;
  } catch (err) {
    // "Failed to fetch" = the connection dropped (server stopped/restarted, or the Mac slept), not a bad sheet.
    const lost = err instanceof TypeError;
    $('msg').textContent = lost
      ? `Lost the connection to server.py while reading ${f.name}. Make sure it is running, then press Retry (if it finished meanwhile, it loads instantly).`
      : 'Could not read sheet: ' + err.message.split('\n')[0];
    console.warn(err.message);
    $('retry').hidden = false;
    $('retry').onclick = () => recognizeFile(f);
  } finally { clearInterval(timer); reading = false; }
}
$('demo').onclick = () => { pause(); load(demoXML()); };
$('play').onclick = () => (out ? pause() : play());
$('restart').onclick = () => seek(0);
$('edit').onclick = () => setEditing(!document.body.classList.contains('editing'));
$('speed').oninput = e => { $('speedv').textContent = e.target.value + '×'; };
// Apply on release, not every pixel of the drag; carry on from here without a count-in.
$('speed').onchange = e => { settings.speed = +e.target.value; save(); if (out) play(nowT(), false); };
document.addEventListener('keydown', e => {
  if (e.code === 'Space' && !/INPUT|SELECT|BUTTON/.test(e.target.tagName)) { e.preventDefault(); $('play').click(); }
});
applySettings();
load(demoXML());
