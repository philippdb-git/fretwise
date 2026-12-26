// Songs: node test/songs.test.js
//
// The text format and its error messages, importing again, the order of chords, chords with a
// capo through the real strum judge, the summary, backups, and tools/songs.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Music = require('../music.js');
const Songs = require('../songs.js');
const { SR, N, pluck, fftDb } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}
const parse = text => Songs.parseSongs(text)[0];
const firstError = text => { const e = parse(text).errors[0]; return e ? `${e.line}: ${e.message}` : null; };
const errorHas = (name, text, line, part) => {
  const errors = parse(text).errors;
  check(name, errors.length === 1 && errors[0].line === line && errors[0].message.includes(part) ? 'ok' : errors, 'ok');
};
const barsOf = section => section.bars.map(bar => bar.map(c => `${c.key}${c.beats}`).join(' '));

// ---------------------------------------------------------------- format
console.log('Text format');
const full = parse(`# my songs
title: Für Elise?
artist: Test Band
BPM: 90
capo: 2
pattern: d-du-udu

[Verse] x2
| G | D | Em | C |
[Chorus]
| C | G . . D | Am D | NC |
| % | G | x2
[verse]
`);
check('settings', [full.title, full.artist, full.bpm, full.capo, full.pattern, full.time, full.beats], ['Für Elise?', 'Test Band', 90, 2, 'D-DU-UDU', '4/4', 4]);
check('no mistakes', full.errors, []);
check('the id comes from title and artist', full.id, 'fur-elise-test-band');
check('sections', full.sections.map(s => [s.name, s.repeat, s.bars.length]), [['Verse', 2, 4], ['Chorus', 1, 8], ['Verse', 1, 4]]);
check('one chord fills the bar, "." holds, two chords share, NC rests, % repeats, a line repeats', barsOf(full.sections[1]),
  ['C4', 'G3 D1', 'Am2 D2', 'null4', 'null4', 'G4', 'null4', 'G4']);
check('defaults: 80 BPM, 4/4, no capo, one section', (s => [s.bpm, s.time, s.capo, s.sections[0].name])(parse('title: A\n| G |')), [80, '4/4', 0, 'Song']);
check('empty settings count as not given', (s => [s.errors, s.bpm, s.id])(parse('title: A\nbpm:\nid:\n| G |')), [[], 80, 'a']);
check('3/4: one chord fills 3 beats', barsOf(parse('title: A\ntime: 3/4\n| G | Am . D |').sections[0]), ['G3', 'Am2 D1']);
check('a closing | is optional', barsOf(parse('title: A\n| G | D').sections[0]), ['G4', 'D4']);
check('grips with their own keys and Windows line ends', barsOf(parse('\ufefftitle: A\r\n| G-big | G/B |\r\n').sections[0]), ['G-big4', 'G/B4']);
check('two songs in one text', Songs.parseSongs('title: A\n| G |\n\ntitle: B\n| D |').map(s => [s.id, s.errors.length]), [['a', 0], ['b', 0]]);
check('settings may come before the title', Songs.parseSongs('bpm: 60\ntitle: A\n| G |').map(s => [s.id, s.bpm]), [['a', 60]]);
check('empty text: no songs', Songs.parseSongs('\n# only a comment\n'), []);

