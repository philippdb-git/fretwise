// Riffs: node test/riffs.test.js
//
// Reading tab (our own format and normal tab), following the notes on synthetic sound and on
// the real recordings (skipped where recordings/ is missing), and the summary.
const fs = require('fs');
const path = require('path');
const Music = require('../music.js');
const Riffs = require('../riffs.js');
const Songs = require('../songs.js');
const { readWav } = require('../tools/wav.js');
const { SR, pluck } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}
const parse = text => Songs.parseSongs('title: T\n' + text)[0];
const riffOf = text => parse(text).sections[0].riff;
const plain = riff => riff.notes.map(n => `${'EADGBe'[n.string]}${n.fret}`).join(' ');

// ---------------------------------------------------------------- tab
console.log('Reading tab');
const counted = parse(`[Riff] x4
    1  e  &  a  2  e  &  a  3  e  &  a  4  e  &  a
A | 7  .  .  .  .  .  7  .  10 .  .  7  .  .  5  .  |
A | 3  .  .  .  .  .  .  .  2  .  .  .  .  .  .  .  |`);
const riff = counted.sections[0].riff;
check('no mistakes', counted.errors, []);
check('notes in order', plain(riff), 'A7 A7 A10 A7 A5 A3 A2');
check('beats, over two bars', [riff.timed, riff.notes.map(n => n.at)], [true, [0, 1.5, 2, 2.75, 3.5, 4, 6]]);
const two = riffOf('    1 & 2 & 3 & 4 &\nA | . . . . 2 . . . |\nE | 0 . 3 . . . 0 . |');
check('two strings', [plain(two), two.notes.map(n => n.at)], ['E0 E3 A2 E0', [0, 1, 2, 3]]);
const normal = parse(`[Intro]
e|-----------------|
B|-----------------|
G|-----------------|
D|---------2-------|
A|-0-2-3h5---5/7~--|
E|---------------3-|  x2

e|--0--|
B|-----|
G|-----|
D|-----|
A|-----|
E|-----|`);
check('normal tab with six strings and two rows', [normal.errors, plain(normal.sections[0].riff), normal.sections[0].riff.timed], [[], 'A0 A2 A3 A5 D2 A5 A7 E3 e0', false]);
check('both E strings written E, or all lower case', [
  plain(riffOf('E|--0--\nB|-----\nG|-----\nD|-----\nA|-----\nE|0----')), plain(riffOf('e|--0--\nb|-----\ng|-----\nd|-----\na|-----\ne|0----'))], ['E0 e0', 'E0 e0']);
check('bends, releases and tied notes are not picked notes', plain(riffOf('G|-7b9r7-(7)-5-|')), 'G7 G5');
check('tab without a section header', parse('A| 0 2 |').sections[0].name, 'Riff');
check('counts that do not line up: still fine, only without rhythm', (r => [plain(r), r.timed])(riffOf('  1 2 3 4\nA|-0---2|')), ['A0 A2', false]);
const mistakes = text => parse(text).errors.map(e => `${e.line}: ${e.message.slice(0, 30)}`);
const picked = riffOf('e|-------|\nB|-1---1-|\nG|-0---0-|\nD|---2---|\nA|3--------|');
check('notes in one column are one step', [plain(picked), picked.steps], ['A3 G0 B1 D2 G0 B1', [[0], [1, 2], [3], [4, 5]]]);
check('a two-digit fret above a one-digit one, a column apart', riffOf('B|-10--|\nG|--9--|\nD|----7|').steps, [[0, 1], [2]]);
check('...together under the counts', (r => [r.timed, r.notes.map(n => n.at)])(riffOf('   1 & 2 &\nB| 1 . 1 . |\nA| 3 . . 3 |')), [true, [0, 0, 1, 1.5]]);
check('one note at a time: a step per note', riff.steps, [[0], [1], [2], [3], [4], [5], [6]]);
check('fret too high', mistakes('A|-57-|'), ['2: There is no fret 57.']);
check('tab without notes', mistakes('A|----|'), ['2: There are no notes in this tab']);
check('chords and tab in one section', mistakes('[V]\n| G |\nA|-0-|'), ['4: "V" has chords and tab. Put th']);
const mixed = parse('[Riff]\nA|-0-|\n[Verse]\n| G | D |\n[Riff]\n[Verse]');
check('riffs and chords in one song', [mixed.errors, Songs.songParts(mixed).map(p => p.name), Songs.songRiffs(mixed).map(r => [r.name, r.index])], [[], ['Verse'], [['Riff', 0]]]);
check('...the play-along leaves the riffs out', Songs.songSlots(mixed).map(s => s.key).join(' '), 'G D G D');

