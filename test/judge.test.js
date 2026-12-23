// Level tracker and chord-judge tests: node test/judge.test.js
//
// Music.createLevelTracker decides when sound is loud enough and when a new strum starts;
// Music.createStrumJudge decides whether one strum was the chord, cleanly (chord practice and
// the drills). Frames come every 40 ms, like the app's analysis ticks.
const Music = require('../music.js');
const { SR, N, pluck, fftDb } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}

// ---------------------------------------------------------------- level tracker
console.log('Level tracker');
const FRAME_MS = 40;
// Feeds RMS levels, one per frame; returns every frame's result.
function feedLevels(tracker, levels, sens = 'auto', startMs = 0) {
  return levels.map((rms, k) => tracker.update(rms, startMs + k * FRAME_MS, sens));
}
// A strum: a sharp attack to `peak`, a quick drop to about half, then a slow fade, like the
// RMS of a real strum in 40 ms frames.
const strum = (peak, frames) => Array.from({ length: frames }, (_, k) => peak * (0.5 + 0.5 * Math.pow(0.7, k)) * Math.pow(0.97, k));
const onsets = frames => new Set(frames.filter(f => f.loud).map(f => f.onsetId)).size;

{
  const t = Music.createLevelTracker();
  const out = feedLevels(t, Array(20).fill(0));
  check('digital silence is never loud', out.some(f => f.loud), false);
}
{
  const t = Music.createLevelTracker();
  const out = feedLevels(t, [0.0001, 0.0001, ...strum(0.05, 20)]);
  check('the first strum is heard', [out[2].loud, out[2].onsetId], [true, 1]);
  check('its attack and fading tail stay one strum', onsets(out), 1);
  check('time since the strum started', out[5].sinceOnset, 3 * FRAME_MS);
}
{
  // The frame after the attack compared itself with the level before the strum and counted
  // the strum a second time (fixed with MIN_STRUM_GAP_MS).
  const t = Music.createLevelTracker();
  const out = feedLevels(t, [0.0001, 0.0001, 0.05, 0.06, 0.055]);
  check('a strum whose attack spans two frames is one strum', onsets(out), 1);
}
{
  const t = Music.createLevelTracker();
  const quiet = Array(5).fill(0.0001); // 200 ms of quiet
  const out = feedLevels(t, [...strum(0.05, 10), ...quiet, ...strum(0.05, 10)]);
  check('a strum after a pause is a new strum', onsets(out), 2);
}
{
  const t = Music.createLevelTracker();
  // A strum fading out near the threshold, flickering just under and over it.
  const out = feedLevels(t, [...strum(0.002, 30), 0.00028, 0.00033, 0.00029, 0.00032, 0.0003]);
  check('a short dip as a strum fades is not a new strum', onsets(out), 1);
}
{
  const t = Music.createLevelTracker();
  // Back-to-back strums without a pause: the level jumps while the last strum still rings.
  const out = feedLevels(t, [...strum(0.05, 8), ...strum(0.06, 8), ...strum(0.06, 8)]);
  check('strums without a pause are each heard', onsets(out), 3);
  // While a strum rings, a new one must about double the level to count (here 1.9x: no).
  check('a re-strum must about double the ringing level',
    onsets(feedLevels(Music.createLevelTracker(), [...strum(0.06, 8), 0.05, 0.045, 0.04])), 1);
  // Known limit: a strum no louder than the ringing one 80 ms after it isn't a new strum by
  // loudness alone. The drills don't rely on it: they start a fresh judgement per chord.
  const t2 = Music.createLevelTracker();
  check('a re-strum no louder than the ringing is not separate (known limit)',
    onsets(feedLevels(t2, [...strum(0.05, 3), ...strum(0.03, 5)])), 1);
}
{
  // The same soft re-strum, with the strum detector's help (`struck` in the frame it heard it).
  const levels = [...strum(0.05, 6), ...strum(0.03, 6)];
  const run = struckAt => {
    const t = Music.createLevelTracker();
    return levels.map((rms, i) => t.update(rms, i * FRAME_MS, 'auto', i === struckAt));
  };
  const soft = run(6);
  check('a re-strum only the strum detector hears is a soft strum', soft.map(f => f.softStrum).indexOf(true), 6);
  check('...reported once, and not as a strum of its own', [soft.filter(f => f.softStrum).length, onsets(soft)], [1, 1]);
  check('the detector hearing the same attack again is no soft strum', run(1).some(f => f.softStrum), false);
  check('a strum the loudness shows too is not soft', run(0)[0].softStrum, false);
  check('nothing counts below the threshold', Music.createLevelTracker().update(0.0001, 0, 'auto', true).softStrum, false);
}
{
  const t = Music.createLevelTracker();
  // A quieter strum 2 s after a loud one, still ringing: the remembered peak has faded.
  const out = feedLevels(t, [...strum(0.2, 50), ...strum(0.09, 10)]);
  check('a quieter strum after a loud one counts', onsets(out), 2);
}
{
  const t = Music.createLevelTracker();
  // 2 s of steady room noise (fan) at RMS 0.01: it becomes the noise floor, so it isn't
  // "playing", but a strum above it is.
  const fan = Array.from({ length: 50 }, (_, k) => 0.01 * (1 + 0.05 * Math.sin(k)));
  const out = feedLevels(t, [...fan, ...strum(0.08, 10)]);
  check('steady room noise is learned', Math.abs(t.noise - 0.01) < 0.001, true);
  check('the noise itself stops counting as loud', out[49].loud, false);
  check('a strum over the noise is heard', out[50].loud, true);
}
{
  const t = Music.createLevelTracker();
  // 10 s of non-stop strumming: never steady, so it must not raise the threshold.
  const playing = [];
  for (let k = 0; k < 25; k++) playing.push(...strum(0.045 + 0.005 * (k % 3), 10));
  const out = feedLevels(t, playing);
  check('non-stop strumming does not raise the noise floor', t.noise < 0.001, true);
  check('every strum of it is heard', onsets(out), 25);
}
{
  // A chord left ringing for a while in a drill: it fades slowly (3 dB/s), so over half a
  // second it stays within 2 dB. Until v33 that made it the "room noise", raising the
  // threshold to the level of the strums for the rest of the session.
  const t = Music.createLevelTracker();
  const ring = Array.from({ length: 30 }, (_, k) => 0.03 * Math.pow(10, -3 * k * 0.04 / 20)); // 1.2 s
  const playing = [...strum(0.06, 10), ...ring, ...strum(0.06, 10), ...strum(0.055, 10)];
  const out = feedLevels(t, playing);
  check('a chord left ringing for 1.2 s does not become the noise floor', t.noise < 0.001, true);
  check('...the strums after it still count as loud from the start', [out[40].loud, out[50].loud], [true, true]);
}
{
  // After the first 5 s the noise floor rises at most 3 dB per minute, and falls at once.
  const quietRoom = n => Array.from({ length: n }, (_, k) => 0.0002 * (1 + 0.05 * Math.sin(k)));
  const fanAt = (level, n) => Array.from({ length: n }, (_, k) => level * (1 + 0.05 * Math.sin(k)));
  const t = Music.createLevelTracker();
  feedLevels(t, quietRoom(150)); // 6 s of a quiet room
  check('a quiet room is learned at the start', Math.abs(t.noise - 0.0002) < 0.00003, true);
  feedLevels(t, fanAt(0.01, 500), 'auto', 6000); // then 20 s of a loud fan (+34 dB)
  const riseDb = 20 * Math.log10(t.noise / 0.0002);
  check(`...a loud noise later raises it only slowly (${riseDb.toFixed(1)} dB in 20 s, at most 1 dB)`, riseDb <= 1.05 && riseDb > 0, true);
  const t2 = Music.createLevelTracker();
  feedLevels(t2, fanAt(0.01, 100)); // 4 s of a fan from the start: learned freely
  check('noise at the start is learned freely', Math.abs(t2.noise - 0.01) < 0.001, true);
  feedLevels(t2, quietRoom(100), 'auto', 4000); // the fan stops
  check('...and when it stops, the floor falls at once', t2.noise < 0.0003, true);
}
{
  const gateAt = sens => Music.createLevelTracker().update(0, 0, sens).gate;
  check('manual sensitivity: higher setting, lower threshold', gateAt(8) < gateAt(5) && gateAt(5) < gateAt(2), true);
  check('manual sensitivity 1: RMS 0.012', gateAt(1), 0.012);
  check('auto: at least RMS 0.0003', Math.abs(gateAt('auto') - 0.0003) < 1e-9, true);
}