console.log('\nMistakes');
errorHas('unknown chord', 'title: A\n| G | Xyz |', 2, 'know the chord "Xyz"');
errorHas('...with a suggestion', 'title: A\n| em |', 2, 'Did you mean Em?');
errorHas('3 chords in 4 beats', 'title: A\n| G D C |', 2, "doesn't add up to 4 beats");
errorHas('too many beats', 'title: A\n| G D C D G |', 2, 'more than 4 beats');
errorHas('wrong number of holds', 'title: A\n| G . D |', 2, "doesn't add up");
errorHas('2 chords in 3/4', 'title: A\ntime: 3/4\n| G D |', 3, 'G . D');
errorHas('bar starting with a hold', 'title: A\n| . G G G |', 2, "can't start with");
errorHas('empty bar', 'title: A\n| G | | D |', 2, 'empty bar');
errorHas('% without a bar before', 'title: A\n| % | D |', 2, 'none in this section');
errorHas('lyrics', 'title: A\n| G |\nla la la', 3, 'Can\'t read "la la la"');
errorHas('unknown setting', 'title: A\nkey: G\n| G |', 2, 'Unknown setting "key"');
errorHas('no title', '| G |', 1, 'title:');
errorHas('bpm out of range', 'title: A\nbpm: 500\n| G |', 2, '30 to 200');
errorHas('bpm not a number', 'title: A\nbpm: fast\n| G |', 2, 'must be a number');
errorHas('capo out of range', 'title: A\ncapo: 9\n| G |', 2, '0 to 7');
errorHas('time signature', 'title: A\ntime: 6/8\n| G |', 2, '4/4 or 3/4');
errorHas('pattern length', 'title: A\npattern: DDU\n| G |', 2, '8 characters');
errorHas('section repeated too often', 'title: A\n[V] x99\n| G |', 2, '1 to 16');
errorHas('line repeated too often', 'title: A\n| G | x0', 2, '1 to 16');
errorHas('section without bars', 'title: A\n[V]\n| G |\n[Solo]', 4, '"Solo" has no bars');
errorHas('no bars at all', 'title: A', 1, 'no bars yet');
errorHas('only rests', 'title: A\n| NC |', 2, 'no chords');
check('two songs with one id', Songs.parseSongs('title: A\n| G |\ntitle: A\n| D |').map(s => s.errors.length), [0, 1]);
check('mistakes are listed by line', parse('title: A\n| Q |\nbpm: x\n| R |').errors.map(e => e.line), [2, 3, 4]);

// ---------------------------------------------------------------- import
console.log('\nImporting');
check('withId writes the id below the title', Songs.withId('title: A\nid: old\n| G |  \n\n', 'new'), 'title: A\nid: new\n| G |');
check('...also when settings come first', Songs.withId('bpm: 60\ntitle: A\n| G |', 'x'), 'bpm: 60\ntitle: A\nid: x\n| G |');
const saved = {};
const importAll = text => {
  const plan = Songs.planImport(saved, Songs.parseSongs(text));
  [...plan.added, ...plan.changed].forEach(s => { saved[s.id] = { text: Songs.withId(s.text, s.id) }; });
  return Object.values(plan).map(list => list.map(s => s.id));
};
check('first import: new', importAll('title: A\n| G |\n\ntitle: B\n| D |'), [['a', 'b'], [], [], []]);
check('same file again: nothing changes', importAll('title: A\n| G |\n\ntitle: B\n| D |\n'), [[], [], ['a', 'b'], []]);
check('a corrected song replaces the old one, a broken one is skipped', importAll('title: A\n| G | C |\n\ntitle: B\n| Q |'), [[], ['a'], [], ['b']]);
check('...and the broken one keeps its old version', saved.b.text, 'title: B\nid: b\n| D |');
check('the id finds a renamed song', importAll('title: A new name\nid: a\n| G |'), [[], ['a'], [], []]);
check('odd ids are safe', Songs.planImport({}, Songs.parseSongs('title: constructor\n| G |')).added.length, 1);

// ---------------------------------------------------------------- playing order
console.log('\nPlaying order');
const song = parse('title: A\n[V] x2\n| G | Am D |\n[C]\n| C | C | NC |\n[V]');
const slots = Songs.songSlots(song);
check('chords in order with their beats', slots.map(s => `${s.start}:${s.key}${s.beats}`),
  ['0:G4', '4:Am2', '6:D2', '8:G4', '12:Am2', '14:D2', '16:C4', '20:C4', '24:null4', '28:G4', '32:Am2', '34:D2']);