// Pasted tab as found in the wild.
const read = text => { const s = parse(text); return s.errors.length ? s.errors.map(e => `${e.line}: ${e.message.slice(0, 26)}`) : [plain(s.sections[0].riff), s.ignored]; };
check('repeat marks and remarks behind the last bar line are not notes',
  ['| (x2)', '| 2x', '|x2|', '| (play 2 times)', '| x4 times', '| Riff 1', '  x3', ''].map(end => read('A|-0-3-' + end)[0]), new Array(8).fill('A0 A3'));
check('...but an unclosed last bar is', read('A|-0-3-|-5-7-')[0], 'A0 A3 A5 A7');
check('drop D is refused, not misread', read('e|---|\nB|---|\nG|---|\nD|---|\nA|--3|\nD|0--|'), ['7: This tab is for another tu']);
check('so are flat tunings', [read('Eb|-0-|\nBb|---|')[0], read('Tuning: D A D G A D\nA|-0-|')[0]], ['2: This tab is for another tu', '2: This tab is for another tu']);
check('standard tuning may be written down', read('Tuning: Standard\nA|-0-|'), ['A0', 1]);
check('an empty line starts the next row', read('A|-0---3---|\n\nE|---3---1-|')[0], 'A0 A3 E3 E1');
check('text around the tab is left out', read('Intro:\n   Em      G\nA|-0-2-|\nPM----|\nlet ring\n\nE|-3-0-|'), ['A0 A2 E3 E0', 3]);
check('...but never a line that may hold notes', read('A|-0-2-|\nE  0 . 3 . 5'), ['3: Can\'t read "E  0 . 3 . 5".']);
check('chords next to a riff are still checked', parse('[Riff]\nA|-0-|\n[V]\n| Q |').errors.map(e => e.line), [5]);
check('labels like "e-|" and "A:"', [read('e-|-0-|')[0], read('A:-0-2-|')[0]], ['e0', 'A0 A2']);
check('E right above B is the high E', read('E|-3-|\nB|---|')[0], 'e3');
const beats = text => (r => [r.timed, r.notes.map(n => n.at)])(riffOf(text));
check('a pickup before the first 1', beats('   4 & 1 & 2 &\nA| 0 2 3 5     |'), [true, [3, 3.5, 4, 4.5]]);
check('counts that go past the bar: order only', beats('   1 2 3 4 5 6 7 8\nA| 0 . 2 . 3 . 5 .|'), [false, [null, null, null, null]]);
check('a repeat mark behind the counts', beats('   1 2 3 4   x2\nA| 0 2 3 5 |')[0], true);
const ordered = parse('[A]\nA|-0-|\n[B] x2\nA|-2-|\n[C]\n| G |\n[A]');
check('the whole song: every riff in order, with repeats', Songs.riffOrder(ordered).map(r => [r.name, r.riff.notes[0].fret]), [['A', 0], ['B', 2], ['B', 2], ['A', 0]]);
check('a section called like the whole song gets another name', Songs.songRiffs(parse('[Whole song]\nA|-0-|')).map(r => r.name), ['Whole song (section)']);
check('only some sections: each once', Songs.riffOrder(ordered, [0, 1]).map(r => r.name), ['A', 'B']);
check('two riffs of one name get their own names', Songs.songRiffs(parse('[Riff]\nA|-0-|\n[Riff]\nA|-2-|\n[Riff]')).map(r => r.name), ['Riff', 'Riff 2']);
check('names', [Riffs.midiName(Riffs.noteMidi(riff.notes[2])), Riffs.midiName(Riffs.noteMidi(riff.notes[2], 2)), Riffs.notePlace(riff.notes[2]), Riffs.notePlace(two.notes[0])],
  ['G', 'A', 'A string, fret 10', 'open low E string']);

