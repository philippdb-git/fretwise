// Strum judging and strumming coach tests: node test/strum.test.js
//
// Music.judgeStrums decides on time / early / late / missed / extra for every slot of a
// strumming session; Music.strumCoach turns those results into the findings shown after it.
const Music = require('../music.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

// ---------------------------------------------------------------- on-time window
console.log('On-time window');
check('80 ms at slow tempos (60 BPM, eighth 0.5 s)', Music.onTimeWindow(0.5), 0.08);
check('30% of an eighth at fast tempos (eighth 0.2 s)', near(Music.onTimeWindow(0.2), 0.06), true);
check('right on the beat is on time', Music.classifyOffset(0, 0.5), 'ontime');
check('80 ms early is still on time', Music.classifyOffset(-0.08, 0.5), 'ontime');
check('81 ms early is early', Music.classifyOffset(-0.081, 0.5), 'early');
check('81 ms late is late', Music.classifyOffset(0.081, 0.5), 'late');
check('70 ms late at a fast tempo is late', Music.classifyOffset(0.07, 0.2), 'late');
check('refractory: 0.6 of an eighth', near(Music.strumRefractory(0.25), 0.15), true);
check('refractory: at most 0.3 s', Music.strumRefractory(1), 0.3);
check('refractory: at least 0.09 s', Music.strumRefractory(0.1), 0.09);

// ---------------------------------------------------------------- judgeStrums
console.log('\nJudging strums (eighth 0.5 s, slot 0 at t = 10 s, sound delay 0.15 s)');
const E = 0.5, START = 10, LAT = 0.15;
// A strum `offset` seconds off slot i, as heard (sound delay added).
const at = (i, offset = 0) => START + i * E + offset + LAT;
const judge = (expects, onsets, extra = {}) =>
  Music.judgeStrums({ onsets, expects: expects.split(''), start: START, slotLength: E, soundDelay: LAT, ...extra });
const results = outcome => outcome.slots.map(slot => slot.result);

{
  const out = judge('D-D-', [at(0), at(2, -0.03)]);
  check('strums on the beat are on time', results(out), ['ontime', null, 'ontime', null]);
  check('the sound delay is taken off', near(out.slots[2].offset, -0.03), true);
}
check('early and late strums', results(judge('DDDD', [at(0, -0.12), at(1, 0.12), at(2, 0.2), at(3)])),
  ['early', 'late', 'late', 'ontime']);
check('a strum belongs to the nearest slot', judge('DD', [at(1, -0.2)]).slots.map(s => s.result), ['miss', 'early']);
{
  const out = judge('D-D-', [at(0), at(1, 0.02), at(2)]);
  check('a strum on an empty slot is extra', [results(out), out.extras], [['ontime', 'extra', 'ontime', null], 1]);
}
{
  // Two strums on one slot: the one closer to the beat counts, whichever came first.
  const graze = judge('D---', [at(0, -0.15), at(0, 0.01)]);
  check('two strums on a slot: the closer one counts', [graze.slots[0].result, near(graze.slots[0].offset, 0.01), graze.extras], ['ontime', true, 1]);
  const late = judge('D---', [at(0, 0.01), at(0, 0.2)]);
  check('two strums on a slot: a later, worse one is extra', [late.slots[0].result, near(late.slots[0].offset, 0.01), late.extras], ['ontime', true, 1]);
  check('judged list: one verdict per strum, in order', graze.judged.map(j => j.result), ['extra', 'ontime']);
}
{
  const out = judge('DDDD', [at(0), at(2)]);
  check('strums not heard are missed at the end', [results(out), out.misses], [['ontime', 'miss', 'ontime', 'miss'], 2]);
}
{
  // Slot 1 ends at START + 1.5 E; it counts as missed once the delay and the grace are over.
  const due = START + 1.5 * E + LAT + Music.STRUM_MISS_GRACE;
  check('not missed while its sound could still arrive', judge('DD', [at(0)], { now: due - 0.01 }).slots[1].result, null);
  check('missed once the grace time is over', judge('DD', [at(0)], { now: due + 0.01 }).slots[1].result, 'miss');
}
check('strums before the first slot (count-in) are ignored',
  [results(judge('DD', [at(-2), at(0), at(1)])), judge('DD', [at(-2), at(0), at(1)]).extras], [['ontime', 'ontime'], 0]);
check('strums after the last slot are ignored', judge('DD', [at(0), at(1), at(5)]).extras, 0);
check('no strums at all: every strum missed', judge('D-DU', []).misses, 3);

// ---------------------------------------------------------------- coach
console.log('\nStrumming coach');
// A session of `bars` bars of `pattern`; offsetAt(i, bar) gives each strum's offset (null =
// missed); hitsOn: empty slots where the strings were hit, as {slot, bars}.
function session(pattern, bars, offsetAt, hitsOn = []) {
  const slots = [];
  for (let bar = 0; bar < bars; bar++) {
    pattern.split('').forEach((stroke, i) => {
      if (stroke === '-') {
        const hit = hitsOn.find(h => h.slot === i && bar < h.bars);
        slots.push({ expect: '-', result: hit ? 'extra' : null, offset: 0 });
        return;
      }
      const offset = offsetAt(i, bar);
      if (offset == null) slots.push({ expect: stroke, result: 'miss', offset: 0 });
      else slots.push({ expect: stroke, result: Music.classifyOffset(offset, E), offset });
    });
  }
  return Music.strumCoach({ pattern, eighth: E, slots });
}
const texts = coach => coach.findings.map(f => f.text);
const has = (coach, words) => texts(coach).some(text => text.includes(words));
// Small repeatable jitter (±10 ms), so sessions look like real playing.
const jitter = (i, bar) => (((i * 7 + bar * 13) % 5) - 2) * 0.005;

{
  const steady = session('D-DU-UDU', 8, (i, bar) => jitter(i, bar));
  check('steady playing: no findings', steady.findings, []);
  check('steady playing: one position per slot of the bar', steady.positions.length, 8);
  const p3 = steady.positions[3];
  check('position: strums heard and on time', [p3.total, p3.heard, p3.onTime], [8, 8, 8]);
}
{
  const rush = session('D-D-D-D-', 8, (i, bar) => -0.06 + jitter(i, bar));
  check('every strum early: "you rush"', has(rush, 'Overall you rush'), true);
  check('"you rush" names about 60 ms', has(rush, '60 ms early'), true);
  check('rushing gives the counting tip', rush.findings[0].tip.includes('Count'), true);
  const drag = session('D-D-D-D-', 8, (i, bar) => 0.06 + jitter(i, bar));
  check('every strum late: "you drag"', has(drag, 'Overall you drag'), true);
}
{
  const ups = session('D-DU-UDU', 8, i => ('D-DU-UDU'[i] === 'U' ? -0.07 : 0));
  check('only up-strums early: names the up-strums', has(ups, 'up-strums come about 70 ms early; the down-strums are on time'), true);
}
{
  const faster = session('D-D-D-D-', 8, i => (i >= 4 ? -0.08 : 0));
  check('second half of the bar early: "you speed up"', has(faster, 'You speed up during each bar'), true);
  check('...and starts fresh on the "1"', has(faster, 'start fresh on the "1"'), true);
  check('...without also listing the slots', has(faster, 'Off the beat'), false);
  const slower = session('D-D-D-D-', 8, i => (i >= 4 ? 0.08 : 0));
  check('second half of the bar late: "you slow down"', has(slower, 'You slow down during each bar'), true);
}
{
  const one = session('D-D-D-D-', 8, i => (i === 4 ? -0.07 : 0));
  check('one position off: names it', has(one, 'Off the beat: "3" (70 ms early). The rest is on time.'), true);
  const andAfter = session('D-DU-UDU', 8, i => (i === 5 ? 0.07 : 0));
  check('an up-strum position off: "the & after 3"', has(andAfter, 'the "&" after 3 (70 ms late)'), true);
}
check('under 40 ms off: not mentioned', session('D-D-D-D-', 8, () => -0.035).findings, []);
{
  const updown = session('D-DU-UDU', 8, i => ('D-DU-UDU'[i] === 'U' ? -0.02 : 0.02));
  check('ups and downs 40 ms apart: compared', has(updown, 'Your up-strums come about 20 ms early, your down-strums 20 ms late'), true);
}
{
  const drift = session('D-D-D-D-', 8, (i, bar) => (bar >= 4 ? -0.06 : 0) + jitter(i, bar));
  check('later bars earlier: drift', has(drift, 'In the second half of the session your strums came about 60 ms earlier'), true);
  check('drift needs 4 bars', has(session('D-D-D-D-', 2, (i, bar) => (bar >= 1 ? -0.06 : 0)), 'second half of the session'), false);
}
{
  const touches = session('D-DU-UDU', 8, () => 0, [{ slot: 4, bars: 3 }]);
  check('strings hit on the empty "3": mentioned', has(touches, 'touched the strings on "3" in 3 of 8 bars'), true);
  const once = session('D-DU-UDU', 8, () => 0, [{ slot: 4, bars: 1 }]);
  check('hit once: not mentioned', once.findings, []);
  check('hit once: still counted per position', once.positions[4].hits, 1);
}
{
  const missedUps = session('D-DU-UDU', 8, (i, bar) => ('D-DU-UDU'[i] === 'U' && bar < 3 ? null : 0));
  check('up-strums not heard: mentioned with the tip for ups', has(missedUps, "9 of 24 up-strums weren't heard"), true);
  check('...tip about the thin strings', missedUps.findings.some(f => f.tip.includes('thin strings')), true);
  check('2 misses: not mentioned', session('D-DU-UDU', 8, (i, bar) => (i === 3 && bar < 2 ? null : 0)).findings, []);
}
{
  const scatter = session('D-D-D-D-', 8, (i, bar) => ((i + bar) % 2 ? 0.07 : -0.07));
  check('timing all over the place: "varies a lot"', has(scatter, 'Your timing varies a lot'), true);
}
{
  // Many problems at once: at most 3 findings, the costliest first.
  const messy = session('D-DU-UDU', 8, (i, bar) => {
    if ('D-DU-UDU'[i] === 'U' && bar < 4) return null;
    return (bar >= 4 ? -0.1 : 0) + ((i + bar) % 2 ? 0.06 : -0.06);
  }, [{ slot: 1, bars: 6 }, { slot: 4, bars: 6 }]);
  check('at most 3 findings', messy.findings.length, 3);
  check('every finding has a tip', messy.findings.every(f => f.text && f.tip), true);
}
check('too few strums at a position: no offset judged', session('D-D-D-D-', 2, () => -0.1).positions[0].offset, null);

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
