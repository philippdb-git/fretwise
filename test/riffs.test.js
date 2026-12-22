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
check('the same string again starts a new row', riff.rows.length, 2);
check('col and width point at the note in the text', (n => riff.rows[n.row].strings[n.line].text.substr(n.col, n.width))(riff.notes[2]), '10');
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
check('two notes at once', mistakes('D|-2-|\nA|-2-|'), ['3: Two notes at the same time: th']);
check('fret too high', mistakes('A|-57-|'), ['2: There is no fret 57.']);
check('tab without notes', mistakes('A|----|'), ['2: There are no notes in this tab']);
check('chords and tab in one section', mistakes('[V]\n| G |\nA|-0-|'), ['4: "V" has chords and tab. Put th']);
const mixed = parse('[Riff]\nA|-0-|\n[Verse]\n| G | D |\n[Riff]\n[Verse]');
check('riffs and chords in one song', [mixed.errors, Songs.songParts(mixed).map(p => p.name), Songs.songRiffs(mixed).map(r => [r.name, r.index])], [[], ['Verse'], [['Riff', 0]]]);
check('...the play-along leaves the riffs out', Songs.songSlots(mixed).map(s => s.key).join(' '), 'G D G D');
check('names', [Riffs.midiName(Riffs.noteMidi(riff.notes[2])), Riffs.midiName(Riffs.noteMidi(riff.notes[2], 2)), Riffs.notePlace(riff.notes[2]), Riffs.notePlace(two.notes[0])],
  ['G', 'A', 'A string, fret 10', 'open low E string']);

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
  const follower = Riffs.createNoteFollower(rate, midis);
  const events = [];
  for (let i = 0; i < sound.length; i += 1920) events.push(...follower.feed(sound.subarray(i, i + 1920)));
  return events;
};
const tell = events => events.map(e => (e.type === 'right' ? '+' : '!') + e.midi).join(' ');
const line = [40, 43, 45, 47, 45, 43, 40];
check('string changes on the low strings', tell(follow(line, play(line))), '+40 +43 +45 +47 +45 +43 +40');
check('...with the notes before ringing on at half volume', tell(follow(line, play(line, { ring: 0.5 }))), '+40 +43 +45 +47 +45 +43 +40');
check('...and at eighth notes, 120 BPM', tell(follow(line, play(line, { gap: 0.25 }))), '+40 +43 +45 +47 +45 +43 +40');
check('the same note twice needs two picks', [tell(follow([45, 45, 47], play([45]))), tell(follow([45, 45, 47], play([45, 45, 47])))], ['+45', '+45 +45 +47']);
check('a wrong note is reported once, and the right one still counts', tell(follow([45, 48, 50], play([45, 49, 48, 50]))), '+45 !49 +48 +50');
check('a wrong note between the last and the next, held for long', tell(follow([45, 50], play([45, 47, 50], { gap: 0.7 }))), '+45 !47 +50');
check('...but not when it only passes by', tell(follow([45, 50], play([45, 47, 50], { gap: 0.2 }))), '+45 +50');
check('the right note an octave higher counts', tell(follow([45, 48], play([57, 48]))), '+45 +48');
check('rounds go on', follow([45, 48], play([45, 48, 45, 48])).map(e => `${e.round}.${e.index}`), ['0.0', '0.1', '1.0', '1.1']);
check('silence and room noise: nothing', follow([45], play([])), []);
const skipper = Riffs.createNoteFollower(SR, [45, 61, 48]);
const soundOf = play([45, 48]);
const half = Math.round(1.15 * SR);
const events = skipper.feed(soundOf.subarray(0, half));
skipper.skip();
check('skipping a note', tell([...events, ...skipper.feed(soundOf.subarray(half))]), '+45 +48');

// ---------------------------------------------------------------- real recordings
console.log('\nReal recordings');
const recording = (name, from, midis) => {
  const file = path.join(__dirname, '..', 'recordings', name);
  if (!fs.existsSync(file)) return null;
  const { x, rate } = readWav(file);
  const all = follow(midis, x.subarray(Math.round(from * rate)), rate);
  return [all.filter(e => e.type === 'right').length, all.filter(e => e.type === 'wrong').map(e => e.midi)];
};
const free = recording('riff_free_7notes.wav', 9.3, riff.notes.map(n => Riffs.noteMidi(n)));
if (free) check('14 rounds at a free tempo, then one real wrong note (A)', free, [98, [45]]);
else console.log('skipped: recordings/riff_free_7notes.wav is not here');
const click = recording('riff_click60_6notes.wav', 4.2, [52, 55, 52, 50, 48, 47]);
if (click) check('5½ rounds with the metronome running', click, [33, []]);
else console.log('skipped: recordings/riff_click60_6notes.wav is not here');

// ---------------------------------------------------------------- summary
console.log('\nSummary');
const right = (time, index) => ({ type: 'right', index, time });
const wrong = index => ({ type: 'wrong', index, time: 0 });
check('rounds, fastest round, hardest note',
  Riffs.riffSummary([right(1, 0), wrong(1), right(3, 1), right(4, 2), right(6, 0), wrong(1), right(7, 1), right(8, 2), right(9, 0)], 3),
  { notes: 7, rounds: 2, wrong: 2, best: 2, hardest: { index: 1, wrong: 2 } });
const skip = index => ({ type: 'skip', index });
check('a skipped note keeps the rounds in step, but that round is not the fastest',
  (s => [s.notes, s.rounds, s.best])(Riffs.riffSummary([right(1, 0), skip(1), right(2, 2), right(5, 0), right(6, 1), right(8, 2)], 3)), [5, 2, 3]);
check('one wrong note is no pattern', Riffs.riffSummary([wrong(0), right(1, 0)], 2), { notes: 1, rounds: 0, wrong: 1, best: null, hardest: null });
check('nothing played', Riffs.riffSummary([], 3), { notes: 0, rounds: 0, wrong: 0, best: null, hardest: null });

console.log(fail ? `\n${fail} checks failed` : '\nall riff checks passed');
process.exit(fail ? 1 : 0);
