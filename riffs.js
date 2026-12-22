// Riffs: reading tab, following the notes you play one by one, and the summary. Pure logic
// without DOM or audio, tested by test/riffs.test.js. Songs (songs.js) hold riffs as sections.
(function (root) {
  'use strict';

  const Music = typeof module !== 'undefined' && module.exports ? require('./music.js') : root.Music;

  // ======================================================================
  // 1. Reading tab
  // ======================================================================

  const MAX_FRET = 24;
  const STRING_LINE = /^\s*([eEBGDAbgda])\s*\|/;
  // "1 e & a 2 e & a": the counts above the strings (optional).
  const COUNT_LINE = /^\s*\|?\s*1[\s\d&+ea|.]*$/;
  const COUNT_PART = { e: 0.25, '&': 0.5, '+': 0.5, a: 0.75 };
  const STRING_INDEX = { E: 0, A: 1, D: 2, G: 3, B: 4, e: 5 };

  const isTabLine = text => STRING_LINE.test(text) || COUNT_LINE.test(text);

  // Groups tab lines into rows: strings that sound at the same time, with their count line.
  // A string that comes up again starts the next row (under the same count line).
  function tabRows(lines) {
    const rows = [];
    let row = null;
    let count = null;
    const startRow = () => rows.push(row = { count, strings: [] });
    lines.forEach(line => {
      const text = line.text.replace(/\t/g, '    ').replace(/\s+$/, '');
      if (!STRING_LINE.test(text)) {
        count = text;
        row = null;
        return;
      }
      if (!row) startRow();
      const letter = STRING_LINE.exec(text)[1];
      let name = letter === 'e' ? 'e' : letter.toUpperCase();
      // Tabs that write both E strings the same way: the first of six lines is the high one.
      const names = row.strings.map(s => s.name).join('').toUpperCase();
      if (name.toUpperCase() === 'E' && names === 'EBGDA') {
        row.strings[0].name = 'e';
        name = 'E';
      }
      if (row.strings.some(s => s.name === name)) startRow();
      row.strings.push({ name, text, number: line.number });
    });
    return rows;
  }

  // Beat of every count in a count line: { at: { column: beat }, bars }.
  function readCounts(text, beatsPerBar) {
    const at = {};
    let bar = -1, beat = 0;
    for (const match of text.matchAll(/\d+|[&+ea]/g)) {
      if (/\d/.test(match[0])) {
        beat = +match[0] - 1;
        if (beat === 0) bar++;
        at[match.index] = bar * beatsPerBar + beat;
      } else {
        at[match.index] = bar * beatsPerBar + beat + COUNT_PART[match[0]];
      }
    }
    return { at, bars: bar + 1 };
  }

  // Tab lines ([{ text, number }]) -> { rows: [{ count, strings: [{ name, text }] }], timed,
  //   notes: [{ string, fret, row, line (in row.strings), col, width, at (beat, or null) }],
  //   errors: [{ line, message }] }
  // Notes are in playing order, col/width say where they are in the text. timed: every note
  // stands under a count, so its beat is known.
  function parseTab(lines, beatsPerBar = 4) {
    const rows = tabRows(lines);
    const notes = [];
    const errors = [];
    let bars = 0;
    rows.forEach((row, rowIndex) => {
      const counts = row.count ? readCounts(row.count, beatsPerBar) : null;
      const found = [];
      row.strings.forEach((string, line) => {
        const start = string.text.indexOf('|') + 1;
        const blank = part => ' '.repeat(part.length);
        const body = blank(string.text.slice(0, start)) + string.text.slice(start)
          .replace(/[x×]\s*\d+\s*$/i, blank)        // "x4" at the end of the line
          .replace(/[br^]\s*\(?\d+\)?/gi, blank)    // where a bend goes to: not picked
          .replace(/\(\s*\d+\s*\)/g, blank);        // a note that is still ringing
        for (const match of body.matchAll(/\d+/g)) {
          const fret = +match[0];
          if (fret > MAX_FRET) {
            errors.push({ line: string.number, message: `There is no fret ${match[0]}.` });
            continue;
          }
          found.push({ string: STRING_INDEX[string.name], fret, row: rowIndex, line, col: match.index, width: match[0].length, at: counts && match.index in counts.at ? bars * beatsPerBar + counts.at[match.index] : null, number: string.number });
        }
      });
      found.sort((a, b) => a.col - b.col);
      const together = found.find((note, i) => i > 0 && note.col < found[i - 1].col + found[i - 1].width);
      if (together) errors.push({ line: together.number, message: 'Two notes at the same time: the app can only follow one note at a time.' });
      notes.push(...found.map(({ number, ...note }) => note));
      if (counts) bars += counts.bars;
    });
    if (!notes.length && !errors.length && lines.length) errors.push({ line: lines[0].number, message: 'There are no notes in this tab.' });
    return {
      rows: rows.map(row => ({ count: row.count, strings: row.strings.map(({ name, text }) => ({ name, text })) })),
      notes,
      timed: notes.length > 0 && notes.every(note => note.at != null),
      errors,
    };
  }

  const noteMidi = (note, capo = 0) => Music.STRINGS[note.string].midi + note.fret + capo;
  const midiName = midi => Music.NOTE_NAMES[Music.pitchClass(midi)];
  // "A string, fret 7" or "open A string".
  const notePlace = note => (note.fret ? `${Music.STRING_LABELS[note.string]} string, fret ${note.fret}` : `open ${Music.STRING_LABELS[note.string]} string`);

  // ======================================================================
  // 2. Following the notes: wait for each one
  // ======================================================================
  // Tuned on two real recordings (tools and numbers in test/riffs.test.js).

  const HOP = 1024;             // samples between two pitch readings (21 ms at 48 kHz)
  const WINDOW = 4096;          // samples per pitch reading (85 ms)
  const MIN_HZ = 70;            // just below the low E
  const MAX_HZ = 1400;          // high E, fret 24
  const TOLERANCE = 0.5;        // semitones around a note
  const RIGHT_READINGS = 3;     // of the last 4 readings: the right note
  const WRONG_READINGS = 6;     // in a row: a steady wrong note
  const PASSING_READINGS = 17;  // in a row, for a note between the last one and the next (a slide)
  const MIN_DB = -50;           // quieter than this is never a note
  const BELOW_PEAK_DB = 30;     // nor is sound this far below the recent loudest note
  const PEAK_FALL_DB_PER_S = 0.5;
  const START_PEAK_DB = -20;
  const NEW_ATTACK_S = 0.12;    // a repeated note needs an attack at least this long after the last

  // midis: the notes of the riff, played round after round. feed(samples) takes all mic
  // samples in order and returns what happened:
  //   { type: 'right', index, round, midi, time } or { type: 'wrong', index, round, midi, time }
  // (time in seconds of audio fed). Lenient on purpose: the right note in another octave
  // counts, and so does any way of getting to a note (picked, hammered, slid).
  function createNoteFollower(sampleRate, midis) {
    const detector = Music.createOnsetDetector(sampleRate, { refractory: 0.1 });
    const ring = new Float32Array(WINDOW);
    let filled = 0;            // samples fed so far
    const hop = new Float32Array(HOP);
    let inHop = 0;
    let readings = [];         // the latest pitches (MIDI, or null), newest last
    let peakDb = START_PEAK_DB;
    let position = 0;          // notes played right so far
    let attack = -Infinity;    // time of the latest attack
    let usedAttack = -Infinity; // the attack that belongs to the last right note
    let reported = null;       // wrong note already reported for this attack: { midi, attack }

    const near = (reading, midi) => reading != null && Math.abs(reading - midi) < TOLERANCE;
    const sameNote = (reading, midi) => near(reading, midi) || near(reading, midi + 12) || near(reading, midi - 12);
    const samePitchClass = (a, b) => (a - b) % 12 === 0;

    function readPitch() {
      // Half the sample rate is plenty for these pitches and four times faster.
      const half = new Float32Array(WINDOW / 2);
      let energy = 0;
      for (let i = 0; i < half.length; i++) {
        const a = ring[(filled + 2 * i) % WINDOW], b = ring[(filled + 2 * i + 1) % WINDOW];
        half[i] = (a + b) / 2;
        if (i >= half.length * 3 / 4) energy += a * a + b * b; // loudness of the newest quarter
      }
      const db = 10 * Math.log10(energy / (WINDOW / 4) + 1e-12);
      peakDb = Math.max(peakDb - PEAK_FALL_DB_PER_S * HOP / sampleRate, db);
      if (db < MIN_DB || db < peakDb - BELOW_PEAK_DB) return null;
      const pitch = Music.yin(half, sampleRate / 2, MIN_HZ, MAX_HZ);
      return pitch ? Music.freqToMidi(pitch.freq) : null;
    }

    function endHop(events) {
      detector.process(hop).forEach(onset => { attack = onset.sample / sampleRate; });
      const time = filled / sampleRate;
      if (filled < WINDOW) return;
      readings.push(readPitch());
      if (readings.length > PASSING_READINGS) readings.shift();

      const index = position % midis.length;
      const round = Math.floor(position / midis.length);
      const wanted = midis[index];
      const previous = position ? midis[(position - 1) % midis.length] : null;
      const newAttack = attack >= usedAttack + NEW_ATTACK_S;

      const right = readings.slice(-4).filter(reading => sameNote(reading, wanted)).length >= RIGHT_READINGS;
      // The same note again (or its octave) must be played again, not just ring on.
      if (right && (previous == null || !samePitchClass(previous, wanted) || newAttack)) {
        events.push({ type: 'right', index, round, midi: wanted, time });
        position++;
        usedAttack = attack;
        readings = [];
        reported = null;
        return;
      }

      const last = readings[readings.length - 1];
      if (last == null || !newAttack) return;
      const heard = Math.round(last);
      if (samePitchClass(heard, wanted) || (previous != null && samePitchClass(heard, previous))) return;
      if (reported && reported.midi === heard && reported.attack === attack) return;
      const passing = previous != null && heard > Math.min(previous, wanted) && heard < Math.max(previous, wanted);
      const needed = passing ? PASSING_READINGS : WRONG_READINGS;
      const steady = readings.length >= needed && readings.slice(-needed).every(reading => near(reading, heard));
      if (steady) {
        reported = { midi: heard, attack };
        events.push({ type: 'wrong', index, round, midi: heard, time });
      }
    }

    return {
      // Moves on without the note (it isn't recognised, or too hard for now).
      skip() {
        position++;
        usedAttack = attack;
        readings = [];
        reported = null;
      },
      feed(samples) {
        const events = [];
        for (let i = 0; i < samples.length; i++) {
          hop[inHop++] = samples[i];
          ring[filled % WINDOW] = samples[i];
          filled++;
          if (inHop === HOP) {
            inHop = 0;
            endHop(events);
          }
        }
        return events;
      },
    };
  }

  // ======================================================================
  // 3. Summary
  // ======================================================================

  const HARDEST_MIN_WRONG = 2;

  // events: everything from the follower, plus { type: 'skip', index } for skipped notes;
  // count: notes per round. A round with a skipped note counts, but not as the fastest.
  // { notes (right ones), rounds (complete), wrong, best (fastest round in s, from its first to
  //   its last note, or null), hardest: { index, wrong } or null }
  function riffSummary(events, count) {
    const right = events.filter(event => event.type === 'right');
    const wrong = events.filter(event => event.type === 'wrong');
    const steps = events.filter(event => event.type !== 'wrong');
    const rounds = Math.floor(steps.length / count);
    let best = null;
    for (let r = 0; r < rounds && count > 1; r++) {
      const round = steps.slice(r * count, (r + 1) * count);
      if (round.some(step => step.type === 'skip')) continue;
      const time = round[count - 1].time - round[0].time;
      if (best == null || time < best) best = time;
    }
    const perNote = new Array(count).fill(0);
    wrong.forEach(event => perNote[event.index]++);
    const most = Math.max(0, ...perNote);
    return {
      notes: right.length, rounds, wrong: wrong.length, best,
      hardest: most >= HARDEST_MIN_WRONG ? { index: perNote.indexOf(most), wrong: most } : null,
    };
  }

  const api = { isTabLine, parseTab, noteMidi, midiName, notePlace, createNoteFollower, riffSummary };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Riffs = api;
})(typeof window !== 'undefined' ? window : globalThis);
