// Synthetic tests: run with `node test/detect.test.js`
// Builds plucked-string signals in memory, runs them through music.js and checks
// the tuner, chord matching, open-string checks and quiet playing.
const Music = require('../music.js');
const SR = 48000;   // sample rate
const N = 16384;    // FFT size, same as the app's AnalyserNode

// ---------------------------------------------------------------- signal helpers

// Sum of decaying harmonic tones (one per frequency) plus a little noise.
// `seed` makes the random amplitudes, detuning and phases repeatable.
function pluck(freqs, len, seed = 1) {
  const out = new Float32Array(len);
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647); // Park–Miller PRNG
  for (const freq of freqs) {
    const amp = 0.6 + 0.4 * rand();
    const detune = 1 + (rand() - 0.5) * 0.004;
    for (let h = 1; h <= 10; h++) {
      const harmonicFreq = freq * h * detune;
      if (harmonicFreq > SR / 2) break;
      const harmonicAmp = amp / Math.pow(h, 1.3);
      const phase = rand() * 6.28;
      // Higher harmonics decay faster, like a real string.
      for (let i = 0; i < len; i++) {
        out[i] += harmonicAmp * Math.sin(6.283185 * harmonicFreq * i / SR + phase) * Math.exp(-i / SR * (1.5 + h * 0.4));
      }
    }
  }
  for (let i = 0; i < len; i++) out[i] += (rand() - 0.5) * 0.02; // room noise
  return out;
}

// Radix-2 FFT with Blackman window, like AnalyserNode. Returns |X|/n in dB.
function fftDb(x) {
  const n = x.length;
  const re = new Float64Array(n), im = new Float64Array(n);

  // Blackman window.
  for (let i = 0; i < n; i++) {
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / n) + 0.08 * Math.cos(4 * Math.PI * i / n);
    re[i] = x[i] * w;
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  // Butterflies.
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(ang * k), s = Math.sin(ang * k);
        const a = i + k, b = a + len / 2;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }

  const db = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) db[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / n + 1e-12);
  return db;
}

let fail = 0;

// ---------------------------------------------------------------- tuner
// Each open string, in tune and 20 cents flat.
for (const string of Music.STRINGS) {
  for (const cents of [0, -20]) {
    const freq = Music.midiToFreq(string.midi + cents / 100);
    const buf = pluck([freq], 2848).subarray(0);
    const pitch = Music.yin(buf, SR);
    const described = pitch && Music.describePitch(pitch.freq);
    const ok = described
      && described.note.toUpperCase() === string.name.toUpperCase()
      && Math.abs(described.stringCents - cents) < 4;
    if (!ok) fail++;
    const heardFreq = pitch ? pitch.freq.toFixed(1) : '-';
    const heardNote = described ? described.note + ' ' + described.stringCents.toFixed(1) + 'c' : '';
    console.log(`${ok ? 'ok  ' : 'FAIL'} tuner ${string.label} ${cents}c -> ${heardFreq} Hz ${heardNote}`);
  }
}

// ---------------------------------------------------------------- chords
// Each played chord vs every target: it must match itself; other matches are counted.
let wrongAccepts = 0;
for (const played of Music.CHORDS) {
  const freqs = Music.chordNotesMidi(played).map(Music.midiToFreq);
  const db = fftDb(pluck(freqs, N, played.key.length * 7 + 3));
  const chroma = Music.chromaFromSpectrum(db, SR, N);
  const self = Music.matchChord(chroma, played);
  if (!self.ok) fail++;
  const accepted = Music.CHORDS.filter(target => target !== played && Music.matchChord(chroma, target).ok).map(target => target.key);
  wrongAccepts += accepted.length;
  const alsoAccepted = accepted.length ? '  also accepted as: ' + accepted.join(',') : '';
  console.log(`${self.ok ? 'ok  ' : 'FAIL'} chord ${played.key.padEnd(6)} score ${self.score.toFixed(2)} heard ${self.heard} missing [${self.missing}]${alsoAccepted}`);
}

// Wrong-chord case: missing strings (C with the G and high e strings muted).
const cBroken = Music.chordNotesMidi({ ...Music.CHORD_BY_KEY.C, frets: [-1, 3, 2, -1, 1, -1] });
const brokenResult = Music.matchChord(Music.chromaFromSpectrum(fftDb(pluck(cBroken.map(Music.midiToFreq), N)), SR, N), Music.CHORD_BY_KEY.C);
console.log(`info C with G+e muted -> ok=${brokenResult.ok} missing [${brokenResult.missing}]`);

