// Grade 2 chord library and the "must stay silent" checks: node test/chords.test.js
//
// Every chord in Music.CHORDS must be consistent and recognised clean on synthetic sound;
// every muted string the app can check must be caught when it rings; slash chords must fail
// with the wrong bass; the hints must say what to do.
const Music = require('../music.js');
const { SR, N, pluck, fftDb } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}
const quietly = (name, ok, detail = '') => {
  if (!ok) {
    fail++;
    console.log(`FAIL ${name} ${detail}`);
  }
};

// ---------------------------------------------------------------- library
console.log('Chord library');
const keys = Music.CHORDS.map(c => c.key);
check('every key is unique', new Set(keys).size, keys.length);
check('every chord has a known group', Music.CHORDS.every(c => Music.CHORD_GROUPS.some(g => g.id === c.group)), true);
check('every group has chords', Music.CHORD_GROUPS.every(g => Music.CHORDS.some(c => c.group === g.id)), true);
check('Grade 1 keeps its keys (saved settings and scores)',
  ['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm', 'A7', 'B7', 'C7', 'D7', 'E7', 'G7', 'Fmaj7', 'F'].every(k => Music.CHORD_BY_KEY[k]), true);
for (const c of Music.CHORDS) {
  const tones = Music.chordTones(c);
  const pcs = Music.chordNotesMidi(c).map(Music.pitchClass);
  quietly(`${c.key}: every played note is a chord tone`, pcs.every(p => tones.includes(p)), JSON.stringify(pcs));
  quietly(`${c.key}: a finger on every fretted string, none on open or muted ones`,
    c.frets.every((f, s) => (f > 0) === Boolean(c.fingers[s])));
  if (c.barre) {
    quietly(`${c.key}: barre strings are at or above the barre fret`,
      c.frets.every((f, s) => s < c.barre.from || s > c.barre.to || f >= c.barre.fret));
  }
  const top = Math.max(...c.frets);
  quietly(`${c.key}: fits the 5-fret diagram`, top - (c.baseFret || 1) < 5);
  if (c.slash) quietly(`${c.key}: the bass isn't the root`, pcs[0] !== c.root);
}
console.log(`checked ${Music.CHORDS.length} chords for consistency`);
check('grips of one chord share the name', ['G', 'G-big', 'G-weak', 'G-fshape'].map(k => Music.CHORD_BY_KEY[k].name), ['G', 'G', 'G', 'G']);
check('...and have their own chip labels', ['G-big', 'G5-rock', 'G-weak', 'F', 'F-barre'].map(k => Music.CHORD_BY_KEY[k].chip),
  ['Big G', 'Rock G', 'Weak Finger G', 'Mini F', 'F barre']);
check('the shifted F shapes are G at fret 3 and A at fret 5',
  [Music.soundName(Music.CHORD_BY_KEY['G-fshape']), Music.CHORD_BY_KEY['G-fshape'].barre.fret, Music.soundName(Music.CHORD_BY_KEY['A-fshape']), Music.CHORD_BY_KEY['A-fshape'].barre.fret],
  ['G', 3, 'A', 5]);
check('power chords are not competitors of full chords', Music.LIBRARY.some(l => l.name === 'G5'), false);

check('nor are m6 and dim7', Music.LIBRARY.some(l => /m6|dim7/.test(l.name)), false);
check('Bm, F#m and Cdim7 have the right notes', ['Bm', 'F#m', 'Cdim7'].map(k => Music.chordTones(Music.CHORD_BY_KEY[k]).map(t => Music.NOTE_NAMES[t]).join(' ')),
  ['B D F#', 'F# A C#', 'C D# F# A']);

