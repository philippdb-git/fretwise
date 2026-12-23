// Replays a strumming debug recording: node tools/strum_replay.js <fretwise-strum-*.wav>
//
// The Strum tab saves these with "Show detection details" on ("Save debug recording" on the
// results screen). The WAV holds everything the mic heard during the session; an extra
// "fwdb" chunk holds what the app measured and decided (JSON).
//
// This prints:
//   - the sound delay: what the app used, and the count-in clicks measured again here
//   - how far the screen was shifted against the audio clock (screenLead)
//   - every slot of the pattern: when the strum was expected, the nearest strum heard,
//     its offset, loudness and the app's verdict
//   - the strums heard again here by the same detector, to check the replay matches the app
//
// FRETWISE_LATENCY_MS=<ms> re-judges with another sound delay. FRETWISE_TABLE=replay fills the
// slot table from the replay's detection instead of the app's. FRETWISE_RISE_DB,
// FRETWISE_OVER_FLOOR_DB and FRETWISE_FLOOR_RISE (dB/s) try other detector settings.
const path = require('path');
const Music = require('../music.js');
const { readWav, describeMic } = require('./wav.js');

function readDebugWav(file) {
  const { x, rate, chunks } = readWav(file);
  if (!chunks.fwdb) throw new Error('not a Fretwise debug recording: ' + file);
  return { x, rate, info: JSON.parse(chunks.fwdb.toString('utf8')) };
}

const ms = seconds => (seconds == null ? '   –' : String(Math.round(seconds * 1000)).padStart(4));
const median = values => (values.length ? Music.median(values) : null);