// ---------------------------------------------------------------- drawing
console.log('\nWhere the notes are drawn');
const layout = r => Riffs.tabLayout(r).map(row => row.notes.map(n => n.index).join(','));
check('a bar per row', layout(riff), ['0,1,2,3,4', '5,6']);
check('counts at each half beat', Riffs.tabLayout(riff)[1].counts.map(c => c.text).join(' '), '1 & 2 & 3 & 4 &');
check('a note stands under its count', (row => row.notes[2].x === row.counts[4].x)(Riffs.tabLayout(riff)[0]), true);
const sixteenths = riffOf('    1 e & a 2 e & a 3 e & a 4 e & a\nA | 0 2 3 . . . . . 5 . . . . . . 7 |');
check('sixteenths in a row: half a bar per row', [layout(sixteenths), Riffs.tabLayout(sixteenths).map(r => r.bar)], [['0,1,2', '3,4'], [true, false]]);
const waltz = parse('time: 3/4\n    1 e & a 2 e & a 3 e & a\nA | 0 2 . . . . . . 3 . . . |').sections[0].riff;
check('...in 3/4: two beats and one', Riffs.tabLayout(waltz).map(r => r.counts.map(c => c.text).join('')), ['1&2&', '3&']);
check('without rhythm: evenly spaced, rows of similar length', Riffs.tabLayout(riffOf('A|-0-1-2-3-4-5-6-7-8-|')).map(r => r.notes.length), [5, 4]);
check('notes of a step are drawn above each other', Riffs.tabLayout(picked)[0].notes.map(n => n.x), [0.125, 0.375, 0.375, 0.625, 0.875, 0.875]);
check('bar lines only where bars start and end', Riffs.tabLayout(sixteenths).map(r => [r.bar, r.end]), [[true, false], [false, true]]);
check('every note is drawn once, inside the row', [riff, two, sixteenths, waltz, normal.sections[0].riff].every(r => {
  const all = Riffs.tabLayout(r).flatMap(row => row.notes);
  return all.length === r.notes.length && all.every((n, i) => n.index === i && n.x > 0 && n.x < 1);
}), true);
check('frets shown on the neck', [[2, 10], [0], [7, 9], [0, 3]].map(f => Riffs.fretRange(f.map(fret => ({ fret })))),
  [{ from: 1, to: 10 }, { from: 1, to: 5 }, { from: 7, to: 11 }, { from: 1, to: 5 }]);

