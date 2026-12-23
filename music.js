// Music theory + signal analysis for Fretwise. Pure functions, no DOM.
// Works in the browser (window.Music) and in Node (module.exports) for tests.
//
// Contents:
//   1. Notes, strings and chord shapes
//   2. Pitch detection (YIN) for the tuner
//   3. Chroma: which of the 12 notes are sounding, from an FFT
//   4. Per-string checks at exact pitches
//   5. Chord matching
//   6. Live analysis: level tracking and strum judging (shared with the offline tests)
//   7. Strum onsets and timing (strumming practice)
//   8. Strumming coach: findings and tips from one session
//   9. Chord changes: which changes are common in songs, for picking the next chord
//  10. Practice streak and minutes played per day (the Progress tab)
//  11. Session timing: the phone's sound delay, drill and strumming screens, chords in time
//  12. Hints: what to fix when a chord isn't clean
//  13. Strum timing in the metronome drill: summary and findings
//  14. Perfect Fast Changes: grading the first strum, summary and tips
(function (root) {
  'use strict';

  // ======================================================================
  // Small helpers (also used by app.js and the tools)
  // ======================================================================

  // The middle value; for an even count the mean of the two middle values.
  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // The upper of the two middle values for an even count (no averaging). The strum judge's
  // per-string check was tuned with this one, so it keeps it.
  function upperMedian(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  // "A", "A and B", "A, B and C" (or with another word, such as "or").
  function joinWithAnd(items, word = 'and') {
    if (items.length < 2) return items.join('');
    return items.slice(0, -1).join(', ') + ` ${word} ` + items[items.length - 1];
  }

  const STROKE_NAMES = { D: 'down-strum', U: 'up-strum' };

  // ======================================================================
  // 1. Notes, strings and chord shapes
  // ======================================================================

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // Standard tuning, low E to high e, as MIDI numbers.
  const STRINGS = [
    { name: 'E', label: 'E2', midi: 40 },
    { name: 'A', label: 'A2', midi: 45 },
    { name: 'D', label: 'D3', midi: 50 },
    { name: 'G', label: 'G3', midi: 55 },
    { name: 'B', label: 'B3', midi: 59 },
    { name: 'e', label: 'E4', midi: 64 },
  ];

  // Names of the strings as shown in hints, low E to high e.
  const STRING_LABELS = ['low E', 'A', 'D', 'G', 'B', 'high E'];

  // Semitones above the root for each chord type.
  const INTERVALS = {
    maj: [0, 4, 7],
    min: [0, 3, 7],
    '7': [0, 4, 7, 10],
    maj7: [0, 4, 7, 11],
    m7: [0, 3, 7, 10],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
    '7sus4': [0, 5, 7, 10],
    add9: [0, 2, 4, 7],
    add11: [0, 4, 5, 7],
    '69': [0, 2, 4, 7, 9],
    '5': [0, 7],
  };

  // The chords the app teaches, in groups that follow JustinGuitar's Beginner Course.
  //   key: unique id (saved in settings and scores); name: chord name shown; chip: short text
  //     for the pickers when it differs from the name (another grip of the same chord)
  //   root: pitch class (0 = C); type: see INTERVALS
  //   frets: low E -> high e, -1 = muted / not played; fingers: 0 = none, 1 = index ...
  //     4 = little finger, 'T' = thumb over the neck
  //   barre: { fret, from, to } one finger across strings `from`..`to` (string indices)
  //   baseFret: first fret shown in the diagram, for shapes high up the neck
  //   mutes: how each muted string is kept quiet, for the hints: { string: { by: 'lean',
  //     finger } | { by: 'thumb' } | { by: 'flat' } }. Muted strings not listed simply
  //     aren't strummed.
  //   slash: true for slash chords (the lowest played note is the bass)
  //   note: a tip shown with the chord
  const CHORD_GROUPS = [
    { id: 'grade1', name: 'Grade 1' },
    { id: 'stuck34', name: 'Stuck 3&4 (Module 8)' },
    { id: 'f', name: 'F and cheats (Module 9)' },
    { id: 'easy', name: 'Easier grips (Module 10)' },
    { id: 'sus', name: 'Sus chords (Module 11)' },
    { id: 'power', name: 'Power chords (Module 12)' },
    { id: 'sevenths', name: '7ths, second grips (Module 13)' },
    { id: 'slash', name: 'Slash chords (Module 14)' },
  ];
  const T = 'T'; // thumb
  const CHORDS = [
    // Grade 1
    { key: 'C', group: 'grade1', root: 0, type: 'maj', frets: [-1, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] },
    { key: 'G', group: 'grade1', root: 7, type: 'maj', frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3] },
    { key: 'D', group: 'grade1', root: 2, type: 'maj', frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2] },
    { key: 'A', group: 'grade1', root: 9, type: 'maj', frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0] },
    { key: 'E', group: 'grade1', root: 4, type: 'maj', frets: [0, 2, 2, 1, 0, 0], fingers: [0, 2, 3, 1, 0, 0] },
    { key: 'Am', group: 'grade1', root: 9, type: 'min', frets: [-1, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] },
    { key: 'Em', group: 'grade1', root: 4, type: 'min', frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0] },
    { key: 'Dm', group: 'grade1', root: 2, type: 'min', frets: [-1, -1, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1] },
    { key: 'A7', group: 'grade1', root: 9, type: '7', frets: [-1, 0, 2, 0, 2, 0], fingers: [0, 0, 2, 0, 3, 0] },
    { key: 'B7', group: 'grade1', root: 11, type: '7', frets: [-1, 2, 1, 2, 0, 2], fingers: [0, 2, 1, 3, 0, 4] },
    { key: 'C7', group: 'grade1', root: 0, type: '7', frets: [-1, 3, 2, 3, 1, 0], fingers: [0, 3, 2, 4, 1, 0] },
    { key: 'D7', group: 'grade1', root: 2, type: '7', frets: [-1, -1, 0, 2, 1, 2], fingers: [0, 0, 0, 2, 1, 3] },
    { key: 'E7', group: 'grade1', root: 4, type: '7', frets: [0, 2, 0, 1, 0, 0], fingers: [0, 2, 0, 1, 0, 0] },
    { key: 'G7', group: 'grade1', root: 7, type: '7', frets: [3, 2, 0, 0, 0, 1], fingers: [3, 2, 0, 0, 0, 1] },
    { key: 'Fmaj7', group: 'grade1', root: 5, type: 'maj7', frets: [-1, -1, 3, 2, 1, 0], fingers: [0, 0, 3, 2, 1, 0] },

    // Stuck 3&4: fingers 3 and 4 stay on the B and high E strings at fret 3.
    { key: 'G-big', name: 'G', chip: 'Big G', group: 'stuck34', root: 7, type: 'maj', frets: [3, 2, 0, 0, 3, 3], fingers: [2, 1, 0, 0, 3, 4], note: 'Big G: four fingers, 3 and 4 on the top two strings' },
    { key: 'G5-rock', name: 'G5', chip: 'Rock G', group: 'stuck34', root: 7, type: '5', frets: [3, -1, 0, 0, 3, 3], fingers: [2, 0, 0, 0, 3, 4], mutes: { 1: { by: 'lean', finger: 2 } }, note: 'Rock G: finger 2 leans against the A string to mute it' },
    { key: 'Cadd9', group: 'stuck34', root: 0, type: 'add9', frets: [-1, 3, 2, 0, 3, 3], fingers: [0, 2, 1, 0, 3, 4] },
    { key: 'Dsus4', group: 'stuck34', root: 2, type: 'sus4', frets: [-1, -1, 0, 2, 3, 3], fingers: [0, 0, 0, 1, 3, 4] },
    { key: 'A7sus4', chip: 'A7sus4 (open G)', group: 'stuck34', root: 9, type: '7sus4', frets: [-1, 0, 2, 0, 3, 3], fingers: [0, 0, 1, 0, 3, 4], note: 'With the open G string' },
    { key: 'A7sus4-2', name: 'A7sus4', chip: 'A7sus4 (fretted G)', group: 'stuck34', root: 9, type: '7sus4', frets: [-1, 0, 2, 2, 3, 3], fingers: [0, 0, 1, 2, 3, 4], note: 'With the G string fretted' },
    { key: 'Em7', group: 'stuck34', root: 4, type: 'm7', frets: [0, 2, 2, 0, 3, 3], fingers: [0, 1, 2, 0, 3, 4] },
    { key: 'Dadd11/F#', group: 'stuck34', root: 2, type: 'add11', slash: true, frets: [2, -1, 0, 2, 3, 3], fingers: [1, 0, 0, 2, 3, 4], mutes: { 1: { by: 'lean', finger: 1 } }, note: 'Finger 1 on the low E string leans against the A string to mute it' },
    { key: 'F6/9', group: 'stuck34', root: 5, type: '69', frets: [-1, -1, 3, 2, 3, 3], fingers: [0, 0, 2, 1, 3, 4] },

    // F and cheats
    { key: 'F', chip: 'Mini F', group: 'f', root: 5, type: 'maj', frets: [-1, -1, 3, 2, 1, 1], fingers: [0, 0, 3, 2, 1, 1], barre: { fret: 1, from: 4, to: 5 }, note: 'Mini F: finger 1 covers the top two strings' },
    { key: 'Fmaj7/C', group: 'f', root: 5, type: 'maj7', slash: true, frets: [-1, 3, 3, 2, 1, 0], fingers: [0, 3, 4, 2, 1, 0] },
    { key: 'F-barre', name: 'F', chip: 'F barre', group: 'f', root: 5, type: 'maj', frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1], barre: { fret: 1, from: 0, to: 5 }, note: 'Full barre: finger 1 across all six strings' },
    { key: 'G-fshape', name: 'G', chip: 'G (F shape, fret 3)', group: 'f', root: 7, type: 'maj', frets: [3, 5, 5, 4, 3, 3], fingers: [1, 3, 4, 2, 1, 1], barre: { fret: 3, from: 0, to: 5 }, note: 'The F barre shape moved up to fret 3' },
    { key: 'A-fshape', name: 'A', chip: 'A (F shape, fret 5)', group: 'f', root: 9, type: 'maj', frets: [5, 7, 7, 6, 5, 5], fingers: [1, 3, 4, 2, 1, 1], barre: { fret: 5, from: 0, to: 5 }, baseFret: 5, note: 'The F barre shape moved up to fret 5' },

    // Easier grips
    { key: 'G-weak', name: 'G', chip: 'Weak Finger G', group: 'easy', root: 7, type: 'maj', frets: [3, -1, 0, 0, 0, 3], fingers: [3, 0, 0, 0, 0, 4], mutes: { 1: { by: 'lean', finger: 3 } }, note: 'Weak Finger G: finger 3 leans against the A string to mute it' },
    { key: 'A-mini', name: 'A', chip: 'First-finger A', group: 'easy', root: 9, type: 'maj', frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 1, 1, 0], barre: { fret: 2, from: 2, to: 4 }, note: 'Finger 1 lies across the D, G and B strings at fret 2' },

    // Sus chords
    { key: 'Dsus2', group: 'sus', root: 2, type: 'sus2', frets: [-1, -1, 0, 2, 3, 0], fingers: [0, 0, 0, 1, 3, 0] },
    { key: 'Asus2', group: 'sus', root: 9, type: 'sus2', frets: [-1, 0, 2, 2, 0, 0], fingers: [0, 0, 1, 2, 0, 0] },
    { key: 'Asus4', group: 'sus', root: 9, type: 'sus4', frets: [-1, 0, 2, 2, 3, 0], fingers: [0, 0, 1, 2, 4, 0] },
    { key: 'Esus4', group: 'sus', root: 4, type: 'sus4', frets: [0, 2, 2, 2, 0, 0], fingers: [0, 2, 3, 4, 0, 0] },

    // Power chords: root and fifth (2 notes), or with the octave on top (3 notes).
    { key: 'E5', chip: 'E5 (2 notes)', group: 'power', root: 4, type: '5', frets: [0, 2, -1, -1, -1, -1], fingers: [0, 1, 0, 0, 0, 0] },
    { key: 'E5-3', name: 'E5', chip: 'E5 (3 notes)', group: 'power', root: 4, type: '5', frets: [0, 2, 2, -1, -1, -1], fingers: [0, 1, 2, 0, 0, 0] },
    { key: 'A5', chip: 'A5 (2 notes)', group: 'power', root: 9, type: '5', frets: [-1, 0, 2, -1, -1, -1], fingers: [0, 0, 1, 0, 0, 0] },
    { key: 'A5-3', name: 'A5', chip: 'A5 (3 notes)', group: 'power', root: 9, type: '5', frets: [-1, 0, 2, 2, -1, -1], fingers: [0, 0, 1, 2, 0, 0] },
    { key: 'D5', chip: 'D5 (2 notes)', group: 'power', root: 2, type: '5', frets: [-1, -1, 0, 2, -1, -1], fingers: [0, 0, 0, 1, 0, 0] },
    { key: 'D5-3', name: 'D5', chip: 'D5 (3 notes)', group: 'power', root: 2, type: '5', frets: [-1, -1, 0, 2, 3, -1], fingers: [0, 0, 0, 1, 3, 0] },
    { key: 'G5', chip: 'G5 (2 notes)', group: 'power', root: 7, type: '5', frets: [3, 5, -1, -1, -1, -1], fingers: [1, 3, 0, 0, 0, 0] },
    { key: 'G5-3', name: 'G5', chip: 'G5 (3 notes)', group: 'power', root: 7, type: '5', frets: [3, 5, 5, -1, -1, -1], fingers: [1, 3, 4, 0, 0, 0] },
    { key: 'C5', chip: 'C5 (2 notes)', group: 'power', root: 0, type: '5', frets: [-1, 3, 5, -1, -1, -1], fingers: [0, 1, 3, 0, 0, 0] },
    { key: 'C5-3', name: 'C5', chip: 'C5 (3 notes)', group: 'power', root: 0, type: '5', frets: [-1, 3, 5, 5, -1, -1], fingers: [0, 1, 3, 4, 0, 0] },
    { key: 'F5', chip: 'F5 (2 notes)', group: 'power', root: 5, type: '5', frets: [1, 3, -1, -1, -1, -1], fingers: [1, 3, 0, 0, 0, 0] },
    { key: 'F5-3', name: 'F5', chip: 'F5 (3 notes)', group: 'power', root: 5, type: '5', frets: [1, 3, 3, -1, -1, -1], fingers: [1, 3, 4, 0, 0, 0] },

    // 7ths, second grips
    { key: 'E7-2', name: 'E7', chip: 'E7 (4 fingers)', group: 'sevenths', root: 4, type: '7', frets: [0, 2, 2, 1, 3, 0], fingers: [0, 2, 3, 1, 4, 0], note: 'E7 with finger 4 on the B string' },
    { key: 'A7-mini', name: 'A7', chip: 'A7 (mini barre)', group: 'sevenths', root: 9, type: '7', frets: [-1, 0, 2, 2, 2, 3], fingers: [0, 0, 1, 1, 1, 4], barre: { fret: 2, from: 2, to: 4 }, note: 'First-finger A with finger 4 on the high E string' },

    // Slash chords: the lowest note is the bass, every lower string stays silent.
    { key: 'G/B', group: 'slash', root: 7, type: 'maj', slash: true, frets: [-1, 2, 0, 0, 3, 3], fingers: [0, 1, 0, 0, 3, 4], mutes: { 0: { by: 'lean', finger: 1 } } },
    { key: 'D/F#', group: 'slash', root: 2, type: 'maj', slash: true, frets: [2, -1, 0, 2, 3, 2], fingers: [T, 0, 0, 1, 3, 2], mutes: { 1: { by: 'thumb' } } },
    { key: 'G/F#', group: 'slash', root: 7, type: 'maj7', slash: true, frets: [2, -1, 0, 0, 3, 3], fingers: [T, 0, 0, 0, 3, 4], mutes: { 1: { by: 'thumb' } } },
    { key: 'C/G', group: 'slash', root: 0, type: 'maj', slash: true, frets: [3, 3, 2, 0, 1, 0], fingers: [4, 3, 2, 0, 1, 0] },
    { key: 'C/E', group: 'slash', root: 0, type: 'maj', slash: true, frets: [0, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] },
    { key: 'C/B', group: 'slash', root: 0, type: 'maj7', slash: true, frets: [-1, 2, 2, 0, 1, 0], fingers: [0, 2, 3, 0, 1, 0] },
    { key: 'A/E', group: 'slash', root: 9, type: 'maj', slash: true, frets: [0, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0] },
    { key: 'D/A', group: 'slash', root: 2, type: 'maj', slash: true, frets: [-1, 0, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2] },
    { key: 'F/A', group: 'slash', root: 5, type: 'maj', slash: true, frets: [-1, 0, 3, 2, 1, 1], fingers: [0, 0, 3, 2, 1, 1], barre: { fret: 1, from: 4, to: 5 } },
  ];
  // Defaults: the name is the key, the chip is the name, no muting info.
  CHORDS.forEach(chord => {
    chord.name = chord.name || chord.key;
    chord.chip = chord.chip || chord.name;
    chord.mutes = chord.mutes || {};
  });
  const CHORD_BY_KEY = Object.fromEntries(CHORDS.map(chord => [chord.key, chord]));

  // Chord name suffix per type, e.g. root A + 'min' -> "Am".
  const SUFFIX = { maj: '', min: 'm', '7': '7', maj7: 'maj7', m7: 'm7', sus2: 'sus2', sus4: 'sus4', '7sus4': '7sus4', add9: 'add9', add11: 'add11', '69': '6/9', '5': '5' };

  // The name the chord detector uses for a chord's notes (root + type), e.g. "G" for Big G
  // and for G/B: grips with the same notes sound alike, the per-string checks tell them apart.
  function soundName(chord) {
    return NOTE_NAMES[chord.root] + SUFFIX[chord.type];
  }

  // Every chord the detector can "hear", so a wrong chord loses to the right name.
  // One entry per root (12) and chord type: { name, tones: [pitch classes] }.
  // Power chords (root and fifth only) are left out: a major or minor chord with a quiet
  // third would otherwise "sound like" a power chord and be rejected. Played as a power
  // chord instead of the full chord, the strings check notices the missing strings.
  const LIBRARY = [];
  for (let rootPc = 0; rootPc < 12; rootPc++) {
    for (const type of Object.keys(INTERVALS).filter(type => type !== '5')) {
      LIBRARY.push({
        name: NOTE_NAMES[rootPc] + SUFFIX[type],
        tones: INTERVALS[type].map(interval => (rootPc + interval) % 12),
      });
    }
  }

  // Pitch classes (0 = C ... 11 = B) of a chord's theoretical notes.
  function chordTones(chord) {
    return INTERVALS[chord.type].map(interval => (chord.root + interval) % 12);
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function freqToMidi(freq) {
    return 69 + 12 * Math.log2(freq / 440);
  }

  // Pitch class (0..11) of a (possibly fractional) MIDI number.
  function pitchClass(midi) {
    return ((Math.round(midi) % 12) + 12) % 12;
  }

  // MIDI numbers of the notes the shape actually plays, low string first.
  function chordNotesMidi(chord) {
    return chord.frets
      .map((fret, string) => (fret < 0 ? null : STRINGS[string].midi + fret))
      .filter(midi => midi !== null);
  }

  // ======================================================================
  // 2. Pitch detection (YIN) for the tuner
  // ======================================================================

  // buf: Float32Array of time-domain samples. Returns {freq, clarity} or null.
  // Searches periods between 1/maxF and 1/minF; `threshold` is YIN's absolute threshold.
  function yin(buf, sampleRate, minF = 60, maxF = 1100, threshold = 0.15) {
    const tauMin = Math.floor(sampleRate / maxF);
    const tauMax = Math.min(Math.floor(sampleRate / minF), Math.floor(buf.length / 2));
    const windowLength = buf.length - tauMax;
    if (windowLength < 256) return null;

    // Difference function: how different the signal is from itself shifted by tau.
    const diffs = new Float32Array(tauMax + 1);
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < windowLength; i++) {
        const diff = buf[i] - buf[i + tau];
        sum += diff * diff;
      }
      diffs[tau] = sum;
    }

    // Cumulative mean normalized difference: removes the bias towards tiny lags.
    const cmnd = new Float32Array(tauMax + 1);
    cmnd[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      runningSum += diffs[tau];
      cmnd[tau] = runningSum > 0 ? (diffs[tau] * tau) / runningSum : 1;
    }

    // First lag below the threshold, then walk down to the bottom of that dip.
    let bestTau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmnd[t] < threshold) {
        while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
        bestTau = t;
        break;
      }
    }
    if (bestTau < 0) return null;

    // Parabolic interpolation around the dip for sub-sample accuracy.
    let refinedTau = bestTau;
    if (bestTau > 1 && bestTau < tauMax) {
      const a = cmnd[bestTau - 1], b = cmnd[bestTau], c = cmnd[bestTau + 1];
      const denom = a - 2 * b + c;
      if (denom !== 0) refinedTau = bestTau + (a - c) / (2 * denom);
    }
    return { freq: sampleRate / refinedTau, clarity: 1 - cmnd[bestTau] };
  }

  // Nearest note + cents, and the nearest guitar string.
  function describePitch(freq) {
    const midi = freqToMidi(freq);
    const nearestMidi = Math.round(midi);
    const cents = (midi - nearestMidi) * 100;

    let stringIdx = 0, bestDist = Infinity;
    STRINGS.forEach((string, i) => {
      const dist = Math.abs(midi - string.midi);
      if (dist < bestDist) {
        bestDist = dist;
        stringIdx = i;
      }
    });

    return {
      note: NOTE_NAMES[pitchClass(nearestMidi)],
      octave: Math.floor(nearestMidi / 12) - 1,
      cents,
      stringIdx,
      stringCents: (midi - STRINGS[stringIdx].midi) * 100,
    };
  }

  // ======================================================================
  // 3. Chroma (12 pitch-class energies) from an FFT
  // ======================================================================

  // dbSpectrum: Float32Array from AnalyserNode.getFloatFrequencyData.
  // Returns 12 values (C..B), normalized so the strongest is 1.
  function chromaFromSpectrum(dbSpectrum, sampleRate, fftSize, minF = 75, maxF = 1050) {
    const chroma = new Float64Array(12);
    const binHz = sampleRate / fftSize;
    const lo = Math.max(2, Math.floor(minF / binHz));
    const hi = Math.min(dbSpectrum.length - 2, Math.ceil(maxF / binHz));
    const magnitude = i => Math.pow(10, dbSpectrum[i] / 20);

    let peakDb = -Infinity;
    for (let i = lo; i <= hi; i++) peakDb = Math.max(peakDb, dbSpectrum[i]);
    const floorDb = peakDb - 45; // ignore anything far below the loudest partial

    for (let i = lo; i <= hi; i++) {
      const value = dbSpectrum[i];
      if (value < floorDb) continue;
      if (value < dbSpectrum[i - 1] || value < dbSpectrum[i + 1]) continue; // local peaks only

      // Refine the peak frequency (parabolic interpolation over the neighbouring bins).
      const a = dbSpectrum[i - 1], b = value, c = dbSpectrum[i + 1];
      const denom = a - 2 * b + c;
      const offset = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
      const freq = (i + offset) * binHz;

      const midi = freqToMidi(freq);
      const deviation = Math.abs(midi - Math.round(midi)); // in semitones
      if (deviation > 0.35) continue; // between notes: noise
      const weight = 1 / (1 + freq / 400); // favour fundamentals over upper partials
      chroma[pitchClass(midi)] += magnitude(i) * weight * (1 - deviation);
    }

    let max = 0;
    for (const value of chroma) max = Math.max(max, value);
    if (max > 0) {
      for (let k = 0; k < 12; k++) chroma[k] /= max;
    }
    return chroma;
  }

  // Cosine similarity between a chroma vector and an ideal chord (1 for each tone).
  function cosine(chroma, tones) {
    let dot = 0, norm = 0;
    for (let k = 0; k < 12; k++) norm += chroma[k] * chroma[k];
    for (const tone of tones) dot += chroma[tone];
    if (norm === 0) return 0;
    return dot / (Math.sqrt(norm) * Math.sqrt(tones.length));
  }

  // ======================================================================
  // 4. Per-string checks at exact pitches
  // ======================================================================
  // Unlike chroma, these look at one exact frequency, so the octave matters.

  // Loudest dB value within ±cents of freq (always at least the bins either side of it).
  function bandPeakDb(db, sampleRate, fftSize, freq, cents = 45) {
    const binHz = sampleRate / fftSize;
    const ratio = Math.pow(2, cents / 1200);
    let lo = Math.floor(freq / ratio / binHz);
    let hi = Math.ceil(freq * ratio / binHz);
    lo = Math.max(1, Math.min(lo, Math.round(freq / binHz) - 1));
    hi = Math.min(db.length - 1, Math.max(hi, Math.round(freq / binHz) + 1));
    let peak = -Infinity;
    for (let i = lo; i <= hi; i++) peak = Math.max(peak, db[i]);
    return peak;
  }

  // Median dB in the bands 1–2.5 semitones either side of freq: the local "floor".
  function localFloorDb(db, sampleRate, fftSize, freq) {
    const binHz = sampleRate / fftSize;
    const values = [];
    const bandsInSemitones = [[-2.5, -1], [1, 2.5]];
    for (const [from, to] of bandsInSemitones) {
      const lo = Math.floor(freq * Math.pow(2, from / 12) / binHz);
      const hi = Math.ceil(freq * Math.pow(2, to / 12) / binHz);
      for (let i = Math.max(1, lo); i <= hi && i < db.length; i++) values.push(db[i]);
    }
    values.sort((x, y) => x - y);
    return values.length ? values[Math.floor(values.length / 2)] : -Infinity;
  }

  // Like localFloorDb, but the quieter of the two sides: a played note next to the pitch
  // (on one side) doesn't raise the floor. Used for muted strings, where the checked pitch
  // sits between played notes.
  function quieterSideFloorDb(db, sampleRate, fftSize, freq) {
    const binHz = sampleRate / fftSize;
    const sides = [[-2.5, -1], [1, 2.5]].map(([from, to]) => {
      const values = [];
      const lo = Math.floor(freq * Math.pow(2, from / 12) / binHz);
      const hi = Math.ceil(freq * Math.pow(2, to / 12) / binHz);
      for (let i = Math.max(1, lo); i <= hi && i < db.length; i++) values.push(db[i]);
      values.sort((x, y) => x - y);
      return values.length ? values[Math.floor(values.length / 2)] : Infinity;
    });
    return Math.min(...sides);
  }

  // How far (dB) the pitch at freq stands out above the nearby spectrum.
  function prominenceAt(db, sampleRate, fftSize, freq) {
    return bandPeakDb(db, sampleRate, fftSize, freq) - localFloorDb(db, sampleRate, fftSize, freq);
  }

  // Muted strings (x) that must stay silent, and how the app checks them.
  // - A muted string is checked at its open note, unless that note (in any octave) is in the
  //   chord: then its ringing can't be told apart from the chord (the low E in C, the A string
  //   in Fmaj7), so it isn't checked.
  // - In slash chords the strings below the bass are checked at the open note and frets 1–4
  //   (any note below the bass is wrong, even a chord tone), up to 2 semitones below the bass.
  // - A note counts as sounding only when two of its first three harmonics stand out (the
  //   second strongest decides), or its one checkable harmonic above 150 Hz does. Phone mics hear little of the low fundamentals, and the
  //   guitar body resonates around 100 Hz, so one pitch alone isn't trusted (tuned on the
  //   real recordings: a D chord's unplayed low E reached 21 dB at G#2 from the body alone).
  //   Only harmonics that no played note or overtone comes close to (CHECK_CLEARANCE) are
  //   used; a note with fewer than two such harmonics can't be checked.
  // Returns { checks: [{ string, label, notes: [{ midi, pitches }], belowBass, below, above }],
  //   unchecked: [labels] }. below/above: below the lowest / above the highest played string.
  const BASS_CHECK_FRETS = 4;
  const CHECK_HARMONICS = [1, 2, 3];
  // A checked pitch must be this far from every played note and its harmonics 2–12: at least
  // 1.1 semitones, and at least 15 Hz (about 5 FFT bins, the width of a peak at low pitches).
  // Above 1 kHz the played notes' overtones are too dense to tell anything apart.
  const CHECK_CLEARANCE = { semitones: 1.1, hz: 15 };
  const CHECK_PLAYED_HARMONICS = 12;
  const CHECK_MAX_HZ = 1000;
  // A note with only one clear harmonic is checked only if that harmonic is above this
  // (the body resonance and weak phone bass make single low pitches unreliable).
  const CHECK_SINGLE_MIN_HZ = 150;
  function mutedStringChecks(chord) {
    const playedMidis = chordNotesMidi(chord);
    const playedPcs = new Set(playedMidis.map(pitchClass));
    const bassString = chord.frets.findIndex(fret => fret >= 0);
    const topString = 5 - [...chord.frets].reverse().findIndex(fret => fret >= 0);
    const lowest = Math.min(...playedMidis);
    const playedFreqs = [];
    playedMidis.forEach(midi => {
      for (let h = 1; h <= CHECK_PLAYED_HARMONICS; h++) playedFreqs.push(midiToFreq(midi) * h);
    });
    const clear = midi => {
      const freq = midiToFreq(midi);
      const near = playedFreqs.some(other => Math.abs(freq - other) < CHECK_CLEARANCE.hz
        || Math.abs(12 * Math.log2(freq / other)) < CHECK_CLEARANCE.semitones);
      // The floor is measured 1–2.5 semitones either side (the quieter side counts): with
      // played sound on both sides there is no clean floor.
      const sideBusy = (from, to) => playedFreqs.some(other => {
        const semitones = 12 * Math.log2(other / freq);
        return semitones >= from && semitones <= to;
      });
      return freq <= CHECK_MAX_HZ && !near && !(sideBusy(-2.5, -1) && sideBusy(1, 2.5));
    };
    // The note with its clear harmonics, or null if it can't be checked: it needs two clear
    // harmonics, or one well above the body resonance.
    const checkable = midi => {
      const pitches = CHECK_HARMONICS.map(h => midi + 12 * Math.log2(h)).filter(clear);
      if (pitches.length >= 2) return { midi, pitches };
      if (pitches.length === 1 && midiToFreq(pitches[0]) >= CHECK_SINGLE_MIN_HZ) return { midi, pitches };
      return null;
    };

    const checks = [];
    const unchecked = [];
    chord.frets.forEach((fret, string) => {
      if (fret >= 0) return;
      const open = STRINGS[string].midi + (chord.capo || 0); // capo: see withCapo in songs.js
      const place = { below: string < bassString, above: string > topString };
      const belowBass = Boolean(chord.slash) && string < bassString;
      const candidates = [];
      if (belowBass) {
        for (let f = 0; f <= BASS_CHECK_FRETS; f++) if (open + f <= lowest - 2) candidates.push(open + f);
      } else if (!playedPcs.has(pitchClass(open))) {
        candidates.push(open);
      }
      const notes = candidates.map(checkable).filter(Boolean);
      if (notes.length) checks.push({ string, label: STRING_LABELS[string], notes, belowBass, ...place });
      else unchecked.push(STRING_LABELS[string]);
    });
    return { checks, unchecked };
  }

  // A ringing string is never far quieter than the chord: a checked pitch more than this
  // far (dB) below the loudest played note is noise, however much it stands out locally.
  const MUTED_MAX_BELOW_CHORD_DB = 35;

  // How strongly each checked muted string sounds in one spectrum: per note the second
  // strongest of its harmonics, and the strongest note. [{ string, prominence }]
  function mutedProminences(spectrum, chord) {
    const { db, sampleRate, fftSize } = spectrum;
    const loudest = Math.max(...chordNotesMidi(chord).map(midi => bandPeakDb(db, sampleRate, fftSize, midiToFreq(midi))));
    return mutedStringChecks(chord).checks.map(check => ({
      string: check.string,
      prominence: Math.max(...check.notes.map(note => {
        const levels = note.pitches.map(midi => {
          const freq = midiToFreq(midi);
          const peak = bandPeakDb(db, sampleRate, fftSize, freq);
          if (peak < loudest - MUTED_MAX_BELOW_CHORD_DB) return 0;
          return peak - quieterSideFloorDb(db, sampleRate, fftSize, freq);
        }).sort((a, b) => b - a);
        return levels.length > 1 ? levels[1] : levels[0];
      })),
    }));
  }

  // Played strings the app can hardly judge: a lower string of the shape has an overtone at the
  // same pitch (2nd, 3rd or 4th: an octave, an octave and a fifth, two octaves above it), so the
  // pitch still sounds when the string itself is silent. In Em: D, B and high E. Returns labels.
  const COVERING_OVERTONES = [12, 19, 24]; // semitones above the lower string's note
  function coveredStrings(chord) {
    const midis = chord.frets.map((fret, string) => (fret < 0 ? null : STRINGS[string].midi + fret));
    return STRING_LABELS.filter((_, string) => midis[string] != null
      && midis.slice(0, string).some(lower => lower != null && COVERING_OVERTONES.includes(midis[string] - lower)));
  }

  // Which muted and which played strings of the chord the app can't judge ('' if none).
  function unjudgedNote(chord) {
    const { unchecked } = mutedStringChecks(chord);
    const parts = [];
    if (unchecked.length) {
      const strings = joinWithAnd(unchecked.map(label => `the ${label} string`));
      const verb = unchecked.length > 1 ? 'are' : 'is';
      const tone = unchecked.length > 1 ? 'their notes are' : 'its note is';
      parts.push(`The app can't hear whether ${strings} ${verb} muted here (${tone} in the chord).`);
    }
    const covered = coveredStrings(chord);
    if (covered.length) {
      const many = covered.length > 1;
      parts.push(`The app may miss a silent ${joinWithAnd(covered, 'or')} string, because `
        + `${many ? 'lower strings cover their' : 'a lower string covers its'} sound. `
        + `Pick ${many ? 'them one by one' : 'it on its own'} and listen.`);
    }
    return parts.join(' ');
  }

  // ======================================================================
  // 5. Chord matching
  // ======================================================================

  const MIN_CHORD_SCORE = 0.78;    // cosine similarity the target chord needs
  const BEST_SCORE_MARGIN = 0.04;  // the target may trail the best-matching chord by this much
  const MISSING_NOTE_LEVEL = 0.18; // a shape note below this (chroma, 0..1) counts as missing

  // Lenient check: is the target chord the best (or near-best) explanation?
  // Whether every string rings is judged separately (see createStrumJudge).
  function matchChord(chroma, chord) {
    // Against the chord's full notes, or only the notes the shape plays, whichever fits
    // better: shapes that leave a note out (C7 without G, G/F# without B) aren't penalized.
    const shapePcs = [...new Set(chordNotesMidi(chord).map(pitchClass))];
    const score = Math.max(cosine(chroma, chordTones(chord)), cosine(chroma, shapePcs));

    let best = { name: null, score: -1 };
    for (const candidate of LIBRARY) {
      const candidateScore = cosine(chroma, candidate.tones);
      if (candidateScore > best.score) best = { name: candidate.name, score: candidateScore };
    }

    // Only notes the shape actually contains can be "missing" (open C7 has no G).
    const missing = shapePcs
      .filter(tone => chroma[tone] < MISSING_NOTE_LEVEL)
      .map(tone => NOTE_NAMES[tone]);

    const ok = score >= MIN_CHORD_SCORE
      && score >= best.score - BEST_SCORE_MARGIN
      && missing.length === 0;
    return { ok, score, heard: best.name, missing };
  }

  // ======================================================================
  // 6. Live analysis state (shared by the app and the offline tests)
  // ======================================================================

  // Tracks the noise floor, decides when sound is loud enough, and spots new strums.
  // Call update() once per analysis frame with the frame's RMS level, a timestamp (ms), the mic
  // sensitivity and whether the strum detector (createOnsetDetector, with
  // CHORD_STRUM_REFRACTORY_S) heard a strum since the last frame (`struck`).
  // Returns { loud, gate, sinceOnset, onsetId, softStrum }. onsetId changes with every strum
  // that the loudness shows. softStrum: only the strum detector heard one in this frame, a
  // softer strum over a chord that still rings (in a real recording of 74 such strums the
  // loudness showed 49, the strum detector all) or just a finger noise. So it doesn't count as
  // a strum; it only lets the judge check whether a faulty chord was corrected (createStrumJudge).
  // How far above the noise floor sound must be to count as playing (3x RMS = about +10 dB).
  const NOISE_HEADROOM = 3;
  // Lowest threshold in auto mode (RMS 0.0003 = -70 dBFS).
  const AUTO_MIN_GATE = 0.0003;
  // Sound counts as steady (room noise rather than a guitar) when its loudness stays within
  // STEADY_RANGE (1.26x RMS = 2 dB) for STEADY_FRAMES frames (40 x 40 ms = 1.6 s). Half a second
  // was too short: in a metronome drill (strumming non-stop) a chord left ringing stayed within
  // 2 dB that long, became the "room noise", and the threshold rose to the level of the strums
  // for the rest of the session (a real recording: from -70 to -18 dB after 22 s, so chords
  // were only recognized when hammered). A ringing chord fades well over 2 dB in 1.6 s.
  const STEADY_FRAMES = 40;
  const STEADY_RANGE = 1.26;
  // The noise floor follows the room freely for the first NOISE_FREE_MS after the mic starts
  // (usually quiet, before playing; in a noisy room the noise itself is the first "sound", so
  // the first strum can't mark the end). After that it may rise at most NOISE_RISE_DB_PER_MIN
  // and still fall at once: the room hardly changes during a few minutes of practice, and
  // steady sound while playing is more likely a ringing chord than new room noise.
  const NOISE_FREE_MS = 5000;
  const NOISE_RISE_DB_PER_MIN = 3;
  // Per-frame fade of the remembered strum peak (0.97 per 40 ms = about -6.5 dB per second).
  const STRUM_PEAK_FADE = 0.97;
  // A jump this soon after a strum started is still that strum's attack (the frame after the
  // attack compares itself with the level before the strum and would count it twice).
  // 100 ms is well under the closest strums played (eighth notes at 140 BPM: 214 ms).
  const MIN_STRUM_GAP_MS = 100;
  // createOnsetDetector's `refractory` for the chord screens: one strum across all strings can
  // get louder string by string for up to 200 ms.
  const CHORD_STRUM_REFRACTORY_S = 0.2;

  function createLevelTracker() {
    // Current noise-floor estimate (RMS). Starts low (-80 dBFS) and is raised by what the
    // room actually sounds like, so quiet strums count right after the mic starts.
    let noise = 0.0001;
    let prevRms = 0;        // RMS of the previous frame
    let prevRms2 = 0;       // RMS two frames back
    let onsetAt = 0;        // time of the latest strum onset
    let onsetId = 0;        // counts strums; changes when a new strum starts
    let quietSince = 0;     // time the sound dropped below the gate (0 = currently loud)
    let strumPeak = 0;      // loudest RMS since the latest onset
    const recent = [];      // the last STEADY_FRAMES RMS values, to tell steady noise from playing
    const history = [];     // RMS values from steady stretches, for the noise-floor estimate

    // Loudness threshold (RMS) above which sound counts as playing.
    // sens = 'auto': follow the room. The threshold sits NOISE_HEADROOM times above the
    //   measured noise floor (about 10 dB), so quiet strums in a quiet room are heard and a
    //   noisy room raises it by itself. AUTO_MIN_GATE only guards against digital silence.
    //   Letting a little noise through is harmless: a chord only counts when its notes and
    //   strings match.
    // sens = 1..10 (manual): a base level that drops 30% per step, but never below
    //   NOISE_HEADROOM times the noise floor.
    function gate(sens) {
      const followRoom = noise * NOISE_HEADROOM;
      if (sens === 'auto') return Math.max(AUTO_MIN_GATE, followRoom);
      return Math.max(0.012 * Math.pow(0.7, sens - 1), followRoom);
    }

    let noiseAt = null;     // time of the last noise-floor update (ms)
    let startedAt = null;   // time of the first update (ms)

    function updateNoiseFloor(rms, now) {
      // Only steady sound teaches the noise floor. Room noise (fan, traffic, hum) stays
      // level, while a guitar always fades out or gets strummed again. Without this, non-stop
      // strumming in a drill was mistaken for noise and pushed the threshold up until
      // strums no longer counted.
      recent.push(rms);
      if (recent.length > STEADY_FRAMES) recent.shift();
      if (recent.length < STEADY_FRAMES) return;
      const steady = Math.max(...recent) <= Math.min(...recent) * STEADY_RANGE;
      if (!steady) return;

      // Noise floor = the quietest moments (5th percentile) of the recent steady sound.
      history.push(rms);
      if (history.length > 200) history.shift();
      const sorted = [...history].sort((a, b) => a - b);
      const measured = sorted[Math.floor(sorted.length * 0.05)];
      if (measured <= noise || noiseAt === null || now - startedAt < NOISE_FREE_MS) {
        noise = measured;
      } else {
        const minutes = (now - noiseAt) / 60000;
        noise = Math.min(measured, noise * Math.pow(10, NOISE_RISE_DB_PER_MIN * minutes / 20));
      }
      noiseAt = now;
    }

    return {
      get noise() { return noise; },
      update(rms, now, sens, struck = false) {
        if (startedAt === null) startedAt = now;
        const gateLevel = gate(sens);
        const loud = rms > gateLevel;
        updateNoiseFloor(rms, now);

        // A new strum: sound starts after a real pause (not a flicker around the threshold
        // as a strum fades), or jumps sharply to near the last strum's peak while ringing.
        if (!loud && !quietSince) quietSince = now;
        const pausedLongEnough = quietSince && now - quietSince >= 150;
        const isFirstSound = onsetId === 0;
        // A strum's attack can be spread over two frames, so also compare with 80 ms ago.
        const rose = rms > prevRms * 2 || rms > prevRms2 * 2.5;
        const suddenJump = rose && rms > strumPeak * 0.5 && now - onsetAt >= MIN_STRUM_GAP_MS;
        const newStrum = loud && (pausedLongEnough || isFirstSound || suddenJump);
        const softStrum = loud && !newStrum && struck && now - onsetAt >= MIN_STRUM_GAP_MS;
        if (newStrum) {
          onsetAt = now;
          onsetId++;
          strumPeak = 0;
        }

        if (loud) {
          quietSince = 0;
          // The remembered peak fades like a ringing guitar does, so a quieter strum right
          // after a loud one (back-to-back chords in a drill) still counts as a new strum.
          strumPeak = Math.max(strumPeak * STRUM_PEAK_FADE, rms);
        }
        prevRms2 = prevRms;
        prevRms = rms;
        return { loud, gate: gateLevel, sinceOnset: loud ? now - onsetAt : 0, onsetId, softStrum };
      },
    };
  }

  // The FFT window still holds the pick attack (energy at every pitch) for a while after a strum.
  // 160 ms: until the double-counted attack was fixed (MIN_STRUM_GAP_MS), judging started
  // 40 ms after the onset plus 120 ms; real recordings showed the strings ring clearer this
  // late, so judging still starts 160 ms after the strum.
  const SETTLE_MS = 160;
  // A real strum rises this far above the threshold (about 12 dB). The fading tail of a strum can
  // dip below the threshold and come back, which counts as a new "strum", but it never gets this
  // loud, so it isn't recorded (it would look like dead strings).
  const REAL_STRUM_OVER_GATE = 4;
  // A string rings when its pitch stands this far (median over the strum) above the nearby
  // spectrum. Tuned on 36 real recordings (tools/analyze.js): clean strings ended around
  // 21 dB or more but can sit near 16 dB early in a strum; muted or unpressed strings were
  // mostly 0–15 dB. 13 dB is on the generous side on purpose: phone mics hear less bass than
  // the test mic, and rejecting a clean chord is worse than letting a slightly faulty one through.
  const STRING_RING_DB = 13;
  // A muted string counts as ringing when its pitch stands out this far (median over the
  // strum). Higher than STRING_RING_DB on purpose: a clean chord must never fail because of
  // this check, so only a clearly ringing muted string counts. On the real recordings an
  // unplayed low E in D stays at 0 dB (with MUTED_MAX_BELOW_CHORD_DB; up to 12 dB without);
  // synthetic quiet strings stay under 14 dB. In a real metronome drill (v32 recording) the
  // low E in D read 0–13 dB when not played and 15–40 dB when brushed; 20 dB keeps clear of
  // the quiet values (generous), at the cost of letting a light brush of the string through.
  const MUTED_RING_DB = 20;
  // Each string needs this many body frames before its median is trusted.
  const MIN_BODY_FRAMES = 5;
  // The chord's notes must match for this long (ms, see createStrumJudge).
  const NOTES_HOLD_MS = 250;
  // Frames at least this fraction of the strum's peak level count as its "body".
  const BODY_LEVEL = 0.3;
  // Once a strum has sounded faulty for this long, a soft strum after it is also judged on its own.
  const FAULTY_AFTER_MS = 400;

  // Prominence of each played string's exact pitch in one spectrum.
  function stringProminences(spectrum, chord) {
    const { db, sampleRate, fftSize } = spectrum;
    const results = [];
    chord.frets.forEach((fret, string) => {
      if (fret < 0) return;
      const freq = midiToFreq(STRINGS[string].midi + fret);
      results.push({ string, fret, prominence: prominenceAt(db, sampleRate, fftSize, freq) });
    });
    return results;
  }

  // Judges one strum against a chord.
  // - Notes: the chord's notes must match for a short, mostly continuous time (a single
  //   bad moment takes time off instead of starting over).
  // - Strings: every string of the shape, open or fretted, must
  //   ring at its exact pitch, judged by the median over the body of the strum (frames at
  //   least 30% as loud as the strum's peak), so one loud moment or one dip doesn't decide.
  // - Muted strings: every checkable muted string (mutedStringChecks) must stay quiet.
  // A new strum (onsetId) starts afresh. A soft strum (softStrum) after a faulty one may be the
  // corrected chord: it is then judged on its own too, next to the whole sound since onsetId,
  // and one of the two being clean is enough. Not instead of it: starting afresh at every soft
  // strum cost a quarter of the clean chords in a real strumming pattern, where a strum lasts
  // only 0.3 s.
  // frame: {loud, chroma, spectrum, rms, dt, sinceOnset, onsetId, softStrum}
  // feed() returns null while there is nothing to judge (quiet, or still settling), else
  //   { r: matchChord result, notesOk, strings, dead, muted, ringing, enough, clean, bodyMs }.
  //   strings/dead: played strings and those that don't ring; muted/ringing: checked muted
  //   strings and those that ring although they shouldn't.
  //   Clean only thanks to a soft strum: also corrected, the result of the faulty strum before.
  function createStrumJudge() {
    const whole = createStrumListener(); // the sound since the strum (onsetId) began
    const again = createStrumListener(); // the sound since a soft strum after it was faulty
    let lastOnset = -1;      // onsetId of the strum being judged
    let sinceSoft = null;    // ms since that soft strum (null: none)
    let latest = null;       // latest result of `again` if there is one, else of `whole`

    const reset = () => {
      whole.reset();
      again.reset();
      sinceSoft = null;
      latest = null;
    };
    const isFaulty = result => Boolean(result) && result.enough && !result.clean && result.bodyMs >= FAULTY_AFTER_MS;

    return {
      reset,
      feed(frame, chord) {
        if (frame.onsetId !== lastOnset) {
          lastOnset = frame.onsetId;
          reset();
        }
        if (sinceSoft !== null) sinceSoft += frame.dt;
        if (frame.softStrum && isFaulty(latest)) {
          again.reset();
          sinceSoft = 0;
          latest = null;
        }
        if (!frame.loud || !frame.chroma || frame.sinceOnset < SETTLE_MS) return null;

        const result = whole.feed(frame, chord);
        if (sinceSoft === null) latest = result;
        if (result.clean || sinceSoft === null || sinceSoft < SETTLE_MS) return result;
        latest = again.feed(frame, chord);
        if (latest.clean) return { ...latest, corrected: result };
        return latest.enough ? latest : result;
      },
    };
  }

  // Collects one stretch of a strum's sound for createStrumJudge, which describes the checks and
  // the results.
  function createStrumListener() {
    let holdMs = 0;          // how long the notes have (mostly) matched
    let bodyMs = 0;          // time spent judging this strum
    let notesOk = false;     // notes matched for long enough at some point
    let peak = 0;            // loudest RMS of this strum so far
    let prominences = {};    // string index -> prominence samples (dB) from body frames
    let mutedSamples = {};   // muted string index -> prominence samples (dB)

    const reset = () => {
      holdMs = 0;
      bodyMs = 0;
      notesOk = false;
      peak = 0;
      prominences = {};
      mutedSamples = {};
    };

    function summarizeMuted(chord) {
      const { checks } = mutedStringChecks(chord);
      return checks.filter(check => mutedSamples[check.string]).map(check => {
        const samples = mutedSamples[check.string];
        const med = upperMedian(samples);
        return { ...check, fret: -1, mute: chord.mutes[check.string] || null, median: med, frames: samples.length, ringing: med >= MUTED_RING_DB };
      });
    }

    function summarizeStrings(chord) {
      return Object.entries(prominences).map(([stringKey, samples]) => {
        const string = +stringKey;
        const med = upperMedian(samples);
        return {
          string,
          fret: chord.frets[string],
          label: STRING_LABELS[string],
          median: med,
          frames: samples.length,
          ok: med >= STRING_RING_DB,
        };
      });
    }

    return {
      reset,
      feed(frame, chord) {
        bodyMs += frame.dt;
        peak = Math.max(peak, frame.rms);

        const match = matchChord(frame.chroma, chord);
        holdMs = match.ok ? holdMs + frame.dt : Math.max(0, holdMs - frame.dt);
        if (holdMs >= NOTES_HOLD_MS) notesOk = true;

        if (frame.spectrum && frame.rms >= peak * BODY_LEVEL) {
          stringProminences(frame.spectrum, chord).forEach(p => {
            (prominences[p.string] = prominences[p.string] || []).push(p.prominence);
          });
          mutedProminences(frame.spectrum, chord).forEach(p => {
            (mutedSamples[p.string] = mutedSamples[p.string] || []).push(p.prominence);
          });
        }

        const strings = summarizeStrings(chord);
        const muted = summarizeMuted(chord);
        const enough = strings.length > 0 && strings.every(s => s.frames >= MIN_BODY_FRAMES);
        const dead = enough ? strings.filter(s => !s.ok) : [];
        const ringing = enough ? muted.filter(s => s.ringing) : [];
        const stringsOk = enough && dead.length === 0 && ringing.length === 0;
        return { r: match, notesOk, strings, dead, muted, ringing, enough, clean: notesOk && stringsOk, bodyMs };
      },
    };
  }


  // ======================================================================
  // 7. Strum onsets and timing (strumming practice)
  // ======================================================================
  //
  // The strum detector works on the raw sample stream, not on 40 ms frames, so it can say
  // within a few milliseconds when a strum started. Steps:
  //   1. Split 120–1200 Hz into three bands. Most of a strum's energy is in this range, while
  //      the metronome click (3–4 kHz) is filtered out, so the phone hearing its own click
  //      doesn't count as a strum.
  //   2. Energy per band in short hops of 128 samples (about 2.7 ms at 48 kHz), in dB.
  //   3. A strum starts where, in any band, the energy of the last few hops jumps clearly
  //      above the energy just before. A ringing chord only fades, so it never jumps.

  const ONSET_HOP = 128;          // samples per energy hop
  const ONSET_SHORT_HOPS = 4;     // "now": the last 4 hops (about 11 ms)
  const ONSET_BEFORE_FROM = 8;    // "before": hops 8..20 back (about 20–55 ms ago)
  const ONSET_BEFORE_TO = 20;
  // "earlier": hops 21..40 back (about 55–110 ms ago). Phones turn the mic down for about
  // 30 ms when they play the click (echo cancellation). When the level comes back it looks
  // like a jump against "before", although nothing was played. Onsets that don't also jump
  // above the "earlier" level are marked `weak`. Many real strums are weak too (the chord
  // still rings from the last strum), so this alone means little and nothing is judged by it:
  // it is only kept in debug recordings and shown by tools/strum_replay.js. What the click can
  // sound like is handled in judgeStrums (see CLICK_DIP_FROM).
  const ONSET_EARLIER_FROM = 21;
  const ONSET_EARLIER_TO = 40;
  const ONSET_RISE_DB = 5.5;      // energy jump that counts as a new strum (tuned on real phone
                                  // recordings: all strums found, smaller jumps were mostly noise)
  const ONSET_MIN_DB = -62;       // ignore jumps quieter than this (band energy, dBFS)
  const ONSET_OVER_FLOOR_DB = 15; // ... and jumps less than this above the room noise
  // How fast the room-noise level may creep up (dB per second) when nothing quieter is heard.
  // Zero: the room noise is learned during the silent count-in and kept for the session.
  // During non-stop strumming the quietest level is the ringing chord, not the room; a floor
  // allowed to rise climbed up to the ringing within seconds and then hid real strums.
  // Kept as a setting so tools/strum_replay.js can try other values (FRETWISE_FLOOR_RISE).
  const ONSET_FLOOR_RISE_PER_S = 0;
  // After a strum, further jumps are ignored for this long. A slow strum across six strings
  // gets louder string by string for up to ~200 ms; the app sets this from the tempo
  // (createOnsetDetector's `refractory` option), so it never swallows the next eighth note.
  const ONSET_REFRACTORY_S = 0.15;

  // Second-order filter section (RBJ cookbook biquad).
  function biquad(type, freq, sampleRate, q = Math.SQRT1_2) {
    const w = 2 * Math.PI * freq / sampleRate;
    const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (type === 'lowpass') {
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
    } else {
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
    }
    const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
    const c = { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x => {
      const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    };
  }

  // One frequency band of the detector: its filters and its recent hop energies.
  // Bands: low (where the bass strings ring), middle and high (where light up-strums on the
  // thin strings stand out even while the bass strings of the last down-strum still ring).
  const ONSET_BANDS = [[120, 350], [350, 700], [700, 1200]];
  const ONSET_TOP_HZ = 1200; // everything above is cut steeply (36 dB per octave) before the bands
  const ONSET_HISTORY = ONSET_EARLIER_TO + 1;

  function createOnsetBand(low, high, sampleRate) {
    const filters = [
      biquad('highpass', low, sampleRate),
      biquad('highpass', low, sampleRate),
      biquad('lowpass', high, sampleRate),
      biquad('lowpass', high, sampleRate),
    ];
    return {
      filter(x) {
        for (const f of filters) x = f(x);
        return x;
      },
      sum: 0,                                        // energy of the hop being filled
      energy: new Float64Array(ONSET_HISTORY),       // ring buffer of recent hop energies
      db: new Float64Array(ONSET_HISTORY).fill(-120),
      // Room noise: the quietest "before" level so far (a 33 ms average, so single quiet hops
      // don't pull it down), normally learned during the count-in.
      floorDb: null,
    };
  }

  // Feed it consecutive blocks of samples; it returns the strums that started in them.
  // Each onset: { sample (index since the first sample fed), time (seconds), db, rise, band,
  // bandsRising, weak (see ONSET_EARLIER_FROM) }.
  // options.refractory: seconds after an onset in which no new one is reported.
  // options.riseDb, overFloorDb, floorRisePerSecond: override the constants above (for tuning
  // with tools/strum_replay.js).
  function createOnsetDetector(sampleRate, {
    refractory = ONSET_REFRACTORY_S,
    riseDb = ONSET_RISE_DB,
    overFloorDb = ONSET_OVER_FLOOR_DB,
    floorRisePerSecond = ONSET_FLOOR_RISE_PER_S,
  } = {}) {
    const bands = ONSET_BANDS.map(([low, high]) => createOnsetBand(low, high, sampleRate));
    const topCut = [1, 2, 3].map(() => biquad('lowpass', ONSET_TOP_HZ, sampleRate));
    let hopsDone = 0;            // hops completed so far
    let count = 0;               // samples in the hop being filled
    let sampleIndex = 0;         // samples fed so far
    let lastOnsetSample = -Infinity;
    const floorRisePerHop = floorRisePerSecond * ONSET_HOP / sampleRate;
    // Phones sometimes deliver a short stretch of pure digital silence (an audio dropout).
    // The sound coming back after it is a huge jump but no strum, so no onset is reported
    // while a silent hop is among the recent hops.
    let rawSum = 0;
    let lastSilentHop = -Infinity;

    // Ring-buffer index of the hop k hops back (k < ONSET_HISTORY; only used once hopsDone
    // >= ONSET_HISTORY, so the sum never goes negative).
    const back = k => (hopsDone - 1 - k + ONSET_HISTORY) % ONSET_HISTORY;

    function meanDb(band, fromBack, toBack) {
      let e = 0;
      for (let k = fromBack; k <= toBack; k++) e += band.energy[back(k)];
      return 10 * Math.log10(e / (toBack - fromBack + 1) + 1e-12);
    }

    // Rise of one band at the hop just completed, or null if this band shows no strum.
    function bandRise(band, silentRecently) {
      const nowDb = meanDb(band, 0, ONSET_SHORT_HOPS - 1);
      const beforeDb = meanDb(band, ONSET_BEFORE_FROM, ONSET_BEFORE_TO);
      if (!silentRecently) {
        if (band.floorDb == null || beforeDb < band.floorDb) band.floorDb = beforeDb;
        else band.floorDb += floorRisePerHop;
      }
      const rise = nowDb - beforeDb;
      const floorDb = band.floorDb == null ? -120 : band.floorDb;
      if (rise < riseDb || nowDb < ONSET_MIN_DB || nowDb < floorDb + overFloorDb) return null;
      const weak = nowDb - meanDb(band, ONSET_EARLIER_FROM, ONSET_EARLIER_TO) < riseDb;
      return { band, rise, nowDb, beforeDb, weak };
    }

    function endHop(onsets) {
      const slot = hopsDone % ONSET_HISTORY;
      bands.forEach(band => {
        const energy = band.sum / ONSET_HOP;
        band.energy[slot] = energy;
        band.db[slot] = 10 * Math.log10(energy + 1e-12);
        band.sum = 0;
      });
      if (rawSum === 0) lastSilentHop = hopsDone;
      rawSum = 0;
      hopsDone++;
      count = 0;
      if (hopsDone < ONSET_HISTORY) return;

      // Every band updates its noise floor, so evaluate all of them before picking one.
      const silentRecently = hopsDone - lastSilentHop <= ONSET_HISTORY;
      const rises = bands.map(band => bandRise(band, silentRecently)).filter(Boolean);
      if (!rises.length || silentRecently) return;
      const hopEndSample = sampleIndex;
      if ((hopEndSample - lastOnsetSample) / sampleRate < refractory) return;
      const best = rises.reduce((a, b) => (b.rise > a.rise ? b : a));

      // The strum started at the earliest recent hop that is already clearly louder than before.
      let startBack = 0;
      for (let k = ONSET_BEFORE_FROM - 1; k >= 0; k--) {
        if (best.band.db[back(k)] >= best.beforeDb + 3) {
          startBack = k;
          break;
        }
      }
      const onsetSample = hopEndSample - (startBack + 1) * ONSET_HOP;
      lastOnsetSample = hopEndSample;
      onsets.push({
        sample: onsetSample,
        time: onsetSample / sampleRate,
        db: best.nowDb,
        rise: best.rise,
        band: bands.indexOf(best.band),            // which band jumped most (0 = lowest), for tuning
        bandsRising: rises.length,                 // how many bands jumped
        weak: rises.every(r => r.weak),            // no band jumped above the level 55–110 ms ago
      });
    }

    return {
      process(samples) {
        const onsets = [];
        for (let i = 0; i < samples.length; i++) {
          let x = samples[i];
          rawSum += x * x;
          for (const cut of topCut) x = cut(x);
          for (const band of bands) {
            const y = band.filter(x);
            band.sum += y * y;
          }
          count++;
          sampleIndex++;
          if (count === ONSET_HOP) endHop(onsets);
        }
        return onsets;
      },
      get samplesFed() { return sampleIndex; },
    };
  }

  // Finds where a short sine tone of `freq` Hz (a metronome click heard through the phone's
  // own microphone) starts in `samples`. Returns the sample index, or null if no clear tone
  // is there (for example with headphones on).
  //
  // It measures the power at exactly `freq` in short sliding windows (Goertzel algorithm).
  // A click is a clear peak at that pitch: well above the level in the rest of the stretch,
  // and well above the power at nearby pitches. A strum spreads over all pitches, so it
  // doesn't pass the second test.
  const TONE_WIN = 256;            // window length (about 5 ms at 48 kHz)
  const TONE_HOP = 32;
  const TONE_OVER_NOISE = 30;      // peak power must be 15 dB above the stretch's median
  const TONE_CHECK_WIN = 1024;     // longer window for the tonal check (about 21 ms)
  const TONE_SIDE_RATIOS = [0.7, 0.8, 0.9, 1.1, 1.2, 1.3];
  const TONE_OVER_SIDES = 10;      // ... and 10 dB above the mean power at nearby pitches

  function goertzelPower(samples, start, length, freq, sampleRate) {
    const coeff = 2 * Math.cos(2 * Math.PI * freq / sampleRate);
    let s1 = 0, s2 = 0;
    for (let i = start; i < start + length; i++) {
      const s0 = samples[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (length * length);
  }

  function findToneStart(samples, sampleRate, freq) {
    const windows = Math.floor((samples.length - TONE_WIN) / TONE_HOP) + 1;
    if (windows < 4) return null;
    const power = new Float64Array(windows);
    let peakIndex = 0;
    for (let w = 0; w < windows; w++) {
      power[w] = goertzelPower(samples, w * TONE_HOP, TONE_WIN, freq, sampleRate);
      if (power[w] > power[peakIndex]) peakIndex = w;
    }
    const peak = power[peakIndex];
    const medianPower = upperMedian(power);
    if (!(peak > medianPower * TONE_OVER_NOISE) || peak < 1e-10) return null;
    // Tonal check over a longer stretch (about 21 ms from the peak), where random noise
    // averages out: the click's pitch against the mean of six nearby pitches.
    const checkStart = Math.min(peakIndex * TONE_HOP, samples.length - TONE_CHECK_WIN);
    const tone = goertzelPower(samples, checkStart, TONE_CHECK_WIN, freq, sampleRate);
    const sides = TONE_SIDE_RATIOS
      .map(ratio => goertzelPower(samples, checkStart, TONE_CHECK_WIN, freq * ratio, sampleRate))
      .reduce((sum, p) => sum + p, 0) / TONE_SIDE_RATIOS.length;
    if (tone < sides * TONE_OVER_SIDES) return null;

    // The first window at half the peak amplitude (a quarter of its power) is about half
    // filled with the tone, so the tone starts half a window before that window's end.
    let first = peakIndex;
    while (first > 0 && power[first - 1] >= peak * 0.25) first--;
    return first * TONE_HOP + TONE_WIN / 2;
  }

  // Strumming patterns: one character per eighth note of a 4/4 bar.
  // 'D' = down-strum, 'U' = up-strum, '-' = no strum.
  const SLOTS_PER_BAR = 8;
  const COUNT_LABELS = ['1', '&', '2', '&', '3', '&', '4', '&'];

  // How a strum `offset` seconds from its target counts, for eighth notes `eighth` seconds long.
  // On time within ±80 ms (less at fast tempos, so neighbouring eighths stay apart).
  function onTimeWindow(eighth) {
    return Math.min(0.08, eighth * 0.3);
  }
  // The metronome drill is more lenient: one strum per click, the focus is on the chords, so
  // within ±150 ms counts as on time (a quarter of a beat at fast tempos).
  function drillOnTimeWindow(beatDur) {
    return Math.min(0.15, beatDur * 0.25);
  }
  function classifyOffset(offset, slotLength, window = onTimeWindow(slotLength)) {
    if (Math.abs(offset) <= window) return 'ontime';
    return offset < 0 ? 'early' : 'late';
  }

  // Longest sound delay (speaker + mic, seconds) that is believed; longer ones are treated as
  // a failed measurement.
  const MAX_SOUND_DELAY = 0.6;
  // Seconds after a slot (plus the delay) before a strum that wasn't heard counts as missed.
  const STRUM_MISS_GRACE = 0.3;

  // Time after an onset in which the detector reports no new one: 0.6 of a slot (an eighth note
  // or a beat), so a slow strum isn't counted twice but the next one is never swallowed.
  function strumRefractory(slotLength) {
    return Math.min(0.3, Math.max(0.09, slotLength * 0.6));
  }

  // An onset on an empty beat (the click still plays there) this close after its click is
  // heard is the click, not the strings: either the mic coming back after the phone turned it
  // down for the click (see ONSET_EARLIER_FROM; on real D-DU-UDU recordings 11–19 ms after the
  // click on the empty beat 3), or, with the strings muted and nothing ringing, the click
  // itself standing out of the quiet. So it is ignored instead of judged as touching the
  // strings. (Until v30 only `weak` onsets were ignored, which missed muted strumming.)
  const CLICK_DIP_FROM = -0.01;
  const CLICK_DIP_TO = 0.04;

  // Matches the strums heard to the slots and judges them. Used by every mode with clicks (see
  // createStrumTimer) and by tools/strum_replay.js, so all judge the same way.
  //   onsets:  times of the strums heard (AudioContext seconds), in order
  //   expects: one character per slot of the whole session ('D', 'U' or '-')
  //   start:   time of slot 0; slotLength (s): an eighth note in the strumming tab, a beat in the
  //            metronome drill and songs; soundDelay: taken off every strum
  //   now:     current time, for marking strums not heard (Infinity at the end of a session)
  //   onTime:  optional on-time window (s), default onTimeWindow(slotLength)
  // A strum belongs to the nearest slot. A strum on an empty slot is extra. When two strums
  // land on one slot, the one closer to the beat counts and the other is extra (lenient: an
  // early graze of the strings doesn't spoil the strum that was on time).
  // Returns { slots: [{expect, result, offset}], judged: [{result, offset}] for each strum
  // inside the session (in order; offset null for extras), extras, misses }.
  function judgeStrums({ onsets, expects, start, slotLength, soundDelay, now = Infinity, onTime }) {
    const slots = expects.map(expect => ({ expect, result: null, offset: 0, strum: -1 }));
    const judged = onsets.map(() => null);
    let extras = 0;
    onsets.forEach((time, k) => {
      const position = (time - soundDelay - start) / slotLength;
      const index = Math.round(position);
      if (index < 0 || index >= slots.length) return; // count-in or after the end
      const slot = slots[index];
      const offset = (position - index) * slotLength;
      if (slot.expect === '-') {
        if (index % 2 === 0 && offset > CLICK_DIP_FROM && offset < CLICK_DIP_TO) return;
        slot.result = 'extra';
        judged[k] = { result: 'extra', offset: null };
        extras++;
        return;
      }
      if (slot.strum >= 0) {
        extras++;
        if (Math.abs(offset) >= Math.abs(slot.offset)) {
          judged[k] = { result: 'extra', offset: null };
          return;
        }
        judged[slot.strum] = { result: 'extra', offset: null };
      }
      slot.strum = k;
      slot.offset = offset;
      slot.result = classifyOffset(offset, slotLength, onTime);
      judged[k] = { result: slot.result, offset };
    });
    let misses = 0;
    slots.forEach((slot, i) => {
      if (slot.expect === '-' || slot.result) return;
      if (now > start + (i + 0.5) * slotLength + soundDelay + STRUM_MISS_GRACE) {
        slot.result = 'miss';
        misses++;
      }
    });
    return { slots, judged: judged.filter(Boolean), extras, misses };
  }

  // Hears and judges the strums of a session with clicks: the metronome drill, songs and the
  // strumming tab all use this. Times are AudioContext seconds.
  //   start:         time of slot 0; slotLength, expects, onTime: see judgeStrums
  //   soundDelay:    the delay to use until it is measured from the count-in clicks
  //   countInClicks: [{ time, freq }], beatDur apart (none = keep soundDelay)
  // Returns
  //   soundDelay, timing (latest judgeStrums outcome), clicks (see createClickListener)
  //   feed(samples, endTime, now): new mic samples ending at endTime ->
  //     { delay (once, when it was measured, else null), onsets: [{ ...onset, time }] heard,
  //       strums: [{ result, offset }] newly judged }
  //   judge(now): judges all strums so far; Infinity at the end: every strum not heard is missed
  function createStrumTimer({ sampleRate, start, slotLength, expects, onTime, soundDelay, countInClicks = [], beatDur }) {
    const detector = createOnsetDetector(sampleRate, { refractory: strumRefractory(slotLength) });
    const listener = createClickListener(sampleRate, beatDur);
    countInClicks.forEach(({ time, freq }) => listener.add(time, freq));
    const heard = []; // times of all strums

    const timer = {
      soundDelay,
      timing: null,
      clicks: listener.clicks,
      // From scratch every time, so the results stay right when the delay is measured after
      // the first strums.
      judge(now) {
        timer.timing = judgeStrums({ onsets: heard, expects, start, slotLength, soundDelay: timer.soundDelay, now, onTime });
      },
      feed(samples, endTime, now) {
        const delay = listener.feed(samples, endTime);
        if (delay != null) {
          timer.soundDelay = delay;
          timer.judge(now);
        }
        const strums = [];
        const onsets = detector.process(samples).map(onset => {
          // The detector has seen samplesFed samples, the last of which is at endTime.
          const time = endTime - (detector.samplesFed - onset.sample) / sampleRate;
          heard.push(time);
          const judgedBefore = timer.timing.judged.length;
          timer.judge(now);
          const { judged } = timer.timing; // no longer than before when the onset was the click itself
          if (judged.length > judgedBefore) strums.push(judged[judged.length - 1]);
          return { ...onset, time };
        });
        return { delay, onsets, strums };
      },
    };
    timer.judge(-Infinity);
    return timer;
  }

  // ======================================================================
  // 8. Strumming coach: findings and tips from one session
  // ======================================================================
  //
  // Looks at where in the bar strums land early or late, compares up- and down-strum slots,
  // and spots speeding up, drifting, hitting the strings on empty slots, strums not heard and
  // uneven timing. Each rule that applies gives a finding with one tip; the most important
  // ones (by how much timing they cost) are shown. Lenient: under 40 ms isn't mentioned.
  //
  // Input: pattern ('D-DU-UDU'), eighth (s), slots [{expect, result, offset}] for the whole
  // session, as the strumming tab judges them (result: ontime, early, late, miss, extra).
  // Output: { positions: [...per slot of the bar], findings: [{text, tip}] }.

  const COACH_FLAG = 0.04;         // offsets beyond 40 ms are worth mentioning
  const COACH_MIN_HEARD = 3;       // strums needed at a position before judging it
  const COACH_MAX_FINDINGS = 3;

  const coachMs = seconds => Math.round(Math.abs(seconds) * 1000);
  const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
  const earlyLate = offset => (offset < 0 ? 'early' : 'late');

  // "2" for a beat, "the & after 2" for the eighth note between beats.
  function slotPlace(i) {
    return i % 2 === 0 ? `"${COUNT_LABELS[i]}"` : `the "&" after ${COUNT_LABELS[i - 1]}`;
  }

  function strumCoach({ pattern, eighth, slots }) {
    const heardResults = ['ontime', 'early', 'late'];
    const bars = Math.floor(slots.length / SLOTS_PER_BAR);

    // Per position in the bar: how often a strum was heard, on time, its typical offset, and
    // for empty slots how often the strings were hit.
    const positions = pattern.split('').map((stroke, i) => {
      const atPosition = slots.filter((_, s) => s % SLOTS_PER_BAR === i);
      const heard = atPosition.filter(slot => heardResults.includes(slot.result));
      return {
        i,
        stroke,
        total: atPosition.length,
        heard: heard.length,
        onTime: heard.filter(slot => slot.result === 'ontime').length,
        missed: atPosition.filter(slot => slot.result === 'miss').length,
        hits: stroke === '-' ? atPosition.filter(slot => slot.result === 'extra').length : 0,
        offset: heard.length >= COACH_MIN_HEARD ? median(heard.map(slot => slot.offset)) : null,
      };
    });
    const judged = positions.filter(p => p.stroke !== '-' && p.offset != null);
    const candidates = []; // {weight (seconds of timing error x strums), text, tip}

    // Speeding up or slowing down within each bar: the second half of the bar clearly earlier
    // (or later) than the first. Checked first, because it explains the "where" better.
    let withinBar = null;
    const firstHalf = judged.filter(p => p.i < SLOTS_PER_BAR / 2);
    const secondHalf = judged.filter(p => p.i >= SLOTS_PER_BAR / 2);
    if (firstHalf.length && secondHalf.length) {
      const change = mean(secondHalf.map(p => p.offset)) - mean(firstHalf.map(p => p.offset));
      const worst = mean(secondHalf.map(p => p.offset));
      if (Math.abs(change) >= 0.05 && Math.abs(worst) >= COACH_FLAG) {
        withinBar = change < 0 ? 'faster' : 'slower';
        const first = positions[0];
        const firstOnTime = first.offset != null && Math.abs(first.offset) < COACH_FLAG;
        candidates.push({
          weight: Math.abs(change) * secondHalf.reduce((n, p) => n + p.heard, 0),
          text: withinBar === 'faster'
            ? `You speed up during each bar: the second half comes about ${coachMs(worst)} ms early` +
              (firstOnTime ? ', then you start fresh on the "1".' : '.')
            : `You slow down during each bar: the second half comes about ${coachMs(worst)} ms late.`,
          tip: 'Keep your strumming hand moving down and up at an even pace through the whole bar, also on the empty slots.',
        });
      }
    }

    // Where in the bar strums are off (only if it isn't simply speeding up or slowing down).
    const flagged = judged.filter(p => Math.abs(p.offset) >= COACH_FLAG);
    if (flagged.length && !withinBar) {
      const allOff = flagged.length === judged.length;
      const sameDirection = flagged.every(p => Math.sign(p.offset) === Math.sign(flagged[0].offset));
      const typical = mean(flagged.map(p => p.offset));
      const weight = mean(flagged.map(p => Math.abs(p.offset))) * flagged.reduce((n, p) => n + p.heard, 0);
      const strokesFlagged = new Set(flagged.map(p => p.stroke));
      const allOfOneStroke = strokesFlagged.size === 1 &&
        judged.filter(p => p.stroke === flagged[0].stroke).length === flagged.length;
      let text;
      if (allOff && sameDirection) {
        text = `Overall you ${typical < 0 ? 'rush' : 'drag'}: your strums come about ${coachMs(typical)} ms ${earlyLate(typical)}.`;
      } else if (allOfOneStroke && sameDirection && judged.length > flagged.length) {
        text = `Your ${STROKE_NAMES[flagged[0].stroke]}s come about ${coachMs(typical)} ms ${earlyLate(typical)}; ` +
          `the ${STROKE_NAMES[flagged[0].stroke === 'D' ? 'U' : 'D']}s are on time.`;
      } else {
        const places = flagged.map(p => `${slotPlace(p.i)} (${coachMs(p.offset)} ms ${earlyLate(p.offset)})`);
        text = `Off the beat: ${joinWithAnd(places)}.` + (allOff ? '' : ' The rest is on time.');
      }
      const rushing = typical < 0;
      candidates.push({
        weight,
        text,
        tip: rushing
          ? 'Count "1 & 2 & 3 & 4 &" in your head and let each strum land on its count, not before.'
          : 'Keep the hand moving all the time, so each strum is ready when its count comes.',
      });
    } else if (!flagged.length && judged.length) {
      // Up- and down-strum slots compared, when neither is off on its own but they differ.
      const ups = judged.filter(p => p.stroke === 'U'), downs = judged.filter(p => p.stroke === 'D');
      if (ups.length && downs.length) {
        const up = mean(ups.map(p => p.offset)), down = mean(downs.map(p => p.offset));
        if (Math.abs(up - down) >= 0.035) {
          candidates.push({
            weight: Math.abs(up - down) * ups.reduce((n, p) => n + p.heard, 0) * 0.5,
            text: `Your up-strums come about ${coachMs(up)} ms ${earlyLate(up)}, your down-strums ${coachMs(down)} ms ${earlyLate(down)}.`,
            tip: 'Let the hand swing back up at the same even speed as it goes down, instead of flicking it.',
          });
        }
      }
    }

    // Drifting over the session: the later bars clearly earlier or later than the first ones.
    if (bars >= 4) {
      const halfOf = (from, to) => slots
        .filter((slot, s) => s >= from * SLOTS_PER_BAR && s < to * SLOTS_PER_BAR && heardResults.includes(slot.result))
        .map(slot => slot.offset);
      const early = halfOf(0, Math.floor(bars / 2)), late = halfOf(Math.ceil(bars / 2), bars);
      if (early.length >= 4 && late.length >= 4) {
        const drift = median(late) - median(early);
        if (Math.abs(drift) >= 0.05) {
          candidates.push({
            weight: Math.abs(drift) * late.length * 0.8,
            text: `In the second half of the session your strums came about ${coachMs(drift)} ms ` +
              `${drift < 0 ? 'earlier' : 'later'} than at the start.`,
            tip: drift < 0
              ? 'Stay relaxed as you go on; if it creeps forward, play a little softer and listen for the click.'
              : 'Keep your attention on the click until the end; a slower tempo makes that easier.',
          });
        }
      }
    }

    // Hitting the strings on empty slots.
    positions.filter(p => p.stroke === '-' && p.hits >= 2 && p.hits >= p.total * 0.25).forEach(p => {
      candidates.push({
        weight: p.hits * 0.15,
        text: `Your hand touched the strings on ${slotPlace(p.i)} in ${p.hits} of ${p.total} bars, where the pattern has no strum.`,
        tip: 'Keep swinging there, but just above the strings.',
      });
    });

    // Strums not heard, by kind.
    ['D', 'U'].forEach(stroke => {
      const ofKind = positions.filter(p => p.stroke === stroke);
      const total = ofKind.reduce((n, p) => n + p.total, 0);
      const missed = ofKind.reduce((n, p) => n + p.missed, 0);
      if (missed >= 3 && missed >= total * 0.15) {
        candidates.push({
          weight: missed * 0.2,
          text: `${missed} of ${total} ${STROKE_NAMES[stroke]}s weren't heard.`,
          tip: stroke === 'U'
            ? 'Brush at least two or three of the thin strings on the way up.'
            : 'Strum a little firmer, so each strum stands out from the ringing chord.',
        });
      }
    });

    // Uneven timing: strums scatter a lot around their own typical position.
    const scatter = [];
    slots.forEach((slot, s) => {
      const p = positions[s % SLOTS_PER_BAR];
      if (heardResults.includes(slot.result) && p.offset != null) scatter.push(Math.abs(slot.offset - p.offset));
    });
    if (scatter.length >= 8) {
      const spread = median(scatter);
      if (spread >= 0.05) {
        candidates.push({
          weight: spread * scatter.length * 0.5,
          text: `Your timing varies a lot from strum to strum (about ±${coachMs(spread)} ms).`,
          tip: 'Try 5–10 BPM slower until it feels easy, then speed up again.',
        });
      }
    }

    const findings = candidates.sort((a, b) => b.weight - a.weight).slice(0, COACH_MAX_FINDINGS)
      .map(({ text, tip }) => ({ text, tip }));
    return { positions, findings };
  }

  // ======================================================================
  // 9. Chord changes: which changes are common in songs
  // ======================================================================
  //
  // The drills pick the next chord at random, but common changes (ones that turn up in many
  // songs) come up more often. A change is common when both chords belong to the same keys:
  // a song in G uses G, C, D and Em, so G -> C is common and G -> B7 is not. Also common: a
  // minor chord and the major or 7th chord a fifth above it (Am -> E, Em -> B7, Dm -> A7),
  // the usual change in songs in a minor key.

  // Which chords of a major key each chord type can be, as semitones above the key's note:
  // major chords on I, IV and V; maj7 on I and IV; 7th chords on V; minor chords on ii, iii, vi.
  const KEY_DEGREES = { '': [0, 5, 7], maj7: [0, 5], 7: [7], m: [2, 4, 9] };
  const CHANGE_WEIGHT_RARE = 1;     // the chords share no key
  const CHANGE_WEIGHT_FAIRLY = 2;   // they share one key
  const CHANGE_WEIGHT_COMMON = 4;   // they share two or more keys, or minor -> its V

  // A chord's root and its family for KEY_DEGREES. Chords from the library use their root and
  // type, so every grip counts like its chord (Big G like G, G/B like G); colour chords count
  // like the chord they decorate (Cadd9, Csus2, C5 like C; Em7 like Em; A7sus4 like A7).
  const KEY_FAMILY = { maj: '', min: 'm', '7': '7', maj7: 'maj7', m7: 'm', sus2: '', sus4: '', '7sus4': '7', add9: '', add11: '', '69': '', '5': '' };
  function parseChordKey(key) {
    const chord = CHORD_BY_KEY[key];
    if (chord) return { root: chord.root, type: KEY_FAMILY[chord.type] };
    const m = /^([A-G]#?)(m|7|maj7)?$/.exec(key);
    return m ? { root: NOTE_NAMES.indexOf(m[1]), type: m[2] || '' } : null;
  }

  // How common the change between chord keys a and b is (either direction): 1, 2 or 4.
  function changeWeight(a, b) {
    const x = parseChordKey(a), y = parseChordKey(b);
    if (!x || !y) return CHANGE_WEIGHT_RARE;
    const minorToFifth = (m, other) => m.type === 'm' && (other.type === '' || other.type === '7') &&
      (other.root - m.root + 12) % 12 === 7;
    if (minorToFifth(x, y) || minorToFifth(y, x)) return CHANGE_WEIGHT_COMMON;
    const inKey = (chord, tonic) => KEY_DEGREES[chord.type].includes((chord.root - tonic + 12) % 12);
    let sharedKeys = 0;
    for (let tonic = 0; tonic < 12; tonic++) if (inKey(x, tonic) && inKey(y, tonic)) sharedKeys++;
    if (sharedKeys >= 2) return CHANGE_WEIGHT_COMMON;
    return sharedKeys === 1 ? CHANGE_WEIGHT_FAIRLY : CHANGE_WEIGHT_RARE;
  }

  // Picks the next chord from `keys` after `previous` (never the same one again), with common
  // changes more likely. `random` returns 0..1 (Math.random, or a fixed one for tests).
  function pickNextChord(keys, previous, random = Math.random) {
    const options = keys.filter(key => key !== previous);
    if (!options.length) return previous;
    const weights = options.map(key => (previous ? changeWeight(previous, key) : 1));
    let r = random() * weights.reduce((sum, w) => sum + w, 0);
    for (let i = 0; i < options.length; i++) {
      r -= weights[i];
      if (r < 0) return options[i];
    }
    return options[options.length - 1];
  }

  // ======================================================================
  // 10. Practice streak and minutes played per day
  // ======================================================================
  //
  // Days are local dates as 'YYYY-MM-DD' strings. Pure functions: the current time is passed
  // in, so the tests can try any date (month and year ends, clock changes).

  const DAILY_GOAL_MINUTES = 10;

  // Local date as 'YYYY-MM-DD'.
  function dayString(date) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  // The day `delta` days before (negative) or after `day`. Calendar days, not 24-hour steps,
  // so days of 23 or 25 hours (clock changes) don't matter; noon keeps clear of midnight.
  function shiftDay(day, delta) {
    const [y, m, d] = day.split('-').map(Number);
    return dayString(new Date(y, m - 1, d + delta, 12));
  }

  // Practice days in a row up to `today`, or up to yesterday while today has no practice yet
  // (the streak isn't lost until a whole day is missed).
  function currentStreak(days, today) {
    const practiced = new Set(days);
    let day = practiced.has(today) ? today : shiftDay(today, -1);
    let count = 0;
    while (practiced.has(day)) {
      count++;
      day = shiftDay(day, -1);
    }
    return count;
  }

  // Longest run of practice days in a row ever.
  function bestStreak(days) {
    let best = 0, run = 0, previous = null;
    [...new Set(days)].sort().forEach(day => {
      run = previous === shiftDay(day, -1) ? run + 1 : 1;
      best = Math.max(best, run);
      previous = day;
    });
    return best;
  }

  // Counts the minute of `now` (a Date) as played, unless it was counted already.
  // played: {'YYYY-MM-DD': minutes}; lastMinute: the last minute counted (minutes since 1970).
  // Returns null if this minute was already counted, else the new values:
  // { lastMinute, day, minutes (played that day), goalReached (true only for the minute that
  // reaches the daily goal, so the "goal done" message shows once) }.
  function countPlayedMinute(played, lastMinute, now) {
    const minute = Math.floor(now.getTime() / 60000);
    if (minute === lastMinute) return null;
    const day = dayString(now);
    const minutes = (played[day] || 0) + 1;
    return { lastMinute: minute, day, minutes, goalReached: minutes === DAILY_GOAL_MINUTES };
  }

  // ======================================================================
  // 11. Session timing: the phone's sound delay, drill and strumming screens, chords in time
  // ======================================================================
  //
  // Pure functions for the timing the app's screens use, so the tests can check them with
  // any clock values. Times are AudioContext seconds.

  // A delay (seconds) limited to 0..MAX_SOUND_DELAY. Phones can report nonsense (a metronome
  // count-in once showed "Get ready… 286" after a strumming session, which an output delay of
  // minutes explains), and a bad value must never freeze a screen.
  function saneDelay(seconds) {
    return Math.min(MAX_SOUND_DELAY, Math.max(0, Number.isFinite(seconds) ? seconds : 0));
  }

  // The phone's sound delay (click out to sound back in): the saved measurement, or a rough
  // guess from what the browser reports.
  function soundDelayFrom({ saved, outputLatency, baseLatency }) {
    if (saved != null) return saneDelay(saved);
    return saneDelay((outputLatency || 0) + (baseLatency || 0) + 0.02);
  }

  // Many phones report a much too small output delay (one measured 125 ms round trip but
  // reported 24 ms output). The measured round trip is speaker delay + mic delay; the mic
  // part is usually short, so the screen is shifted by at least the round trip minus a
  // typical mic delay. If that overshoots a little, playing along with the screen comes out
  // slightly late, still well inside the on-time window.
  const TYPICAL_MIC_DELAY = 0.03;

  // The AudioContext time of the sound you hear right now, for the screen. The context clock
  // (currentTime) runs ahead of what you hear by the output delay, so a count or highlight
  // drawn from it would change when the phone sends a click, not when you hear it, and
  // playing along with the screen would come out early.
  //   currentTime, outputLatency, baseLatency: from the AudioContext
  //   stamp: ctx.getOutputTimestamp() (or null), perfNow: performance.now() when read
  //   measuredDelay: the round-trip delay measured for this session (or null)
  function heardTimeFrom({ currentTime, outputLatency, baseLatency, stamp, perfNow, measuredDelay }) {
    const minimumShift = measuredDelay ? saneDelay(measuredDelay - TYPICAL_MIC_DELAY) : 0;
    const fallback = currentTime - Math.max(saneDelay(outputLatency || baseLatency || 0), minimumShift);
    if (!stamp || !(stamp.contextTime > 0 && stamp.performanceTime > 0)) return fallback;
    const heard = stamp.contextTime + (perfNow - stamp.performanceTime) / 1000;
    // Sound can't be heard before it is made, and a delay over 0.5 s means a stale timestamp.
    if (heard > currentTime || heard < currentTime - 0.5) return fallback;
    return Math.min(heard, currentTime - minimumShift);
  }

  // Where the metronome drill is at time `time` (heard time for the screen): a count-in of
  // `countIn` beats from t0, then `rounds` chords of `beats` beats each.
  // Returns { beat (since t0, fractional), inCountIn, countLeft (count-in beats still to come,
  // at least 1, while inCountIn), slot (chord index, may be < 0 or >= rounds), beatInBar }.
  function metroPosition({ time, t0, beatDur, countIn, beats }) {
    const beat = (time - t0) / beatDur;
    const inCountIn = beat < countIn;
    const slot = Math.floor((beat - countIn) / beats);
    const beatInBar = inCountIn
      ? Math.floor(Math.max(0, beat)) % beats
      : Math.floor(beat - countIn) % beats;
    // Before the first click is heard the count stays at the count-in length (not one more).
    const countLeft = inCountIn ? Math.min(countIn, Math.max(1, Math.ceil(countIn - beat))) : 0;
    return { beat, inCountIn, countLeft, slot, beatInBar };
  }

  // A run through chords over the clicks (metronome drill, songs) is a list of slots, one per
  // chord: { key (null = a rest), start, beats }, counted in beats from the end of the count-in.

  // Index of the slot at `beat`: -1 before the first one, slots.length after the last one.
  function slotAt(slots, beat) {
    if (beat < 0) return -1;
    const index = slots.findIndex(slot => beat < slot.start + slot.beats);
    return index < 0 ? slots.length : index;
  }

  // Judges for every slot whether its chord was played clean while it was its turn.
  //   chords: key -> the chord to listen for (songs: with the capo); start: time of beat 0
  //   judge: a strum judge (see createStrumJudge), reset for every slot
  // `delay` is how far the analysed sound is behind the click it belongs to (s): the phone's
  // sound delay plus the analysis. It is passed in anew every time, as the drill measures it
  // while it runs.
  //   results: per slot true (clean), false (its time is over) or null (open, or a rest)
  //   slotOfSound(time, delay): the slot that a sound analysed at `time` belongs to
  //   feed(frame, delay): returns null when no chord is being listened for (count-in, rest,
  //     already clean, the end), else { slot, key, chord, first (the slot's first frame), clean }
  //   close(time, delay): counts slots whose time is over as missed; returns the new ones
  function createSlotJudge({ slots, chords, start, beatDur, judge }) {
    const results = slots.map(() => null);
    let current = -1; // slot the judge is listening for
    const slotOfSound = (time, delay) => slotAt(slots, (time - delay - start) / beatDur);
    return {
      results,
      slotOfSound,
      feed(frame, delay) {
        const slot = slotOfSound(frame.time, delay);
        if (slot < 0 || slot >= slots.length || results[slot] !== null || !slots[slot].key) return null;
        const first = slot !== current;
        if (first) {
          current = slot;
          judge.reset();
        }
        const { key } = slots[slot];
        const result = judge.feed(frame, chords[key]);
        const clean = Boolean(result && result.clean);
        if (clean) {
          results[slot] = true;
          judge.reset();
        }
        return { slot, key, chord: chords[key], first, clean };
      },
      close(time, delay) {
        const missed = [];
        for (let slot = 0; slot < slotOfSound(time, delay); slot++) {
          if (results[slot] !== null || !slots[slot].key) continue;
          results[slot] = false;
          missed.push(slot);
        }
        return missed;
      },
    };
  }

  // What the strumming screen shows at heard time `time`: the count-in beats still to come
  // (countLeft > 0 before the first slot at `start`), else the slot whose time has come (it
  // lights up exactly when its click is heard) and its bar (0-based, kept inside the session).
  // countIn: count-in beats, the most the count shows before the first click is heard.
  function strumScreen({ time, start, beat, eighth, bars, countIn = Infinity }) {
    if (time < start) return { countLeft: Math.min(countIn, Math.max(1, Math.ceil((start - time) / beat))), slot: -1, bar: 0 };
    const slot = Math.floor((time - start) / eighth);
    return { countLeft: 0, slot, bar: Math.min(bars - 1, Math.max(0, Math.floor(slot / SLOTS_PER_BAR))) };
  }

  // The sound delay from the count-in clicks: the mean of the clicks within `agree` seconds of
  // their median, if at least `minHeard` agree; else null (not trusted). Delays outside
  // 0..MAX_SOUND_DELAY (or null: the click wasn't found) are left out.
  const CLICK_AGREE = 0.03;
  const CLICK_MIN_HEARD = 2;
  function clickDelayFrom(delays) {
    const usable = delays.filter(d => d != null && d >= 0 && d <= MAX_SOUND_DELAY);
    if (!usable.length) return null;
    const typical = median(usable);
    const agreeing = usable.filter(d => Math.abs(d - typical) <= CLICK_AGREE);
    if (agreeing.length < CLICK_MIN_HEARD) return null;
    return agreeing.reduce((sum, d) => sum + d, 0) / agreeing.length;
  }

  // Measures the phone's sound delay from the count-in clicks it plays (metronome drill,
  // songs and strumming tab): keeps the last 2 s of mic audio and finds each click in it once the stretch
  // after the click has arrived. The stretch ends before the next click, so delays up to almost
  // one beat (at most MAX_SOUND_DELAY) work.
  //   add(time, freq): a click played at AudioContext time `time`
  //   feed(samples, endTime): new mic samples ending at endTime; returns the delay once, when the
  //     last click was checked and enough clicks agree (clickDelayFrom), else null
  //   clicks: [{time, freq, delay (s, or null if not heard), done}] (for debug recordings)
  const CLICK_RING_SECONDS = 2;
  function createClickListener(sampleRate, beatDur) {
    const ring = new Float32Array(Math.round(CLICK_RING_SECONDS * sampleRate));
    let count = 0;          // samples written so far
    let endTime = 0;        // AudioContext time of the newest sample
    let finished = false;
    const clicks = [];
    const listen = Math.min(MAX_SOUND_DELAY, beatDur - 0.03);

    // Recent audio from time `from` to `to`, or null if it isn't all there.
    function recall(from, to) {
      const first = count - Math.round((endTime - from) * sampleRate);
      const length = Math.round((to - from) * sampleRate);
      if (first < Math.max(0, count - ring.length) || first + length > count) return null;
      const out = new Float32Array(length);
      for (let i = 0; i < length; i++) out[i] = ring[(first + i) % ring.length];
      return out;
    }

    return {
      clicks,
      add(time, freq) {
        clicks.push({ time, freq, delay: null, done: false });
      },
      feed(data, end) {
        if (finished) return null;
        for (let i = 0; i < data.length; i++) ring[(count + i) % ring.length] = data[i];
        count += data.length;
        endTime = end;
        let checked = false;
        clicks.forEach(click => {
          if (click.done || endTime < click.time + listen) return;
          click.done = true;
          checked = true;
          const from = click.time - 0.02;
          const audio = recall(from, click.time + listen);
          if (!audio) return;
          const start = findToneStart(audio, sampleRate, click.freq);
          if (start != null) click.delay = from + start / sampleRate - click.time;
        });
        if (!checked || !clicks.every(click => click.done)) return null;
        finished = true;
        return clickDelayFrom(clicks.map(click => click.delay));
      },
    };
  }

  // Joins the snapshots of the newest sound that the browser hands out (each overlaps the one
  // before) to one stream in which every sample comes exactly once.
  // How many samples are new follows from the clock, but clock and snapshot are read one after
  // the other and can disagree by a few audio blocks of 128 samples. Going by the clock alone,
  // phone recordings had up to one repeated or skipped block per second. So the end of the last
  // snapshot is looked up in the new one, starting where the clock expects it.
  //   next(snapshot, endTime): endTime is the clock (s) read with the snapshot. Returns the new
  //     samples (none for the first snapshot). Without a match (digital silence, or a pause
  //     longer than a snapshot) the clock decides.
  //   corrected: how often the clock was wrong
  const AUDIO_BLOCK = 128;
  const STREAM_MATCH = 64;           // samples that must be equal
  const STREAM_MAX_SHIFT_BLOCKS = 16; // how far around the expected place to look
  function createSampleStream(sampleRate) {
    let lastTime = null;
    let tail = null; // the last samples handed out
    const stream = {
      corrected: 0,
      reset() {
        lastTime = null;
        tail = null;
      },
      next(snapshot, endTime) {
        const size = snapshot.length;
        const endsWithTail = count => {
          const from = size - count - STREAM_MATCH;
          return from >= 0 && count >= 0 && tail.every((value, i) => snapshot[from + i] === value);
        };
        let fresh = 0;
        if (lastTime != null) {
          fresh = Math.min(size, Math.max(0, Math.round((endTime - lastTime) * sampleRate)));
          if (tail.some(value => value !== tail[0])) {
            const shifts = [0];
            for (let k = 1; k <= STREAM_MAX_SHIFT_BLOCKS; k++) shifts.push(k * AUDIO_BLOCK, -k * AUDIO_BLOCK);
            const shift = shifts.find(s => endsWithTail(fresh + s));
            if (shift) {
              fresh += shift;
              stream.corrected++;
            }
          }
        }
        lastTime = endTime;
        tail = snapshot.slice(size - STREAM_MATCH);
        return snapshot.slice(size - fresh);
      },
    };
    return stream;
  }

  // The timing check: strums on 8 clicks, each `offset` seconds after its click (null = not
  // heard). Returns { ok, heard, latency, uneven } or { ok: false, reason: 'few' | 'odd' }.
  const CALIB_MIN_STRUMS = 5;  // strums needed for a usable timing check
  const CALIB_UNEVEN = 0.06;   // median deviation (s) above which the check was uneven
  function calibrationResult(offsets) {
    const heard = offsets.filter(offset => offset != null);
    if (heard.length < CALIB_MIN_STRUMS) return { ok: false, reason: 'few', heard: heard.length };
    const latency = median(heard);
    if (latency < -0.05 || latency > MAX_SOUND_DELAY) return { ok: false, reason: 'odd', heard: heard.length };
    const spread = median(heard.map(offset => Math.abs(offset - latency)));
    return { ok: true, heard: heard.length, latency: Math.max(0, latency), uneven: spread > CALIB_UNEVEN };
  }

  // ======================================================================
  // 12. Hints: what to fix when a chord isn't clean (chord practice, one-minute changes)
  // ======================================================================

  // From the notes heard (a matchChord result) while playing chordKey (a chord or its key).
  function noteHint(match, chordKey) {
    const chord = typeof chordKey === 'string' ? CHORD_BY_KEY[chordKey] : chordKey;
    const sound = chord ? soundName(chord) : chordKey;
    if (match.missing.length) return `Missing ${match.missing.join(' and ')}. Check that every string rings clearly.`;
    if (match.heard && match.heard !== sound) return `Sounds like ${match.heard}. Check your finger positions.`;
    return 'Almost. Strum again and let it ring.';
  }

  // Names the strings that don't ring ({string, label, fret} from createStrumJudge's `dead`),
  // with what to do about each kind: fretted ones need pressing, open ones are being touched,
  // strings under a barre need the barre finger rolled onto its side (needs `chord`).
  function stringHint(dead, chord) {
    const barre = chord && chord.barre;
    const underBarre = barre ? dead.filter(d => d.fret === barre.fret && d.string >= barre.from && d.string <= barre.to) : [];
    const open = dead.filter(d => d.fret === 0);
    const fretted = dead.filter(d => d.fret > 0 && !underBarre.includes(d));
    const sentences = [];
    if (underBarre.length) {
      const names = joinWithAnd(underBarre.map(d => d.label));
      const verb = underBarre.length > 1 ? 'don\'t' : 'doesn\'t';
      sentences.push(`${names} ${verb} ring under the barre: roll finger 1 slightly onto its side and press it close to the fret.`);
    }
    if (fretted.length) {
      const names = joinWithAnd(fretted.map(d => `${d.label} string (fret ${d.fret})`));
      const verb = fretted.length > 1 ? 'aren\'t' : 'isn\'t';
      sentences.push(`${names} ${verb} ringing clearly. Press down firmly, just behind the fret.`);
    }
    if (open.length) {
      const names = joinWithAnd(open.map(d => d.label));
      const stringsVerb = open.length > 1 ? 's aren\'t' : ' isn\'t';
      const pronoun = open.length > 1 ? 'them' : 'it';
      sentences.push(`Open ${names} string${stringsVerb} ringing. A finger may be touching ${pronoun}.`);
    }
    const text = sentences.join(' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // What to do about muted strings that ring (createStrumJudge's `ringing`), per kind of mute.
  function muteHint(ringing, chord) {
    const played = chord.frets.map((fret, string) => (fret >= 0 ? string : null)).filter(string => string !== null);
    const bassLabel = STRING_LABELS[played[0]];
    const sentences = ringing.map(r => {
      const name = `The ${r.label} string`;
      if (r.belowBass) {
        const bassNote = NOTE_NAMES[pitchClass(STRINGS[played[0]].midi + chord.frets[played[0]])];
        const fix = r.mute && r.mute.by === 'lean'
          ? `start your strum from the ${bassLabel} string, or let finger ${r.mute.finger} lean lightly against the ${r.label} string`
          : `start your strum from the ${bassLabel} string`;
        return `${name} is ringing, but the bass should be ${bassNote} on the ${bassLabel} string: ${fix}.`;
      }
      const mute = r.mute;
      if (mute && mute.by === 'lean') return `${name} is ringing. Let finger ${mute.finger} lean lightly against it to mute it.`;
      if (mute && mute.by === 'thumb') return `${name} is ringing. Let your thumb touch it lightly to mute it.`;
      if (mute && mute.by === 'flat') return `${name} is ringing. Lay finger 1 a little flatter so it touches the string.`;
      if (r.below) return `${name} is ringing. Start your strum from the ${bassLabel} string.`;
      if (r.above) {
        const topLabel = STRING_LABELS[played[played.length - 1]];
        return `${name} is ringing. Stop your strum after the ${topLabel} string, or let finger 1 lie lightly across the strings you don't play.`;
      }
      return `${name} is ringing. Let a fretting finger lean lightly against it to mute it.`;
    });
    return sentences.join(' ');
  }

  // The one hint for a judged strum's string problems, or null if there are none. A muted
  // string that rings comes first: it is a sure sign, and its sound next to a played string
  // can make that string look quiet (the open A next to Rock G's low G).
  function stringsHint(result, chord) {
    if (result.ringing && result.ringing.length) return muteHint(result.ringing, chord);
    if (result.dead && result.dead.length) return stringHint(result.dead, chord);
    return null;
  }

  // ======================================================================
  // 13. Strum timing in the metronome drill: summary and findings
  // ======================================================================
  //
  // The drill expects one down-strum on every click. Strums are judged like in the strumming
  // tab (judgeStrums with one slot per click, so a strum belongs to the nearest click); this
  // looks at where timing slips around the chord changes. Lenient like the coach: under 40 ms
  // isn't mentioned.
  //
  // Input: slots (judgeStrums' slots, one per beat), beats (per chord),
  // order (chord per slot). Output: { total, onTime, missed, changeOffset, otherOffset,
  // changes, changeMissed, hardest: {from, to, offset} | null, findings: [{text, tip}] }.
  // changeOffset/otherOffset: median offset of the first strum after a change / of the rest.

  const DRILL_FLAG = 0.07;          // offsets beyond 70 ms are worth mentioning (lenient)
  const DRILL_MIN_HEARD = 3;        // strums needed in a group before judging it
  const DRILL_UNEVEN = 0.08;        // typical scatter (s) that counts as uneven

  function drillTiming({ slots, beats, order }) {
    const heardResults = ['ontime', 'early', 'late'];
    const strums = [];  // one per beat: {chord, beat (in the chord), result, offset}
    slots.forEach((slot, k) => {
      strums.push({ chord: Math.floor(k / beats), beat: k % beats, result: slot.result, offset: slot.offset });
    });
    const heard = list => list.filter(s => heardResults.includes(s.result));
    const typical = list => (heard(list).length >= DRILL_MIN_HEARD ? median(heard(list).map(s => s.offset)) : null);
    const rounds = order.length;

    // The first strum after a change (not the very first chord), the last one before a change,
    // and the rest.
    const changeStrums = strums.filter(s => s.chord > 0 && s.beat === 0);
    const lastStrums = strums.filter(s => s.chord < rounds - 1 && s.beat === beats - 1 && beats > 1);
    const otherStrums = strums.filter(s => !(s.chord > 0 && s.beat === 0) && !lastStrums.includes(s));
    const changeOffset = typical(changeStrums);
    const lastOffset = typical(lastStrums);
    const otherOffset = typical(otherStrums);
    const allOffset = typical(strums);
    const changeMissed = changeStrums.filter(s => s.result === 'miss').length;
    const lastMissed = lastStrums.filter(s => s.result === 'miss').length;
    const candidates = []; // {weight, text, tip}
    const others = otherOffset == null ? '' : ` (your other strums: ${coachMs(otherOffset) < 10 ? 'on the beat' : `${coachMs(otherOffset)} ms ${earlyLate(otherOffset)}`})`;

    // The change strum late or early, clearly more than the other strums.
    let changeFinding = false;
    if (changeOffset != null && Math.abs(changeOffset) >= DRILL_FLAG &&
        (otherOffset == null || Math.abs(changeOffset - otherOffset) >= 0.03)) {
      changeFinding = true;
      const late = changeOffset > 0;
      candidates.push({
        weight: Math.abs(changeOffset) * heard(changeStrums).length * 1.2,
        text: `Your first strum after a change comes about ${coachMs(changeOffset)} ms ${late ? 'late' : 'early'}${others}.`,
        tip: late
          ? 'Start moving to the next chord during the last beat: lift your fingers a little early, even if the last strum gets shorter.'
          : 'Wait for the click before strumming the new chord, even when your fingers are ready early.',
      });
    }

    // Skipping the strum on the "1" of the new chord.
    if (changeMissed >= 3 && changeMissed >= changeStrums.length * 0.25) {
      candidates.push({
        weight: changeMissed * 0.25,
        text: `You skipped the first strum after the change in ${changeMissed} of ${changeStrums.length} changes.`,
        tip: 'Strum on the "1" even if not every finger is in place yet: keeping the beat matters more than a perfect chord at first.',
      });
    }

    // The last strum before a change: rushed, or dropped to make time for the change.
    if (lastOffset != null && lastOffset <= -DRILL_FLAG && (otherOffset == null || otherOffset - lastOffset >= 0.03)) {
      candidates.push({
        weight: Math.abs(lastOffset) * heard(lastStrums).length,
        text: `Your last strum before a change comes about ${coachMs(lastOffset)} ms early.`,
        tip: 'Play the last strum fully on its click, then change.',
      });
    }
    if (lastMissed >= 3 && lastMissed >= lastStrums.length * 0.25) {
      candidates.push({
        weight: lastMissed * 0.2,
        text: `You left out the last strum before a change in ${lastMissed} of ${lastStrums.length} changes.`,
        tip: 'Keep strumming through the last beat and change right after it; at first, a slower tempo gives you the time.',
      });
    }

    // Overall rushing or dragging (when the changes aren't the main story).
    if (!changeFinding && allOffset != null && Math.abs(allOffset) >= DRILL_FLAG) {
      candidates.push({
        weight: Math.abs(allOffset) * heard(strums).length * 0.8,
        text: `Overall you ${allOffset < 0 ? 'rush' : 'drag'}: your strums come about ${coachMs(allOffset)} ms ${earlyLate(allOffset)}.`,
        tip: allOffset < 0
          ? 'Let each strum land on its click, not before. Counting "1 2 3 4" out loud helps.'
          : 'Keep your strumming hand moving with the clicks, so each strum is ready when its click comes.',
      });
    }

    // Uneven timing: strums scatter a lot around their group's typical position.
    const scatter = [];
    [[changeStrums, changeOffset], [lastStrums, lastOffset], [otherStrums, otherOffset]].forEach(([list, center]) => {
      if (center != null) heard(list).forEach(s => scatter.push(Math.abs(s.offset - center)));
    });
    if (scatter.length >= 8 && median(scatter) >= DRILL_UNEVEN) {
      candidates.push({
        weight: median(scatter) * scatter.length * 0.5,
        text: `Your timing varies a lot from strum to strum (about ±${coachMs(median(scatter))} ms).`,
        tip: 'Try 5–10 BPM slower until the changes feel easy, then speed up again.',
      });
    }

    // The hardest change: the chord pair whose first strum comes latest (needs 2 heard).
    let hardest = null;
    const byPair = {};
    heard(changeStrums).forEach(s => {
      const pair = `${order[s.chord - 1]} → ${order[s.chord]}`;
      (byPair[pair] = byPair[pair] || []).push(s.offset);
    });
    const pairs = Object.entries(byPair).filter(([, offsets]) => offsets.length >= 2)
      .map(([pair, offsets]) => ({ pair, offset: median(offsets) }));
    if (pairs.length >= 2) {
      const worst = pairs.reduce((a, b) => (b.offset > a.offset ? b : a));
      if (worst.offset >= 0.06 && (changeOffset == null || worst.offset - changeOffset >= 0.03)) {
        const [from, to] = worst.pair.split(' → ');
        hardest = { from, to, offset: worst.offset };
      }
    }

    const all = strums.filter(s => s.result);
    return {
      total: strums.length,
      onTime: strums.filter(s => s.result === 'ontime').length,
      missed: strums.filter(s => s.result === 'miss').length,
      judged: all.length,
      changeOffset,
      otherOffset,
      changes: changeStrums.length,
      changeMissed,
      hardest,
      findings: candidates.sort((a, b) => b.weight - a.weight).slice(0, COACH_MAX_FINDINGS).map(({ text, tip }) => ({ text, tip })),
    };
  }

  // ======================================================================
  // 14. Perfect Fast Changes (one-minute changes screen, second mode)
  // ======================================================================
  // Change between two chords as fast as you can while keeping every chord clean. The first
  // new strum after each change is graded once: "perfect" (clean on that strum, muted strings
  // quiet) or "fixed" (another strum was needed). The drill still moves on only once the chord
  // is clean.

  // A first strum that isn't clean after this much judged time (ms) counts as fixed; a clean
  // strum is recognized after about 250 ms of matching notes (NOTES_HOLD_MS), so this leaves
  // room for a slightly slow start.
  const PFC_GRADE_MS = 700;

  // What went wrong in a judged strum: [{ string, label, kind: 'dead'|'ringing', fret }], or one
  // { kind: 'notes' } entry when the strings were fine but the notes weren't the chord.
  function strumProblems(result) {
    const problems = [
      ...(result.dead || []).map(d => ({ string: d.string, label: d.label, kind: 'dead', fret: d.fret })),
      ...(result.ringing || []).map(r => ({ string: r.string, label: r.label, kind: 'ringing', fret: -1 })),
    ];
    if (!problems.length && !result.clean) problems.push({ string: null, label: 'notes', kind: 'notes', fret: null });
    return problems;
  }

  // Decides the grade of the first strum from its latest judge result (createStrumJudge):
  //   { grade: 'perfect' } once it is clean, { grade: 'fixed', problems } once every string
  //   was heard enough and PFC_GRADE_MS passed without it being clean, else null (keep
  //   listening). ended: the strum is over (a new strum began or it went quiet): then an
  //   unclean strum that was heard enough is fixed, and one too short to judge stays null.
  function gradeFirstStrum(result, { ended = false } = {}) {
    if (!result) return null;
    if (result.corrected) return { grade: 'fixed', problems: strumProblems(result.corrected) };
    if (result.clean) return { grade: 'perfect', problems: [] };
    if (!result.enough) return null;
    if (result.bodyMs >= PFC_GRADE_MS || ended) return { grade: 'fixed', problems: strumProblems(result) };
    return null;
  }

  // Follows one change, frame by frame, and grades its first strum.
  //   start(changeAt, ringingOnset): the last chord was clean at changeAt (ms); ringingOnset
  //     is its strum (onsetId), which still rings and isn't judged against the new chord.
  //   feed(onsetId, result, now): every judged frame of the new chord (result may be null).
  //     Returns the grade once, when it is decided ({ grade, problems, firstStrumAt }).
  //   clean(now): the new chord came out clean; returns the change record
  //     { grade, problems, changeSec (last clean -> first new strum), cleanSec (-> clean) }.
  // A strum too short to judge doesn't count: the next one is the first strum.
  function createChangeGrader() {
    let changeAt = 0, oldOnset = null, firstOnset = null, firstAt = null, last = null, graded = null;
    return {
      start(at, ringingOnset) {
        changeAt = at;
        oldOnset = ringingOnset;
        firstOnset = null;
        firstAt = null;
        last = null;
        graded = null;
      },
      get graded() { return graded; },
      feed(onsetId, result, now) {
        if (graded || onsetId == null || onsetId === oldOnset) return null;
        if (firstOnset !== null && onsetId !== firstOnset) {
          // A new strum began: the first one is over.
          const ended = gradeFirstStrum(last, { ended: true });
          if (ended) {
            graded = { ...ended, firstStrumAt: firstAt };
            return graded;
          }
          firstOnset = null; // too short to judge: this one is the first strum now
        }
        if (firstOnset === null) {
          firstOnset = onsetId;
          if (firstAt === null) firstAt = now;
        }
        if (result) last = result;
        const grade = gradeFirstStrum(last);
        if (grade) graded = { ...grade, firstStrumAt: firstAt };
        return graded;
      },
      clean(now) {
        const first = firstAt !== null ? firstAt : now;
        const grade = graded || { grade: 'perfect', problems: [] };
        return {
          grade: grade.grade,
          problems: grade.problems,
          changeSec: Math.max(0, (first - changeAt) / 1000),
          cleanSec: Math.max(0, (now - changeAt) / 1000),
        };
      },
    };
  }

  // Tips need a pattern, not one slip.
  const PFC_STRING_MIN = 3;        // fixes caused by one string before it gets a tip
  const PFC_STRING_SHARE = 0.3;    // ... and this share of all fixes
  const PFC_GOOD_SHARE = 0.7;      // "mostly perfect"
  const PFC_SLOW_SEC = 1.5;        // average change time that counts as slow
  const PFC_POOR_SHARE = 0.5;      // "often fixed"
  const PFC_FAST_SEC = 1.2;        // ... while changing this fast: rushing
  const PFC_MAX_TIPS = 3;

  const average = values => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

  // The tip for a string that often needed a fix.
  function pfcStringTip(spot) {
    const chord = CHORD_BY_KEY[spot.chord];
    const name = chord ? chord.chip : spot.chord;
    if (spot.kind === 'ringing') {
      const mute = chord && chord.mutes[spot.string];
      if (mute && mute.by === 'lean') return `In ${name}, let finger ${mute.finger} lean against the ${spot.label} string as it lands, so the string is muted from the first strum.`;
      if (mute && mute.by === 'thumb') return `In ${name}, bring your thumb over the neck as you change, so it mutes the ${spot.label} string from the first strum.`;
      return `In ${name}, aim your strum: the ${spot.label} string should stay silent.`;
    }
    if (spot.kind === 'notes') return `${name} often didn't sound like the chord on the first strum: place all fingers before you strum.`;
    if (spot.fret === 0) return `In ${name}, the open ${spot.label} string is often touched: land the fingers on their tips, arched.`;
    const finger = chord && chord.fingers[spot.string];
    const who = finger === 'T' ? 'your thumb' : finger ? `finger ${finger}` : 'the finger';
    return `In ${name}, ${who} on the ${spot.label} string (fret ${spot.fret}) often lands short: aim it right behind the fret as you change.`;
  }

  // Sums up a session. changes: [{ from, to, grade, problems, changeSec, cleanSec }] (chord
  // keys). Returns { total, perfect, perfectShare, avgChange, avgClean, directions:
  // [{ from, to, count, perfect, avgChange }], worstString: { chord, string, label, kind, fret,
  // count } | null, tips: [text] }.
  function pfcSummary(changes) {
    const total = changes.length;
    const perfect = changes.filter(c => c.grade === 'perfect').length;
    const perfectShare = total ? perfect / total : 0;
    const avgChange = average(changes.map(c => c.changeSec));
    const avgClean = average(changes.map(c => c.cleanSec));

    const byDirection = {};
    changes.forEach(c => {
      const key = c.from + '→' + c.to;
      (byDirection[key] = byDirection[key] || { from: c.from, to: c.to, list: [] }).list.push(c);
    });
    const directions = Object.values(byDirection).map(d => ({
      from: d.from,
      to: d.to,
      count: d.list.length,
      perfect: d.list.filter(c => c.grade === 'perfect').length,
      avgChange: average(d.list.map(c => c.changeSec)),
    }));

    // Which string (of which chord) caused the most fixes.
    const spots = {};
    const fixed = changes.filter(c => c.grade === 'fixed');
    fixed.forEach(c => (c.problems || []).forEach(p => {
      const key = `${c.to}|${p.kind}|${p.string}`;
      const spot = spots[key] || (spots[key] = { chord: c.to, string: p.string, label: p.label, kind: p.kind, fret: p.fret, count: 0 });
      spot.count++;
    }));
    const worstString = Object.values(spots).sort((x, y) => y.count - x.count)[0] || null;

    const tips = [];
    if (worstString && worstString.count >= PFC_STRING_MIN && worstString.count >= PFC_STRING_SHARE * fixed.length) {
      tips.push(pfcStringTip(worstString));
    }
    if (total >= 4 && perfectShare >= PFC_GOOD_SHARE && avgChange >= PFC_SLOW_SEC) {
      tips.push('Your changes are clean but slow: lift all fingers together and put them down as one shape, instead of one finger after the other.');
    }
    if (total >= 4 && perfectShare < PFC_POOR_SHARE && avgChange < PFC_FAST_SEC) {
      tips.push('Slow down: quality over speed. Strum only when the whole shape is in place, then speed up once most changes are perfect.');
    }
    const slowest = directions.filter(d => d.count >= 3).sort((x, y) => y.avgChange - x.avgChange);
    if (slowest.length === 2 && slowest[0].avgChange >= slowest[1].avgChange + 0.5) {
      const name = key => (CHORD_BY_KEY[key] ? CHORD_BY_KEY[key].chip : key);
      tips.push(`${name(slowest[0].from)} → ${name(slowest[0].to)} is your slower direction: practise just that change a few times, slowly.`);
    }
    return { total, perfect, perfectShare, avgChange, avgClean, directions, worstString, tips: tips.slice(0, PFC_MAX_TIPS) };
  }

  // ======================================================================
  // Exports
  // ======================================================================

  const api = {
    median, upperMedian, STROKE_NAMES, changeWeight, pickNextChord,
    DAILY_GOAL_MINUTES, dayString, shiftDay, currentStreak, bestStreak, countPlayedMinute,
    saneDelay, soundDelayFrom, heardTimeFrom, TYPICAL_MIC_DELAY, metroPosition, slotAt,
    createSlotJudge, strumScreen, clickDelayFrom, calibrationResult, noteHint, stringHint, drillTiming,
    createClickListener, createSampleStream, CHORD_GROUPS, soundName, mutedStringChecks, coveredStrings, unjudgedNote,
    MUTED_RING_DB, muteHint, stringsHint,
    gradeFirstStrum, createChangeGrader, pfcSummary, pfcStringTip,
    MAX_SOUND_DELAY, STRUM_MISS_GRACE, strumRefractory, judgeStrums, createStrumTimer,
    createOnsetDetector, findToneStart, SLOTS_PER_BAR, COUNT_LABELS, onTimeWindow, drillOnTimeWindow, classifyOffset, strumCoach,
    createLevelTracker, CHORD_STRUM_REFRACTORY_S, createStrumJudge, REAL_STRUM_OVER_GATE, SETTLE_MS, STRING_RING_DB, bandPeakDb, localFloorDb,
    NOTE_NAMES, STRINGS, CHORDS, CHORD_BY_KEY, LIBRARY,
    chordTones, midiToFreq, freqToMidi, pitchClass, chordNotesMidi,
    yin, describePitch, chromaFromSpectrum, matchChord, STRING_LABELS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Music = api;
})(typeof window !== 'undefined' ? window : globalThis);
