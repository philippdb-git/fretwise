// Raises the app's version by one everywhere it is written, then checks that all places agree:
//   node tools/release.js
// The number is repeated on purpose: it is how the page notices files of another version (see
// the version guard in index.html), so app.js must hold its own copy instead of asking the page.
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

// Where the version is written: file -> patterns with the number between two groups.
const PLACES = {
  'app.js': [/(APP_VERSION = 'v)(\d+)(')/g],
  'sw.js': [/(VERSION = 'fretwise-v)(\d+)(')/g],
  'index.html': [/(data-version="v)(\d+)(")/g, /(\?v=)(\d+)(")/g],
};

const current = Number(/APP_VERSION = 'v(\d+)'/.exec(read('app.js'))[1]);
const next = current + 1;
for (const [file, patterns] of Object.entries(PLACES)) {
  let text = read(file);
  patterns.forEach(pattern => { text = text.replace(pattern, (match, before, number, after) => before + next + after); });
  fs.writeFileSync(path.join(ROOT, file), text);
}
console.log(`v${current} -> v${next}\n`);
execFileSync(process.execPath, [path.join(ROOT, 'test', 'version.test.js')], { stdio: 'inherit' });