// ---------------------------------------------------------------- open strings
// The full shape must pass with spectrum; each muted open string must fail.
console.log('\nOpen-string checks');
let caught = 0, total = 0;
for (const chord of Music.CHORDS) {
  const play = frets => {
    const notes = frets.map((fret, i) => fret < 0 ? null : Music.STRINGS[i].midi + fret).filter(midi => midi !== null);
    const db = fftDb(pluck(notes.map(Music.midiToFreq), N, chord.key.length * 7 + 3));
    return Music.matchChord(Music.chromaFromSpectrum(db, SR, N), chord, { db, sampleRate: SR, fftSize: N });
  };
  const full = play(chord.frets);
  if (!full.ok) {
    fail++;
    console.log(`FAIL ${chord.key} full shape rejected: open missing [${full.openMissing}] missing [${full.missing}]`);
  }
  const perString = [];
  chord.frets.forEach((fret, string) => {
    if (fret !== 0) return;
    total++;
    const muted = play(chord.frets.map((x, i) => i === string ? -1 : x));
    if (!muted.ok) caught++;
    perString.push(`${Music.STRING_LABELS[string]}:${muted.ok ? 'MISSED' : 'caught'}`);
  });
  console.log(`${full.ok ? 'ok  ' : 'FAIL'} ${chord.key.padEnd(6)} ${perString.join('  ') || '(no open strings)'}`);
}
console.log(`muted open strings caught: ${caught}/${total}`);

// ---------------------------------------------------------------- quiet playing
// The same chords 40 dB softer must still be recognized.
console.log('\nQuiet strums (-40 dB)');
let quietFail = 0;
for (const chord of Music.CHORDS) {
  const signal = pluck(Music.chordNotesMidi(chord).map(Music.midiToFreq), N, 5).map(v => v * 0.01);
  const db = fftDb(signal);
  const result = Music.matchChord(Music.chromaFromSpectrum(db, SR, N), chord, { db, sampleRate: SR, fftSize: N });
  if (!result.ok) {
    quietFail++;
    fail++;
    console.log(`FAIL quiet ${chord.key}: missing [${result.missing}] open [${result.openMissing}]`);
  }
}
console.log(quietFail ? `${quietFail} quiet chords rejected` : 'all quiet chords recognized');

// ---------------------------------------------------------------- strum timing
// Strumming practice: pattern D – D U – U D U with lighter up-strums (top three strings,
// 6 dB softer) over the ringing chord, strums up to 40 ms off the beat, and the metronome
// click (3.2/4 kHz) mixed in loudly, as when the phone hears its own speaker.
console.log('\nStrum onsets');
function strumTake(bpm, bars, seed) {
  const eighth = 30 / bpm;
  const lead = 0.5;
  const len = Math.round((lead + bars * 8 * eighth + 1.5) * SR);
  const out = new Float32Array(len);
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < len; i++) out[i] = (rand() - 0.5) * 0.001; // quiet room noise, never exact silence
  const expected = [];
  const gNotes = Music.chordNotesMidi(Music.CHORD_BY_KEY.G).map(Music.midiToFreq);
  const pattern = 'D-DU-UDU';
  for (let slot = 0; slot < bars * 8; slot++) {
    const stroke = pattern[slot % 8];
    if (stroke === '-') continue;
    const at = lead + slot * eighth + (rand() - 0.5) * 0.08;
    const freqs = stroke === 'D' ? gNotes : gNotes.slice(-3).reverse();
    const gain = stroke === 'D' ? 0.25 : 0.125;
    const tone = pluck(freqs, Math.min(len - Math.round(at * SR), Math.round(2 * SR)), seed + slot);
    const start = Math.round(at * SR);
    for (let i = 0; i < tone.length; i++) out[start + i] += tone[i] * gain;
    expected.push({ at, stroke });
  }
  for (let beat = 0; beat * 2 * eighth < bars * 8 * eighth; beat++) {
    const start = Math.round((lead + beat * 2 * eighth) * SR);
    const freq = beat % 4 ? 3200 : 4000;
    for (let i = 0; i < 0.04 * SR && start + i < len; i++) {
      out[start + i] += 0.5 * Math.sin(2 * Math.PI * freq * i / SR) * Math.exp(-i / SR * 120);
    }
  }
  return { out, expected, eighth };
}
for (const bpm of [60, 90, 120]) {
  const { out, expected, eighth } = strumTake(bpm, 4, bpm);
  const detector = Music.createOnsetDetector(SR, { refractory: Math.min(0.3, Math.max(0.09, eighth * 0.6)) });
  const onsets = [];
  for (let pos = 0; pos < out.length; pos += 1920) onsets.push(...detector.process(out.subarray(pos, pos + 1920)));
  const times = onsets.map(o => o.time);
  // Down-strums must all be found, on time. Up-strums are only reported: this synthetic
  // up-strum (re-plucked strings that keep ringing underneath) is harder to hear than a real
  // one, and the threshold still has to be tuned on real strumming recordings.
  const found = { D: 0, U: 0 }, total = { D: 0, U: 0 };
  let worst = 0;
  for (const { at, stroke } of expected) {
    total[stroke]++;
    const near = times.filter(t => Math.abs(t - at) < 0.05);
    if (near.length) {
      found[stroke]++;
      worst = Math.max(worst, Math.abs(near[0] - at));
    }
  }
  const extra = times.filter(t => !expected.some(e => Math.abs(t - e.at) < 0.05)).length;
  const ok = found.D === total.D && extra === 0 && worst < 0.02;
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${bpm} BPM: down ${found.D}/${total.D}, up ${found.U}/${total.U} (info), ` +
    `${extra} extra, worst timing error ${Math.round(worst * 1000)} ms`);
}

// ---------------------------------------------------------------- click delay
// The strumming tab measures the phone's sound delay by finding its own metronome click in
// the microphone signal. The click must be found to the millisecond, also under a loud strum,
// and a strum alone must not look like a click.
console.log('\nClick delay');
function clickInto(out, at, freq, amp) {
  for (let i = 0; i < 0.05 * SR && at + i < out.length; i++) {
    const t = i / SR;
    const envelope = t < 0.002 ? t / 0.002 : Math.exp(-(t - 0.002) * 120);
    out[at + i] += amp * envelope * Math.sin(2 * Math.PI * freq * t);
  }
}
{
  const len = Math.round(0.73 * SR), at = Math.round(0.2 * SR);
  const gNotes = Music.chordNotesMidi(Music.CHORD_BY_KEY.G).map(Music.midiToFreq);
  const cases = [
    ['quiet click', 0.02, false, true],
    ['click under a loud strum', 0.05, true, true],
    ['strum alone', 0, true, false],
  ];
  for (const [name, amp, withStrum, expectFound] of cases) {
    const out = withStrum ? pluck(gNotes, len, 9).map(v => v * 0.4) : new Float32Array(len);
    if (!withStrum) for (let i = 0; i < len; i++) out[i] = (Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.002;
    if (amp) clickInto(out, at, 3200, amp);
    const found = Music.findToneStart(out, SR, 3200);
    const errorMs = found == null ? null : (found - at) / SR * 1000;
    const ok = expectFound ? errorMs != null && Math.abs(errorMs) < 3 : found == null;
    if (!ok) fail++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${found == null ? 'no click' : errorMs.toFixed(1) + ' ms off'}`);
  }
}