// ---------------------------------------------------------------- chord judge
console.log('\nChord judge');
// One analysis frame of `notes` (MIDI) at a given time into the strum.
const spectrumCache = new Map();
function chordFrame(notes, sinceOnset, { rms = 0.05, onsetId = 1, loud = true } = {}) {
  const key = notes.join(',');
  if (!spectrumCache.has(key)) {
    const db = fftDb(pluck(notes.map(Music.midiToFreq), N, 11));
    spectrumCache.set(key, { db, chroma: Music.chromaFromSpectrum(db, SR, N) });
  }
  const { db, chroma } = spectrumCache.get(key);
  return { loud, chroma, spectrum: { db, sampleRate: SR, fftSize: N }, rms, dt: FRAME_MS, sinceOnset, onsetId };
}
const notesOf = (key, frets = Music.CHORD_BY_KEY[key].frets) =>
  frets.map((fret, s) => (fret < 0 ? null : Music.STRINGS[s].midi + fret)).filter(n => n != null);
// Feeds a strum of `notes` judged against `chordKey` for `ms`; returns every result.
function judgeStrum(judge, chordKey, notes, ms, options = {}) {
  const out = [];
  for (let t = 0; t <= ms; t += FRAME_MS) out.push(judge.feed(chordFrame(notes, t, options), Music.CHORD_BY_KEY[chordKey]));
  return out;
}
const last = results => results.filter(Boolean).pop();