// ---------------------------------------------------------------- which muted strings are checked
console.log('\nWhich muted strings are checked');
const checked = key => Music.mutedStringChecks(Music.CHORD_BY_KEY[key]).checks.map(c => c.label);
const unchecked = key => Music.mutedStringChecks(Music.CHORD_BY_KEY[key]).unchecked;
check('D: the low E is checked (E is not in D)', checked('D'), ['low E']);
check('D: the A string is not (A is in D)', unchecked('D'), ['A']);
check('C: the low E is not (E is in C)', unchecked('C'), ['low E']);
check('Fmaj7: neither the low E nor the A string', unchecked('Fmaj7'), ['low E', 'A']);
check('Rock G: the A string is checked', checked('G5-rock'), ['A']);
check('Weak Finger G: the A string is checked', checked('G-weak'), ['A']);
check('G/B: the strings below the bass are checked', checked('G/B'), ['low E']);
check('the note says what can\'t be checked', Music.unjudgedNote(Music.CHORD_BY_KEY.C),
  'The app can\'t hear whether the low E string is muted here (its note is in the chord). '
  + 'The app may miss a silent B or high E string, because lower strings cover their sound. Pick them one by one and listen.');
check('...for a single covered string', Music.unjudgedNote(Music.CHORD_BY_KEY.Dm).endsWith(
  'The app may miss a silent B string, because a lower string covers its sound. Pick it on its own and listen.'), true);
check('covered strings', ['C', 'G', 'D', 'Em', 'Am'].map(k => Music.coveredStrings(Music.CHORD_BY_KEY[k]).join(' ')),
  ['B high E', 'G B high E', 'B', 'D B high E', 'G high E']);
check('a chord with only covered strings', Music.unjudgedNote(Music.CHORD_BY_KEY['G5-rock']),
  'The app may miss a silent G, B or high E string, because lower strings cover their sound. Pick them one by one and listen.');

// ---------------------------------------------------------------- judging on synthetic sound
console.log('\nJudging (synthetic strums)');
const FRAME_MS = 40;
const notesOf = frets => frets.map((f, s) => (f < 0 ? null : Music.STRINGS[s].midi + f)).filter(n => n != null);
const cache = new Map();
function judge(chord, frets, seed = 11) {
  const notes = notesOf(frets);
  const cacheKey = notes.join(',') + '/' + seed;
  if (!cache.has(cacheKey)) {
    const db = fftDb(pluck(notes.map(Music.midiToFreq), N, seed));
    cache.set(cacheKey, { db, chroma: Music.chromaFromSpectrum(db, SR, N) });
  }
  const { db, chroma } = cache.get(cacheKey);
  const j = Music.createStrumJudge();
  let result = null;
  for (let t = 0; t <= 800; t += FRAME_MS) {
    result = j.feed({ loud: true, chroma, spectrum: { db, sampleRate: SR, fftSize: N }, rms: 0.05, dt: FRAME_MS, sinceOnset: t, onsetId: 1 }, chord) || result;
  }
  return result;
}

let cleanCount = 0, caught = 0, checks = 0, maxQuiet = -Infinity;
for (const chord of Music.CHORDS) {
  for (const seed of [11, 5]) {
    const result = judge(chord, chord.frets, seed);
    quietly(`${chord.key} (seed ${seed}) is clean`, result.clean,
      JSON.stringify({ notes: result.notesOk, heard: result.r.heard, dead: result.dead.map(d => d.label), ringing: result.ringing.map(r => r.label) }));
    if (result.clean) cleanCount++;
    result.muted.forEach(m => { maxQuiet = Math.max(maxQuiet, m.median); });
  }
  for (const c of Music.mutedStringChecks(chord).checks) {
    for (const note of c.notes) {
      const frets = chord.frets.slice();
      frets[c.string] = note.midi - Music.STRINGS[c.string].midi;
      const result = judge(chord, frets);
      const ok = !result.clean && result.ringing.some(r => r.string === c.string);
      checks++;
      if (ok) caught++;
      quietly(`${chord.key}: ${c.label} string ringing (fret ${frets[c.string]}) is caught`, ok);
    }
  }
}
check(`every chord clean as itself (2 strums each)`, cleanCount, Music.CHORDS.length * 2);
check(`every checkable muted string caught when it rings (${checks} cases)`, caught, checks);
check(`quiet muted strings stay well under the limit (max ${maxQuiet.toFixed(0)} dB < ${Music.MUTED_RING_DB} - 2)`, maxQuiet < Music.MUTED_RING_DB - 2, true);

