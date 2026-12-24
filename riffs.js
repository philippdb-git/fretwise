// Riffs: reading tab, following the notes you play one by one, and the summary. Pure logic
// without DOM or audio, tested by test/riffs.test.js. Songs (songs.js) hold riffs as sections.
(function (root) {
  'use strict';

  const Music = typeof module !== 'undefined' && module.exports ? require('./music.js') : root.Music;

  // ======================================================================
  // 1. Reading tab
  // ======================================================================

  const MAX_FRET = 24;
  // "A|--0--", "A |", "e-|", "A:--0--"
  const STRING_LINE = /^\s*([eEBGDAbgda])(?:[-\s]*\||\s*:\s*(?=[-.\d|]))/;
  // "1 e & a 2 e & a": the counts above the strings (optional). May start with a pickup ("4 & 1 &").
  const COUNT_LINE = /^[\s|]*(?:\d|[&+]\s*\d)(?:[\s|.]*(?:\d|[&+ea](?![a-z])))+[\s|.]*$/;
  // "x2", "(x2)", "2x"
  const REPEAT = '\\(?(?:[x×]\\s*\\d+|\\d+\\s*[x×])\\)?';
  const REPEAT_AT_END = new RegExp(`\\s${REPEAT}\\s*$|[x×]\\s*\\d+\\s*$`, 'i');
  const REPEAT_AS_BAR = new RegExp(`\\|\\s*${REPEAT}\\s*(?=\\||$)`, 'gi');
  const COUNT_PART = { e: 0.25, '&': 0.5, '+': 0.5, a: 0.75 };
  const STRING_INDEX = { E: 0, A: 1, D: 2, G: 3, B: 4, e: 5 };

  const blank = part => ' '.repeat(part.length);
  const isCountLine = text => COUNT_LINE.test(text.replace(REPEAT_AT_END, blank));
  const isTabLine = text => STRING_LINE.test(text) || isCountLine(text);

  // A line that isn't tab but seems to hold notes, so leaving it out could lose some.
  const looksLikeNotes = text => /\d/.test(text) && /--|\||\.\s+\.|\.\s+\d|\d\s+\./.test(text);
  // "Eb|---": a string tuned to a sharp or flat note.
  const isOtherTuning = text => /^\s*[A-Ga-g][#b♯♭]\s*[-|:]/.test(text);
  const TUNING_MESSAGE = 'This tab is for another tuning. The app only knows standard tuning (E A D G B e).';

  // The part of a string line that holds notes, everything else blanked (same columns).
  function notesText(text) {
    const start = STRING_LINE.exec(text)[0].length;
    let body = text.slice(start);
    // Behind the last bar line: more notes ("|-0-2-|-3-"), or a remark ("| play twice").
    const lastBar = body.lastIndexOf('|');
    const rest = body.slice(lastBar + 1);
    if (lastBar >= 0 && !(/[-.]/.test(rest) && /^[-.\d\shpbrxt/\\~^()<>*=:]*$/i.test(rest))) {
      body = body.slice(0, lastBar + 1) + blank(rest);
    }
    return blank(text.slice(0, start)) + body
      .replace(REPEAT_AS_BAR, blank)
      .replace(REPEAT_AT_END, blank)
      .replace(/[br^]\s*\(?\d+\)?/gi, blank)    // where a bend goes to: not picked
      .replace(/\(\s*\d+\s*\)/g, blank);        // a note that is still ringing
  }

  // Groups tab lines into rows: strings that sound at the same time, with their count line.
  // A string that comes up again starts the next row (under the same count line), and so does
  // a gap (an empty line or text) between the lines.
  function tabRows(lines) {
    const rows = [];
    let row = null;
    let count = null;
    let before = null; // line number of the tab line before
    const startRow = () => rows.push(row = { count, strings: [] });
    lines.forEach(line => {
      const text = line.text.replace(/\t/g, '    ').replace(/\s+$/, '');
      const gap = before != null && line.number > before + 1;
      before = line.number;
      if (!STRING_LINE.test(text)) {
        count = text;
        row = null;
        return;
      }
      if (gap && row) {
        count = null;
        row = null;
      }
      if (!row) startRow();
      const letter = STRING_LINE.exec(text)[1];
      let name = letter === 'e' ? 'e' : letter.toUpperCase();
      // Tabs that write both E strings the same way: the first of six lines is the high one.
      const names = row.strings.map(s => s.name).join('').toUpperCase();
      if (name.toUpperCase() === 'E' && names === 'EBGDA') {
        row.strings[0].name = 'e';
        name = 'E';
      } else if (names === 'EBGDA') {
        row.otherTuning = line.number; // the sixth string isn't an E, like "D|" in drop D
      }
      // Tabs go from the high to the low strings: an E right above B is the high one.
      if (name === 'B' && names === 'E') row.strings[0].name = 'e';
      if (row.strings.some(s => s.name === name)) startRow();
      row.strings.push({ name, text, number: line.number });
    });
    return rows;
  }

  // Beat of every count in a count line: { at: { column: beat }, bars }, or null if it
  // doesn't fit the time signature. Counts before the first 1 are a pickup in a bar of its own.
  function readCounts(line, beatsPerBar) {
    const text = line.replace(REPEAT_AT_END, blank);
    const at = {};
    const pickup = !/^[\s|]*1(?!\d)/.test(text);
    let bar = pickup ? 0 : -1, beat = beatsPerBar - 1;
    for (const match of text.matchAll(/\d+|[&+ea]/g)) {
      if (/\d/.test(match[0])) {
        if (+match[0] < 1 || +match[0] > beatsPerBar) return null;
        beat = +match[0] - 1;
        if (beat === 0) bar++;
        at[match.index] = bar * beatsPerBar + beat;
      } else {
        at[match.index] = bar * beatsPerBar + beat + COUNT_PART[match[0]];
      }
    }
    return { at, bars: bar + 1 };
  }

  // Tab lines ([{ text, number }]) -> { notes: [{ string, fret, at (beat, or null) }], beats (per
  //   bar), timed, errors: [{ line, message }] }
  // Notes are in playing order. timed: every note stands under a count, so its beat is known.
  function parseTab(lines, beatsPerBar = 4) {
    const rows = tabRows(lines);
    const notes = [];
    const errors = [];
    let bars = 0;
    rows.forEach(row => {
      const counts = row.count ? readCounts(row.count, beatsPerBar) : null;
      const found = [];
      if (row.otherTuning) errors.push({ line: row.otherTuning, message: TUNING_MESSAGE });
      row.strings.forEach(string => {
        for (const match of notesText(string.text).matchAll(/\d+/g)) {
          const fret = +match[0];
          if (fret > MAX_FRET) {
            errors.push({ line: string.number, message: `There is no fret ${match[0]}.` });
            continue;
          }
          found.push({ string: STRING_INDEX[string.name], fret, col: match.index, width: match[0].length, at: counts && match.index in counts.at ? bars * beatsPerBar + counts.at[match.index] : null, number: string.number });
        }
      });
      found.sort((a, b) => a.col - b.col);
      const together = found.find((note, i) => i > 0 && note.col < found[i - 1].col + found[i - 1].width);
      if (together) errors.push({ line: together.number, message: 'Two notes at the same time: the app can only follow one note at a time.' });
      notes.push(...found.map(({ string, fret, at }) => ({ string, fret, at })));
      if (counts) bars += counts.bars;
    });
    // Counts that don't fit or don't go forward: use the order only.
    const timed = notes.length > 0 && notes.every((note, i) => note.at != null && (i === 0 || note.at > notes[i - 1].at));
    if (!timed) notes.forEach(note => { note.at = null; });
    if (!notes.length && !errors.length && lines.length) errors.push({ line: lines[0].number, message: 'There are no notes in this tab.' });
    return {
      notes,
      beats: beatsPerBar,
      timed,
      errors,
    };
  }

  // Where to draw the notes: rows that fit a phone's width.
  // With rhythm: one bar per row (half a bar when notes follow each other in sixteenths), notes
  // and counts at their beat. Without: up to NOTES_PER_ROW evenly spaced notes per row.
  // [{ notes: [{ index (in riff.notes), x }], counts: [{ x, text }], bar (starts a bar),
  //    end (ends a bar) }], x: 0..1
  const NOTES_PER_ROW = 8;
  function tabLayout(riff) {
    const { notes } = riff;
    if (!riff.timed) {
      const rowCount = Math.ceil(notes.length / NOTES_PER_ROW);
      const perRow = Math.ceil(notes.length / rowCount);
      return Array.from({ length: rowCount }, (_, r) => ({
        notes: notes.slice(r * perRow, (r + 1) * perRow).map((_, k) => ({ index: r * perRow + k, x: (k + 0.5) / perRow })),
        counts: [],
        bar: r === 0,
        end: r === rowCount - 1,
      }));
    }
    const dense = notes.some((note, i) => i > 0 && note.at - notes[i - 1].at < 0.5);
    const rowsPerBar = dense ? 2 : 1;
    const firstHalf = dense ? Math.ceil(riff.beats / 2) : riff.beats; // 3/4: two beats, then one
    const bars = Math.floor(notes[notes.length - 1].at / riff.beats) + 1;
    const rows = [];
    for (let bar = 0; bar < bars; bar++) {
      for (let half = 0; half < rowsPerBar; half++) {
        const from = bar * riff.beats + (half ? firstHalf : 0);
        const to = half || !dense ? (bar + 1) * riff.beats : from + firstHalf;
        const x = beat => (beat - from + 0.25) / (firstHalf + 0.15); // a little room on both sides
        const counts = [];
        for (let beat = from; beat < to; beat += 0.5) {
          counts.push({ x: x(beat), text: Number.isInteger(beat) ? String(beat % riff.beats + 1) : '&' });
        }
        rows.push({
          notes: notes.map((note, index) => ({ index, x: x(note.at), at: note.at }))
            .filter(note => note.at >= from && note.at < to).map(({ index, x: place }) => ({ index, x: place })),
          counts,
          bar: half === 0,
          end: half === rowsPerBar - 1,
        });
      }
    }
    return rows;
  }

  // The part of the neck a riff needs: { from, to } = lowest and highest fret shown (from 1).
  const MIN_FRETS_SHOWN = 5;
  function fretRange(notes) {
    const frets = notes.map(note => note.fret).filter(fret => fret > 0);
    if (!frets.length) return { from: 1, to: MIN_FRETS_SHOWN };
    let from = Math.min(...frets);
    if (from <= 3) from = 1; // near the nut: show it from the nut
    return { from, to: Math.max(...frets, from + MIN_FRETS_SHOWN - 1) };
  }

  const noteMidi = (note, capo = 0) => Music.STRINGS[note.string].midi + note.fret + capo;
  const midiName = midi => Music.NOTE_NAMES[Music.pitchClass(midi)];
  // "A string, fret 7" or "open A string".
  const notePlace = note => (note.fret ? `${Music.STRING_LABELS[note.string]} string, fret ${note.fret}` : `open ${Music.STRING_LABELS[note.string]} string`);

  // ======================================================================
  // 2. Following the notes: wait for each one
  // ======================================================================
  // Two parts: the note meter measures the sound and knows nothing about the riff; the note
  // follower knows the riff and decides what counts. Tuned on the real recordings in
  // test/riffs.test.js.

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
  // Which note a pick added (see pickedNotes): the sound just after it against just before.
  const RISE_DECIMATE = 4;      // samples averaged into one (12 kHz is plenty for the harmonics used)
  const RISE_WINDOW_S = 0.2;
  const RISE_BEFORE_S = 0.02;   // the window before ends this long before the attack
  const RISE_AFTER_S = 0.03;    // the window after starts this long after it
  const RISE_HARMONICS = 4;
  const RISE_LOW = 40, RISE_HIGH = 88; // notes compared (low E to fret 24 of the high E)
  const RISE_RIGHT = 0.7;       // the wanted note rose at least this much of the note that rose most
  const RISE_WRONG = 0.5;       // a wrong note must have risen at least this much
  const RISE_NEW = 0.2;         // this share of the note that rose most must be new (a click adds nothing)
  const RISE_BELOW_PEAK_DB = 20; // and it can't be quieter than this against the recent loudest sound
  const RING_CHECK_S = 0.35;    // a note as loud this long ago was ringing already
  const RING_GROWTH = 1.5;      // and its level may wobble up to this factor while it rings
  // The same note again: was it a pick, or a noise (a finger, a knock) while the note rings on?
  // Any of these signs makes it a pick (measured on real repeats and noises in the recordings):
  const REPEAT_GAIN_DB = 5;     // the note got this much louder
  const REPEAT_FULL_DB = 1.5;   // it is about as loud as at its last pick (at most this below)
  const REPEAT_FRESH_DB = 12;   // it is at most this below its last pick, and either ...
  const REPEAT_CLICK_DB = 8;    // ... the pick clicked: the high frequencies jumped this much, or
  const REPEAT_GAP_DB = 10;     // ... the pick stopped the string: a short gap this deep before it
  const QUICK_REPEAT_S = 0.3;   // this soon after the last pick, any attack counts: noises come later
  const QUICK_WINDOW_S = 0.1;   // sound needed after an attack to look for these signs
  const STALE_ATTACK_S = 0.5;   // no longer after it: the meter only remembers the last second
  // Where to look for the pick's click and the gap, in seconds from the attack.
  const CLICK_BLOCK_S = 0.005;
  const CLICK_FROM_S = -0.02, CLICK_TO_S = 0.04;
  const CLICK_BEFORE_FROM_S = -0.12, CLICK_BEFORE_TO_S = -0.03; // compared with this
  const GAP_FROM_S = -0.12, GAP_TO_S = 0.035, GAP_STEP_S = 0.01;
  const GAP_WINDOW_S = 0.05;

  const NEW_ATTACK_S = 0.12;    // a new pick comes at least this long after the last one
  const OWN_ATTACK_S = 0.3;     // an attack longer ago than this wasn't the note's own pick
  const EARLY_S = 0.1;          // a note heard without an attack can come this long before its pick

  const near = (reading, midi) => reading != null && Math.abs(reading - midi) < TOLERANCE;
  // The same note in any octave.
  const sameNote = (reading, midi) => reading != null && near(reading, midi + 12 * Math.round((reading - midi) / 12));
  const samePitchClass = (a, b) => (a - b) % 12 === 0;
  // The largest share of a note in any octave.
  const shareOf = (share, midi) => Math.max(...Object.keys(share).filter(m => samePitchClass(m, midi)).map(m => share[m]));
  const toDb = amplitude => 20 * Math.log10(amplitude + 1e-6);
  const HARMONICS = Array.from({ length: RISE_HARMONICS }, (_, i) => i + 1);

  // Keeps the last second of sound and measures notes in it. Knows nothing about the riff.
  function createNoteMeter(sampleRate) {
    const ring = new Float32Array(WINDOW); // the latest samples, for readPitch
    let filled = 0;            // samples fed so far
    // The last second, decimated, to compare notes around an attack.
    const slowRate = sampleRate / RISE_DECIMATE;
    const slow = new Float32Array(Math.ceil(slowRate));
    let slowFilled = 0, slowSum = 0;
    // The last second of high-frequency loudness (dB per CLICK_BLOCK_S), for clickAt.
    const clickBlock = Math.round(CLICK_BLOCK_S * sampleRate);
    const clicks = new Float32Array(Math.ceil(1 / CLICK_BLOCK_S)).fill(-120);
    let clickSum = 0, lastSample = 0;
    let peakDb = START_PEAK_DB; // the recent loudest sound

    const riseLength = Math.round(RISE_WINDOW_S * slowRate);
    const taper = length => Float32Array.from({ length }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / length));
    const riseTaper = taper(riseLength), quickTaper = taper(Math.round(QUICK_WINDOW_S * slowRate));
    const gapTaper = taper(Math.round(GAP_WINDOW_S * slowRate));
    // The samples of slow from `start` on, tapered (riseLength of them, unless told otherwise).
    const slowWindow = (start, shape = riseTaper) => shape.map((weight, i) => weight * slow[(start + i) % slow.length]);
    // Amplitude of `freq` in such a window (Goertzel: one multiplication per sample, so checking
    // every note after a pick stays quick on a phone).
    function toneLevel(samples, freq) {
      const coefficient = 2 * Math.cos(2 * Math.PI * freq / slowRate);
      let last = 0, before = 0;
      for (let i = 0; i < samples.length; i++) {
        const value = samples[i] + coefficient * last - before;
        before = last;
        last = value;
      }
      return 4 * Math.sqrt(Math.max(0, last * last + before * before - coefficient * last * before)) / samples.length;
    }

    // Loudness of a note (its first harmonics) in such a window.
    const loudnessOf = (samples, midi) => HARMONICS.reduce((sum, h) => sum + toneLevel(samples, Music.midiToFreq(midi) * h), 0);
    // The windows just before and just after an attack.
    const windowBefore = at => slowWindow(Math.max(0, Math.round((at - RISE_BEFORE_S) * slowRate) - riseLength));
    const windowAfter = at => slowWindow(Math.round((at + RISE_AFTER_S) * slowRate));
    const heardAfter = (time, at) => time >= at + RISE_AFTER_S + RISE_WINDOW_S; // windowAfter is complete

    // How far the high frequencies jump at an attack (dB): a pick clicks, a fingertip hardly does.
    function clickAt(at) {
      const level = seconds => clicks[Math.max(0, Math.floor((at + seconds) / CLICK_BLOCK_S)) % clicks.length];
      let peak = -120, before = 0, count = 0;
      for (let t = CLICK_FROM_S; t < CLICK_TO_S; t += CLICK_BLOCK_S) peak = Math.max(peak, level(t));
      for (let t = CLICK_BEFORE_FROM_S; t < CLICK_BEFORE_TO_S; t += CLICK_BLOCK_S) {
        before += level(t);
        count++;
      }
      return peak - before / count;
    }

    // How far a ringing note drops for a moment around an attack (dB below `level`).
    function gapAt(at, midi, level) {
      let lowest = level;
      for (let t = GAP_FROM_S; t < GAP_TO_S; t += GAP_STEP_S) {
        const start = Math.max(0, Math.round((at + t) * slowRate));
        lowest = Math.min(lowest, toDb(loudnessOf(slowWindow(start, gapTaper), midi)));
      }
      return level - lowest;
    }

    // Whether a note was as loud a moment ago: then it only rings on.
    function ringsOn(midi) {
      const from = slowFilled - riseLength, earlier = from - Math.round(RING_CHECK_S * slowRate);
      if (earlier < 0) return false;
      return loudnessOf(slowWindow(from), midi) <= RING_GROWTH * loudnessOf(slowWindow(earlier), midi);
    }

    // How much of each note a pick at time `at` added: { note: 0..1 }, 1 for the note that rose
    // most. Strings ringing on from before don't rise, so this hears the new note among them
    // (a low E under a ringing B has no pitch YIN could find). null = no new note.
    function pickedNotes(at) {
      const before = windowBefore(at);
      const after = windowAfter(at);
      const rise = {};
      let most = 0, mostLevel = 0; // of the note that rose most: by how much, and how loud it is now
      for (let midi = RISE_LOW; midi <= RISE_HIGH; midi++) {
        rise[midi] = 0;
        let loudness = 0;
        HARMONICS.forEach(h => {
          const freq = Music.midiToFreq(midi) * h;
          const now = toneLevel(after, freq);
          loudness += now;
          rise[midi] += Math.max(0, now - toneLevel(before, freq));
        });
        if (rise[midi] > most) {
          most = rise[midi];
          mostLevel = loudness;
        }
      }
      if (!most || most < RISE_NEW * mostLevel || 20 * Math.log10(most) < peakDb - RISE_BELOW_PEAK_DB) return null;
      Object.keys(rise).forEach(midi => { rise[midi] /= most; });
      return rise;
    }

    // The pitch sounding now (MIDI, with cents as a fraction), or null: too quiet or unclear.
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

    return {
      add(sample) {
        ring[filled % WINDOW] = sample;
        filled++;
        slowSum += sample;
        clickSum += (sample - lastSample) ** 2;
        lastSample = sample;
        if (filled % clickBlock === 0) {
          clicks[(filled / clickBlock - 1) % clicks.length] = 10 * Math.log10(clickSum / clickBlock + 1e-12);
          clickSum = 0;
        }
        if (filled % RISE_DECIMATE === 0) {
          slow[slowFilled++ % slow.length] = slowSum / RISE_DECIMATE;
          slowSum = 0;
        }
      },
      get time() { return filled / sampleRate; },   // seconds of audio fed
      get ready() { return filled >= WINDOW; },     // enough for a pitch
      readPitch, heardAfter, clickAt, gapAt, pickedNotes, ringsOn,
      // Loudness (dB) of a note just before and after an attack, and right now.
      dbBefore: (at, midi) => toDb(loudnessOf(windowBefore(at), midi)),
      dbAfter: (at, midi) => toDb(loudnessOf(windowAfter(at), midi)),
      dbNow: midi => toDb(loudnessOf(slowWindow(slowFilled - quickTaper.length, quickTaper), midi)),
    };
  }

  // midis: the notes of the riff, played round after round. feed(samples) takes all mic
  // samples in order and returns what happened:
  //   { type: 'right', index, round, midi, time } or { type: 'wrong', index, round, midi, time }
  // (time in seconds of audio fed). Lenient on purpose: the right note in any octave counts,
  // and so does any way of getting to a note (picked, hammered, slid).
  function createNoteFollower(sampleRate, midis) {
    const detector = Music.createOnsetDetector(sampleRate, { refractory: 0.1 });
    const meter = createNoteMeter(sampleRate);
    const hop = new Float32Array(HOP);
    let inHop = 0;
    let readings = [];         // the latest pitches (MIDI, or null), newest last
    let position = 0;          // notes played right so far
    let attack = -Infinity;    // time of the latest attack
    let picked = null;         // what it added: { attack, share: note -> how much it rose (1 = most) }
    let repick = -Infinity;    // the latest attack known to have picked the same note again
    let last = null;           // the last right note: { midi (as heard, maybe in another octave), at, db (of its pick, null until measured) }
    let usedAttack = -Infinity; // the attack that belongs to the last right note
    let afterSkip = false;     // a skipped note: what still rings doesn't count
    let reported = null;       // wrong note already reported for this attack: { midi, attack }

    // Whether the latest attack picked the note that was ringing already.
    function pickedAgain(time) {
      const { midi, db } = last;
      if (attack < usedAttack + QUICK_REPEAT_S) return true;
      if (time < attack + QUICK_WINDOW_S || time > attack + STALE_ATTACK_S) return false;
      const now = meter.dbNow(midi);
      const fresh = db != null ? now - db : 0; // against its last pick
      if (fresh >= -REPEAT_FRESH_DB && meter.clickAt(attack) >= REPEAT_CLICK_DB) return true;
      const before = meter.dbBefore(attack, midi);
      if (fresh >= -REPEAT_FRESH_DB && meter.gapAt(attack, midi, Math.min(before, now)) >= REPEAT_GAP_DB) return true;
      if (!meter.heardAfter(time, attack)) return false;
      const after = meter.dbAfter(attack, midi);
      return after >= before + REPEAT_GAIN_DB || (db != null && after >= db - REPEAT_FULL_DB);
    }

    // What the player should play now, and what was heard of the latest attack.
    function situation() {
      const wanted = midis[position % midis.length];
      const previous = position ? midis[(position - 1) % midis.length] : null;
      return {
        wanted, previous,
        newAttack: afterSkip ? attack > usedAttack : attack >= usedAttack + NEW_ATTACK_S,
        share: picked && picked.attack === attack ? picked.share : null,
        repeats: !afterSkip && previous === wanted,
        sameName: previous != null && samePitchClass(previous, wanted), // the same note, maybe in another octave
      };
    }

    // The right note as it was heard (MIDI), or null.
    function rightNote({ wanted, previous, newAttack, share, repeats, sameName }) {
      const steady = readings.slice(-4).filter(reading => sameNote(reading, wanted));
      const rose = newAttack && share && shareOf(share, wanted) >= RISE_RIGHT;
      if (!rose) {
        if (steady.length < RIGHT_READINGS) return null;
        // An octave jump (low D, then high D): the last note ringing on is also "a D", so hearing
        // it unchanged isn't enough. It takes the other octave, or a pick that added a D.
        if (sameName && previous !== wanted && steady.some(reading => near(reading, last && last.midi))) return null;
        if (previous != null && !sameName && meter.ringsOn(Math.round(steady[0]))) return null;
      }
      // The same note again (or its octave) must be played again, not just ring on.
      if (repeats && repick < usedAttack + NEW_ATTACK_S) return null;
      if (!newAttack && (afterSkip || sameName)) return null;
      return steady.length ? Math.round(steady[steady.length - 1]) : wanted;
    }

    // A steady wrong note (MIDI), or null.
    function wrongNote({ wanted, previous, newAttack, share }) {
      const latest = readings[readings.length - 1];
      // Judge a wrong note by what its own pick added, not by a string that rang before it.
      if (latest == null || !newAttack || !share) return null;
      const heard = Math.round(latest);
      if (shareOf(share, heard) < RISE_WRONG) return null;
      if (samePitchClass(heard, wanted) || (previous != null && samePitchClass(heard, previous))) return null;
      if (reported && reported.midi === heard && reported.attack === attack) return null;
      const passing = previous != null && heard > Math.min(previous, wanted) && heard < Math.max(previous, wanted);
      const needed = passing ? PASSING_READINGS : WRONG_READINGS;
      return readings.length >= needed && readings.slice(-needed).every(reading => near(reading, heard)) ? heard : null;
    }

    // To the next note of the riff.
    function moveOn() {
      position++;
      readings = [];
      reported = null;
    }

    // After every HOP samples: one more pitch reading, then what it means.
    function endHop(events) {
      detector.process(hop).forEach(onset => { attack = onset.sample / sampleRate; });
      const time = meter.time;
      if (!meter.ready) return;
      readings.push(meter.readPitch());
      if (readings.length > PASSING_READINGS) readings.shift();
      // Once enough was heard after an attack: which note it added, and how loud the last one was.
      if (attack > -Infinity && (!picked || picked.attack !== attack) && meter.heardAfter(time, attack)) {
        picked = { attack, share: meter.pickedNotes(attack) };
      }
      if (last && last.db == null && meter.heardAfter(time, last.at)) last.db = meter.dbAfter(last.at, last.midi);

      const now = situation();
      if (now.repeats && now.newAttack && repick !== attack && pickedAgain(time)) repick = attack;

      const place = { index: position % midis.length, round: Math.floor(position / midis.length) };
      const right = rightNote(now);
      if (right != null) {
        events.push({ type: 'right', ...place, midi: now.wanted, time });
        // Without an attack of its own (a slide, or already ringing at the start), this moment
        // stands in for it, so the same sound can't count twice. Its pick may still follow: a
        // finger landing on the string can sound the note just before.
        const own = now.newAttack && time - attack < OWN_ATTACK_S;
        usedAttack = own ? attack : time + EARLY_S;
        last = { midi: right, at: own ? attack : time - RISE_WINDOW_S, db: null };
        afterSkip = false;
        moveOn();
        return;
      }
      const wrong = wrongNote(now);
      if (wrong != null) {
        reported = { midi: wrong, attack };
        events.push({ type: 'wrong', ...place, midi: wrong, time });
      }
    }

    return {
      // Moves on without the note (it isn't recognised, or too hard for now).
      skip() {
        usedAttack = meter.time;
        afterSkip = true;
        moveOn();
      },
      feed(samples) {
        const events = [];
        for (let i = 0; i < samples.length; i++) {
          hop[inHop++] = samples[i];
          meter.add(samples[i]);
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

  // How often a riff was played through, ever. `counted`: the saved total ({ name: rounds } of
  // its song), which older versions didn't keep; then the saved practice runs are added up.
  function roundsPlayed(counted, runs, name) {
    if (counted && counted[name] != null) return counted[name];
    return (runs || []).filter(run => run.part === name).reduce((sum, run) => sum + run.rounds, 0);
  }

  const api = { isTabLine, looksLikeNotes, isOtherTuning, TUNING_MESSAGE, parseTab, tabLayout, fretRange, noteMidi, midiName, notePlace, createNoteFollower, riffSummary, roundsPlayed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Riffs = api;
})(typeof window !== 'undefined' ? window : globalThis);
