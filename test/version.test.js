// Release test: node test/version.test.js
//
// An update must never mix files of two versions, and the page must have every element the
// script looks up (a missing one stops app.js halfway, and the app looks empty).
const fs = require('fs'), path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('index.html'), app = read('app.js'), sw = read('sw.js');

let fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
}

const version = /APP_VERSION = 'v(\d+)'/.exec(app)[1];
check('sw.js has the version of app.js', /VERSION = 'fretwise-v(\d+)'/.exec(sw)[1], version);
check('so has the page', /<html[^>]*data-version="v(\d+)"/.exec(html)[1], version);
const own = [...html.matchAll(/(?:src|href)="([\w-]+\.(?:js|css))(\?v=(\d+))?"/g)].map(m => [m[1], m[3]]);
check('and every script and style of the page', own, ['app.css', 'music.js', 'riffs.js', 'songs.js', 'app.js'].map(file => [file, version]));
const cached = eval(sw.slice(sw.indexOf('const VERSION'), sw.indexOf('// Install')) + ';FILES');
check('all of them are cached for offline use', own.filter(([file, v]) => !cached.includes(`${file}?v=${v}`)), []);
check('every cached file exists', cached.filter(file => file !== './' && !fs.existsSync(path.join(__dirname, '..', file.split('?')[0]))), []);

const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const used = new Set([...app.matchAll(/byId\('([\w-]+)'\)/g)].map(m => m[1]));
check(`the page has all ${used.size} elements app.js looks up by name`, [...used].filter(id => !ids.has(id)), []);

console.log(fail ? `\n${fail} checks failed` : '\nall version checks passed');
process.exit(fail ? 1 : 0);
