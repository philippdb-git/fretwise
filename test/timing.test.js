// Session timing tests: node test/timing.test.js
//
// The phone's sound delay, the time the screen shows (heardTimeFrom), and where the
// metronome drill and the strumming screen are at a given moment.
const Music = require('../music.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;
const MAX = Music.MAX_SOUND_DELAY;

// ---------------------------------------------------------------- sound delay
console.log('Sound delay');
check('a normal delay is kept', Music.saneDelay(0.13), 0.13);
check('nonsense (minutes) is capped', Music.saneDelay(282), MAX);
check('negative becomes 0', Music.saneDelay(-0.2), 0);
check('NaN becomes 0', Music.saneDelay(NaN), 0);
check('undefined becomes 0', Music.saneDelay(undefined), 0);
check('the saved measurement is used', Music.soundDelayFrom({ saved: 0.14, outputLatency: 0.02, baseLatency: 0.005 }), 0.14);
check('a saved delay of 0 is used (not the guess)', Music.soundDelayFrom({ saved: 0, outputLatency: 0.02, baseLatency: 0.005 }), 0);
check('no measurement: guess from the browser + 20 ms', near(Music.soundDelayFrom({ saved: null, outputLatency: 0.025, baseLatency: 0.005 }), 0.05), true);
check('a nonsense saved value is capped', Music.soundDelayFrom({ saved: 300 }), MAX);
check('a nonsense browser value is capped', Music.soundDelayFrom({ saved: null, outputLatency: 282, baseLatency: 0 }), MAX);

console.log('\nCount-in clicks');
check('four agreeing clicks: their mean', near(Music.clickDelayFrom([0.160, 0.161, 0.161, 0.162]), 0.161), true);
check('an odd click is left out', near(Music.clickDelayFrom([0.117, 0.117, 0.117, 0.157]), 0.117), true);
check('clicks not found are left out', near(Music.clickDelayFrom([null, 0.13, null, 0.132]), 0.131), true);
check('one click is not enough', Music.clickDelayFrom([null, 0.13, null, null]), null);
check('clicks that disagree are not trusted', Music.clickDelayFrom([0.1, 0.2, 0.3, 0.4]), null);
check('no clicks found', Music.clickDelayFrom([null, null, null, null]), null);
check('impossible delays are left out', Music.clickDelayFrom([-0.01, 0.9, 0.12, 0.121]) != null, true);

console.log('\nTiming check (strum on 8 clicks)');
{
  const good = Music.calibrationResult([0.13, 0.14, 0.12, 0.13, 0.15, 0.13, 0.14, 0.12]);
  check('steady strums: delay is their median', [good.ok, near(good.latency, 0.13), good.uneven], [true, true, false]);
  const missing = Music.calibrationResult([0.13, null, 0.14, null, 0.13, null, 0.12, null]);
  check('4 of 8 heard: too few', [missing.ok, missing.reason, missing.heard], [false, 'few', 4]);
  check('5 of 8 heard: enough', Music.calibrationResult([0.13, null, 0.14, null, 0.13, 0.13, 0.12, null]).ok, true);
  const uneven = Music.calibrationResult([0.0, 0.3, 0.05, 0.25, 0.1, 0.2, 0.02, 0.28]);
  check('scattered strums: ok but uneven', [uneven.ok, uneven.uneven], [true, true]);
  check('strums long before the clicks: odd', Music.calibrationResult(Array(8).fill(-0.2)).reason, 'odd');
  check('strums far after the clicks: odd', Music.calibrationResult(Array(8).fill(0.8)).reason, 'odd');
  check('slightly early strums give a delay of 0, not negative', Music.calibrationResult(Array(8).fill(-0.02)).latency, 0);
}

// ---------------------------------------------------------------- heard time
console.log('\nHeard time (what the screen follows)');
{
  const base = { currentTime: 100, outputLatency: 0.025, baseLatency: 0.005, stamp: null, perfNow: 0, measuredDelay: null };
  check('no timestamp: the clock minus the output delay', near(Music.heardTimeFrom(base), 99.975), true);
  check('no output delay reported: the base delay', near(Music.heardTimeFrom({ ...base, outputLatency: 0 }), 99.995), true);
  check('a measured delay shifts the screen at least that much (minus the mic part)',
    near(Music.heardTimeFrom({ ...base, measuredDelay: 0.15 }), 100 - (0.15 - Music.TYPICAL_MIC_DELAY)), true);
  const stamp = { contextTime: 99.9, performanceTime: 5000 };
  check('with a timestamp: the time it reports, moved on to now',
    near(Music.heardTimeFrom({ ...base, stamp, perfNow: 5050 }), 99.95), true);
  check('...but at least the measured delay behind the clock',
    near(Music.heardTimeFrom({ ...base, stamp, perfNow: 5050, measuredDelay: 0.15 }), 99.88), true);
  check('a timestamp ahead of the clock is ignored',
    near(Music.heardTimeFrom({ ...base, stamp: { contextTime: 100.2, performanceTime: 5000 }, perfNow: 5000 }), 99.975), true);
  check('a stale timestamp (over 0.5 s behind) is ignored',
    near(Music.heardTimeFrom({ ...base, stamp: { contextTime: 90, performanceTime: 5000 }, perfNow: 5000 }), 99.975), true);
  check('an empty timestamp (audio just resumed) is ignored',
    near(Music.heardTimeFrom({ ...base, stamp: { contextTime: 0, performanceTime: 0 }, perfNow: 5000 }), 99.975), true);
  // The "Get ready… 286" bug: a phone reporting an output delay of minutes.
  const crazy = Music.heardTimeFrom({ ...base, outputLatency: 282, stamp: { contextTime: 0, performanceTime: 0 } });
  check('an output delay of minutes moves the screen at most 0.6 s', crazy >= 100 - MAX && crazy <= 100, true);
  const crazyMeasured = Music.heardTimeFrom({ ...base, measuredDelay: 300 });
  check('a measured delay of minutes moves the screen at most 0.6 s', crazyMeasured >= 100 - MAX, true);
  check('heard time is never ahead of the clock', Music.heardTimeFrom({ ...base, outputLatency: -5 }) <= 100, true);
}

// ---------------------------------------------------------------- metronome drill
console.log('\nMetronome drill (60 BPM, 4 beats per chord, 4-beat count-in, 8 chords, first beat at 10 s)');
const drill = { t0: 10, beatDur: 1, countIn: 4, beats: 4, rounds: 8, lag: 0.3 };
const pos = time => Music.metroPosition({ ...drill, time });
check('before the first click is heard: "Get ready… 4", not 5', [pos(9.7).inCountIn, pos(9.7).countLeft], [true, 4]);
check('on the first count-in beat: 4 to go', [pos(10).countLeft, pos(10).beatInBar], [4, 0]);
check('second count-in beat: 3 to go', [pos(11.5).countLeft, pos(11.5).beatInBar], [3, 1]);
check('last count-in beat: 1 to go', pos(13.2).countLeft, 1);
check('count-in over: chord 1, beat 1', [pos(14).inCountIn, pos(14).slot, pos(14).beatInBar], [false, 0, 0]);
check('beat 3 of chord 2', [pos(20.5).slot, pos(20.5).beatInBar], [1, 2]);
check('after the last chord: slot past the end', pos(46).slot, 8);
check('before the first beat no beat dot is lit (beat < 0)', pos(9.7).beat < 0, true);
// A clock 282 s behind (the bug) would show "Get ready… 286"; with the capped heard time it can't.
{
  const shown = Music.heardTimeFrom({ currentTime: 10.0, outputLatency: 282, baseLatency: 0, stamp: null, perfNow: 0, measuredDelay: 0.15 });
  check('the "Get ready… 286" case now counts normally', pos(shown).countLeft <= 5, true);
}
const soundSlot = time => Music.metroSlotOfSound({ ...drill, time });
check('sound during the count-in belongs to no chord', soundSlot(13.5), -1);
check('sound is matched to its chord after the delay: just before chord 1', soundSlot(14.2), -1);
check('sound of chord 1', soundSlot(14.4), 0);
check('sound of chord 2 arrives after chord 2 started', soundSlot(18.1), 0);
check('sound of chord 2', soundSlot(18.4), 1);
check('sound after the last chord belongs to none', soundSlot(47), -1);
const over = time => Music.metroSlotsOver({ ...drill, time });
check('no chord over during the count-in', over(12), 0);
check('chord 1 not over until its sound was analysed', over(18.2), 0);
check('chord 1 over after that', over(18.31), 1);
check('all 8 over at the end, never more', [over(46.4), over(100)], [8, 8]);

// ---------------------------------------------------------------- strumming screen
console.log('\nStrumming screen (60 BPM: beat 1 s, eighth 0.5 s, first slot at 14 s, 2 bars)');
const strumAt = time => Music.strumScreen({ time, start: 14, beat: 1, eighth: 0.5, bars: 2 });
check('count-in: beats to go', [strumAt(10).countLeft, strumAt(12.5).countLeft, strumAt(13.9).countLeft], [4, 2, 1]);
check('before the first click is heard: 4, not 5', Music.strumScreen({ time: 9.6, start: 14, beat: 1, eighth: 0.5, bars: 2, countIn: 4 }).countLeft, 4);
check('first slot lights up exactly when its click is heard', [strumAt(14).countLeft, strumAt(14).slot, strumAt(14).bar], [0, 0, 0]);
check('a slot stays lit until the next one starts (not half an eighth early)', [strumAt(14.49).slot, strumAt(14.5).slot], [0, 1]);
check('second bar', [strumAt(18.2).slot, strumAt(18.2).bar], [8, 1]);
check('after the end the bar stays the last one', strumAt(30).bar, 1);

console.log('\nSample stream (joining overlapping snapshots)');
{
  const RATE = 48000, SIZE = 16384, BLOCK = 128;
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sound = Float32Array.from({ length: 4 * RATE }, (_, i) => 0.3 * Math.sin(i * 0.0165) * Math.exp(-i / 60000) + 0.002 * (random() - 0.5));
  // Reads `signal` as the app does, about every 40 ms; skews: how many blocks the clock is off.
  const read = (signal, skews, stream = Music.createSampleStream(RATE)) => {
    const parts = [];
    let first = null, last = 0;
    for (let at = SIZE; at < signal.length; at += 1920 + Math.floor(random() * 400)) {
      const end = at - at % BLOCK;
      const skew = BLOCK * skews[Math.floor(random() * skews.length)];
      parts.push(stream.next(signal.subarray(end - SIZE, end), (end + skew) / RATE));
      if (first == null) first = end;
      last = end;
    }
    const out = Float32Array.from(parts.flatMap(part => [...part]));
    return { out, expected: signal.subarray(first, last), corrected: stream.corrected };
  };
  const same = ({ out, expected }) => out.length === expected.length && out.every((v, i) => v === expected[i]);
  const exact = read(sound, [0]);
  check('clock and sound agree: the original, nothing corrected', [same(exact), exact.corrected], [true, 0]);
  const skewed = read(sound, [0, 0, 0, 1, -1, 2, -2]);
  check('the clock is off by 1-2 blocks now and then: still the original', [same(skewed), skewed.corrected > 10], [true, true]);
  const silent = read(new Float32Array(2 * RATE), [0]);
  check('digital silence: as many samples as the clock says', [same(silent), silent.corrected], [true, 0]);

  const stream = Music.createSampleStream(RATE);
  const snapshot = end => sound.subarray(end - SIZE, end);
  check('the first snapshot gives no samples', stream.next(snapshot(SIZE), 1).length, 0);
  check('the same snapshot again gives none', stream.next(snapshot(SIZE), 1).length, 0);
  check('...even when the clock went on', stream.next(snapshot(SIZE), 1 + BLOCK / RATE).length, 0);
  check('a pause longer than a snapshot: the whole snapshot', stream.next(snapshot(SIZE * 4), 3).length, SIZE);
  stream.reset();
  check('after a reset it starts afresh', stream.next(snapshot(SIZE * 5), 4).length, 0);
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
