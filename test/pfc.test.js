// Perfect Fast Changes tests: node test/pfc.test.js
//
// Music.gradeFirstStrum / createChangeGrader grade the first strum after each change;
// Music.pfcSummary sums up a session.
const Music = require('../music.js');
const { SR, N, pluck, fftDb } = require('./signal.js');

let fail = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}` + (ok ? '' : `: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`));
}

// ---------------------------------------------------------------- gradeFirstStrum
console.log('Grading one strum');
const result = (over = {}) => ({ clean: false, enough: true, bodyMs: 400, dead: [], ringing: [], ...over });
check('nothing judged yet: wait', Music.gradeFirstStrum(null), null);
check('clean: perfect', Music.gradeFirstStrum(result({ clean: true })), { grade: 'perfect', problems: [] });
check('not every string heard yet: wait', Music.gradeFirstStrum(result({ enough: false, bodyMs: 900 })), null);
check('heard, not clean yet, still early: wait', Music.gradeFirstStrum(result({ bodyMs: 400 })), null);
check('heard, not clean after 700 ms: fixed', Music.gradeFirstStrum(result({ bodyMs: 700, dead: [{ string: 5, label: 'high E', fret: 0 }] })),
  { grade: 'fixed', problems: [{ string: 5, label: 'high E', kind: 'dead', fret: 0 }] });
check('a muted string ringing is a problem too', Music.gradeFirstStrum(result({ bodyMs: 800, ringing: [{ string: 1, label: 'A' }] })).problems,
  [{ string: 1, label: 'A', kind: 'ringing', fret: -1 }]);
check('strings fine but not the chord: "notes"', Music.gradeFirstStrum(result({ bodyMs: 800 })).problems,
  [{ string: null, label: 'notes', kind: 'notes', fret: null }]);
check('strum over early, heard enough: fixed', Music.gradeFirstStrum(result({ bodyMs: 300 }), { ended: true }).grade, 'fixed');
check('strum over, too short to judge: no grade', Music.gradeFirstStrum(result({ enough: false }), { ended: true }), null);

// ---------------------------------------------------------------- createChangeGrader with the real judge
console.log('\nGrading changes (synthetic strums through the strum judge)');
const FRAME_MS = 40;
const notesOf = frets => frets.map((f, s) => (f < 0 ? null : Music.STRINGS[s].midi + f)).filter(n => n != null);
const spectra = new Map();
function spectrum(frets) {
  const key = frets.join(',');
  if (!spectra.has(key)) {
    const db = fftDb(pluck(notesOf(frets).map(Music.midiToFreq), N, 11));
    spectra.set(key, { db, chroma: Music.chromaFromSpectrum(db, SR, N) });
  }
  return spectra.get(key);
}
// soft: a soft strum (createLevelTracker's softStrum) this long (ms) after the onsetId began.
// Plays strums ([{ frets, onsetId, ms, soft }]) one after the other against `chordKey`, through a
// strum judge and a grader started at time 0 with the old chord's strum (onset 1) ringing.
// Returns { grade (first decided), record (at the first clean frame, or null), cleanAt }.
function playChange(chordKey, strums) {
  const chord = Music.CHORD_BY_KEY[chordKey];
  const judge = Music.createStrumJudge();
  const grader = Music.createChangeGrader();
  grader.start(0, 1);
  let now = 0, grade = null, record = null;
  for (const strum of strums) {
    const { db, chroma } = spectrum(strum.frets);
    for (let t = 0; t <= strum.ms; t += FRAME_MS, now += FRAME_MS) {
      const frame = { loud: true, chroma, spectrum: { db, sampleRate: SR, fftSize: N }, rms: 0.05, dt: FRAME_MS, sinceOnset: t + (strum.soft || 0), onsetId: strum.onsetId };
      frame.softStrum = Boolean(strum.soft) && t === 0;
      const r = judge.feed(frame, chord);
      if (strum.onsetId === 1) continue; // the old chord still ringing isn't judged
      const g = grader.feed(strum.onsetId, r, now);
      if (g && !grade) grade = g;
      if (r && r.clean && !record) {
        record = grader.clean(now);
        return { grade, record };
      }
    }
  }
  return { grade, record };
}
const D = Music.CHORD_BY_KEY.D.frets, G = Music.CHORD_BY_KEY.G.frets;
{
  // The G still rings for 300 ms, then a clean D 400 ms after the change.
  const out = playChange('D', [{ frets: G, onsetId: 1, ms: 360 }, { frets: D, onsetId: 2, ms: 900 }]);
  check('clean first strum: perfect', out.grade && out.grade.grade, 'perfect');
  check('...the old chord ringing is not graded against the new one', out.record.grade, 'perfect');
  check('...change time = last clean -> first new strum (0.4 s)', Math.round(out.record.changeSec * 10) / 10, 0.4);
  check('...time until clean is later', out.record.cleanSec > out.record.changeSec, true);
}
{
  // D with the low E ringing (a muted string), then a clean D.
  const dLowE = [0, -1, 0, 2, 3, 2];
  const out = playChange('D', [{ frets: dLowE, onsetId: 2, ms: 1000 }, { frets: D, onsetId: 3, ms: 900 }]);
  check('muted string ringing on the first strum: fixed', out.grade && out.grade.grade, 'fixed');
  check('...the low E is named', out.grade.problems.map(p => `${p.label}:${p.kind}`), ['low E:ringing']);
  check('...and the change still ends clean, recorded as fixed', out.record && out.record.grade, 'fixed');
}
{
  // D with the high E muted (a dead open string), re-strummed after 300 ms (before 700 ms).
  const dDeadE = [-1, -1, 0, 2, 3, -1];
  const out = playChange('D', [{ frets: dDeadE, onsetId: 2, ms: 520 }, { frets: D, onsetId: 3, ms: 900 }]);
  check('re-strummed before 700 ms: fixed when the next strum starts', out.grade && out.grade.grade, 'fixed');
  check('...high E named', out.grade.problems.map(p => p.label), ['high E']);
}
{
  // The same mistake, corrected with a strum too soft for the loudness to show.
  const out = playChange('D', [{ frets: [-1, -1, 0, 2, 3, -1], onsetId: 2, ms: 640 }, { frets: D, onsetId: 2, soft: 680, ms: 900 }]);
  check('corrected with a soft strum: still fixed, not perfect', out.record && out.record.grade, 'fixed');
}
{
  // The old G still rings, and a finger noise sounds like a soft strum: not the first strum.
  const out = playChange('D', [{ frets: G, onsetId: 1, ms: 600 }, { frets: G, onsetId: 1, soft: 640, ms: 600 }, { frets: D, onsetId: 2, ms: 900 }]);
  check('a noise while the old chord rings is not graded', out.record && out.record.grade, 'perfect');
}
{
  // A tiny first strum (cut off before anything could be judged), then a clean one.
  const out = playChange('D', [{ frets: D, onsetId: 2, ms: 120 }, { frets: D, onsetId: 3, ms: 900 }]);
  check('a strum too short to judge does not count: the next clean one is perfect', out.grade && out.grade.grade, 'perfect');
  check('...but the change time starts at the first sound', Math.round(out.record.changeSec * 100) / 100, 0);
}

{
  // Clean before any strum was graded (e.g. the very first frame is already clean).
  const grader = Music.createChangeGrader();
  grader.start(1000, 7);
  check('clean without a graded strum: counted perfect, change time 0', grader.clean(1600), { grade: 'perfect', problems: [], changeSec: 0.6, cleanSec: 0.6 });
  check('...nothing graded yet', grader.graded, null);
  check('the old chord\'s strum is ignored', grader.feed(7, { clean: true, enough: true, bodyMs: 900 }, 1100), null);
}

// ---------------------------------------------------------------- pfcSummary
console.log('\nSession summary');
const change = (from, to, grade, changeSec, problems = []) => ({ from, to, grade, problems, changeSec, cleanSec: changeSec + 0.5 });
const deadE = [{ string: 5, label: 'high E', kind: 'dead', fret: 0 }];
{
  const s = Music.pfcSummary([]);
  check('empty session', [s.total, s.perfect, s.avgChange, s.tips], [0, 0, null, []]);
}
{
  const changes = [
    change('G', 'D', 'perfect', 1.0), change('D', 'G', 'perfect', 1.2),
    change('G', 'D', 'fixed', 1.0, deadE), change('D', 'G', 'perfect', 1.2),
    change('G', 'D', 'fixed', 1.0, deadE), change('D', 'G', 'perfect', 1.0),
    change('G', 'D', 'fixed', 1.0, deadE), change('D', 'G', 'perfect', 1.0),
  ];
  const s = Music.pfcSummary(changes);
  check('counts: 8 changes, 5 perfect (63%)', [s.total, s.perfect, Math.round(s.perfectShare * 100)], [8, 5, 63]);
  check('average change time', Math.round(s.avgChange * 100) / 100, 1.05);
  check('per direction', s.directions.map(d => `${d.from}→${d.to} ${d.perfect}/${d.count}`), ['G→D 1/4', 'D→G 4/4']);
  check('the string that caused the fixes', s.worstString && [s.worstString.chord, s.worstString.label, s.worstString.count], ['D', 'high E', 3]);
  check('...gets a tip', s.tips[0], 'In D, the open high E string is often touched: land the fingers on their tips, arched.');
}
{
  const fretted = [{ string: 4, label: 'B', kind: 'dead', fret: 3 }];
  const s = Music.pfcSummary([1, 2, 3].map(() => change('G', 'D', 'fixed', 1.0, fretted)));
  check('a fretted string tip names the finger', s.tips[0], 'In D, finger 3 on the B string (fret 3) often lands short: aim it right behind the fret as you change.');
}
{
  const ring = [{ string: 1, label: 'A', kind: 'ringing', fret: -1 }];
  const s = Music.pfcSummary([1, 2, 3].map(() => change('D', 'G5-rock', 'fixed', 1.0, ring)));
  check('a muted string tip says how to mute it', s.tips[0], 'In Rock G, let finger 2 lean against the A string as it lands, so the string is muted from the first strum.');
}
check('thumb mute tip', Music.pfcStringTip({ chord: 'D/F#', string: 1, label: 'A', kind: 'ringing', fret: -1 }),
  'In D/F#, bring your thumb over the neck as you change, so it mutes the A string from the first strum.');
check('muted string without mute info: aim the strum', Music.pfcStringTip({ chord: 'D', string: 0, label: 'low E', kind: 'ringing', fret: -1 }),
  'In D, aim your strum: the low E string should stay silent.');
check('notes tip', Music.pfcStringTip({ chord: 'Cadd9', string: null, label: 'notes', kind: 'notes', fret: null }),
  'Cadd9 often didn\'t sound like the chord on the first strum: place all fingers before you strum.');
check('a thumb-fretted string: "your thumb"', Music.pfcStringTip({ chord: 'D/F#', string: 0, label: 'low E', kind: 'dead', fret: 2 }),
  'In D/F#, your thumb on the low E string (fret 2) often lands short: aim it right behind the fret as you change.');
{
  const s = Music.pfcSummary([change('G', 'D', 'fixed', 1, deadE), change('D', 'G', 'fixed', 1, [{ string: 0, label: 'low E', kind: 'dead', fret: 3 }]), change('G', 'D', 'perfect', 1), change('D', 'G', 'perfect', 1)]);
  check('different strings each once: no string tip', s.tips.some(t => t.includes('often')), false);
}
{
  const slow = [1, 2, 3, 4, 5, 6].map(i => change(i % 2 ? 'G' : 'D', i % 2 ? 'D' : 'G', 'perfect', 2.2));
  check('perfect but slow: "lift all fingers together"', Music.pfcSummary(slow).tips.some(t => t.includes('lift all fingers together')), true);
}
{
  const rushed = [1, 2, 3, 4, 5, 6].map(i => change(i % 2 ? 'G' : 'D', i % 2 ? 'D' : 'G', i < 5 ? 'fixed' : 'perfect', 0.7));
  const tips = Music.pfcSummary(rushed).tips;
  check('fast but often fixed: "quality over speed"', tips.some(t => t.includes('quality over speed')), true);
  check('...not "lift all fingers"', tips.some(t => t.includes('lift all fingers')), false);
}
{
  const lopsided = [1, 2, 3, 4, 5, 6].map(i => (i % 2 ? change('G', 'D', 'perfect', 2.4) : change('D', 'G', 'perfect', 1.0)));
  check('one direction much slower: named', Music.pfcSummary(lopsided).tips.some(t => t.startsWith('G → D is your slower direction')), true);
}
{
  const many = [1, 2, 3, 4, 5, 6].map(i => change(i % 2 ? 'G' : 'D', i % 2 ? 'D' : 'G', 'fixed', i % 2 ? 0.5 : 1.1, deadE));
  check('at most 3 tips', Music.pfcSummary(many).tips.length <= 3, true);
}

console.log(`\n${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
