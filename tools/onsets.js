// Strum onset check on real recordings: node tools/onsets.js [recordings/*.wav]
//
// Runs the strumming tab's onset detector (music.js createOnsetDetector) over each WAV
// file and prints when strums were heard. Files whose names contain "_strum" are strumming
// takes; every other take in recordings/ is a single strum, so exactly one onset is expected.
// The audio is fed in irregular blocks, like the app's 40 ms ticks.
const fs = require('fs');
const path = require('path');
const Music = require('../music.js');

// Ignore time after an onset as the app does at 60 BPM (0.6 of an eighth note).
const REFRACTORY = +(process.env.FRETWISE_REFRACTORY || 0.3);
const RECORDINGS_DIR = path.join(__dirname, '..', 'recordings');

// Minimal RIFF parser for 16-bit PCM. Returns the first channel as floats in -1..1.
function readWav(file) {
  const bytes = fs.readFileSync(file);
  let pos = 12, fmt = null, data = null;
  while (pos < bytes.length - 8) {
    const id = bytes.toString('ascii', pos, pos + 4), size = bytes.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { channels: bytes.readUInt16LE(pos + 10), rate: bytes.readUInt32LE(pos + 12), bits: bytes.readUInt16LE(pos + 22) };
    if (id === 'data') data = bytes.subarray(pos + 8, pos + 8 + Math.min(size, bytes.length - pos - 8));
    pos += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error('need 16-bit PCM WAV: ' + file);
  const n = Math.floor(data.length / 2 / fmt.channels), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * 2 * fmt.channels) / 32768;
  return { x, rate: fmt.rate };
}

function onsetsOf(x, rate) {
  const detector = Music.createOnsetDetector(rate, { refractory: REFRACTORY });
  const onsets = [];
  let pos = 0, block = 0;
  while (pos < x.length) {
    const len = 1500 + ((block++ * 977) % 1200); // 31–56 ms blocks
    onsets.push(...detector.process(x.subarray(pos, pos + len)));
    pos += len;
  }
  return onsets;
}

const files = process.argv.length > 2
  ? process.argv.slice(2)
  : fs.readdirSync(RECORDINGS_DIR).filter(f => f.endsWith('.wav')).sort().map(f => path.join(RECORDINGS_DIR, f));

let singleOk = 0, singleTotal = 0;
for (const file of files) {
  const { x, rate } = readWav(file);
  const onsets = onsetsOf(x, rate);
  const name = path.basename(file, '.wav');
  const list = onsets.map(o => `${o.time.toFixed(3)}s (${o.db.toFixed(0)} dB, +${o.rise.toFixed(1)})`).join(', ');
  if (name.includes('_strum')) {
    console.log(`${name}: ${onsets.length} strums`);
    console.log('   ' + onsets.map(o => o.time.toFixed(3)).join(' '));
  } else {
    singleTotal++;
    const ok = onsets.length === 1;
    if (ok) singleOk++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${list || 'no onset'}`);
  }
}
if (singleTotal) console.log(`\n${singleOk}/${singleTotal} single-strum takes with exactly one onset`);
