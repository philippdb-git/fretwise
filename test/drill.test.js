// Metronome drill strum timing tests: node test/drill.test.js
//
// Music.createClickListener measures the phone's sound delay from the count-in clicks;
// Music.createStrumTimer hears and judges the strums over the clicks (drill, songs, Strum tab);
// Music.createSlotJudge decides whose turn a chord is and whether it was clean (drill, songs);
// Music.drillTiming sums up the strum timing around the chord changes.
const Music = require('../music.js');
const { SR, pluck } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}

// ---------------------------------------------------------------- click listener
console.log('Sound delay from the count-in clicks');
// A metronome click as the phone's mic hears it: a short decaying tone.
function clickInto(out, at, freq, amp) {
  for (let i = 0; i < 0.04 * SR && at + i < out.length; i++) {
    const t = i / SR;
    const envelope = t < 0.002 ? t / 0.002 : Math.exp(-(t - 0.002) * 120);
    out[at + i] += amp * envelope * Math.sin(2 * Math.PI * freq * t);
  }
}
// The mic audio of a 4-click count-in (beat `beatDur`, clicks at 4000 then 3200 Hz) heard
// `delay` s late, fed to a listener in 40 ms blocks. Returns every non-null feed() result.
function countIn({ beatDur = 1, delay = 0.13, clicksHeard = [true, true, true, true], strumAt = null, amp = 0.05 }) {
  const listener = Music.createClickListener(SR, beatDur);
  const t0 = 0.4; // AudioContext time of the first click; audio starts at 0
  const out = new Float32Array(Math.round((t0 + 5 * beatDur) * SR));
  for (let i = 0; i < out.length; i++) out[i] = (Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.001; // room noise
  if (strumAt != null) {
    const strum = pluck(Music.chordNotesMidi(Music.CHORD_BY_KEY.G).map(Music.midiToFreq), Math.round(0.8 * SR), 3);
    const at = Math.round(strumAt * SR);
    for (let i = 0; i < strum.length && at + i < out.length; i++) out[at + i] += strum[i] * 0.3;
  }
  for (let b = 0; b < 4; b++) {
    const freq = b === 0 ? 4000 : 3200;
    listener.add(t0 + b * beatDur, freq);
    if (clicksHeard[b]) clickInto(out, Math.round((t0 + b * beatDur + delay) * SR), freq, amp);
  }
  const results = [];
  const block = Math.round(0.04 * SR);
  for (let pos = 0; pos < out.length; pos += block) {
    const data = out.subarray(pos, pos + block);
    const result = listener.feed(data, (pos + data.length) / SR);
    if (result != null) results.push(result);
  }
  return { results, clicks: listener.clicks };
}
{
  const { results, clicks } = countIn({ delay: 0.13 });
  check('a 130 ms delay is measured (to 2 ms)', results.length === 1 && Math.abs(results[0] - 0.13) < 0.002, true);
  check('every click was found', clicks.every(c => c.delay != null), true);
}
{
  const fast = countIn({ beatDur: 0.4, delay: 0.16 });
  check('at 150 BPM too (160 ms)', fast.results.length === 1 && Math.abs(fast.results[0] - 0.16) < 0.002, true);
}
check('one click drowned out: still measured', Math.abs(countIn({ clicksHeard: [true, false, true, true] }).results[0] - 0.13) < 0.002, true);
check('only one click heard: not trusted', countIn({ clicksHeard: [false, false, true, false] }).results, []);
check('headphones (no clicks heard): nothing measured', countIn({ clicksHeard: [false, false, false, false] }).results, []);
check('a strum during the count-in does not spoil it', Math.abs((countIn({ strumAt: 1.5 }).results[0] || 0) - 0.13) < 0.002, true);

// ---------------------------------------------------------------- strum timer
console.log('\nHearing and judging strums over the clicks');
// A session at 60 BPM after a 4-click count-in, heard `delay` s late: strums at the given beats
// (0 = first beat after the count-in), fed in 40 ms blocks. Returns the timer and what it reported.
function session({ expects, beats, delay = 0.13, clicksHeard = true, soundDelay = 0.3, measure = true, slotLength = 1 }) {
  const t0 = 0.4, start = t0 + 4;
  const freqOf = b => (b === 0 ? 4000 : 3200);
  const timer = Music.createStrumTimer({
    sampleRate: SR, start, slotLength, expects: [...expects], soundDelay, beatDur: 1, onTime: 0.15,
    countInClicks: measure ? [0, 1, 2, 3].map(b => ({ time: t0 + b, freq: freqOf(b) })) : [],
  });
  const out = new Float32Array(Math.round((start + expects.length * slotLength + 0.6) * SR));
  for (let i = 0; i < out.length; i++) out[i] = (Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.001;
  if (clicksHeard) for (let b = 0; b < 4; b++) clickInto(out, Math.round((t0 + b + delay) * SR), freqOf(b), 0.05);
  const strum = pluck(Music.chordNotesMidi(Music.CHORD_BY_KEY.G).map(Music.midiToFreq), Math.round(0.8 * SR), 3);
  beats.forEach(beat => {
    const at = Math.round((start + beat + delay) * SR);
    for (let i = 0; i < strum.length && at + i < out.length; i++) out[at + i] += strum[i] * 0.3 * Math.exp(-i / SR * 6);
  });
  const reported = { delays: [], onsets: [], strums: [] };
  const block = Math.round(0.04 * SR);
  for (let pos = 0; pos < out.length; pos += block) {
    const data = out.subarray(pos, pos + block);
    const now = (pos + data.length) / SR;
    const { delay: measured, onsets, strums } = timer.feed(data, now, now);
    if (measured != null) reported.delays.push(measured);
    reported.onsets.push(...onsets);
    reported.strums.push(...strums);
  }
  return { timer, ...reported };
}
{
  const { timer, delays, strums, onsets } = session({ expects: 'DDDD', beats: [0, 1.25, 1.75] });
  check('the delay is reported once and used', [delays.length, timer.soundDelay === delays[0], Math.abs(delays[0] - 0.13) < 0.002], [1, true, true]);
  check('every strum is reported as it is judged', strums.map(s => s.result), ['ontime', 'late', 'early']);
  check('with its time', onsets.map(o => Math.abs(o.time - 0.13 - 4.4 - [0, 1.25, 1.75][onsets.indexOf(o)]) < 0.03), [true, true, true]);
  timer.judge(Infinity);
  check('at the end the last one was not heard', [timer.timing.slots.map(s => s.result), timer.timing.misses], [['ontime', 'late', 'early', 'miss'], 1]);
}
{
  const { timer, delays, strums } = session({ expects: 'DD', beats: [0, 1], clicksHeard: false, soundDelay: 0.13 });
  check('clicks not heard: the saved delay stays', [delays, timer.soundDelay, strums.map(s => s.result)], [[], 0.13, ['ontime', 'ontime']]);
}
{
  const { strums } = session({ expects: 'D-D-', beats: [0, 0.5, 1], slotLength: 0.5 });
  check('a strum on an empty slot is extra', strums.map(s => s.result), ['ontime', 'extra', 'ontime']);
}
{
  const { delays, onsets, strums } = session({ expects: '', beats: [-2, -1], measure: false });
  check('nothing to judge (timing check): strums are only heard', [delays, onsets.length >= 2, strums], [[], true, []]);
}

// ---------------------------------------------------------------- drill timing summary
console.log('\nStrum timing summary (60 BPM, 4 beats per chord, 16 chords)');
const BEAT = 1, START = 10, LAT = 0.12;
// A drill where offsetAt(chord, beat) gives each strum's offset (null = no strum).
function drill(offsetAt, { beats = 4, rounds = 16, order } = {}) {
  order = order || Array.from({ length: rounds }, (_, c) => ['G', 'C', 'D'][c % 3]);
  const onsets = [];
  for (let c = 0; c < rounds; c++) {
    for (let b = 0; b < beats; b++) {
      const offset = offsetAt(c, b);
      if (offset != null) onsets.push(START + (c * beats + b) * BEAT + offset + LAT);
    }
  }
  const judged = Music.judgeStrums({ onsets, expects: new Array(rounds * beats).fill('D'), start: START, slotLength: BEAT, soundDelay: LAT });
  return Music.drillTiming({ slots: judged.slots, beats, order });
}
const texts = summary => summary.findings.map(f => f.text);
const has = (summary, words) => texts(summary).some(text => text.includes(words));
const jitter = (c, b) => (((c * 7 + b * 13) % 5) - 2) * 0.005; // ±10 ms, repeatable

{
  const steady = drill((c, b) => jitter(c, b));
  check('steady: every strum on time', [steady.onTime, steady.total], [64, 64]);
  check('steady: no findings', steady.findings, []);
  check('steady: 15 changes (the first chord is no change)', steady.changes, 15);
  check('steady: change and other strums on the beat', Math.abs(steady.changeOffset) < 0.011 && Math.abs(steady.otherOffset) < 0.011, true);
}
{
  const late = drill((c, b) => (c > 0 && b === 0 ? 0.14 : 0) + jitter(c, b));
  check('change strum 140 ms late: named', has(late, 'Your first strum after a change comes about 140 ms late (your other strums: on the beat)'), true);
  check('...the tip is about moving early', late.findings[0].tip.startsWith('Start moving to the next chord'), true);
  check('...and it is the first finding', late.findings[0].text.startsWith('Your first strum after a change'), true);
  check('...counted late, not as extra strums', late.onTime, 64 - 15);
}
{
  const veryLate = drill((c, b) => (c > 0 && b === 0 ? 0.3 : 0));
  check('300 ms late still counts as late (nearest click)', [veryLate.missed, Math.round(veryLate.changeOffset * 1000)], [0, 300]);
}
{
  const early = drill((c, b) => (c > 0 && b === 0 ? -0.1 : 0));
  check('change strum early: rushing into the new chord', has(early, 'comes about 100 ms early'), true);
  check('...tip: wait for the click', early.findings[0].tip.startsWith('Wait for the click'), true);
}
{
  const firstOnly = drill((c, b) => (c === 0 && b === 0 ? 0.15 : 0));
  check('a late very first strum is not a change problem', firstOnly.findings, []);
}
{
  const skipped = drill((c, b) => (c > 0 && b === 0 && c <= 6 ? null : 0));
  check('skipped change strums: counted', has(skipped, 'You skipped the first strum after the change in 6 of 15 changes'), true);
  check('...with the keep-the-beat tip', skipped.findings.some(f => f.tip.includes('keeping the beat matters more')), true);
  check('2 skipped: not mentioned', drill((c, b) => (c > 0 && b === 0 && c <= 2 ? null : 0)).findings, []);
}
{
  const rushedLast = drill((c, b) => (b === 3 && c < 15 ? -0.09 : 0));
  check('last strum before a change early: named', has(rushedLast, 'Your last strum before a change comes about 90 ms early'), true);
  const droppedLast = drill((c, b) => (b === 3 && c < 6 ? null : 0));
  check('last strum before a change left out: named', has(droppedLast, 'You left out the last strum before a change in 6 of 15 changes'), true);
}
{
  const drag = drill(() => 0.07);
  check('everything late: "you drag"', has(drag, 'Overall you drag: your strums come about 70 ms late'), true);
  check('...not blamed on the changes', has(drag, 'first strum after a change'), false);
  const rush = drill(() => -0.07);
  check('everything early: "you rush"', has(rush, 'Overall you rush'), true);
}
{
  // Irregular scatter of up to ±200 ms, the same everywhere in the bar.
  const uneven = drill((c, b) => (((c * 37 + b * 17) % 9) - 4) * 0.05);
  check('scattered timing: "varies a lot"', has(uneven, 'Your timing varies a lot'), true);
}
{
  // Changes to C are slow (180 ms), the others 40 ms late.
  const order = Array.from({ length: 16 }, (_, c) => ['G', 'C', 'D'][c % 3]);
  const hard = drill((c, b) => (c > 0 && b === 0 ? (order[c] === 'C' ? 0.18 : 0.04) : 0), { order });
  check('the hardest change is found', hard.hardest && [hard.hardest.from, hard.hardest.to, Math.round(hard.hardest.offset * 1000)], ['G', 'C', 180]);
  check('no hardest change when all are alike', drill((c, b) => (c > 0 && b === 0 ? 0.1 : 0)).hardest, null);
}
{
  const two = drill((c, b) => (c > 0 && b === 0 ? 0.12 : 0), { beats: 2, rounds: 16 });
  check('2 beats per chord works too', has(two, 'first strum after a change comes about 120 ms late'), true);
}
{
  const messy = drill((c, b) => {
    if (b === 0 && c > 0 && c < 8) return null;
    if (b === 3 && c < 8) return null;
    return (b === 0 ? 0.15 : 0) + ((c + b) % 2 ? 0.06 : -0.06);
  });
  check('many problems: at most 3 findings', messy.findings.length, 3);
  check('...each with a tip', messy.findings.every(f => f.text && f.tip), true);
}
check('nothing heard: no strums on time, all missed', (s => [s.onTime, s.missed])(drill(() => null)), [0, 64]);

{
  // Lenient timing (v31): the drill's on-time window is ±150 ms at slow tempos.
  check('drill window: ±150 ms at 60 BPM, a quarter beat at 150 BPM', [Music.drillOnTimeWindow(1), Music.drillOnTimeWindow(0.4)], [0.15, 0.1]);
  const onsets = [10.12 + 0.13, 11.12 - 0.12, 12.12 + 0.2];
  const judged = Music.judgeStrums({ onsets, expects: ['D', 'D', 'D'], start: 10, slotLength: 1, soundDelay: 0.12, onTime: Music.drillOnTimeWindow(1) });
  check('130 ms late and 120 ms early count as on time, 200 ms late does not', judged.slots.map(s => s.result), ['ontime', 'ontime', 'late']);
  const slight = drill((c, b) => (c > 0 && b === 0 ? 0.06 : 0));
  check('change strums 60 ms late: not worth a finding any more', slight.findings, []);
}

// ---------------------------------------------------------------- chords in time
// 60 BPM, first chord at 14 s, the sound 0.3 s behind: G for 4 beats, D for 2, a rest for 2, G for 4.
console.log('\nChords in time (drill and songs)');
{
  const SLOTS = [{ key: 'G', start: 0, beats: 4 }, { key: 'D', start: 4, beats: 2 }, { key: null, start: 6, beats: 2 }, { key: 'G', start: 8, beats: 4 }];
  const CHORDS = { G: { name: 'the G to hear' }, D: { name: 'the D to hear' } };
  const DELAY = 0.3;
  // A strum judge that calls everything clean from `cleanFrom` on, and notes what it was asked.
  const setUp = (cleanFrom = Infinity) => {
    const log = [];
    const judge = {
      reset: () => log.push('reset'),
      feed: (frame, chord) => {
        log.push(chord.name);
        return frame.quiet ? null : { clean: frame.time >= cleanFrom };
      },
    };
    return { log, slotJudge: Music.createSlotJudge({ slots: SLOTS, chords: CHORDS, start: 14, beatDur: 1, judge }) };
  };
  const at = (slotJudge, time, extra) => {
    const heard = slotJudge.feed({ time, ...extra }, DELAY);
    return heard && [heard.slot, heard.key, heard.first, heard.clean];
  };

  const { slotJudge: turns, log } = setUp();
  check('count-in: nothing to judge', at(turns, 13.5), null);
  check('just before the first chord, allowing for the delay', at(turns, 14.2), null);
  check('the first chord starts', at(turns, 14.4), [0, 'G', true, false]);
  check('...and goes on', at(turns, 15), [0, 'G', false, false]);
  check('quiet: not clean', at(turns, 15.1, { quiet: true }), [0, 'G', false, false]);
  check('its sound still arrives after the next chord began', at(turns, 18.2), [0, 'G', false, false]);
  check('the next chord', at(turns, 18.4), [1, 'D', true, false]);
  check('a rest: nothing to judge', at(turns, 20.5), null);
  check('the last chord', at(turns, 22.4), [3, 'G', true, false]);
  check('after the end: nothing to judge', at(turns, 26.4), null);
  check('the judge starts afresh for every chord and hears the right one', log,
    ['reset', 'the G to hear', 'the G to hear', 'the G to hear', 'the G to hear', 'reset', 'the D to hear', 'reset', 'the G to hear']);

  const { slotJudge: played, log: playedLog } = setUp(15);
  at(played, 14.5);
  check('a clean strum', at(played, 15), [0, 'G', false, true]);
  check('...is counted once: the rest of the slot is not judged', at(played, 16), null);
  check('...and its ringing strum is dropped', playedLog, ['reset', 'the G to hear', 'the G to hear', 'reset']);
  check('results so far', played.results, [true, null, null, null]);

  const { slotJudge: late } = setUp(18.4);
  check('a longer delay counts the same moment for the chord before', late.feed({ time: 18.4 }, 0.5).slot, 0);

  const { slotJudge: missed } = setUp();
  check('nothing missed during the count-in', missed.close(12, DELAY), []);
  check('a chord is open until its sound was analysed', missed.close(18.2, DELAY), []);
  check('then it counts as missed, once', [missed.close(18.31, DELAY), missed.close(18.5, DELAY)], [[0], []]);
  check('a rest is never missed', [missed.close(100, DELAY), missed.results], [[1, 3], [false, false, null, false]]);
  check('a missed chord is not judged any more', at(missed, 15), null);
  const { slotJudge: good } = setUp(0);
  at(good, 14.4);
  check('a clean chord is not missed later', [good.close(100, DELAY), good.results], [[1, 3], [true, false, null, false]]);
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