function replay(file) {
  const { x, rate, info } = readDebugWav(file);
  const timeOf = sample => info.captureStartTime + sample / rate;
  const sampleOf = time => Math.round((time - info.captureStartTime) * rate);
  const latency = process.env.FRETWISE_LATENCY_MS != null ? +process.env.FRETWISE_LATENCY_MS / 1000 : info.latency;

  console.log(`\n=== ${path.basename(file)}`);
  console.log(`${info.kind} · pattern ${info.pattern} · ${info.bpm} BPM · ${info.bars} bars · ` +
    `${(x.length / rate).toFixed(1)} s of audio · sensitivity ${info.sensitivity}`);
  console.log(`delay used ${ms(info.latency)} ms (${info.latencyFrom})` +
    (latency !== info.latency ? `, re-judging with ${ms(latency)} ms` : '') +
    ` · outputLatency ${ms(info.outputLatency)} · baseLatency ${ms(info.baseLatency)}`);
  console.log(describeMic(info));

  // Count-in clicks, measured again from the audio.
  const listen = Math.min(Music.MAX_SOUND_DELAY, info.beat - 0.03);
  const clicks = info.countInClicks.map(click => {
    const from = sampleOf(click.time - 0.02);
    const to = sampleOf(click.time + listen);
    if (from < 0 || to > x.length) return { app: click.delay, here: null };
    const start = Music.findToneStart(x.subarray(from, to), rate, click.freq);
    return { app: click.delay, here: start == null ? null : timeOf(from + start) - click.time };
  });
  console.log('count-in click delays (app / here): ' + clicks.map(c => `${ms(c.app).trim()}/${ms(c.here).trim()}`).join('  '));

  const lead = info.screenLead || [];
  if (lead.length) {
    const sorted = lead.slice().sort((a, b) => a - b);
    console.log(`screen shifted behind the audio clock by ${ms(median(lead)).trim()} ms ` +
      `(range ${ms(sorted[0]).trim()}–${ms(sorted[sorted.length - 1]).trim()}), ` +
      `delay measured from the clicks ${ms(info.latency).trim()} ms`);
  }

  // The same detector over the recorded audio.
  const tuning = {};
  if (process.env.FRETWISE_RISE_DB) tuning.riseDb = +process.env.FRETWISE_RISE_DB;
  if (process.env.FRETWISE_OVER_FLOOR_DB) tuning.overFloorDb = +process.env.FRETWISE_OVER_FLOOR_DB;
  if (process.env.FRETWISE_FLOOR_RISE) tuning.floorRisePerSecond = +process.env.FRETWISE_FLOOR_RISE;
  const detector = Music.createOnsetDetector(rate, { refractory: Music.strumRefractory(info.eighth), ...tuning });
  const heard = [];
  for (let pos = 0; pos < x.length; pos += 1920) {
    detector.process(x.subarray(pos, pos + 1920)).forEach(o => heard.push({ time: timeOf(o.sample), db: o.db, rise: o.rise, weak: o.weak }));
  }
  const appOnsets = info.onsets || [];
  const matched = heard.filter(h => appOnsets.some(a => Math.abs(a.time - h.time) < 0.01)).length;
  console.log(`strums heard: app ${appOnsets.length}, replay ${heard.length}, matching ${matched}`);

  if (info.kind === 'calib') {
    console.log('timing check offsets (ms): ' + (info.calibOffsets || []).map(o => ms(o).trim()).join(' '));
    return;
  }

  // Slot by slot: expected arrival in the recording (click time + delay) against the nearest
  // strum heard. Times are seconds from the start of the recording.
  console.log('\nslot  count  stroke  expected  nearest strum   offset  dB   rise  app verdict');
  const offsets = [];
  info.slots.forEach((slot, i) => {
    const target = info.start + i * info.eighth;
    const near = (process.env.FRETWISE_TABLE === 'replay' ? heard : appOnsets)
      .map(o => ({ ...o, offset: o.time - latency - target }))
      .filter(o => Math.abs(o.offset) < info.eighth / 2)
      .sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset))[0];
    if (slot.expect === '-' && !near) return;
    if (near && slot.expect !== '-') offsets.push(near.offset);
    const count = Music.COUNT_LABELS[i % Music.SLOTS_PER_BAR];
    console.log(
      `${String(i).padStart(4)}  ${count.padStart(5)}  ${slot.expect.padStart(6)}  ${(target + latency - info.captureStartTime).toFixed(3).padStart(8)}s` +
      `  ${near ? (near.time - info.captureStartTime).toFixed(3).padStart(13) + 's' : '            –'}` +
      `  ${near ? ms(near.offset).padStart(6) : '      '}  ${near ? near.db.toFixed(0).padStart(3) : '   '}` +
      `  ${near ? near.rise.toFixed(1).padStart(5) : '     '}  ${slot.result || ''}${near && near.weak ? '  (weak)' : ''}`);
  });
  // The replay's own strums (with any FRETWISE_* settings), judged exactly like the app does.
  const replay = Music.judgeStrums({
    onsets: heard.map(h => h.time),
    expects: info.slots.map(slot => slot.expect),
    start: info.start,
    slotLength: info.eighth,
    soundDelay: latency,
  });
  const expectedStrums = info.slots.filter(slot => slot.expect !== '-').length;
  const replayFound = replay.slots.filter(slot => slot.expect !== '-' && slot.result !== 'miss').length;
  const appFound = info.slots.filter(slot => slot.expect !== '-' && slot.result && slot.result !== 'miss').length;
  console.log(`\nreplay detector: ${replayFound}/${expectedStrums} strums found, ${replay.extras} extra (app: ${appFound}/${expectedStrums})`);
  const coach = Music.strumCoach({ pattern: info.pattern, eighth: info.eighth, slots: replay.slots });
  console.log('\ncoach, per slot: ' + coach.positions
    .filter(p => p.stroke !== '-' || p.hits)
    .map(p => `${Music.COUNT_LABELS[p.i]}${p.stroke}: ${p.offset == null ? '–' : ms(p.offset).trim() + 'ms'} ${p.onTime}/${p.total}` +
      (p.hits ? ` hits ${p.hits}` : ''))
    .join(' | '));
  coach.findings.forEach(f => console.log(`  • ${f.text}\n    tip: ${f.tip}`));
  if (!coach.findings.length) console.log('  (no findings)');

  if (offsets.length) {
    console.log(`\ntypical offset ${ms(median(offsets)).trim()} ms (negative = early), ` +
      `spread ${ms(median(offsets.map(o => Math.abs(o - median(offsets))))).trim()} ms`);
  }
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('usage: node tools/strum_replay.js <fretwise-strum-*.wav> ...');
  process.exit(1);
}
files.forEach(replay);
