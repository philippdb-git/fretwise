// Replays recorded takes through Fretwise's detection, frame by frame like the app.
// Usage: node tools/analyze.js [recordings/*.wav]
//        node tools/analyze.js --dump out.json   (raw per-frame string prominences, for tuning)
// File names: <Chord>_clean_N.wav (should pass), <Chord>_mute-open-<s>.wav and
// <Chord>_unpressed-<s>.wav (should be rejected; s = string index, 0 = low E).
const fs = require('fs'), path = require('path');
const Music = require('../music.js');

const N = 16384;      // FFT size, same as the app's AnalyserNode
const HOP_MS = 40;    // one analysis frame every 40 ms, like the app's tick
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

// ---------------------------------------------------------------- WAV reading

// Minimal RIFF parser for 16-bit PCM. Returns the first channel as floats in -1..1.
function readWav(file) {
  const bytes = fs.readFileSync(file);
  let pos = 12, fmt = null, data = null;
  while (pos < bytes.length - 8) {
    const id = bytes.toString('ascii', pos, pos + 4), size = bytes.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { channels: bytes.readUInt16LE(pos + 10), rate: bytes.readUInt32LE(pos + 12), bits: bytes.readUInt16LE(pos + 22) };
    if (id === 'data') data = bytes.subarray(pos + 8, pos + 8 + Math.min(size, bytes.length - pos - 8));
    pos += 8 + size + (size & 1); // chunks are padded to an even length
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error('need 16-bit PCM WAV: ' + file);
  const n = Math.floor(data.length / 2 / fmt.channels), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * 2 * fmt.channels) / 32768;
  return { x, rate: fmt.rate };
}

// ---------------------------------------------------------------- spectrum

// AnalyserNode-style spectrum: Blackman window, |X|/N, in dB.
const win = new Float64Array(N);
for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / N) + 0.08 * Math.cos(4 * Math.PI * i / N);
const re = new Float64Array(N), im = new Float64Array(N);

// Spectrum of the N samples ending at `end` (zero-padded before the start of the file).
function spectrumDb(x, end) {
  for (let i = 0; i < N; i++) {
    const j = end - N + i;
    re[i] = (j >= 0 ? x[j] : 0) * win[i];
    im[i] = 0;
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  // Butterflies, with the twiddle factor advanced by rotation.
  for (let len = 2; len <= N; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }

  const db = new Float32Array(N / 2);
  for (let i = 0; i < N / 2; i++) db[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / N + 1e-20);
  return db;
}

// ---------------------------------------------------------------- analysis

function median(values) {
  const sorted = [...values].sort((p, q) => p - q);
  return sorted[Math.floor(sorted.length / 2)];
}

// Runs one take through the same level tracker and strum judge as the app.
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
  let clean = false, last = null, frames = 0, maxRms = 0, lastOnsetCount = 0;
  const strings = {};   // per played string: prominence samples over settled frames
  const rawFrames = {}; // per played string: [prominence, rms] per settled frame (for --dump)

  for (let end = RMS_WINDOW, t = 0; end <= x.length; end += hop, t += HOP_MS) {
    let sum = 0;
    for (let i = end - RMS_WINDOW; i < end; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / RMS_WINDOW);
    maxRms = Math.max(maxRms, rms);

    const levelInfo = levels.update(rms, t, SENS);
    const frame = { loud: levelInfo.loud, rms, dt: HOP_MS, sinceOnset: levelInfo.sinceOnset, onsetId: levelInfo.onsetId };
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

    const result = judge.feed(frame, chord, true);
    if (result) {
      last = result;
      if (result.clean) clean = true;
    }
  }

  const strReport = Object.entries(strings).map(([s, samples]) => {
    const where = chord.frets[s] === 0 ? '(o)' : '(' + chord.frets[s] + ')';
    return `${Music.STRING_LABELS[s]}${where} ${median(samples).toFixed(0)}/${Math.max(...samples).toFixed(0)}`;
  }).join('  ');

  let notes = 'never loud/settled', open = '';
  if (last) {
    notes = last.notesOk ? 'notes OK' : `notes: heard ${last.r.heard} missing [${last.r.missing}]`;
    open = last.enough
      ? `dead [${last.dead.map(d => d.label + ' ' + d.median.toFixed(0) + 'dB').join(', ')}]`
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
