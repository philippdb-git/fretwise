// Songs: the text format, importing, the order of chords to play, and the summary of a
// play-along. Pure logic without DOM or audio, tested by test/songs.test.js and also used by
// tools/songs.js on the computer. The format is described in README.md.
(function (root) {
  'use strict';

  const inNode = typeof module !== 'undefined' && module.exports;
  const Music = inNode ? require('./music.js') : root.Music;
  const Riffs = inNode ? require('./riffs.js') : root.Riffs;

  const DEFAULT_BPM = 80;
  const MIN_BPM = 30;
  const MAX_BPM = 200;
  const MAX_CAPO = 7;
  const MAX_REPEAT = 16;
  const TIMES = { '4/4': 4, '3/4': 3 }; // time signature -> beats per bar
  const SETTINGS = ['title', 'artist', 'id', 'bpm', 'time', 'capo', 'pattern'];
  const NO_CHORD = 'NC';   // a chord-sized rest
  const HOLD = '.';        // the chord before it lasts one more beat
  const SAME_BAR = '%';    // the bar before it again

  // ======================================================================
  // 1. Reading the text format
  // ======================================================================

  // An id from free text: lower case letters and digits joined by dashes ("Für Elise" -> "fur-elise").
  function slug(text) {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  // Chord keys by lower-case spelling, to suggest the right one for "em" or "CADD9".
  const KEY_BY_LOWER = {};
  Music.CHORDS.forEach(chord => { KEY_BY_LOWER[chord.key.toLowerCase()] = KEY_BY_LOWER[chord.key.toLowerCase()] || chord.key; });

  function unknownChord(name) {
    const similar = KEY_BY_LOWER[name.toLowerCase()];
    return `The app doesn't know the chord "${name}".` + (similar ? ` Did you mean ${similar}?` : '');
  }

  // One bar's text -> { chords: [{ key (null = no chord), beats }] } or { error }.
  function parseBar(text, beatsPerBar) {
    const names = text.split(/\s+/);
    for (const name of names) {
      if (name !== HOLD && name !== NO_CHORD && !Music.CHORD_BY_KEY[name]) return { error: unknownChord(name) };
    }
    if (names[0] === HOLD) return { error: `A bar can't start with "${HOLD}": write the chord again.` };
    if (names.length > beatsPerBar) return { error: `The bar "${text}" has more than ${beatsPerBar} beats.` };
    let beatsEach = 1;
    if (!names.includes(HOLD)) beatsEach = beatsPerBar / names.length;
    const fits = names.includes(HOLD) ? names.length === beatsPerBar : Number.isInteger(beatsEach);
    if (!fits) {
      return { error: `The bar "${text}" doesn't add up to ${beatsPerBar} beats. Write one chord or "${HOLD}" for every beat, like "${beatsPerBar === 4 ? 'G . D C' : 'G . D'}".` };
    }
    const chords = [];
    names.forEach(name => {
      if (name === HOLD) chords[chords.length - 1].beats++;
      else chords.push({ key: name === NO_CHORD ? null : name, beats: beatsEach });
    });
    return { chords };
  }

  // Whole number from `min` to `max`, or null.
  function wholeNumber(text, min, max) {
    const value = /^\d+$/.test(text) ? +text : NaN;
    return value >= min && value <= max ? value : null;
  }

  // Lines ([{ text, number }]) of one song -> the song:
  // { id, title, artist, bpm, time, beats (per bar), capo, pattern, text,
  //   sections: [{ name, repeat, bars: [[{ key, beats }]], riff }], errors: [{ line, message }] }
  // ignored: number of lines left out because they are only text around a tab.
  // A section holds either bars of chords, or a riff as tab (riff: see Riffs.parseTab, else null).
  function parseSong(lines) {
    const settings = {};
    const errors = [];
    const sections = [];
    const fail = (line, message) => errors.push({ line: line.number, message });

    // Settings first, so the time signature is known wherever it is written.
    const music = [];
    const hasTab = lines.some(line => Riffs.isTabLine(line.text) || Riffs.isOtherTuning(line.text));
    const ignored = []; // lines around a tab that aren't tab (only with tab in the song)
    lines.forEach(line => {
      const text = line.text.trim();
      if (!text || text.startsWith('#')) return;
      const setting = /^([a-z]{2,})\s*:\s*(.*)$/i.exec(text);
      if (!setting) {
        music.push(line);
        return;
      }
      const name = setting[1].toLowerCase();
      if (!SETTINGS.includes(name) && !setting[2]) music.push({ ...line, text: `[${setting[1]}]` }); // "Intro:"
      else if (name === 'tuning' && hasTab) {
        if (/standard|^\s*e\s*a\s*d\s*g\s*b\s*e\s*$/i.test(setting[2])) ignored.push(line);
        else fail(line, Riffs.TUNING_MESSAGE);
      } else if (!SETTINGS.includes(name) && hasTab) ignored.push(line);
      else if (!SETTINGS.includes(name)) fail(line, `Unknown setting "${setting[1]}". Known: ${SETTINGS.join(', ')}.`);
      else settings[name] = { value: setting[2].trim(), line };
    });
    const valueOf = name => (settings[name] ? settings[name].value : '');

    const title = valueOf('title');
    if (!title) errors.push({ line: lines.length ? lines[0].number : 1, message: 'The song needs a "title:" line.' });

    // An empty setting counts as not given.
    const numberSetting = (name, fallback, min, max) => {
      if (!valueOf(name)) return fallback;
      const value = wholeNumber(valueOf(name), min, max);
      if (value == null) fail(settings[name].line, `"${name}" must be a number from ${min} to ${max}.`);
      return value == null ? fallback : value;
    };
    const bpm = numberSetting('bpm', DEFAULT_BPM, MIN_BPM, MAX_BPM);
    const capo = numberSetting('capo', 0, 0, MAX_CAPO);
    let time = valueOf('time') || '4/4';
    if (!TIMES[time]) {
      fail(settings.time.line, `"time" must be ${Object.keys(TIMES).join(' or ')}.`);
      time = '4/4';
    }
    const beats = TIMES[time];
    const pattern = valueOf('pattern').toUpperCase();
    if (pattern && (!/^[DU-]+$/.test(pattern) || pattern.length !== beats * 2)) {
      fail(settings.pattern.line, `"pattern" needs ${beats * 2} characters for ${time}, one per eighth note: D (down), U (up) or - (no strum).`);
    }

    music.forEach(line => {
      const text = line.text.trim();
      // "Whole song" is what the app calls all sections together.
      const header = /^\[([^\]]+)\]\s*(?:\(?[x×]\s*(\d+)\)?)?$/i.exec(text);
      if (header) {
        const repeat = header[2] ? wholeNumber(header[2], 1, MAX_REPEAT) : 1;
        if (repeat == null) fail(line, `A section can repeat 1 to ${MAX_REPEAT} times.`);
        const name = header[1].trim();
        sections.push({ name: /^whole song$/i.test(name) ? `${name} (section)` : name, repeat: repeat || 1, bars: [], tab: [], line });
        return;
      }
      if (Riffs.isTabLine(line.text)) {
        if (!sections.length) sections.push({ name: 'Riff', repeat: 1, bars: [], tab: [], line });
        sections[sections.length - 1].tab.push(line);
        return;
      }
      if (hasTab && Riffs.isOtherTuning(line.text)) {
        fail(line, Riffs.TUNING_MESSAGE);
        return;
      }
      // Pasted tab comes with text around it: chord names, "PM----|", remarks.
      if (hasTab && !Riffs.looksLikeNotes(line.text) && !/^\|\s*[A-Z%]/.test(text)) {
        ignored.push(line);
        return;
      }
      if (!text.startsWith('|')) {
        fail(line, `Can't read "${text}". Bars start with "|" and sections look like "[Verse]".`);
        return;
      }
      if (!sections.length) sections.push({ name: 'Song', repeat: 1, bars: [], tab: [], line });
      const section = sections[sections.length - 1];
      const parts = text.split('|').slice(1).map(part => part.trim());
      if (parts[parts.length - 1] === '') parts.pop();
      // "| G | D | x2" plays the line twice.
      const times = parts.length > 1 && /^[x×]\s*(\d+)$/i.exec(parts[parts.length - 1]);
      let repeat = 1;
      if (times) {
        parts.pop();
        repeat = wholeNumber(times[1], 1, MAX_REPEAT);
        if (repeat == null) fail(line, `A line can repeat 1 to ${MAX_REPEAT} times.`);
      }
      const bars = [];
      parts.forEach(part => {
        if (part === SAME_BAR) {
          const before = bars[bars.length - 1] || section.bars[section.bars.length - 1];
          if (before) bars.push(before);
          else fail(line, `"${SAME_BAR}" repeats the bar before it, but there is none in this section.`);
        } else if (!part) {
          fail(line, 'There is an empty bar between two "|".');
        } else {
          const bar = parseBar(part, beats);
          if (bar.error) fail(line, bar.error);
          else bars.push(bar.chords);
        }
      });
      for (let i = 0; i < (repeat || 1); i++) section.bars.push(...bars);
    });

    sections.forEach(section => {
      section.riff = null;
      if (!section.tab.length) return;
      if (section.bars.length) {
        fail(section.tab[0], `"${section.name}" has chords and tab. Put the tab into its own section, like "[Riff]".`);
        return;
      }
      section.riff = Riffs.parseTab(section.tab, beats);
      errors.push(...section.riff.errors);
    });

    // A section without bars plays the earlier section of the same name again.
    const failedLines = new Set(errors.map(error => error.line));
    sections.forEach((section, i) => {
      if (section.bars.length || section.riff) return;
      const earlier = sections.slice(0, i).find(other => other.name.toLowerCase() === section.name.toLowerCase() && (other.bars.length || other.riff));
      if (earlier) {
        section.name = earlier.name;
        section.bars = earlier.bars;
        section.riff = earlier.riff;
      } else if (![...failedLines].some(number => number >= section.line.number)) {
        fail(section.line, `The section "${section.name}" has no bars.`);
      }
    });
    nameSections(sections);
    if (!sections.length && !errors.length) errors.push({ line: lines[0].number, message: 'The song has no bars yet, like "| G | D | Em | C |", and no tab.' });
    if (sections.length && !errors.length && !sections.some(s => s.riff || s.bars.some(bar => bar.some(chord => chord.key)))) {
      errors.push({ line: sections[0].line.number, message: 'The song has no chords.' });
    }

    const id = slug(valueOf('id')) || slug([title, valueOf('artist')].join(' ')) || 'song';
    return {
      id,
      title: title || 'Untitled',
      artist: valueOf('artist'),
      bpm, time, beats, capo, pattern,
      sections: sections.map(({ name, repeat, bars, riff }) => ({ name, repeat, bars, riff })),
      ignored: ignored.length,
      errors: errors.sort((a, b) => a.line - b.line),
      text: cleanText(lines.map(line => line.text).join('\n')),
    };
  }

  // Gives different sections with the same name their own names ("Verse", "Verse 2"), so each can
  // be picked and keeps its own results. A section written out again stays the same section, and
  // a "Verse 2" written in the song keeps its name (the unnamed second verse is "Verse 3" then).
  function nameSections(sections) {
    const nameId = (name, section) => `${section.riff ? 'riff' : 'chords'}: ${name.toLowerCase()}`;
    const taken = new Set(sections.map(section => nameId(section.name, section)));
    const different = {}; // name id -> its different sections: [{ section, content }]
    sections.forEach(section => {
      const { name } = section;
      const id = nameId(name, section);
      const content = JSON.stringify(section.riff || section.bars);
      const sameName = different[id] || (different[id] = []);
      const same = sameName.find(other => other.content === content);
      if (same) {
        ({ name: section.name, bars: section.bars, riff: section.riff } = same.section);
        return;
      }
      if (sameName.length) {
        let number = sameName.length + 1;
        while (taken.has(nameId(`${name} ${number}`, section))) number++;
        section.name = `${name} ${number}`;
        taken.add(nameId(section.name, section));
      }
      sameName.push({ section, content });
    });
  }

  // The same text without trailing spaces and empty lines around it, to compare versions.
  function cleanText(text) {
    return text.split(/\r?\n/).map(line => line.replace(/\s+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');
  }

  // A text with one or more songs; every "title:" line starts a new song. Returns the songs in
  // order (see parseSong), those with mistakes included.
  function parseSongs(text) {
    const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).map((line, i) => ({ text: line, number: i + 1 }));
    const isTitle = line => /^\s*title\s*:/i.test(line.text);
    const isContent = line => line.text.trim() && !line.text.trim().startsWith('#');
    const groups = [];
    let current = [];
    lines.forEach(line => {
      if (isTitle(line) && current.some(isTitle)) {
        groups.push(current);
        current = [];
      }
      // Comments and empty lines before the first song belong to the file, not to the song.
      if (current.length || isContent(line)) current.push(line);
    });
    if (current.length) groups.push(current);
    const songs = groups.map(parseSong);
    const seen = new Set();
    songs.forEach((song, i) => {
      if (seen.has(song.id)) {
        song.errors.push({ line: groups[i][0].number, message: `Another song in this text has the same id "${song.id}". Give one of them its own "id:" line.` });
      }
      seen.add(song.id);
    });
    return songs;
  }

  // The song's text with `id` written into it, so a later import finds the same song even
  // when its title changed.
  function withId(text, id) {
    const lines = cleanText(text).split('\n').filter(line => !/^\s*id\s*:/i.test(line));
    const at = lines.findIndex(line => /^\s*title\s*:/i.test(line));
    lines.splice(at + 1, 0, `id: ${id}`);
    return lines.join('\n');
  }

  // ======================================================================
  // 2. Importing
  // ======================================================================

  // What importing `songs` (from parseSongs) would do. saved: id -> { text }.
  // { added, changed, same, broken }: lists of songs; broken ones have mistakes and are skipped.
  function planImport(saved, songs) {
    const plan = { added: [], changed: [], same: [], broken: [] };
    songs.forEach(song => {
      if (song.errors.length) plan.broken.push(song);
      else if (!Object.prototype.hasOwnProperty.call(saved, song.id)) plan.added.push(song);
      else if (saved[song.id].text === withId(song.text, song.id)) plan.same.push(song);
      else plan.changed.push(song);
    });
    return plan;
  }

  // ======================================================================
  // 3. Playing: which chord when
  // ======================================================================

  // The parts to choose from: every section written out once (a later "[Chorus]" without
  // bars is the same part). [{ name, index (in song.sections), bars (count) }]
  function songParts(song) {
    const parts = [];
    song.sections.forEach((section, index) => {
      if (!section.bars.length) return; // a riff
      if (parts.some(part => song.sections[part.index].bars === section.bars)) return;
      parts.push({ name: section.name, index, bars: section.bars.length });
    });
    return parts;
  }

  // The riffs of a song, each once: [{ name, index (in song.sections), riff }].
  function songRiffs(song) {
    const riffs = [];
    song.sections.forEach(({ name, riff }, index) => {
      if (!riff || riffs.some(other => other.riff === riff)) return;
      riffs.push({ name, index, riff });
    });
    return riffs;
  }

  // The riffs to play one after another: [{ name, riff }]. parts: indices of the sections, each
  // once, or null for all of them in the order of the song, with its repeats.
  function riffOrder(song, parts = null) {
    if (parts) return parts.map(index => song.sections[index]).map(({ name, riff }) => ({ name, riff }));
    return song.sections.filter(({ riff }) => riff)
      .flatMap(({ name, riff, repeat }) => Array.from({ length: repeat }, () => ({ name, riff })));
  }

  // The chords to play, in order (riffs are left out). parts: indices of the sections to play one
  // after another, each once, or null for the whole song with its repeats; times: how often.
  // [{ key (null = no chord), beats, start (beat), section (name), bar, bars (in the section) }]
  function songSlots(song, { parts = null, times = 1 } = {}) {
    const slots = [];
    let start = 0;
    const play = section => section.bars.forEach((bar, i) => bar.forEach(({ key, beats }) => {
      slots.push({ key, beats, start, section: section.name, bar: i + 1, bars: section.bars.length });
      start += beats;
    }));
    for (let t = 0; t < times; t++) {
      if (parts) parts.forEach(index => play(song.sections[index]));
      else song.sections.forEach(section => { for (let r = 0; r < section.repeat; r++) play(section); });
    }
    return slots;
  }

  // The bars to draw while playing along, in rows of perRow; every section starts a new row.
  // Returns [{ section (its name on the section's first row, else null), bars: [[slot indices]] }].
  function barRows(slots, beatsPerBar, perRow) {
    const rows = [];
    slots.forEach((slot, i) => {
      const startsBar = slot.start % beatsPerBar === 0;
      const startsSection = startsBar && slot.bar === 1;
      if (startsSection || (startsBar && rows[rows.length - 1].bars.length === perRow)) {
        rows.push({ section: startsSection ? slot.section : null, bars: [] });
      }
      const { bars } = rows[rows.length - 1];
      if (startsBar) bars.push([]);
      bars[bars.length - 1].push(i);
    });
    return rows;
  }

  // Which of `count` rows are on screen while row `current` is played: `shown` rows, with
  // `before` rows above the current one. So the next row is always in view; at the very end
  // the last rows stay. Used for the bars of a song and the tab of a riff.
  // Returns { first, end } (end: the first row behind them).
  function rowsInView(count, current, before, shown) {
    const first = Math.max(0, Math.min(current - before, count - shown));
    return { first, end: Math.min(count, first + shown) };
  }

  const totalBeats = slots => (slots.length ? slots[slots.length - 1].start + slots[slots.length - 1].beats : 0);

  // The stretch of one chord that slot `index` belongs to, across bar lines: { start, beats }.
  function chordStretch(slots, index) {
    let first = index, last = index;
    while (first > 0 && slots[first - 1].key === slots[index].key) first--;
    while (last < slots.length - 1 && slots[last + 1].key === slots[index].key) last++;
    return { start: slots[first].start, beats: slots[last].start + slots[last].beats - slots[first].start };
  }

  // The next different chord after slot `index`: { slot, beats (how long it lasts) }, or null.
  function nextChange(slots, index) {
    const next = slots.findIndex((slot, i) => i > index && slot.key !== slots[index].key);
    return next < 0 ? null : { slot: slots[next], beats: chordStretch(slots, next).beats };
  }

  // A length in words: "1 beat", "2 beats", "1 bar", "3 bars".
  function lengthText(beats, beatsPerBar) {
    const bars = beats / beatsPerBar;
    const [n, unit] = Number.isInteger(bars) ? [bars, 'bar'] : [beats, 'beat'];
    return `${n} ${unit}${n === 1 ? '' : 's'}`;
  }

  // What the strum timing expects per beat ('D' or '-'), see Music.judgeStrums.
  function expectedStrums(slots) {
    return slots.flatMap(slot => new Array(slot.beats).fill(slot.key ? 'D' : '-'));
  }

  // The chord as it sounds with a capo, for the chord judge: every played string `capo` frets
  // higher. The key stays, so results count for the same chord.
  function withCapo(chord, capo) {
    if (!capo) return chord;
    return { ...chord, capo, root: (chord.root + capo) % 12, frets: chord.frets.map(fret => (fret < 0 ? fret : fret + capo)) };
  }

  // Length in seconds -> "2:05".
  function clockText(seconds) {
    const whole = Math.round(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  }

  // ======================================================================
  // 4. Summary of a play-along
  // ======================================================================

  const SECTION_GAP = 0.1;      // a section this much below the best one is "weakest"
  const CHANGE_MIN_COUNT = 2;   // times a change must come up before it can be "hardest"
  const CHANGE_MAX_SHARE = 0.75; // ...and it was clean at most this often
  const LATE_FLAG = 0.07;       // seconds (as in the metronome drill)
  const LATE_OVER_OTHERS = 0.03;
  const LATE_MIN_HEARD = 3;
  const EASY_SHARE = 0.9;
  const HARD_SHARE = 0.5;
  const MAX_TIPS = 3;

  // slots: from songSlots; results: per slot true (clean) or not; strums: per beat { result,
  // offset } from Music.judgeStrums.
  // Returns { clean, total, share, onTime, strums, sections: [{ name, clean, total }],
  //   weakest: section or null, hardest: { from, to, clean, total } or null, tips: [{ text, tip }] }
  function songSummary({ slots, results, strums }) {
    const sections = [];
    const changes = {};
    const changeOffsets = [];
    const otherOffsets = [];
    let clean = 0, total = 0, onTime = 0, expected = 0, heard = 0;
    slots.forEach((slot, i) => {
      if (!slot.key) return;
      const ok = results[i] === true;
      const before = slots[i - 1];
      const isChange = Boolean(before && before.key && before.key !== slot.key);
      total++;
      if (ok) clean++;
      let section = sections.find(s => s.name === slot.section);
      if (!section) sections.push(section = { name: slot.section, clean: 0, total: 0 });
      section.total++;
      if (ok) section.clean++;
      if (isChange) {
        const id = `${before.key} → ${slot.key}`;
        const change = changes[id] || (changes[id] = { from: before.key, to: slot.key, clean: 0, total: 0 });
        change.total++;
        if (ok) change.clean++;
      }
      strums.slice(slot.start, slot.start + slot.beats).forEach((strum, beat) => {
        expected++;
        if (strum.result === 'ontime') onTime++;
        if (!['ontime', 'early', 'late'].includes(strum.result)) return;
        heard++;
        (isChange && beat === 0 ? changeOffsets : otherOffsets).push(strum.offset);
      });
    });

    const shareOf = item => item.clean / item.total;
    const lowest = list => list.reduce((a, b) => (shareOf(b) < shareOf(a) ? b : a));
    let weakest = null;
    if (sections.length > 1) {
      const low = lowest(sections);
      if (Math.max(...sections.map(shareOf)) - shareOf(low) >= SECTION_GAP) weakest = low;
    }
    const frequent = Object.values(changes).filter(change => change.total >= CHANGE_MIN_COUNT);
    const low = frequent.length ? lowest(frequent) : null;
    const hardest = low && shareOf(low) <= CHANGE_MAX_SHARE ? low : null;

    const share = total ? clean / total : 0;
    const chip = key => Music.CHORD_BY_KEY[key].chip;
    const tips = [];
    if (hardest && heard) {
      tips.push({
        text: `Your hardest change was ${chip(hardest.from)} → ${chip(hardest.to)}: clean ${hardest.clean} of ${hardest.total} times.`,
        tip: 'Practise just these two chords in Perfect fast changes, then come back to the song.',
      });
    }
    const change = changeOffsets.length >= LATE_MIN_HEARD ? Music.median(changeOffsets) : null;
    const other = otherOffsets.length >= LATE_MIN_HEARD ? Music.median(otherOffsets) : null;
    if (change != null && change >= LATE_FLAG && (other == null || change - other >= LATE_OVER_OTHERS)) {
      tips.push({
        text: `Your first strum after a change comes about ${Math.round(change * 1000)} ms late.`,
        tip: 'Start moving to the next chord during the last beat, even if the last strum gets shorter.',
      });
    }
    if (heard && share < HARD_SHARE) {
      tips.push({ text: 'Less than half of the chords were clean.', tip: 'Play it 10 BPM slower, or loop one section until it feels easy.' });
    } else if (share >= EASY_SHARE && expected && onTime / expected >= EASY_SHARE) {
      tips.push({ text: 'Clean and in time!', tip: 'Try it 5 BPM faster.' });
    }
    return { clean, total, share, onTime, strums: expected, heard, sections, weakest, hardest, tips: tips.slice(0, MAX_TIPS) };
  }

  // ======================================================================
  // 5. Backup of everything the app saved
  // ======================================================================

  function makeBackup(state, now = new Date()) {
    return JSON.stringify({ app: 'fretwise', kind: 'backup', version: 1, at: now.toISOString(), state });
  }

  const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  // null in the defaults (never measured) accepts any plain value.
  const sameKind = (value, fallback) => fallback === null || (Array.isArray(fallback) ? Array.isArray(value)
    : isPlainObject(fallback) ? isPlainObject(value) : typeof value === typeof fallback);
  const keepKnown = (saved, defaults) => Object.fromEntries(Object.entries(defaults)
    .map(([name, fallback]) => [name, saved[name] !== undefined && sameKind(saved[name], fallback) ? saved[name] : fallback]));

  // Reads a backup file: { at, state } with every field of `defaults` present and of the
  // right kind, or null if the text isn't a Fretwise backup.
  function readBackup(text, defaults) {
    let data;
    try {
      data = JSON.parse(text.replace(/^\ufeff/, ''));
    } catch (e) {
      return null;
    }
    if (!isPlainObject(data) || data.app !== 'fretwise' || data.kind !== 'backup' || !isPlainObject(data.state)) return null;
    const state = keepKnown(data.state, defaults);
    state.prefs = keepKnown(state.prefs, defaults.prefs);
    return { at: data.at, state };
  }

  // ======================================================================
  // 6. Example songs (our own chord exercises)
  // ======================================================================

  const EXAMPLES = `title: Example: campfire chords
id: example-campfire
bpm: 70
pattern: D-DU-UDU

[Verse] x2
| G | D | Em | C |
[Chorus]
| C | G | D | D |
| C | G | Am D | G |
[Verse]
[Chorus]

title: Example: little waltz
id: example-waltz
bpm: 80
time: 3/4
pattern: D-D-D-

[Part A] x2
| Am | Dm | E | Am |
[Part B]
| C | G | Am | E |
| C | G | E | Am |

title: Example: riff warm-up
id: example-riff
bpm: 70

[Riff]
    1 & 2 & 3 & 4 & 1 & 2 & 3 & 4 &
A | . . . . 0 . 2 . 3 . 2 . 0 . . . |
E | 0 . 3 . . . . . . . . . . . 3 . |
`;

  // Scales, always in the app (not among the player's own songs, so they can't be deleted).
  // The colon keeps their ids apart from the ids of songs, see slug.
  const SCALES = [{
    id: 'scale:e-minor-pentatonic',
    tip: 'Finger 2 plays every fret 2, finger 3 every fret 3. Pick slowly, and let each note ring until the next.',
    text: `title: Open E minor pentatonic scale
bpm: 60

[Scale]
    1 & 2 & 3 & 4 &
e | . . . . . . . . |
B | . . . . . . . . |
G | . . . . . . 0 2 |
D | . . . . 0 2 . . |
A | . . 0 2 . . . . |
E | 0 3 . . . . . . |

    1 & 2 & 3 & 4 &
e | . . 0 3 0 . . . |
B | 0 3 . . . 3 0 . |
G | . . . . . . . 2 |
D | . . . . . . . . |
A | . . . . . . . . |
E | . . . . . . . . |

    1 & 2 & 3 & 4 &
e | . . . . . . . . |
B | . . . . . . . . |
G | 0 . . . . . . . |
D | . 2 0 . . . . . |
A | . . . 2 0 . . . |
E | . . . . . 3 0 . |`,
  }];
  const scale = id => SCALES.find(s => s.id === id) || null;
  const scaleSong = id => ({ ...parseSongs(scale(id).text)[0], id });

  const api = {
    SCALES, scale, scaleSong,
    parseSongs, slug, withId, planImport, songParts, songRiffs, riffOrder, songSlots, barRows, rowsInView, totalBeats, chordStretch, nextChange, lengthText,
    expectedStrums, withCapo, clockText, songSummary, makeBackup, readBackup, EXAMPLES, MIN_BPM, MAX_BPM,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Songs = api;
})(typeof window !== 'undefined' ? window : globalThis);