// ---------------------------------------------------------------- following synthetic notes
console.log('\nFollowing the notes (synthetic)');
// Each note stops when the next starts, or rings on at `ring` of its loudness.
function play(midis, { gap = 0.4, ring = 0 } = {}) {
  const length = Math.round(1.6 * SR);
  const x = new Float32Array(Math.round((1.4 + gap * midis.length) * SR));
  for (let i = 0; i < x.length; i++) x[i] = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.001;
  midis.forEach((midi, k) => {
    const note = pluck([Music.midiToFreq(midi)], length, k + 5);
    const at = Math.round((0.8 + k * gap) * SR);
    for (let i = 0; i < length && at + i < x.length; i++) {
      const t = i / SR;
      x[at + i] += 0.3 * note[i] * (t < gap ? 1 : Math.max(ring, Math.exp(-(t - gap) * 60)));
    }
  });
  return x;
}
const follow = (midis, sound, rate = SR) => {
  const follower = Riffs.createFollower(rate, [midis]);
  const events = [];
  for (let i = 0; i < sound.length; i += 1920) events.push(...follower.feed(sound.subarray(i, i + 1920)));
  return events;
};
const tell = events => events.map(e => (e.type === 'right' ? '+' : '!') + e.midi).join(' ');
const line = [40, 43, 45, 47, 45, 43, 40];
check('string changes on the low strings', tell(follow(line, play(line))), '+40 +43 +45 +47 +45 +43 +40');
check('...with the notes before ringing on at half volume', tell(follow(line, play(line, { ring: 0.5 }))), '+40 +43 +45 +47 +45 +43 +40');
check('...and at eighth notes, 120 BPM', tell(follow(line, play(line, { gap: 0.25 }))), '+40 +43 +45 +47 +45 +43 +40');
check('...and with the notes before ringing on at full volume', tell(follow(line, play(line, { ring: 1 }))), '+40 +43 +45 +47 +45 +43 +40');
check('a low E under a ringing B is heard, and the B is not a wrong note', tell(follow([47, 40, 40, 47], play([47, 40, 40, 47], { gap: 0.7, ring: 1 }))), '+47 +40 +40 +47');
check('the same note twice needs two picks', [tell(follow([45, 45, 47], play([45]))), tell(follow([45, 45, 47], play([45, 45, 47])))], ['+45', '+45 +45 +47']);
check('a wrong note is reported once, and the right one still counts', tell(follow([45, 48, 50], play([45, 49, 48, 50]))), '+45 !49 +48 +50');
check('a wrong note between the last and the next, held for long', tell(follow([45, 50], play([45, 47, 50], { gap: 0.7 }))), '+45 !47 +50');
check('...but not when it only passes by', tell(follow([45, 50], play([45, 47, 50], { gap: 0.2 }))), '+45 +50');
check('the right note an octave higher counts', tell(follow([45, 48], play([57, 48]))), '+45 +48');
check('an octave jump, up and down', tell(follow([53, 50, 62, 62, 50], play([53, 50, 62, 62, 50]))), '+53 +50 +62 +62 +50');
check('...played in one octave it counts too', tell(follow([53, 50, 62, 60], play([53, 50, 50, 48]))), '+53 +50 +62 +60');
{
  // A low D rings on while a finger knocks the guitar: that is not the high D.
  const knocked = play([53, 50], { gap: 0.7 });
  for (let i = 0; i < 0.03 * SR; i++) knocked[Math.round(2.0 * SR) + i] += 0.12 * (((Math.sin(i * 78.233) * 43758.5453) % 1)) * Math.exp(-i / (0.006 * SR));
  check('...a knock while the low note rings is not the high one', tell(follow([53, 50, 62], knocked)), '+53 +50');
}
{
  // The same note again, while a finger knocks the guitar or brushes the fading string.
  const knock = (at, size) => {
    const x = play([45], { gap: 1.6 });
    for (let i = 0; i < 0.03 * SR; i++) x[Math.round(at * SR) + i] += size * ((Math.sin(i * 78.233) * 43758.5453) % 1) * Math.exp(-i / (0.006 * SR));
    return x;
  };
  check('a knock while a note rings is not the note again', [0.02, 0.05].map(size => tell(follow([45, 45, 45], knock(2.1, size)))), ['+45', '+45']);
}
check('quick repeats all count', [0.4, 0.3, 0.25].map(gap => tell(follow([40, 40, 40, 40], play([40, 40, 40, 40], { gap })))), new Array(3).fill('+40 +40 +40 +40'));
check('the right note two octaves away counts too', tell(follow([64, 67], play([40, 43]))), '+64 +67');
const ringing = play([45]).subarray(Math.round(0.9 * SR)); // starts in the middle of the note
check('one sound counts once, even if it rang before the start', tell(follow([45, 45, 45, 50], ringing)), '+45');
check('rounds go on', follow([45, 48], play([45, 48, 45, 48])).map(e => `${e.round}.${e.index}`), ['0.0', '0.1', '1.0', '1.1']);
check('silence and room noise: nothing', follow([45], play([])), []);
const skipper = Riffs.createFollower(SR, [[45, 61, 48]]);
const soundOf = play([45, 48]);
const half = Math.round(1.15 * SR);
const events = skipper.feed(soundOf.subarray(0, half));
skipper.skip();
check('skipping a note', tell([...events, ...skipper.feed(soundOf.subarray(half))]), '+45 +48');

const ringOn = Riffs.createFollower(SR, [[45, 47, 45]]);
const long = play([45], { gap: 1.2 });
const firstPart = ringOn.feed(long.subarray(0, half));
ringOn.skip();
check('after a skip, a note still ringing does not count', tell([...firstPart, ...ringOn.feed(long.subarray(half))]), '+45');