{
  const judge = Music.createStrumJudge();
  const out = judgeStrum(judge, 'C', notesOf('C'), 800);
  check('nothing judged while the pick attack settles', out.slice(0, 3).every(r => r === null), true);
  check('a clean C is clean', last(out).clean, true);
  check('...every string rings', last(out).dead, []);
  const firstClean = out.findIndex(r => r && r.clean) * FRAME_MS;
  check('...but only after the notes held for about 250 ms', firstClean >= Music.SETTLE_MS + 240, true);
  check('...and not much later', firstClean <= Music.SETTLE_MS + 320, true);
}
{
  for (const key of ['G', 'D', 'Am', 'E', 'F']) {
    check(`a clean ${key} is clean`, last(judgeStrum(Music.createStrumJudge(), key, notesOf(key), 800)).clean, true);
  }
}
check('a G judged as C is not clean', last(judgeStrum(Music.createStrumJudge(), 'C', notesOf('G'), 800)).clean, false);
{
  // C with the open G string muted.
  const muted = notesOf('C', [-1, 3, 2, -1, 1, 0]);
  const result = last(judgeStrum(Music.createStrumJudge(), 'C', muted, 800));
  check('C with the G string muted is not clean', result.clean, false);
  check('...and the G string is named as not ringing', result.dead.map(s => s.label), [Music.STRING_LABELS[3]]);
  // Known limit: a muted high e in C isn't caught. The D string plays E an octave lower, and
  // its overtone rings at exactly the high e's pitch (also on a real guitar).
  const highE = last(judgeStrum(Music.createStrumJudge(), 'C', notesOf('C', [-1, 3, 2, 0, 1, -1]), 800));
  check('C with the high e muted passes (known limit: octave overtone)', highE.clean, true);
}
{
  // One bad moment takes a little time off the notes' hold instead of starting over:
  // 200 ms right, 40 ms wrong, 120 ms right = 280 ms held, over the 250 ms needed.
  const judge = Music.createStrumJudge();
  const C = Music.CHORD_BY_KEY.C;
  let t = Music.SETTLE_MS, result;
  const feed = notes => { result = judge.feed(chordFrame(notes, t), C); t += FRAME_MS; };
  for (let k = 0; k < 5; k++) feed(notesOf('C'));
  feed(notesOf('G'));
  for (let k = 0; k < 3; k++) feed(notesOf('C'));
  check('one wrong frame does not start the hold over', result.notesOk, true);
}
{
  const judge = Music.createStrumJudge();
  judgeStrum(judge, 'C', notesOf('C'), 800);
  const next = judge.feed(chordFrame(notesOf('C'), Music.SETTLE_MS, { onsetId: 2 }), Music.CHORD_BY_KEY.C);
  check('a new strum starts a fresh judgement', [next.notesOk, next.clean, next.bodyMs], [false, false, FRAME_MS]);
}
{
  // Soft strums (softStrum: heard by the strum detector only) every 320 ms, as in a strumming
  // pattern, for 800 ms, then a corrected or unchanged chord.
  const deadG = notesOf('C', [-1, 3, 2, -1, 1, 0]);
  const play = (judge, notes, ms, { from = 0, softEvery = 0, softAt = null } = {}) => {
    const out = [];
    for (let t = 0; t <= ms; t += FRAME_MS) {
      const softStrum = (softEvery > 0 && t > 0 && t % softEvery === 0) || t === softAt;
      out.push(judge.feed({ ...chordFrame(notes, from + t), softStrum }, Music.CHORD_BY_KEY.C));
    }
    return out;
  };
  const fast = play(Music.createStrumJudge(), notesOf('C'), 800, { softEvery: 320 });
  check('fast soft strums of a clean chord add up to a clean one', last(fast).clean, true);
  check('...as soon as without them', fast.findIndex(r => r && r.clean),
    judgeStrum(Music.createStrumJudge(), 'C', notesOf('C'), 800).findIndex(r => r && r.clean));

  const fixed = Music.createStrumJudge();
  check('a faulty strum', last(play(fixed, deadG, 1200)).clean, false);
  const after = play(fixed, notesOf('C'), 600, { from: 1240, softAt: 0 });
  const cleanAt = after.findIndex(r => r.clean) * FRAME_MS;
  check('...corrected with a soft strum is clean', cleanAt > 0, true);
  check('...once its pick attack settled and it was heard long enough', cleanAt >= Music.SETTLE_MS + 200, true);
  check('...with the faulty strum still known', after.find(r => r.clean).corrected.dead.map(s => s.label), [Music.STRING_LABELS[3]]);

  const same = Music.createStrumJudge();
  play(same, deadG, 1200);
  const still = play(same, deadG, 600, { from: 1240, softAt: 0 });
  check('...still faulty after the soft strum: not clean', [last(still).clean, last(still).dead.length], [false, 1]);
}
check('quiet frames are not judged', judgeStrum(Music.createStrumJudge(), 'C', notesOf('C'), 400, { loud: false }).every(r => r === null), true);
{
  // Frames under 30% of the strum's peak (its fading tail) don't count for the strings.
  const judge = Music.createStrumJudge();
  const C = Music.CHORD_BY_KEY.C;
  judge.feed(chordFrame(notesOf('C'), 200, { rms: 0.1 }), C);
  const tail = judge.feed(chordFrame(notesOf('C'), 240, { rms: 0.02 }), C);
  check('a quiet tail frame adds no string samples', tail.strings.every(s => s.frames === 1), true);
}