check('section and bar', [slots[2], slots[7]].map(s => [s.section, s.bar, s.bars]), [['V', 2, 2], ['C', 2, 3]]);
check('length in beats', [Songs.totalBeats(slots), Songs.totalBeats([])], [36, 0]);
check('parts to choose from', Songs.songParts(song), [{ name: 'V', index: 0, bars: 2 }, { name: 'C', index: 1, bars: 3 }]);
const twoVerses = parse('title: T\n[Verse]\n| G | D |\n[Verse]\n| C | Am |\n[Chorus]\n| F |\n[Verse]');
check('two different verses get their own names', Songs.songParts(twoVerses).map(p => [p.name, p.index]), [['Verse', 0], ['Verse 2', 1], ['Chorus', 2]]);
check('playing the second one plays its own chords', Songs.songSlots(twoVerses, { parts: [1] }).map(s => [s.key, s.section]), [['C', 'Verse 2'], ['Am', 'Verse 2']]);
check('a verse without bars is the first one again', twoVerses.sections[3].bars === twoVerses.sections[0].bars && twoVerses.sections[3].name, 'Verse');
const partNames = text => Songs.songParts(parse(text)).map(p => p.name);
check('a "Verse 2" written in the song keeps its name', partNames('title: T\n[Verse]\n| G |\n[Verse]\n| C |\n[Verse 2]\n| D |'), ['Verse', 'Verse 3', 'Verse 2']);
check('...also when it comes first', partNames('title: T\n[Verse 2]\n| G |\n[Verse]\n| C |\n[Verse]\n| D |\n[Verse]\n| F |'), ['Verse 2', 'Verse', 'Verse 3', 'Verse 4']);
const writtenOut = parse('title: T\n[Verse]\n| G | D |\n[Chorus]\n| C |\n[verse]\n| G | D |');
check('a verse written out again is the same verse', Songs.songParts(writtenOut).map(p => p.name), ['Verse', 'Chorus']);
{
  // The bars run on across sections, so the next bar can always be shown.
  const long = Songs.songSlots(parse('title: L\n[A]\n| G | D | Em | C | G D |\n[B] x2\n| Am | C |'));
  check('bars in rows: every section and repeat starts a new row', Songs.barRows(long, 4, 4),
    [{ section: 'A', bars: [[0], [1], [2], [3]] }, { section: null, bars: [[4, 5]] },
      { section: 'B', bars: [[6], [7]] }, { section: 'B', bars: [[8], [9]] }]);
}
{
  const three = parse('title: T\n[Intro] x2\n| G |\n[Verse] x4\n| Am | D |\n[Chorus]\n| C |');
  const picked = Songs.songSlots(three, { parts: [0, 2], times: 2 });
  check('several sections one after another, each once, twice in a row', picked.map(s => [s.key, s.section, s.start]),
    [['G', 'Intro', 0], ['C', 'Chorus', 4], ['G', 'Intro', 8], ['C', 'Chorus', 12]]);
  check('...every section starts its own row', Songs.barRows(picked, 4, 4).map(row => row.section), ['Intro', 'Chorus', 'Intro', 'Chorus']);
}
{
  // Rows on screen as "first-last", for each row being played.
  const views = (count, before, shown) => Array.from({ length: count }, (_, row) => {
    const { first, end } = Songs.rowsInView(count, row, before, shown);
    return `${first}-${end - 1}`;
  });
  check('rows on screen in a song: before, now, next', views(6, 1, 3), ['0-2', '0-2', '1-3', '2-4', '3-5', '3-5']);
  check('rows on screen in a riff: now, next; the last two stay', views(5, 0, 2), ['0-1', '1-2', '2-3', '3-4', '3-4']);
  check('fewer rows than fit: all of them', [views(1, 0, 2), views(1, 1, 3), views(2, 1, 3)], [['0-0'], ['0-0'], ['0-1', '0-1']]);
  const alwaysNext = [[0, 2], [1, 3]].every(([before, shown]) => [1, 2, 3, 4, 9].every(count =>
    Array.from({ length: count }, (_, row) => row).every(row => {
      const { first, end } = Songs.rowsInView(count, row, before, shown);
      return first <= row && Math.min(row + 1, count - 1) < end && end <= count;
    })));
  check('the current and the next row are always on screen', alwaysNext, true);
}
check('one section, three times (without its own repeat)', Songs.songSlots(song, { parts: [0], times: 3 }).map(s => s.key).join(' '), 'G Am D G Am D G Am D');
check('which chord at which beat', [-0.5, 0, 3.9, 4, 6.5, 35.9, 36].map(b => Music.slotAt(slots, b)), [-1, 0, 0, 1, 2, 11, 12]);
const next = i => { const n = Songs.nextChange(slots, i); return n && [n.slot.key, n.beats]; };
check('the next different chord and how long it lasts', [0, 1, 6, 7, 11].map(next), [['Am', 2], ['D', 2], [null, 4], [null, 4], null]);
check('the same chord over a bar line is one stretch', [6, 7, 1, 11].map(i => Songs.chordStretch(slots, i)),
  [{ start: 16, beats: 8 }, { start: 16, beats: 8 }, { start: 4, beats: 2 }, { start: 34, beats: 2 }]);