// ---------------------------------------------------------------- several notes at once
console.log('\nSeveral notes at once');
// steps: lists of notes; every step rings on under the next ones, like picked strings.
function pickSteps(steps, gap = 1) {
  const x = new Float32Array(Math.round((1.5 + gap * steps.length) * SR));
  for (let i = 0; i < x.length; i++) x[i] = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.001;
  steps.forEach((notes, k) => {
    const note = pluck(notes.map(Music.midiToFreq), Math.round(1.6 * SR), k + 5);
    const at = Math.round((0.8 + k * gap) * SR);
    for (let i = 0; i < note.length && at + i < x.length; i++) x[at + i] += 0.2 * note[i] * Math.exp(-i / SR) * Math.min(1, (note.length - i) / (0.2 * SR));
  });
  return x;
}
const followSteps = (steps, x, rate = SR) => {
  const follower = Riffs.createFollower(rate, [steps]);
  const all = [];
  for (let i = 0; i < x.length; i += 1920) all.push(...follower.feed(x.subarray(i, i + 1920)));
  return all;
};
const tellSteps = list => list.map(e => (e.type === 'right' ? '+' + e.midis.join('/') : e.missing ? '?' + e.missing.join('/') : '!')).join(' ');
const chordC = [[48], [55, 60], [52], [55, 60]];
check('a picked C chord', tellSteps(followSteps(chordC, pickSteps(chordC))), '+48 +55/60 +52 +55/60');
check('...twice as fast', tellSteps(followSteps(chordC, pickSteps(chordC, 0.5))), '+48 +55/60 +52 +55/60');
check('four strings at once', tellSteps(followSteps([[45, 52, 57, 61], [40, 47]], pickSteps([[45, 52, 57, 61], [40, 47]]))), '+45/52/57/61 +40/47');
check('a missing note is named, and may be picked on its own', tellSteps(followSteps([[52], [55, 59]], pickSteps([[52], [55], [59]], 1.2))), '+52 ?1 +55/59');
check('another string doesn\'t count', tellSteps(followSteps([[55, 59], [50]], pickSteps([[55, 59], [45], [50]]))), '+55/59 ! +50');
check('silence: nothing', followSteps(chordC, pickSteps([])), []);
{
  const x = pickSteps([[48], [52]], 1.5);
  const follower = Riffs.createFollower(SR, [[[48], [55, 60], [52]]]);
  const cut = Math.round(1.6 * SR);
  const first = follower.feed(x.subarray(0, cut));
  follower.skip();
  check('skipping a step', tellSteps([...first, ...follower.feed(x.subarray(cut))]), '+48 +52');
}
check('two strings with the same note, and notes above the measured range', tellSteps(followSteps([[59, 59], [90, 71]], pickSteps([[59], [78, 71]]))), '+59/59 +78/71');
// Sections with single notes and with several take turns; each has its own judge.
const turns = [[45, 48, 50], [[45, 57], [52], [55, 60]], [60, 62]];
const followSections = (sections, x) => {
  const follower = Riffs.createFollower(SR, sections);
  const all = [];
  for (let i = 0; i < x.length; i += 1920) all.push(...follower.feed(x.subarray(i, i + 1920)));
  return all;
};
const turnSteps = turns.flat().map(step => [].concat(step));
for (const gap of [1, 0.5]) {
  check(`sections of both kinds, twice, ${gap} s apart`, followSections(turns, pickSteps([...turnSteps, ...turnSteps], gap)).map(e => `${e.type} ${e.round}/${e.index}`),
    [0, 1].flatMap(round => turnSteps.map((_, i) => `right ${round}/${i}`)));
}
check('the last note ringing on is not the first of the next section', followSections([[[45, 57], [48]], [48, 50]], pickSteps([[45, 57], [48]])).length, 2);
check('one big piece of sound is the same as many small ones', followSections(turns, pickSteps(turnSteps)).length, Riffs.createFollower(SR, turns).feed(pickSteps(turnSteps)).length);
check('single notes have the note judge', followSteps([[45], 48], play([45, 48])).map(e => e.midi), [45, 48]);

