// Replays a chord session recording: node tools/chord_replay.js <fretwise-chords-*.wav> [...]
//
// With "Show detection details" on, Chord practice ("Save recording"), the one-minute changes
// and perfect fast changes, and the metronome drill (results screens) and Songs ("Save
// recording"; for riffs see riff_replay.js) save everything the mic
// heard, with an extra "fwdb" chunk (JSON) holding which chord was expected when ('chord'
// events) and the app's verdict for every strum.
//
// This runs the audio through the same strum detector, level tracker and strum judge as the
// app, frame by frame (one every 50 ms, FFT 16384), and prints every strum:
//   time · expected chord · replay verdict · the app's verdict · notes heard (score, missing)
//   · every string's prominence (dB, needs STRING_RING_DB) · muted strings (dB, ring from
//   MUTED_RING_DB) · loudness against the threshold
// and per chord: strums, clean ones (replay and app).
//
// FRETWISE_SENS=auto|1..10 judges with another mic sensitivity than the recording's.
const path = require('path');
const Music = require('../music.js');
const { withCapo } = require('../songs.js');
const { readWav, describeMic } = require('./wav.js');
const { N, spectrumDb } = require('./spectrum.js');

// The app analyses at most every 40 ms, but only when the screen refreshes: at 60 Hz that is a
// frame every 50 ms (so in the real phone recordings).
const HOP_MS = 50;
const RMS_WINDOW = 2048;

function readSession(file) {
  const { x, rate, chunks } = readWav(file);
  if (!chunks.fwdb) throw new Error('not a Fretwise recording: ' + file);
  return { x, rate, info: JSON.parse(chunks.fwdb.toString('utf8')) };
}

const fmt = (value, digits = 0) => (value == null ? '–' : value.toFixed(digits));

