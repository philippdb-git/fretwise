// Replays the riffs in a songs recording: node tools/riff_replay.js <fretwise-songs-*.wav> [...]
//
// With "Show detection details" on, Songs saves the riff played last ("Save recording"; before
// v48 the last 5 minutes, with several riffs and songs).
// Every riff in it is run through the same note follower as the app, and both results are
// printed: '✓E3' = right note, '✗G3' = heard a wrong note, '»' = skipped by the player.
const path = require('path');
const Riffs = require('../riffs.js');
const { readWav, describeMic } = require('./wav.js');

const FEED_S = 0.02; // samples per call, about as in the app

// A note, or the notes of a step.
const namesOf = midis => [].concat(midis).map(Riffs.midiName).join('+');

function eventText({ type, index, midi, missing }, steps) {
  if (type === 'skip') return '»';
  if (type === 'right') return '✓' + namesOf(steps[index]);
  if (missing) return '✗missing ' + namesOf(missing);
  return '✗' + (midi == null ? '' : namesOf(midi));
}

function replay(file) {
  const { x, rate, chunks } = readWav(file);
  if (!chunks.fwdb) throw new Error('not a Fretwise recording: ' + file);
  const info = JSON.parse(chunks.fwdb.toString('utf8'));
  const t0 = info.captureStartTime;
  const end = t0 + x.length / rate;
  const starts = info.events.filter(e => e.type === 'riff' || e.type === 'song');
  console.log(`\n=== ${path.basename(file)} · ${(x.length / rate).toFixed(1)} s · app ${info.appVersion || '?'}`);
  console.log(describeMic(info));
  starts.forEach((riff, i) => {
    if (riff.type !== 'riff') return;
    const from = Math.max(t0, riff.t), to = i + 1 < starts.length ? starts[i + 1].t : end;
    if (to <= from) return; // no longer in the recording
    const app = info.events.filter(e => ['right', 'wrong', 'skip'].includes(e.type) && e.t >= from && e.t <= to);
    // The recording may start in the middle of a riff: go on from the note the app was at.
    const first = app.length ? app[0].index : riff.index;
    // Before v59 the lengths of the sections weren't saved: all steps are one section then.
    let start = 0;
    const sections = (riff.lengths || [riff.midis.length]).map(length => riff.midis.slice(start, start += length));
    const follower = Riffs.createFollower(rate, sections);
    for (let i = 0; i < first; i++) follower.skip();
    const skips = app.filter(e => e.type === 'skip').map(e => e.t);
    const heard = [];
    const hop = Math.round(rate * FEED_S);
    for (let at = Math.round((from - t0) * rate); at < (to - t0) * rate; at += hop) {
      while (skips.length && skips[0] <= t0 + at / rate) {
        skips.shift();
        follower.skip();
        heard.push({ type: 'skip', t: t0 + at / rate });
      }
      follower.feed(x.subarray(at, at + hop)).forEach(e => heard.push({ ...e, missing: e.missing && e.missing.map(place => riff.midis[e.index][place]), t: t0 + (at + hop) / rate }));
    }
    const text = list => list.map(e => eventText(e, riff.midis) + '@' + (e.t - t0).toFixed(1)).join(' ') || '(nothing)';
    const tally = list => `${list.filter(e => e.type === 'right').length} right, ${list.filter(e => e.type === 'wrong').length} wrong`;
    console.log(`\n${riff.song}: ${riff.name} (${riff.midis.map(namesOf).join(' ')}), ${(from - t0).toFixed(1)}–${(to - t0).toFixed(1)} s`);
    console.log(`  app:    ${tally(app)}\n    ${text(app)}`);
    console.log(`  replay: ${tally(heard)}\n    ${text(heard)}`);
  });
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('usage: node tools/riff_replay.js <fretwise-songs-*.wav> [...]');
  process.exit(1);
}
files.forEach(replay);