// Judging: a weak onset right after the click on an empty beat is the mic coming back after
// the phone turned it down for the click, not a strum. Elsewhere it still counts.
{
  console.log('\nempty-beat judging (D-DU-UDU, eighth 0.25 s, slot 4 = empty beat 3)');
  const expects = 'D-DU-UDU'.split('');
  const judge = (time, weak) => Music.judgeStrums({ onsets: [time], weak: [weak], expects, start: 0, eighth: 0.25, latency: 0 });
  const cases = [
    ['weak, 15 ms after the click on beat 3', 1.015, true, 0],
    ['strong, 15 ms after the click on beat 3', 1.015, false, 1],
    ['weak, 70 ms after the click on beat 3', 1.07, true, 1],
    ['weak, on the empty "&" after 1', 0.265, true, 1],
  ];
  for (const [name, time, weak, expectExtras] of cases) {
    const extras = judge(time, weak).extras;
    const ok = extras === expectExtras;
    if (!ok) fail++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${extras} extra`);
  }
}

// Chord changes: common ones weigh more, and the picker never repeats a chord.
{
  console.log('\nchord changes');
  const cases = [
    ['Am', 'C', 4], ['Em', 'G', 4], ['C', 'G', 4], ['A', 'D', 4], ['A', 'E', 4], ['E', 'Am', 4], ['B7', 'Em', 4],
    ['Dm', 'A7', 4], ['C', 'D', 2], ['G', 'G7', 2], ['B7', 'E', 2], ['A', 'F', 1], ['B7', 'C', 1], ['A7', 'B7', 1],
  ];
  for (const [a, b, expected] of cases) {
    const w = Music.changeWeight(a, b);
    const ok = w === expected && Music.changeWeight(b, a) === expected;
    if (!ok) fail++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${a} - ${b}: weight ${w}`);
  }
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const set = ['A', 'D', 'F', 'G'];
  const counts = {};
  let repeats = 0;
  for (let i = 0; i < 20000; i++) {
    const next = Music.pickNextChord(set, 'A', random);
    if (next === 'A') repeats++;
    counts[next] = (counts[next] || 0) + 1;
  }
  // After A: D weighs 4, G 2, F 1, so D comes about 4/7 of the time.
  const share = counts.D / 20000;
  const ok = repeats === 0 && share > 0.54 && share < 0.6 && counts.F > 2000;
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} after A: D ${counts.D}, G ${counts.G}, F ${counts.F}, repeats ${repeats}`);
  const single = Music.pickNextChord(['C'], 'C');
  if (single !== 'C') fail++;
  console.log(`${single === 'C' ? 'ok  ' : 'FAIL'} a one-chord set keeps that chord`);
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}; wrong-chord accepts: ${wrongAccepts}`);
process.exit(fail ? 1 : 0);