// The strings unjudgedNote names must be the ones the judge misses when they are silent.
{
  const missed = { covered: 0, other: 0 }, total = { covered: 0, other: 0 };
  for (const chord of Music.CHORDS) {
    const covered = Music.coveredStrings(chord);
    chord.frets.forEach((fret, string) => {
      if (fret < 0) return;
      const kind = covered.includes(Music.STRING_LABELS[string]) ? 'covered' : 'other';
      total[kind]++;
      if (judge(chord, chord.frets.map((f, i) => (i === string ? -1 : f))).clean) missed[kind]++;
    });
  }
  check(`silent covered strings are nearly all missed (${missed.covered} of ${total.covered})`, missed.covered >= 0.95 * total.covered, true);
  check(`silent other strings are nearly all caught (${total.other - missed.other} of ${total.other})`, missed.other <= 0.02 * total.other, true);
}

{
  const rockOpenA = judge(Music.CHORD_BY_KEY['G5-rock'], [3, 0, 0, 0, 3, 3]);
  check('Rock G with the A string ringing: not clean', rockOpenA.clean, false);
  check('...and the A string is named', rockOpenA.ringing.map(r => r.label), ['A']);
  check('...with the lean hint', Music.stringsHint(rockOpenA, Music.CHORD_BY_KEY['G5-rock']),
    'The A string is ringing. Let finger 2 lean lightly against it to mute it.');
  const dLowE = judge(Music.CHORD_BY_KEY.D, [0, -1, 0, 2, 3, 2]);
  check('D with the low E strummed: "start your strum from the D string"', Music.stringsHint(dLowE, Music.CHORD_BY_KEY.D),
    'The low E string is ringing. Start your strum from the D string.');
}

// ---------------------------------------------------------------- slash chords: wrong bass
console.log('\nSlash chords with the wrong bass');
const wrongBass = [
  ['C/E', 'C'], ['C/G', 'C'], ['C/B', 'C'], ['A/E', 'A'], ['D/A', 'D'], ['D/F#', 'D'], ['G/F#', 'G'], ['F/A', 'F-barre'],
  ['G/B', 'G/B low E'], ['D/A', 'D/A low E at fret 1'],
];
for (const [slash, played] of wrongBass) {
  const target = Music.CHORD_BY_KEY[slash];
  let frets;
  if (played === 'G/B low E') frets = [0, 2, 0, 0, 3, 3];
  else if (played === 'D/A low E at fret 1') frets = [1, 0, 0, 2, 3, 2];
  else frets = Music.CHORD_BY_KEY[played].frets;
  check(`${slash} played as ${played}: not clean`, judge(target, frets).clean, false);
}
{
  const gb = Music.CHORD_BY_KEY['G/B'];
  const result = judge(gb, [0, 2, 0, 0, 3, 3]);
  check('the bass hint names the right bass', Music.stringsHint(result, gb),
    'The low E string is ringing, but the bass should be B on the A string: start your strum from the A string, or let finger 1 lean lightly against the low E string.');
  // Known limit: a low G under G/B (Big G instead of G/B) sits in the guitar body's resonance
  // around 100 Hz and its overtones are played anyway, so it can't be told apart.
  check('Big G judged as G/B is not caught (known limit)', judge(gb, Music.CHORD_BY_KEY['G-big'].frets).clean, true);
}

// ---------------------------------------------------------------- hints
console.log('\nHints');
const ringing = (string, extra = {}) => ({ string, label: Music.STRING_LABELS[string], fret: -1, belowBass: false, below: false, above: false, mute: null, ...extra });
check('thumb mute', Music.muteHint([ringing(1, { mute: { by: 'thumb' } })], Music.CHORD_BY_KEY['D/F#']),
  'The A string is ringing. Let your thumb touch it lightly to mute it.');