function replay(file) {
  const { x, rate, info } = readSession(file);
  const sens = process.env.FRETWISE_SENS ? (process.env.FRETWISE_SENS === 'auto' ? 'auto' : +process.env.FRETWISE_SENS) : info.sensitivity;
  const timeOf = sample => info.captureStartTime + sample / rate;
  const chordEvents = info.events.filter(e => e.type === 'chord').sort((a, b) => a.t - b.t);
  const expectedAt = t => { // the 'chord' event in force; its key is null between songs and in riffs
    let asked = chordEvents[0] || { key: null };
    for (const e of chordEvents) if (e.t <= t) asked = e;
    return asked;
  };

  console.log(`\n=== ${path.basename(file)}`);
  console.log(`${info.mode || info.kind} · chords ${info.chords.join(', ')} · ${(x.length / rate).toFixed(1)} s of audio · ` +
    `sensitivity ${sens}${sens !== info.sensitivity ? ` (recorded with ${info.sensitivity})` : ''} · app ${info.appVersion || '?'}`);
  console.log(describeMic(info));

  const levels = Music.createLevelTracker();
  const strumDetector = Music.createOnsetDetector(rate, { refractory: Music.CHORD_STRUM_REFRACTORY_S });
  let fed = 0; // samples the strum detector has heard
  const judge = Music.createStrumJudge();
  const hop = Math.round(rate * HOP_MS / 1000);
  const strums = []; // {onsetId, start, chord, last, peak, gate}
  let current = null, judgedKey = null;

  for (let end = RMS_WINDOW, t = 0; end <= x.length; end += hop, t += HOP_MS) {
    let sum = 0;
    for (let i = end - RMS_WINDOW; i < end; i++) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / RMS_WINDOW);
    const audioTime = timeOf(end);
    const { key, capo } = expectedAt(audioTime);
    const chord = key ? withCapo(Music.CHORD_BY_KEY[key], capo || info.capo || 0) : null; // songs can have a capo
    const struck = strumDetector.process(x.subarray(fed, end)).length > 0;
    fed = end;
    const level = levels.update(rms, t, sens, struck);
    const frame = { loud: level.loud, rms, dt: HOP_MS, sinceOnset: level.sinceOnset, onsetId: level.onsetId, softStrum: level.softStrum, gate: level.gate };
    if (level.loud && chord) {
      const db = spectrumDb(x, end);
      frame.chroma = Music.chromaFromSpectrum(db, rate, N);
      frame.spectrum = { db, sampleRate: rate, fftSize: N };
    }
    if (key !== judgedKey) {
      judgedKey = key;
      judge.reset();
    }
    if (level.loud && (!current || current.onsetId !== level.onsetId)) {
      current = { onsetId: level.onsetId, start: audioTime, chord: key, last: null, clean: false, peak: 0, gate: level.gate };
      strums.push(current);
    }
    if (!chord || !current) continue;
    if (level.loud) current.peak = Math.max(current.peak, rms);
    const result = judge.feed(frame, chord);
    if (result && current.onsetId === level.onsetId) {
      current.last = result;
      if (!current.chord) current.chord = key; // began before a chord was asked for
      if (result.clean) current.clean = true;
    }
  }

  // The app's verdict for a strum. The app logs a strum when it ends, so each logged strum
  // belongs to the last one of that chord that began clearly before.
  const LOGGED_AFTER_S = 0.2;
  const appVerdicts = new Map(); // strum -> any of its logged strums clean?
  (info.strums || []).forEach(logged => {
    const strum = strums.filter(one => one.chord === logged.chord && one.start <= logged.t - LOGGED_AFTER_S).pop();
    if (strum) appVerdicts.set(strum, appVerdicts.get(strum) || logged.clean);
  });
  const appVerdict = strum => {
    if (!appVerdicts.has(strum)) return null;
    return appVerdicts.get(strum) ? 'clean' : 'no';
  };

  const t0 = info.captureStartTime;
  const perChord = {};
  console.log('\n   time  chord      replay app    notes heard (score) missing   strings dB (≥' + Music.STRING_RING_DB + ')   muted dB (<' + Music.MUTED_RING_DB + ')   level/gate');
  strums.forEach(strum => {
    const r = strum.last;
    const real = strum.peak >= strum.gate * Music.REAL_STRUM_OVER_GATE;
    if (!r || !real) return; // nothing judged (too short or quiet), or a fading tail
    const app = appVerdict(strum);
    const chord = Music.CHORD_BY_KEY[strum.chord];
    const stats = perChord[strum.chord] || (perChord[strum.chord] = { strums: 0, clean: 0, appClean: 0 });
    stats.strums++;
    if (strum.clean) stats.clean++;
    if (app === 'clean') stats.appClean++;
    const strings = r.strings.map(s => `${Music.STRING_LABELS[s.string]}${s.ok ? '' : '✗'}${fmt(s.median)}`).join(' ');
    const muted = (r.muted || []).map(m => `${m.label}${m.ringing ? '✗' : ''}${fmt(m.median)}`).join(' ') || '–';
    const notes = `${r.notesOk ? 'ok' : '--'} ${r.r.heard || '?'} (${fmt(r.r.score, 2)})${r.r.missing.length ? ' missing ' + r.r.missing.join(',') : ''}`;
    console.log(`${fmt(strum.start - t0, 1).padStart(7)}  ${chord.chip.padEnd(10)} ${(strum.clean ? 'CLEAN' : 'no').padEnd(6)} ${(app || '?').padEnd(6)} ` +
      `${notes.padEnd(30)} ${strings.padEnd(36)} ${muted.padEnd(16)} ${fmt(strum.peak / strum.gate, 1)}×`);
  });

  // Per stretch of one expected chord (a change in the drills, a shown chord in practice):
  // did any strum come out clean?
  const periods = chordEvents.map((e, i) => ({ key: e.key, from: e.t, to: i + 1 < chordEvents.length ? chordEvents[i + 1].t : Infinity })).filter(p => p.key);
  const cleanIn = (list, p) => list.some(x => x.chord === p.key && x.clean && x.t >= p.from && x.t < p.to);
  const replayClean = strums.map(x => ({ chord: x.chord, clean: x.clean, t: x.start }));
  const appCleanEvents = info.events.filter(e => e.type === 'clean').map(e => ({ chord: e.key, clean: true, t: e.t }));
  const okReplay = periods.filter(p => cleanIn(replayClean, p)).length;
  const okApp = periods.filter(p => cleanIn(appCleanEvents, p)).length;
  console.log(`\nchords asked for: ${periods.length} · with a clean strum: replay ${okReplay}, app ${okApp}`);
  console.log('  ' + periods.map(p => `${Music.CHORD_BY_KEY[p.key].chip}${cleanIn(replayClean, p) ? '✓' : '✗'}${cleanIn(appCleanEvents, p) ? '✓' : '✗'}`).join(' ') + '   (replay, app)');

  console.log('\nper chord: strums judged, clean in the replay, clean in the app');
  Object.entries(perChord).forEach(([key, s]) => {
    console.log(`  ${Music.CHORD_BY_KEY[key].chip.padEnd(12)} ${String(s.strums).padStart(3)} strums · replay ${s.clean} clean · app ${s.appClean} clean`);
  });
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('usage: node tools/chord_replay.js <fretwise-chords-*.wav> [...]');
  process.exit(1);
}
files.forEach(replay);