check('lengths in words', [[1, 4], [2, 4], [4, 4], [6, 4], [8, 4], [3, 3]].map(a => Songs.lengthText(...a)), ['1 beat', '2 beats', '1 bar', '6 beats', '2 bars', '1 bar']);
check('one strum per beat, none in a rest', Songs.expectedStrums(slots.slice(6, 9)).join(''), 'DDDDDDDD----');
check('clock', [125, 59.6, 0].map(Songs.clockText), ['2:05', '1:00', '0:00']);

// ---------------------------------------------------------------- capo
console.log('\nCapo');
function judge(chord, midis) {
  const db = fftDb(pluck(midis.map(Music.midiToFreq), N, 11));
  const chroma = Music.chromaFromSpectrum(db, SR, N);
  const j = Music.createStrumJudge();
  let result = null;
  for (let t = 0; t <= 800; t += 40) {
    result = j.feed({ loud: true, chroma, spectrum: { db, sampleRate: SR, fftSize: N }, rms: 0.05, dt: 40, sinceOnset: t, onsetId: 1 }, chord) || result;
  }
  return result;
}
const openChords = ['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm', 'Cadd9', 'G-big'];
const notClean = [];
for (const key of openChords) {
  for (const capo of [1, 2, 3, 5, 7]) {
    const plain = Music.CHORD_BY_KEY[key];
    const sounding = Music.chordNotesMidi(plain).map(m => m + capo);
    if (!judge(Songs.withCapo(plain, capo), sounding).clean) notClean.push(`${key} capo ${capo}`);
  }
}
check('open chords are clean with a capo', notClean, []);
const D = Music.CHORD_BY_KEY.D;
check('D without the capo is not D with capo 2', judge(Songs.withCapo(D, 2), Music.chordNotesMidi(D)).clean, false);
const D2 = Songs.withCapo(D, 2);
check('the open low E (behind the capo) must stay silent', judge(D2, [42, ...Music.chordNotesMidi(D2)]).ringing.map(r => r.label), ['low E']);
check('no capo: the chord itself', Songs.withCapo(D, 0) === D, true);
check('the results still count for D', D2.key, 'D');

// ---------------------------------------------------------------- summary
console.log('\nSummary');
// A song played with `bad` slots not clean; offsets per beat from offsetOf(slot, beatInSlot, i).
function play(text, bad, offsetOf = () => 0, options) {
  const list = Songs.songSlots(parse(text), options);
  const strums = list.flatMap((slot, i) => Array.from({ length: slot.beats }, (_, b) => {
    if (!slot.key) return { result: null, offset: 0 };
    const offset = offsetOf(slot, b, i);
    if (offset == null) return { result: 'miss', offset: 0 };
    return { result: Math.abs(offset) <= 0.15 ? 'ontime' : offset < 0 ? 'early' : 'late', offset };
  }));
  return Songs.songSummary({ slots: list, results: list.map((slot, i) => (slot.key ? !bad(slot, i) : null)), strums });
}
const text = 'title: A\n[Verse] x2\n| G | D | G | C |\n[Chorus]\n| C | G | NC | D |';
const good = play(text, () => false);
check('all clean and in time', [good.clean, good.total, good.onTime, good.strums, good.weakest, good.hardest], [11, 11, 44, 44, null, null]);
check('...suggests a faster tempo', good.tips.map(t => t.tip), ['Try it 5 BPM faster.']);
const badD = play(text, slot => slot.key === 'D');
check('sections of one name count together', badD.sections, [{ name: 'Verse', clean: 6, total: 8 }, { name: 'Chorus', clean: 2, total: 3 }]);
check('hardest change', badD.hardest, { from: 'G', to: 'D', clean: 0, total: 2 });
check('...with a tip', badD.tips[0].text, 'Your hardest change was G → D: clean 0 of 2 times.');
check('sections that are about equal: no weakest one', badD.weakest, null);
check('weakest section', play(text, slot => slot.section === 'Chorus').weakest.name, 'Chorus');
check('one section only: no weakest one', play('title: A\n| G | D |', () => true).weakest, null);
check('a change that came up once is not "hardest"', play('title: A\n| G | D |', () => true).hardest, null);
check('a chord after a rest is not a change', play('title: A\n| G | NC | D | NC | x3', slot => slot.key === 'D').hardest, null);
const late = play(text, () => false, (slot, b, i) => (b === 0 && i > 0 ? 0.12 : 0));
check('late after a change', late.tips.map(t => t.text), ['Your first strum after a change comes about 120 ms late.', 'Clean and in time!']);
check('late all the time: not blamed on the changes', play(text, () => false, () => 0.12).tips.length, 1);
check('mostly not clean: slower', play(text, () => true).tips.pop().tip, 'Play it 10 BPM slower, or loop one section until it feels easy.');
const silent = play(text, () => true, () => null);
check('nothing heard: no advice about playing', [silent.heard, silent.onTime, silent.tips], [0, 0, []]);

