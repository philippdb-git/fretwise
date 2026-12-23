// Replays recorded takes through Fretwise's detection, frame by frame like the app.
// Usage: node tools/analyze.js [recordings/*.wav]
//        node tools/analyze.js --dump out.json   (raw per-frame string prominences, for tuning)
// File names: <Chord>_clean_N.wav (should pass), <Chord>_mute-open-<s>.wav and
// <Chord>_unpressed-<s>.wav (should be rejected; s = string index, 0 = low E).
const fs = require('fs'), path = require('path');
const { readWav } = require('./wav.js');
const { spectrumDb } = require('./spectrum.js');
const Music = require('../music.js');

const N = 16384;      // FFT size, same as the app's AnalyserNode
// The app analyses at most every 40 ms, but only when the screen refreshes: at 60 Hz that is a
// frame every 50 ms (so in the real phone recordings).
const HOP_MS = 50;
// Optional environment variables to stress-test the detection (defaults reproduce the app's defaults):
//   FRETWISE_SENS=auto|1..10   mic sensitivity (default auto, like the app)
//   FRETWISE_GAIN_DB=-20       make the recordings quieter/louder, e.g. to mimic a weaker phone mic
//   FRETWISE_NOISE_DBFS=-50    add steady white noise at this RMS level, to mimic a noisier room
const SENS = !process.env.FRETWISE_SENS || process.env.FRETWISE_SENS === 'auto' ? 'auto' : Number(process.env.FRETWISE_SENS);
const GAIN_DB = Number(process.env.FRETWISE_GAIN_DB || 0);
const NOISE_DBFS = process.env.FRETWISE_NOISE_DBFS ? Number(process.env.FRETWISE_NOISE_DBFS) : null;

// Applies FRETWISE_GAIN_DB and FRETWISE_NOISE_DBFS (deterministic noise, so runs are repeatable).
function stressSignal(x) {
  if (GAIN_DB === 0 && NOISE_DBFS === null) return x;
  const gain = Math.pow(10, GAIN_DB / 20);
  const noiseRms = NOISE_DBFS === null ? 0 : Math.pow(10, NOISE_DBFS / 20);
  const noisePeak = noiseRms * Math.sqrt(3); // uniform noise in [-a, a] has RMS a/sqrt(3)
  let seed = 12345;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] * gain + (random() * 2 - 1) * noisePeak;
  return out;
}
const RMS_WINDOW = 2048;
const RECORDINGS_DIR = path.join(__dirname, '..', 'recordings');

// ---------------------------------------------------------------- analysis

