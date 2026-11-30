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
const fs = require('fs');
const path = require('path');
const Music = require('../music.js');

function readDebugWav(file) {
  const bytes = fs.readFileSync(file);
  let pos = 12, fmt = null, data = null, info = null;
  while (pos < bytes.length - 8) {
    const id = bytes.toString('ascii', pos, pos + 4), size = bytes.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { rate: bytes.readUInt32LE(pos + 12), bits: bytes.readUInt16LE(pos + 22) };
    if (id === 'fwdb') info = JSON.parse(bytes.toString('utf8', pos + 8, pos + 8 + size));
    if (id === 'data') data = bytes.subarray(pos + 8, pos + 8 + Math.min(size, bytes.length - pos - 8));
    pos += 8 + size + (size & 1);
  }
  if (!fmt || !data || !info) throw new Error('not a Fretwise debug recording: ' + file);
  const x = new Float32Array(data.length / 2);
  for (let i = 0; i < x.length; i++) x[i] = data.readInt16LE(i * 2) / 32768;
  return { x, rate: fmt.rate, info };
}

const ms = seconds => (seconds == null ? '   –' : String(Math.round(seconds * 1000)).padStart(4));
const median = values => {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
};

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

  // Count-in clicks, measured again from the audio.
  const listen = Math.min(0.6, info.beat - 0.03);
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
  const detector = Music.createOnsetDetector(rate, { refractory: Math.min(0.3, Math.max(0.09, info.eighth * 0.6)), ...tuning });
  const heard = [];
  for (let pos = 0; pos < x.length; pos += 1920) {
    detector.process(x.subarray(pos, pos + 1920)).forEach(o => heard.push({ time: timeOf(o.sample), db: o.db, rise: o.rise }));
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
      `  ${near ? near.rise.toFixed(1).padStart(5) : '     '}  ${slot.result || ''}`);
  });
  // The replay's own strums (with any FRETWISE_* settings), judged the same way.
  const taken = new Set();
  let replayFound = 0, replayExtra = 0;
  const extras = [];
  heard.forEach(h => {
    const index = Math.round((h.time - latency - info.start) / info.eighth);
    if (index < 0 || index >= info.slots.length) return;
    if (info.slots[index].expect === '-' || taken.has(index)) {
      replayExtra++;
      const offset = h.time - latency - (info.start + index * info.eighth);
      extras.push(`${(h.time - info.captureStartTime).toFixed(3)}s (slot ${index}, ${ms(offset).trim()} ms, ${h.db.toFixed(0)} dB, +${h.rise.toFixed(1)})`);
    }
    else {
      taken.add(index);
      replayFound++;
    }
  });
  const expectedStrums = info.slots.filter(slot => slot.expect !== '-').length;
  console.log(`\nreplay detector: ${replayFound}/${expectedStrums} strums found, ${replayExtra} extra ` +
    `(app: ${info.slots.filter(s => s.result && s.expect !== '-' && s.result !== 'miss').length}/${expectedStrums})`);
  if (extras.length) console.log('  extra: ' + extras.join(', '));
  // Coach findings, from the replay's own detection judged like the app does it.
  const judgedSlots = info.slots.map(slot => ({ expect: slot.expect, result: null, offset: 0 }));
  heard.forEach(h => {
    const position = (h.time - latency - info.start) / info.eighth;
    const index = Math.round(position);
    if (index < 0 || index >= judgedSlots.length) return;
    const slot = judgedSlots[index];
    if (slot.expect === '-' || slot.result) {
      if (slot.expect === '-') slot.result = 'extra';
      return;
    }
    slot.offset = (position - index) * info.eighth;
    slot.result = Music.classifyOffset(slot.offset, info.eighth);
  });
  judgedSlots.forEach(slot => {
    if (slot.expect !== '-' && !slot.result) slot.result = 'miss';
  });
  const coach = Music.strumCoach({ pattern: info.pattern, eighth: info.eighth, slots: judgedSlots });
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