// ---------------------------------------------------------------- hints
console.log('\nHints (chord practice and one-minute changes)');
check('missing notes are named', Music.noteHint({ missing: ['E', 'G'], heard: 'C' }, 'C'),
  'Missing E and G. Check that every string rings clearly.');
check('another chord heard', Music.noteHint({ missing: [], heard: 'Am' }, 'C'), 'Sounds like Am. Check your finger positions.');
check('right chord, not steady yet', Music.noteHint({ missing: [], heard: 'C' }, 'C'), 'Almost. Strum again and let it ring.');
check('nothing recognised', Music.noteHint({ missing: [], heard: null }, 'C'), 'Almost. Strum again and let it ring.');
check('one fretted string', Music.stringHint([{ label: 'B', fret: 1 }]),
  'B string (fret 1) isn\'t ringing clearly. Press down firmly, just behind the fret.');
check('two fretted strings', Music.stringHint([{ label: 'A', fret: 3 }, { label: 'D', fret: 2 }]),
  'A string (fret 3) and D string (fret 2) aren\'t ringing clearly. Press down firmly, just behind the fret.');
check('one open string', Music.stringHint([{ label: 'high E', fret: 0 }]),
  'Open high E string isn\'t ringing. A finger may be touching it.');
check('two open strings', Music.stringHint([{ label: 'G', fret: 0 }, { label: 'high E', fret: 0 }]),
  'Open G and high E strings aren\'t ringing. A finger may be touching them.');
check('fretted and open together', Music.stringHint([{ label: 'B', fret: 1 }, { label: 'G', fret: 0 }]),
  'B string (fret 1) isn\'t ringing clearly. Press down firmly, just behind the fret. ' +
  'Open G string isn\'t ringing. A finger may be touching it.');
{
  // The judge's own result feeds the hint: C with the G string muted names the G string.
  const result = last(judgeStrum(Music.createStrumJudge(), 'C', notesOf('C', [-1, 3, 2, -1, 1, 0]), 800));
  check('hint for a real muted string', Music.stringHint(result.dead), 'Open G string isn\'t ringing. A finger may be touching it.');
  const wrong = last(judgeStrum(Music.createStrumJudge(), 'C', notesOf('Am'), 800));
  check('hint for the wrong chord', Music.noteHint(wrong.r, 'C').startsWith('Sounds like Am') || Music.noteHint(wrong.r, 'C').startsWith('Missing'), true);
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