// Runs one take through the same strum detector, level tracker and strum judge as the app.
// Returns null for files whose name doesn't start with a known chord.
function analyze(file) {
  const base = path.basename(file, '.wav');
  const [key, kind] = base.split('_');
  const chord = Music.CHORD_BY_KEY[key];
  if (!chord) return null;
  const expectClean = kind === 'clean';
  const { x: raw, rate } = readWav(file);
  const x = stressSignal(raw);
  const hop = Math.round(rate * HOP_MS / 1000);
  const levels = Music.createLevelTracker(), judge = Music.createStrumJudge();
  const strumDetector = Music.createOnsetDetector(rate, { refractory: Music.CHORD_STRUM_REFRACTORY_S });
  let fed = 0; // samples the strum detector has heard
  let clean = false, last = null, frames = 0, maxRms = 0, lastOnsetCount = 0;
  const strings = {};   // per played string: prominence samples over settled frames
  const rawFrames = {}; // per played string: [prominence, rms] per settled frame (for --dump)

  for (let end = RMS_WINDOW, t = 0; end <= x.length; end += hop, t += HOP_MS) {
    let sum = 0;
    for (let i = end - RMS_WINDOW; i < end; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / RMS_WINDOW);
    maxRms = Math.max(maxRms, rms);

    const struck = strumDetector.process(x.subarray(fed, end)).length > 0;
    fed = end;
    const levelInfo = levels.update(rms, t, SENS, struck);
    const frame = { loud: levelInfo.loud, rms, dt: HOP_MS, sinceOnset: levelInfo.sinceOnset, onsetId: levelInfo.onsetId, softStrum: levelInfo.softStrum };
    if (levelInfo.loud) {
      const db = spectrumDb(x, end);
      frame.chroma = Music.chromaFromSpectrum(db, rate, N);
      frame.spectrum = { db, sampleRate: rate, fftSize: N };
      if (frame.sinceOnset >= Music.SETTLE_MS) {
        frames++;
        chord.frets.forEach((fret, s) => {
          if (fret < 0) return;
          const freq = Music.midiToFreq(Music.STRINGS[s].midi + fret);
          const prominence = Music.bandPeakDb(db, rate, N, freq) - Music.localFloorDb(db, rate, N, freq);
          (strings[s] = strings[s] || []).push(prominence);
          (rawFrames[s] = rawFrames[s] || []).push([prominence, rms]);
        });
      }
    }
    lastOnsetCount = levelInfo.onsetId;

    const result = judge.feed(frame, chord);
    if (result) {
      last = result;
      if (result.clean) clean = true;
    }
  }

  const strReport = Object.entries(strings).map(([s, samples]) => {
    const where = chord.frets[s] === 0 ? '(o)' : '(' + chord.frets[s] + ')';
    return `${Music.STRING_LABELS[s]}${where} ${Music.upperMedian(samples).toFixed(0)}/${Math.max(...samples).toFixed(0)}`;
  }).join('  ');

  let notes = 'never loud/settled', open = '';
  if (last) {
    notes = last.notesOk ? 'notes OK' : `notes: heard ${last.r.heard} missing [${last.r.missing}]`;
    open = last.enough
      ? `dead [${last.dead.map(d => d.label + ' ' + d.median.toFixed(0) + 'dB').join(', ')}]`
        + (last.muted && last.muted.length ? ` muted [${last.muted.map(m => `${m.label} ${m.median.toFixed(0)}dB${m.ringing ? ' RINGS' : ''}`).join(', ')}]` : '')
      : 'strings: not enough frames';
  }

  return {
    base, expectClean, clean, ok: clean === expectClean, frames, maxRms,
    notes,
    open,
    onsets: lastOnsetCount,
    strReport, rawFrames, key, kind, frets: chord.frets,
  };
}

// ---------------------------------------------------------------- main

if (process.argv[2] === '--dump') {
  const out = fs.readdirSync(RECORDINGS_DIR).filter(f => f.endsWith('.wav')).sort()
    .map(f => analyze(path.join(RECORDINGS_DIR, f)))
    .filter(Boolean)
    .map(r => ({ base: r.base, key: r.key, kind: r.kind, frets: r.frets, frames: r.rawFrames }));
  fs.writeFileSync(process.argv[3], JSON.stringify(out));
  process.exit(0);
}

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync(RECORDINGS_DIR).filter(f => f.endsWith('.wav')).sort().map(f => path.join(RECORDINGS_DIR, f));

let right = 0, total = 0;
for (const file of files) {
  const r = analyze(file);
  if (!r) continue;
  total++;
  if (r.ok) right++;
  const verdict = r.ok ? 'ok  ' : 'BAD ';
  const expected = r.expectClean ? 'clean ' : 'reject';
  const got = r.clean ? 'clean ' : 'reject';
  const peakDbfs = (20 * Math.log10(r.maxRms)).toFixed(0);
  console.log(`${verdict} ${r.base.padEnd(20)} expect ${expected} got ${got} | peak ${peakDbfs} dBFS | strums ${r.onsets} | ${r.notes} | ${r.open}`);
  console.log(`      string prominence median/max dB: ${r.strReport}`);
}
console.log(`\n${right}/${total} takes judged as expected`);