check('finger lying flat', Music.muteHint([ringing(4, { mute: { by: 'flat' } })], Music.CHORD_BY_KEY.D5),
  'The B string is ringing. Lay finger 1 a little flatter so it touches the string.');
check('a string above the shape', Music.muteHint([ringing(3, { above: true })], Music.CHORD_BY_KEY.A5),
  'The G string is ringing. Stop your strum after the D string, or let finger 1 lie lightly across the strings you don\'t play.');
const fBarre = Music.CHORD_BY_KEY['F-barre'];
check('full F: strings under the barre', Music.stringHint([{ string: 4, label: 'B', fret: 1 }, { string: 5, label: 'high E', fret: 1 }], fBarre),
  'B and high E don\'t ring under the barre: roll finger 1 slightly onto its side and press it close to the fret.');
check('full F: a fretted string over the barre is a pressing problem', Music.stringHint([{ string: 2, label: 'D', fret: 3 }], fBarre),
  'D string (fret 3) isn\'t ringing clearly. Press down firmly, just behind the fret.');
check('the barre hint works for the shifted shape too', Music.stringHint([{ string: 0, label: 'low E', fret: 5 }], Music.CHORD_BY_KEY['A-fshape']),
  'Low E doesn\'t ring under the barre: roll finger 1 slightly onto its side and press it close to the fret.');
check('"Sounds like" compares the sound, not the grip', Music.noteHint({ missing: [], heard: 'G' }, Music.CHORD_BY_KEY['G-big']),
  'Almost. Strum again and let it ring.');

check('two strings that can\'t be checked', Music.unjudgedNote(Music.CHORD_BY_KEY.Fmaj7),
  'The app can\'t hear whether the low E string and the A string are muted here (their notes are in the chord).');
check('a muted string between played ones, no mute info', Music.muteHint([ringing(2)], Music.CHORD_BY_KEY.D),
  'The D string is ringing. Let a fretting finger lean lightly against it to mute it.');
check('a wrong bass in a slash chord without a muting finger', Music.muteHint([ringing(0, { belowBass: true, below: true })], Music.CHORD_BY_KEY['D/A']),
  'The low E string is ringing, but the bass should be A on the A string: start your strum from the A string.');
check('stringsHint: dead strings when nothing rings', Music.stringsHint({ dead: [{ string: 4, label: 'B', fret: 1 }], ringing: [] }, Music.CHORD_BY_KEY.C),
  'B string (fret 1) isn\'t ringing clearly. Press down firmly, just behind the fret.');
check('stringsHint: nothing to say', Music.stringsHint({ dead: [], ringing: [] }, Music.CHORD_BY_KEY.C), null);

// ---------------------------------------------------------------- common changes with the new grips
console.log('\nCommon changes (metronome drill) with the new grips');
check('a grip counts like its chord: C -> Big G as common as C -> G', [Music.changeWeight('C', 'G-big'), Music.changeWeight('C', 'G')], [4, 4]);
check('slash chords count like their chord: C -> G/B', Music.changeWeight('C', 'G/B'), 4);
check('colour chords count like the chord they decorate: G -> Cadd9, Em -> Em7 key', [Music.changeWeight('G', 'Cadd9'), Music.changeWeight('C', 'Em7')], [4, 4]);
check('a rare change stays rare: C -> B7 and C -> E7 (2nd grip)', [Music.changeWeight('C', 'B7'), Music.changeWeight('C', 'E7-2')], [1, 1]);

check('every change between any two chords has a weight', Music.CHORDS.every(a => Music.CHORDS.every(b => [1, 2, 4].includes(Music.changeWeight(a.key, b.key)))), true);
check('every chord type has a name for its sound', Music.CHORDS.filter(c => Music.soundName(c).includes('undefined')).map(c => c.key), []);
check('Bm is common after D and G, Cdim7 is rare', [Music.changeWeight('D', 'Bm'), Music.changeWeight('G', 'Bm'), Music.changeWeight('F', 'Cdim7')], [4, 4, 1]);

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
