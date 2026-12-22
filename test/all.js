// Runs every test file: node test/all.js
const { execFileSync } = require('child_process');
const path = require('path');

const FILES = ['detect', 'chords', 'pfc', 'replay', 'strum', 'judge', 'timing', 'drill', 'songs', 'riffs', 'progress', 'version'];
let failed = [];
for (const name of FILES) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, `${name}.test.js`)], { encoding: 'utf8' });
    console.log(`ok    ${name}: ${out.trim().split('\n').pop()}`);
  } catch (err) {
    failed.push(name);
    console.log(`FAIL  ${name}:\n` + (err.stdout || '').split('\n').filter(line => line.startsWith('FAIL')).join('\n'));
  }
}
console.log(failed.length ? `\n${failed.length} test files failed: ${failed.join(', ')}` : '\nall test files passed');
process.exit(failed.length ? 1 : 0);
