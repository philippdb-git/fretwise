// Checks the songs in songs/ (one .txt per song, not in git) and bundles them into
// songs/fretwise-songs.txt, the file to import on the phone (Drills → Songs → Import songs).
//   node tools/songs.js [folder]
// The format is described in README.md. A song without an "id:" line gets its file name as
// the id, so it can be renamed later and still replace the old version on the phone.
const fs = require('fs');
const path = require('path');
const Songs = require('../songs.js');

const BUNDLE = 'fretwise-songs.txt';
const folder = process.argv[2] || path.join(__dirname, '..', 'songs');
const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.txt') && name !== BUNDLE).sort() : [];
if (!files.length) {
  console.log(`No songs found in ${folder}`);
  process.exit(1);
}

let mistakes = 0;
const report = (file, line, message) => {
  mistakes++;
  console.log(`${file}:${line}: ${message}`);
};
const fileOfId = {};
const texts = [];
files.forEach(file => {
  const songs = Songs.parseSongs(fs.readFileSync(path.join(folder, file), 'utf8'));
  if (!songs.length) report(file, 1, 'There is no song in this file.');
  songs.forEach(song => {
    const hasOwnId = /^\s*id\s*:\s*\S/im.test(song.text);
    const id = hasOwnId || songs.length > 1 ? song.id : Songs.slug(path.basename(file, '.txt')) || song.id;
    song.errors.forEach(error => report(file, error.line, error.message));
    if (Object.prototype.hasOwnProperty.call(fileOfId, id) && fileOfId[id] !== file) report(file, 1, `${fileOfId[id]} has the same id "${id}".`);
    fileOfId[id] = file;
    texts.push(Songs.withId(song.text, id));
    const parts = [...Songs.songParts(song), ...Songs.songRiffs(song)].map(p => p.name);
    const seconds = Songs.totalBeats(Songs.songSlots(song)) * 60 / song.bpm;
    console.log(`${song.errors.length ? 'MISTAKES' : 'ok      '} ${song.title}${song.artist ? ` (${song.artist})` : ''}: ${parts.join(', ')}, ${song.bpm} BPM${seconds ? `, ${Songs.clockText(seconds)}` : ''}${song.ignored ? ` (left out ${song.ignored} lines that aren't tab)` : ''}`);
  });
});

if (mistakes) {
  console.log(`\n${mistakes} mistake${mistakes > 1 ? 's' : ''}: ${BUNDLE} was not written.`);
  process.exit(1);
}
fs.writeFileSync(path.join(folder, BUNDLE), texts.join('\n\n') + '\n');
console.log(`\n${texts.length} song${texts.length > 1 ? 's' : ''} written to ${path.join(folder, BUNDLE)}`);
