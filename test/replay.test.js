// Chord session replay test: node test/replay.test.js
//
// Builds a session recording like the app saves (WAV + "fwdb" JSON chunk) from two real takes,
// D then G, and checks that tools/chord_replay.js replays it: both chords clean, matched with
// the app's logged verdicts.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { readWav } = require('../tools/wav.js');

let fail = 0;
function check(name, ok, detail = '') {
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`);
}

const RECORDINGS = path.join(__dirname, '..', 'recordings');
if (!fs.existsSync(path.join(RECORDINGS, 'D_clean_1.wav'))) {
  console.log('skipped: needs the real takes in recordings/ (not in git)');
  process.exit(0);
}
const rec = name => readWav(path.join(RECORDINGS, name));
const d = rec('D_clean_1.wav'), g = rec('G_clean_1.wav');
const rate = d.rate;
const gap = Math.round(1.5 * rate); // a pause between the chords, as when changing
const audio = new Float32Array(d.x.length + gap + g.x.length);
audio.set(d.x, 0);
audio.set(g.x, d.x.length + gap);

const start = 100; // AudioContext time of the first sample
const switchAt = start + d.x.length / rate; // the app shows G once D was clean
const info = {
  version: 1, sampleRate: rate, captureStartTime: start, sensitivity: 'auto', appVersion: 'test',
  kind: 'chords', mode: 'practice', chords: ['D', 'G'],
  events: [{ t: start, type: 'chord', key: 'D' }, { t: switchAt, type: 'chord', key: 'G' }],
  strums: [{ t: start + 2, chord: 'D', clean: true }, { t: switchAt + 1.5 + 2, chord: 'G', clean: false }],
};

// Saves `audio` with `info` in the same layout as the app's wavBlob and replays it with `tool`.
function replayWith(tool, audio, rate, info) {
  const json = Buffer.from(JSON.stringify(info));
  const jsonPadded = json.length + (json.length & 1);
  const dataBytes = audio.length * 2;
  const out = Buffer.alloc(12 + 24 + 8 + jsonPadded + 8 + dataBytes);
  let pos = 0;
  const text = str => { out.write(str, pos, 'ascii'); pos += 4; };
  const u32 = v => { out.writeUInt32LE(v, pos); pos += 4; };
  const u16 = v => { out.writeUInt16LE(v, pos); pos += 2; };
  text('RIFF'); u32(out.length - 8); text('WAVE');
  text('fmt '); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16);
  text('fwdb'); u32(json.length); json.copy(out, pos); pos += jsonPadded;
  text('data'); u32(dataBytes);
  for (let i = 0; i < audio.length; i++) { out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, audio[i])) * 32767), pos); pos += 2; }
  const file = path.join(os.tmpdir(), `fretwise-replay-test-${process.pid}.wav`);
  fs.writeFileSync(file, out);
  try {
    return execFileSync('node', [path.join(__dirname, '..', 'tools', tool), file], { encoding: 'utf8' });
  } finally {
    fs.unlinkSync(file);
  }
}

const output = replayWith('chord_replay.js', audio, rate, info);
const lines = output.split('\n');
const dLine = lines.find(l => /^\s+\d.*\bD\s+CLEAN/.test(l));
const gLine = lines.find(l => /^\s+\d.*\bG\s+CLEAN/.test(l));
check('the D take replays clean', Boolean(dLine), output);
check('...with the app\'s verdict next to it', Boolean(dLine && /CLEAN\s+clean/.test(dLine)), dLine);
check('the G take replays clean against G (the expected chord switched)', Boolean(gLine), output);
check('...and the app\'s "no" for it is shown', Boolean(gLine && /CLEAN\s+no/.test(gLine)), gLine);
check('a per-chord summary', /D\s+\d+ strums · replay [1-9]\d* clean · app 1 clean/.test(output) && /G\s+\d+ strums · replay [1-9]\d* clean · app 0 clean/.test(output), output);

// A song, as Songs saves it: nothing asked for during the count-in (the D already rings when
// it starts) and after the end. The D shape with "capo 2" expects an E, so this D is wrong.
const inSong = capo => replayWith('chord_replay.js', audio, rate, {
  ...info, kind: 'songs', mode: 'songs', chords: ['a-song'], strums: [],
  events: [
    { t: start, type: 'song', song: 'a-song', bpm: 60, capo, beats: 4 }, { t: start, type: 'chord', key: null },
    { t: start + 1, type: 'chord', key: 'D', capo }, { t: switchAt, type: 'chord', key: null },
  ],
});
const songOutput = inSong(0);
check('a song: its chord replays clean, the G after the end is not judged', /asked for: 1 · with a clean strum: replay 1/.test(songOutput) && !/^\s+\d.*\bG\s+(CLEAN|no)/m.test(songOutput), songOutput);
check('...with a capo the higher chord is expected', /asked for: 1 · with a clean strum: replay 0/.test(inSong(2)));

// A riff, from the real recording: starting in the middle of a round, at the note the app was at.
const riffFile = path.join(__dirname, '..', 'recordings', 'riff_free_7notes.wav');
if (fs.existsSync(riffFile)) {
  const riff = readWav(riffFile);
  const part = riff.x.subarray(Math.round(9.3 * riff.rate), Math.round(24 * riff.rate));
  const midis = [47, 52, 52, 55, 52, 50, 48]; // as if the riff began with its last note
  const riffOutput = replayWith('riff_replay.js', part, riff.rate, {
    ...info, sampleRate: riff.rate, kind: 'songs', mode: 'songs', strums: [],
    events: [{ t: start - 50, type: 'riff', song: 'a-riff', name: 'Riff', midis, index: 0 }, { t: start + 1, type: 'right', midi: 52, index: 1 }],
  });
  const m = /replay: (\d+) right, (\d+) wrong/.exec(riffOutput);
  check('a riff replays through the note follower', Boolean(m) && +m[1] >= 14 && +m[2] === 0, riffOutput);
  check('...next to what the app heard', /app:\s+1 right, 0 wrong/.test(riffOutput), riffOutput);
}

// The real metronome drill (v32) where the threshold climbed to the level of the strums after
// 22 s and most chords stopped counting: replayed now, nearly every change has a clean strum.
const real = path.join(__dirname, '..', 'recordings', 'session_metro_v32_threshold.wav');
if (fs.existsSync(real)) {
  const replayed = execFileSync('node', [path.join(__dirname, '..', 'tools', 'chord_replay.js'), real], { encoding: 'utf8' });
  const m = /chords asked for: (\d+) · with a clean strum: replay (\d+), app (\d+)/.exec(replayed);
  check('real drill: the replay finds the summary', Boolean(m), replayed.slice(-400));
  if (m) check(`real drill: at least 26 of 32 changes clean now (app had ${m[3]}; replay ${m[2]})`, +m[2] >= 26);
} else {
  console.log('skip real drill recording (recordings/session_metro_v32_threshold.wav not found)');
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