// ---------------------------------------------------------------- backup
console.log('\nBackup');
const defaults = { days: [], clean: 0, songs: {}, prefs: { bpm: 60, delay: null, sens: true } };
const state = { days: ['2026-12-22'], clean: 7, songs: { a: { text: 'x' } }, prefs: { bpm: 90, delay: 0.15, sens: false } };
const backup = Songs.makeBackup(state, new Date('2026-12-22T10:00:00Z'));
check('a backup comes back the same', Songs.readBackup(backup, defaults), { at: '2026-12-22T10:00:00.000Z', state });
const wrap = s => JSON.stringify({ app: 'fretwise', kind: 'backup', version: 1, at: '', state: s });
check('missing fields get their defaults', Songs.readBackup(wrap({ clean: 3 }), defaults).state, { ...defaults, clean: 3 });
check('fields of the wrong kind too', Songs.readBackup(wrap({ days: {}, clean: 'x', songs: [], prefs: { bpm: null, sens: 1 } }), defaults).state, defaults);
check('unknown fields are dropped', Songs.readBackup(wrap({ evil: 1 }), defaults).state, defaults);
check('other files are not a backup', ['title: A', '{"a":1}', 'null', '[]', wrap(null)].map(t => Songs.readBackup(t, defaults)), [null, null, null, null, null]);

// ---------------------------------------------------------------- examples and the tool
console.log('\nExamples and tools/songs.js');
check('the examples have no mistakes', Songs.parseSongs(Songs.EXAMPLES).map(s => s.errors), [[], [], []]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fretwise-songs-'));
const tool = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'songs.js'), dir], { encoding: 'utf8' });
const bundle = path.join(dir, 'fretwise-songs.txt');
check('an empty folder is an error', tool().status, 1);
fs.writeFileSync(path.join(dir, 'one.txt'), 'title: First song\n| G | D |\n');
fs.writeFileSync(path.join(dir, 'two.txt'), 'title: Second\nid: kept\n| C |\n');
check('good songs are bundled', tool().status, 0);
check('...with the file name as id, unless they have one', Songs.parseSongs(fs.readFileSync(bundle, 'utf8')).map(s => [s.id, s.title, s.errors.length]), [['one', 'First song', 0], ['kept', 'Second', 0]]);
check('running it again gives the same bundle', (() => { const a = fs.readFileSync(bundle, 'utf8'); tool(); return fs.readFileSync(bundle, 'utf8') === a; })(), true);
fs.writeFileSync(path.join(dir, 'two.txt'), 'title: Second\nid: one\n| Q |\n');
const before = fs.readFileSync(bundle, 'utf8');
const broken = tool();
check('mistakes are reported with file and line, nothing is written', [broken.status, /two\.txt:3: .*"Q"/.test(broken.stdout), fs.readFileSync(bundle, 'utf8') === before], [1, true, true]);
fs.writeFileSync(path.join(dir, 'two.txt'), 'title: Second\nid: one\n| C |\n');
check('two files with one id are a mistake', [tool().status, /same id/.test(tool().stdout)], [1, true]);
fs.rmSync(dir, { recursive: true });

console.log(fail ? `\n${fail} checks failed` : '\nall song checks passed');
process.exit(fail ? 1 : 0);