// ---------------------------------------------------------------- scales in the app
console.log('\nScales');
Songs.SCALES.forEach(({ id }) => {
  const song = Songs.scaleSong(id);
  check(`${song.title}: no mistakes, keeps its id`, [song.errors, song.id], [[], id]);
  check('...its id can never be a song\'s id', Songs.slug(id) !== id, true);
});
const pentatonic = Songs.scaleSong('scale:e-minor-pentatonic').sections[0].riff;
const scaleMidis = pentatonic.notes.map(n => Riffs.noteMidi(n, 0));
const up = [40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64, 67];
check('E minor pentatonic up and down, in eighths', [scaleMidis, pentatonic.timed], [[...up, ...up.slice(0, -1).reverse()], true]);
const twoRounds = follow(scaleMidis, play([...scaleMidis, ...scaleMidis]));
check('two rounds are followed without a wrong note', [twoRounds.filter(e => e.type === 'right').length, twoRounds.filter(e => e.type === 'wrong').length], [46, 0]);

// ---------------------------------------------------------------- real recordings
console.log('\nReal recordings');
const recording = (name, from, midis, to = Infinity) => {
  const file = path.join(__dirname, '..', 'recordings', name);
  if (!fs.existsSync(file)) return null;
  const { x, rate } = readWav(file);
  const all = follow(midis, x.subarray(Math.round(from * rate), Math.min(x.length, Math.round(to * rate))), rate);
  return [all.filter(e => e.type === 'right').length, all.filter(e => e.type === 'wrong').map(e => e.midi)];
};
const free = recording('riff_free_7notes.wav', 9.3, riff.notes.map(n => Riffs.noteMidi(n)));
if (free) check('14 rounds at a free tempo, then one real wrong note (A)', free, [98, [45]]);
else console.log('skipped: recordings/riff_free_7notes.wav is not here');
// Started at any moment, also while an E rings: one pick isn't taken for the double E.
const file = path.join(__dirname, '..', 'recordings', 'riff_free_7notes.wav');
if (fs.existsSync(file)) {
  const { x, rate } = readWav(file);
  const tooFast = [];
  for (let from = 9.8; from < 40; from += 1.5) {
    const right = follow([52, 52, 55], x.subarray(Math.round(from * rate), Math.round((from + 3) * rate)), rate).filter(e => e.type === 'right');
    if (right.length > 1 && right[1].time - right[0].time < 0.15) tooFast.push(from);
  }
  // 11.3 s stays: there a second attack follows 0.22 s after the pick, just like a quick repeat.
  check('one pick does not count as two notes, wherever the app starts listening', tooFast, [11.3]);
}
const click = recording('riff_click60_6notes.wav', 4.2, [52, 55, 52, 50, 48, 47]);
if (click) check('5½ rounds with the metronome running', click, [33, []]);
else console.log('skipped: recordings/riff_click60_6notes.wav is not here');

// Fingerpicking: a bass note, then the G and B strings together.
const fingerpicked = (name, steps) => {
  const file = path.join(__dirname, '..', 'recordings', name);
  if (!fs.existsSync(file)) return null;
  const { x, rate } = readWav(file);
  const all = followSteps(steps, x, rate);
  return { right: all.filter(e => e.type === 'right').length, wrong: all.filter(e => e.type === 'wrong' && !e.missing).length, missing: all.filter(e => e.missing).map(e => e.missing.join('/')).join(' ') };
};
const pickedC = fingerpicked('fingerpick_C.wav', chordC);
if (pickedC) {
  check('picked C chord: all 20 steps, no false alarm', pickedC, { right: 20, wrong: 0, missing: '' });
  check('picked Am chord: the same', fingerpicked('fingerpick_Am.wav', [[45], [57, 60], [52], [57, 60]]), { right: 20, wrong: 0, missing: '' });
  check('C chord without the B string: missing every time', (r => [r.right, r.missing])(fingerpicked('fingerpick_C_noB.wav', chordC)), [1, new Array(8).fill('1').join(' ')]);
} else console.log('skipped: recordings/fingerpick_C.wav is not here');

// Come As You Are: low E and A string, the B ringing on into the low Es.
const asYouAre = [40, 40, 41, 42, 45, 42, 45, 42, 42, 41, 40, 47, 40, 40, 47];
const roundFrom = (from, to) => recording('riff_come_as_you_are.wav', from, asYouAre, to);
if (roundFrom(5, 6)) {
  check('string changes: a round without a wrong note', roundFrom(5, 23.6), [15, []]);
  check('...two rounds with an A too many each', [roundFrom(57, 71), roundFrom(76, 94.5)], [[15, [45]], [15, [45]]]);
  check('...a B ringing out is not the next note', recording('riff_come_as_you_are.wav', 28.05, [47, 40, 40], 33.6), [1, []]);
} else console.log('skipped: recordings/riff_come_as_you_are.wav is not here');

// Sunshine of Your Love: ends on a low D, starts again on two high ones.
const sunshine = recording('riff_sunshine.wav', 106.6, [62, 62, 60, 62, 57, 56, 55, 50, 53, 50]);
if (sunshine) check('16 rounds: the low D ringing on is not the high D; one open A and two open Es', sunshine, [160, [45, 40, 40]]);
else console.log('skipped: recordings/riff_sunshine.wav is not here');
if (sunshine) {
  const count = (midis, spans) => spans.map(([from, to]) => recording('riff_sunshine.wav', from, midis, to)[0]).join(' ');
  check('two high Ds are never three', count([62, 62, 62, 62], [[137.5, 140], [160.5, 161.55], [171.3, 173], [200.9, 201.8], [221.9, 222.95], [254.6, 255.7], [288.3, 289.5]]), '2 2 2 2 2 2 2');
  // One low D ringing for seconds, with noises. The last one still counts twice.
  check('a low D ringing on is not another low D', count([53, 50, 50, 50, 50], [[144, 149.6], [155, 160.5], [166, 171.3], [215.4, 221.9], [260.2, 266.5], [272, 277.2], [294.4, 299.9]]), '2 2 2 2 2 2 3');
}

// ---------------------------------------------------------------- summary
console.log('\nSummary');
const right = (time, index) => ({ type: 'right', index, time });
const wrong = index => ({ type: 'wrong', index, time: 0 });
check('rounds, fastest round, hardest note',
  Riffs.riffSummary([right(1, 0), wrong(1), right(3, 1), right(4, 2), right(6, 0), wrong(1), right(7, 1), right(8, 2), right(9, 0)], 3),
  { notes: 7, rounds: 2, wrong: 2, unclean: 2, best: 2, hardest: { index: 1, wrong: 2 } });
const skip = index => ({ type: 'skip', index });
check('a skipped note keeps the rounds in step, but that round is not the fastest',
  (s => [s.notes, s.rounds, s.best])(Riffs.riffSummary([right(1, 0), skip(1), right(2, 2), right(5, 0), right(6, 1), right(8, 2)], 3)), [5, 2, 3]);
check('several tries at one step make one unclean step', (s => [s.wrong, s.unclean])(Riffs.riffSummary([wrong(0), wrong(0), wrong(0), right(1, 0), right(2, 1)], 2)), [3, 1]);
check('one wrong note is no pattern', Riffs.riffSummary([wrong(0), right(1, 0)], 2), { notes: 1, rounds: 0, wrong: 1, unclean: 1, best: null, hardest: null });
const savedRuns = [{ part: 'Riff', rounds: 3 }, { part: 'Outro', rounds: 5 }, { part: 'Riff', rounds: 2 }];
check('total rounds: the saved total counts', Riffs.roundsPlayed({ Riff: 80 }, savedRuns, 'Riff'), 80);
check('...without one, the saved runs of that riff are added up', Riffs.roundsPlayed({ Outro: 9 }, savedRuns, 'Riff'), 5);
check('...never played', Riffs.roundsPlayed(undefined, undefined, 'Riff'), 0);
check('the section shown next: starts again after the last one', [0, 1, 2].map(i => Riffs.sectionAfter(i, 3, false)), [1, 2, 0]);
check('...played once: nothing after the last one', [0, 1, 2].map(i => Riffs.sectionAfter(i, 3, true)), [1, 2, null]);
check('...a single section: itself again', [Riffs.sectionAfter(0, 1, false), Riffs.sectionAfter(0, 1, true)], [0, null]);
check('nothing played', Riffs.riffSummary([], 3), { notes: 0, rounds: 0, wrong: 0, unclean: 0, best: null, hardest: null });

console.log(fail ? `\n${fail} checks failed` : '\nall riff checks passed');
process.exit(fail ? 1 : 0);
