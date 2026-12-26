// Fretwise app: tuner, chord practice, chord-change drills, songs and riffs, strumming, progress.
//
// Contents:
//   - Helpers, storage, toast
//   - Audio engine (microphone -> analysis frames for the views)
//   - Shared UI pieces (chord diagram, session recordings, chips, judging helpers)
//   - Tabs
//   - Tuner, Chord practice, Drills (metronome, one-minute, songs and riffs), Strumming, Progress
//   - Test harness (?test) and boot
//
// The audio engine produces one "frame" about every 40 ms and passes it to every
// listener in Engine.listeners. Each view registers a listener and ignores frames
// while its tab isn't shown.
(() => {
  'use strict';

  const Music = window.Music;
  const Songs = window.Songs;
  const Riffs = window.Riffs;
  const byId = id => document.getElementById(id);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const element = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  };
  // Non-breaking space: an "empty" text line that still keeps its height in the layout.
  const NBSP = '\u00a0';
  // Shown in session recordings, so a replay knows which version judged them. Raised by
  // tools/release.js, together with sw.js and index.html.
  const APP_VERSION = 'v62';

  // The page and the scripts must be of the same version: an old index.html from the browser's
  // cache lacks elements this script needs. Then fetch the new page and load again, once.
  const pageVersion = document.documentElement.dataset.version;
  if (pageVersion !== APP_VERSION) {
    const RETRY_KEY = 'fretwise.reloadedFor';
    let retried = true;
    try {
      retried = sessionStorage.getItem(RETRY_KEY) === APP_VERSION;
      sessionStorage.setItem(RETRY_KEY, APP_VERSION);
    } catch (e) { /* no storage: don't risk reloading forever */ }
    if (!retried) {
      window.fretwiseStarted = true; // no error message while it reloads
      fetch(location.pathname, { cache: 'reload' }).finally(() => location.reload());
      return;
    }
  }

  // ===================================================================== storage
  // Everything is kept in one localStorage entry. The shape (field names) must stay
  // stable so existing phones keep their progress.
  const STORE_KEY = 'fretwise.v1';
  const TAB_KEY = 'fretwise.tab';

  const defaults = () => ({
    days: [],     // 'YYYY-MM-DD' strings of days with practice
    clean: 0,     // total clean chords, all modes
    minute: {},   // one-minute bests: 'A ⇄ B' (sorted pair) -> {best, at}
    minuteDays: {}, // one-minute best per day: 'A ⇄ B' -> {'YYYY-MM-DD': best}
    pfc: {},      // perfect fast changes per pair: 'A ⇄ B' -> {best, last}: {perfect, total, minutes, at}
                  // (best = most perfect changes per minute)
    pfcDays: {},  // perfect fast changes, best session per day: 'A ⇄ B' -> {'YYYY-MM-DD': {perfect, total, minutes}}
    strings: {},  // per chord, the last STRUM_HISTORY judged strums: key -> [deadMask, ...]
                  // (deadMask bit s set = string s did not ring; bit 0 = low E)
    metro: {},    // metronome bests: '<chords> @ <bpm>' -> {score, of, at}
    strum: {},    // strumming bests: '<pattern> @ <bpm>' -> {score (% on time), at}
    songs: {},    // your songs: id -> {text (the song format of songs.js), at, bpm (practice tempo, if changed)}
    songRuns: {}, // latest play-alongs per song: id -> [{at, bpm, part (section, "Intro + Verse", or null), clean, total, onTime, strums}]
    riffRuns: {}, // latest riff practice per song: id -> [{at, part (section), notes, rounds, wrong, best (fastest round, s)}]
    riffRounds: {}, // rounds played in total per riff: id -> {part (section): rounds}
    recent: [],   // latest sessions: [{at, text}], newest first
    played: {},   // minutes played per day: 'YYYY-MM-DD' -> minutes (a strum was heard in them)
    lastPlayedMinute: 0, // the last minute counted (minutes since 1970), so none counts twice
    prefs: {
      practice: ['C', 'G', 'D', 'Em', 'Am'], shuffle: true,
      metroSeq: ['G', 'C', 'D'], bpm: 60, beats: 4, rounds: 16,
      pairA: 'C', pairB: 'G', sens: 5, autoSens: true, showDetail: false,
      minuteMode: 'minute', pfcMinutes: 1, // one-minute changes screen: 'minute' or 'pfc'
      songTimes: 1, // how often a song or section is played
      strumPattern: 'D-D-D-D-', strumBpm: 60, strumBars: 8,
      strumLatency: null, // last measured speaker + mic delay in seconds, from the count-in
                          // clicks or the timing check (null = never measured)
    },
  });

  // Saved data merged over the defaults, so fields added in later versions get a value.
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        const fresh = defaults();
        return { ...fresh, ...saved, prefs: { ...fresh.prefs, ...(saved.prefs || {}) } };
      }
    } catch (e) { /* storage unavailable */ }
    return defaults();
  }

  let state = load();

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) { /* ignore */ }
  }

  // Local date as 'YYYY-MM-DD'.
  const dayStr = Music.dayString;

  function markDay() {
    const today = dayStr(new Date());
    if (!state.days.includes(today)) {
      state.days.push(today);
      save();
    }
  }

  // Practice days in a row (see Music.currentStreak).
  function streak() {
    return Music.currentStreak(state.days, dayStr(new Date()));
  }

  // ---- minutes played (for the daily goal of Music.DAILY_GOAL_MINUTES)
  // A minute counts when a real strum was heard in it: a strum judged in chord practice or
  // a drill, or a strum in the strumming tab. Time with the app just open doesn't count.
  function playedToday() {
    return state.played[dayStr(new Date())] || 0;
  }

  function notePlaying() {
    const counted = Music.countPlayedMinute(state.played, state.lastPlayedMinute, new Date());
    if (!counted) return;
    state.lastPlayedMinute = counted.lastMinute;
    state.played[counted.day] = counted.minutes;
    markDay();
    save();
    if (counted.goalReached) toast(`Daily goal done: ${Music.DAILY_GOAL_MINUTES} minutes played today!`, 4000);
  }

  function addRecent(text) {
    state.recent.unshift({ at: Date.now(), text });
    state.recent = state.recent.slice(0, 12);
    save();
  }

  // ===================================================================== toast
  let toastTimer;
  function toast(message, ms = 3200) {
    const el = byId('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  // Restarts the CSS "flash" animation on an element.
  // Reading offsetWidth forces a reflow, so re-adding the class starts the animation again.
  function restartFlash(el) {
    restartAnimation(el, 'flash');
  }

  // Plays a CSS animation (set by `className`) again from the start.
  function restartAnimation(el, className) {
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }

  // ===================================================================== audio engine
  const TICK_MS = 40;          // analyse at most every 40 ms (~25 frames per second)
  const RMS_WINDOW = 2048;     // samples used for the loudness (RMS) of a frame
  // Samples handed to YIN: a 2048-sample window plus the longest period it searches
  // (60 Hz at 48 kHz = 800 samples).
  const PITCH_WINDOW = 2848;

  const Engine = {
    ctx: null, analyser: null, stream: null, src: null, running: false,
    timeBuf: null, freqBuf: null, listeners: new Set(),
    mode: 'pitch', // 'pitch' (tuner), 'chroma' (chords, drills) or 'samples' (strumming, riffs)
    sampleStream: null, // the raw samples without gaps or repeats (Music.createSampleStream)
    strumDetector: null, // hears new strums for `levels` in 'chroma' mode (Music.createOnsetDetector)
    micSettings: null,  // what the browser says it does with the mic's sound, for recordings
    last: 0, wake: null, levels: Music.createLevelTracker(),

    ensureCtx() {
      if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },

    // test = true: no microphone; the test harness plays tones straight into the analyser.
    // Only one start runs at a time: tapping Start twice, or Start and the mic button, gets
    // the same mic instead of opening two.
    start(test = false) {
      if (this.running) return Promise.resolve(true);
      if (!this.starting) this.starting = this.open(test).finally(() => { this.starting = null; });
      return this.starting;
    },

    async open(test) {
      try {
        if (!test) {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
          }
          // Raw signal: the browser's voice processing would remove or flatten the guitar.
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          });
          this.stream = stream;
          const { deviceId, groupId, ...settings } = stream.getAudioTracks()[0].getSettings(); // without the ids
          this.micSettings = settings;
          // Another app (a call, a voice recorder) can take the mic away.
          stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
            if (this.stream !== stream) return;
            this.stop();
            toast('The microphone was taken by another app. Tap "Start mic" to go on.', 5000);
          }));
        }
        const ctx = this.ensureCtx();
        await ctx.resume();

        // Large FFT for fine frequency resolution (about 3 Hz per bin at 48 kHz), no smoothing
        // between frames so new strums show up immediately.
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 16384;
        analyser.smoothingTimeConstant = 0;
        analyser.minDecibels = -120;
        analyser.maxDecibels = 0;
        this.analyser = analyser;

        if (this.stream) {
          this.src = ctx.createMediaStreamSource(this.stream);
          this.src.connect(analyser);
        }
        this.timeBuf = new Float32Array(analyser.fftSize);
        this.sampleStream = Music.createSampleStream(ctx.sampleRate);
        this.strumDetector = Music.createOnsetDetector(ctx.sampleRate, { refractory: Music.CHORD_STRUM_REFRACTORY_S });
        this.freqBuf = new Float32Array(analyser.frequencyBinCount);
        this.running = true;
        this.loop();
        this.requestWake();
        setMicUi('on');
        return true;
      } catch (err) {
        // If access was granted but something later failed, release the mic again so it
        // doesn't stay on while the app shows "Mic off".
        if (this.stream) this.stream.getTracks().forEach(track => track.stop());
        this.stream = null;
        if (this.src) {
          this.src.disconnect();
          this.src = null;
        }
        setMicUi('err');
        showMicError(err);
        return false;
      }
    },

    // Also ends a running drill or strumming session (without saving it): it can't hear anything.
    stop() {
      stopSessions();
      this.running = false;
      if (this.stream) this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
      if (this.src) {
        this.src.disconnect();
        this.src = null;
      }
      this.releaseWake();
      setMicUi('off');
    },

    loop() {
      if (!this.running) return;
      this.tick();
      requestAnimationFrame(() => this.loop());
    },

    // Analyses the latest audio and sends one frame to every listener.
    // frame: {time, dt, rms, loud, level, sinceOnset, onsetId, softStrum, gate} (see Music.createLevelTracker)
    //        + chroma and spectrum (chords mode) or pitch (tuner mode) when loud,
    //        + samples: {data, endTime} except in tuner mode: every sample since the last frame,
    //          the last one at AudioContext time endTime.
    tick() {
      const now = performance.now();
      if (now - this.last < TICK_MS) return;
      const dt = this.last ? now - this.last : TICK_MS;
      this.last = now;

      const analyser = this.analyser;
      const buf = this.timeBuf;
      const sampleRate = this.ctx.sampleRate;
      analyser.getFloatTimeDomainData(buf);
      const audioTime = this.ctx.currentTime; // read right after the samples, so both match

      const rms = rmsOfLatest(buf, RMS_WINDOW);
      // The analyser holds the newest fftSize samples, ending at about currentTime: take only
      // the ones not handed out before (all of them after a long gap).
      const samples = this.mode === 'pitch' ? null : { data: this.sampleStream.next(buf, audioTime), endTime: audioTime };
      const struck = this.mode === 'chroma' && this.strumDetector.process(samples.data).length > 0;
      const levelInfo = this.levels.update(rms, now, micSensitivity(), struck);
      const loud = levelInfo.loud;
      const frame = {
        time: audioTime,
        dt,
        rms,
        loud,
        level: Math.sqrt(clamp(rms / 0.15, 0, 1)), // 0..1 for the level meter (sqrt so quiet sound still shows)
        sinceOnset: levelInfo.sinceOnset,
        onsetId: levelInfo.onsetId,
        softStrum: levelInfo.softStrum,
        gate: levelInfo.gate,
      };

      if (loud && this.mode === 'chroma') {
        analyser.getFloatFrequencyData(this.freqBuf);
        frame.chroma = Music.chromaFromSpectrum(this.freqBuf, sampleRate, analyser.fftSize);
        frame.spectrum = { db: this.freqBuf, sampleRate, fftSize: analyser.fftSize };
      }
      if (loud && this.mode === 'pitch') {
        frame.pitch = Music.yin(buf.subarray(buf.length - PITCH_WINDOW), sampleRate);
      }
      if (samples) frame.samples = samples;

      byId('levelBar').style.width = (frame.level * 100).toFixed(0) + '%';
      this.listeners.forEach(listener => listener(frame));
    },

    // Keeps the screen on while listening (optional browser feature).
    async requestWake() {
      try {
        if ('wakeLock' in navigator) this.wake = await navigator.wakeLock.request('screen');
      } catch (e) { /* optional */ }
    },

    releaseWake() {
      try {
        if (this.wake) this.wake.release();
      } catch (e) { /* ignore */ }
      this.wake = null;
    },
  };

  // 'auto' (hears everything but silence) unless the user set the slider manually.
  function micSensitivity() {
    return state.prefs.autoSens ? 'auto' : state.prefs.sens;
  }

  // Root mean square of the last `count` samples.
  function rmsOfLatest(buf, count) {
    let sum = 0;
    const offset = buf.length - count;
    for (let i = offset; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / count);
  }

  function showMicError(err) {
    if (err.name === 'InsecureContext') {
      toast('The microphone only works over https or localhost. See README for how to open the app.', 6000);
    } else if (err.name === 'NotAllowedError') {
      toast('Microphone blocked. Allow it in Chrome: lock icon → Permissions → Microphone.', 6000);
    } else if (err.name === 'NotFoundError') {
      toast('No microphone found.');
    } else {
      toast('Could not start the microphone: ' + err.message);
    }
  }

  // Page hidden (screen off, other app): timers slow down to about once a second, so a
  // running drill or strumming session would be judged on garbage. It is stopped without
  // saving, and chord practice records its clean chords (Android may kill the tab later).
  // On return the wake lock is taken again and the audio resumed if Android paused it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopSessions();
      Practice.finish();
    } else if (Engine.running) {
      Engine.requestWake();
      resumeAudio();
    }
  });

  // Android pauses the audio during a phone call or when another app takes it over.
  async function resumeAudio() {
    const ctx = Engine.ctx;
    if (ctx && ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch (e) { /* stays paused; the next start tries again */ }
    }
  }

  // Ends every running drill or strumming session without saving it. A results screen that
  // is already showing stays (stop(false) only goes back to setup from a running session).
  function stopSessions() {
    Metro.stop(false);
    Minute.stop(false);
    SongBook.stop();
    Strum.stop(false);
  }

  // micState: 'on' | 'off' | 'err'
  function setMicUi(micState) {
    const button = byId('micBtn');
    button.classList.toggle('on', micState === 'on');
    button.classList.toggle('err', micState === 'err');

    let label;
    if (micState === 'on') label = 'Listening';
    else if (micState === 'err') label = 'Mic off';
    else label = 'Start mic';
    byId('micLabel').textContent = label;

    if (micState !== 'on') byId('levelBar').style.width = '0';
    micListeners.forEach(listener => listener(micState));
  }
  const micListeners = new Set(); // functions called with the new state when the mic turns on or off

  // Resolves to true when the mic is (or already was) running, with the audio resumed.
  async function startMic() {
    if (Engine.running) {
      await resumeAudio();
      return true;
    }
    return Engine.start(!!window.__fretTestMode);
  }

  byId('micBtn').addEventListener('click', () => {
    if (Engine.running) Engine.stop();
    else startMic();
  });

  // Plucked reference tone (also used by the test harness).
  // freqs are started one after the other, `strum` seconds apart, like a strum, at AudioContext
  // time `at` (default: right away).
  let pluckWave = null;
  function pluck(freqs, { dest, gain = 0.25, dur = 2.2, strum = 0.018, at = null } = {}) {
    const ctx = Engine.ensureCtx();
    if (!pluckWave) {
      // Harmonics falling off as 1/h^1.3: a soft, string-like timbre.
      const harmonics = 12;
      const real = new Float32Array(harmonics), imag = new Float32Array(harmonics);
      for (let h = 1; h < harmonics; h++) imag[h] = 1 / Math.pow(h, 1.3);
      pluckWave = ctx.createPeriodicWave(real, imag);
    }
    const startTime = at != null ? at : ctx.currentTime + 0.02;
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      const t = startTime + i * strum;
      osc.setPeriodicWave(pluckWave);
      osc.frequency.value = freq;
      // Fast attack, long exponential decay.
      amp.gain.setValueAtTime(0.0001, t);
      amp.gain.exponentialRampToValueAtTime(gain / Math.sqrt(freqs.length), t + 0.008);
      amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(amp);
      amp.connect(dest || ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    });
  }

  // ===================================================================== chord diagram
  const SVGNS = 'http://www.w3.org/2000/svg';

  // The strings of a chord diagram; the string dots above it line up with them.
  const DIAGRAM = { width: 140, left: 22, stringGap: 19.2 }; // left: x of the low E string

  // SVG markup of a chord box: strings left (low E) to right, nut at the top.
  function diagram(chord) {
    const { width, left, stringGap } = DIAGRAM;
    const height = 172;
    const top = 34, fretGap = 26;        // y of the nut, distance between frets
    const fretCount = 5;
    const right = left + stringGap * 5;
    const bottom = top + fretCount * fretGap;
    const stringX = string => left + string * stringGap;
    // Shapes high up the neck start at baseFret: no nut, a fret number instead ("5fr").
    const baseFret = chord.baseFret || 1;
    const fretY = fret => top + (fret - baseFret + 0.5) * fretGap; // middle of a fret space

    const parts = [`<svg viewBox="0 0 ${width} ${height}" xmlns="${SVGNS}" role="img" aria-label="${chord.chip || chord.key} chord diagram">`];

    // Nut (or the fret number) and frets.
    if (baseFret === 1) {
      parts.push(`<rect x="${left}" y="${top - 4}" width="${stringGap * 5}" height="5" rx="1.5" fill="var(--ink)"/>`);
    } else {
      parts.push(`<line x1="${left}" x2="${right}" y1="${top}" y2="${top}" stroke="var(--line)" stroke-width="1.6"/>`);
      // Above the box and the × of the low E string (a barre would cover a label beside the fret).
      parts.push(`<text x="${left - 12}" y="${top - 24}" text-anchor="start" font-size="11" font-weight="700" fill="var(--ink)">${baseFret}fr</text>`);
    }
    for (let fret = 1; fret <= fretCount; fret++) {
      parts.push(`<line x1="${left}" x2="${right}" y1="${top + fret * fretGap}" y2="${top + fret * fretGap}" stroke="var(--line)" stroke-width="1.6"/>`);
    }

    // Strings (thicker for the low ones), with × for muted and ○ for open strings.
    for (let string = 0; string < 6; string++) {
      const x = stringX(string);
      parts.push(`<line x1="${x}" x2="${x}" y1="${top}" y2="${bottom}" stroke="var(--muted)" stroke-width="${1.9 - string * 0.18}"/>`);
      const fret = chord.frets[string];
      if (fret < 0) {
        parts.push(`<text x="${x}" y="${top - 12}" text-anchor="middle" font-size="13" font-weight="700" fill="var(--muted)">×</text>`);
      } else if (fret === 0) {
        parts.push(`<circle cx="${x}" cy="${top - 16}" r="4.5" fill="none" stroke="var(--ink)" stroke-width="1.6"/>`);
      }
    }

    // A barre (one finger across several strings) is one pill behind the dots.
    if (chord.barre) {
      const { fret, from, to } = chord.barre;
      const y = fretY(fret);
      parts.push(`<rect x="${stringX(from) - 8.5}" y="${y - 8.5}" width="${stringX(to) - stringX(from) + 17}" height="17" rx="8.5" fill="var(--accent)"/>`);
    }

    // Finger dots. The same finger on the same fret across several strings is also drawn as
    // a barre.
    const groups = {}; // 'finger@fret' -> {fret, strings: [...]}
    chord.frets.forEach((fret, string) => {
      if (fret <= 0) return;
      const groupKey = chord.fingers[string] + '@' + fret;
      if (!groups[groupKey]) groups[groupKey] = { fret, strings: [] };
      groups[groupKey].strings.push(string);
    });
    Object.values(groups).forEach(({ fret, strings }) => {
      const y = fretY(fret);
      if (strings.length > 1) {
        const barreStart = stringX(Math.min(...strings));
        const barreEnd = stringX(Math.max(...strings));
        parts.push(`<rect x="${barreStart - 8.5}" y="${y - 8.5}" width="${barreEnd - barreStart + 17}" height="17" rx="8.5" fill="var(--accent)"/>`);
      }
      strings.forEach(string => {
        const x = stringX(string);
        parts.push(`<circle cx="${x}" cy="${y}" r="8.5" fill="var(--accent)"/>`);
        parts.push(`<text x="${x}" y="${y + 4.3}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff">${chord.fingers[string] || ''}</text>`);
      });
    });

    // String names under the box.
    Music.STRINGS.forEach((info, string) => {
      parts.push(`<text x="${stringX(string)}" y="${height - 4}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--muted)">${info.name}</text>`);
    });

    parts.push('</svg>');
    return parts.join('');
  }

  // ===================================================================== session recordings
  // With "Show detection details" on, chord practice and the drills record what the mic hears,
  // plus which chord was expected when and the app's verdict for every strum, so a session
  // where the app didn't recognize chords can be replayed exactly (tools/chord_replay.js).
  // Saved as one WAV (16-bit mono) with the details as JSON in an extra "fwdb" chunk, which
  // audio players ignore.

  // How the sound was picked up, saved with every recording: browsers may still process the
  // mic's sound although the app asks them not to.
  const micInfo = () => ({
    settings: Engine.micSettings,
    browser: navigator.userAgent,
    corrected: Engine.sampleStream ? Engine.sampleStream.corrected : null, // see Music.createSampleStream
  });

  // A WAV file: 16-bit mono samples (chunks of Int16Array or Float32Array), with `info` and
  // micInfo as JSON.
  function wavBlob(sampleRate, info, chunks) {
    const json = new TextEncoder().encode(JSON.stringify({ ...info, mic: micInfo() }));
    const jsonPadded = json.length + (json.length & 1);
    const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const dataBytes = samples * 2;
    const buffer = new ArrayBuffer(12 + 24 + 8 + jsonPadded + 8 + dataBytes);
    const view = new DataView(buffer);
    let pos = 0;
    const text = str => {
      for (const ch of str) view.setUint8(pos++, ch.charCodeAt(0));
    };
    const u32 = value => {
      view.setUint32(pos, value, true);
      pos += 4;
    };
    const u16 = value => {
      view.setUint16(pos, value, true);
      pos += 2;
    };
    text('RIFF'); u32(buffer.byteLength - 8); text('WAVE');
    text('fmt '); u32(16); u16(1); u16(1); u32(sampleRate); u32(sampleRate * 2); u16(2); u16(16);
    text('fwdb'); u32(json.length);
    new Uint8Array(buffer, pos, json.length).set(json);
    pos += jsonPadded;
    text('data'); u32(dataBytes);
    chunks.forEach(chunk => {
      const isInt = chunk instanceof Int16Array;
      for (let i = 0; i < chunk.length; i++) {
        view.setInt16(pos, isInt ? chunk[i] : Math.round(clamp(chunk[i], -1, 1) * 32767), true);
        pos += 2;
      }
    });
    return new Blob([buffer], { type: 'audio/wav' });
  }

  // Downloads `blob` as `name` and says so.
  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`Saved ${name}`);
  }

  // "20261210-153012" for file names.
  function fileStamp(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
      `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  // Chord keys made safe for a file name: '#' -> 's', '/' -> 'on' ("D/F#" -> "DonFs").
  const fileSafeKey = key => key.replace(/#/g, 's').replace(/\//g, 'on').replace(/[^A-Za-z0-9-]/g, '');

  // Keeps the last `maxSeconds` of mic audio (16-bit, about 5.8 MB per minute at 48 kHz) and a
  // log of events ({t, type, ...}: 'chord' when the expected chord changes, 'clean', ...) and of
  // every finished strum. Times are AudioContext seconds, like the samples' times, minus the
  // pauses: when no samples come in for a while, the audio goes on where it stopped.
  const RECORDING_SECONDS = 300;
  const ASKING_EVENTS = ['chord', 'song', 'riff']; // what the player is asked to play
  function createSessionRecorder(maxSeconds = RECORDING_SECONDS) {
    const chunks = [];
    let samples = 0;
    let startTime = null; // AudioContext time of the oldest kept sample
    const events = [];
    const strums = [];
    let lastEnd = null;   // AudioContext time of the newest sample
    let until = null;     // the same without the pauses
    const PAUSE_S = 0.25; // longer without samples than this is a pause
    const now = () => {
      const time = Engine.ctx ? Engine.ctx.currentTime : 0;
      if (until == null) return time;
      const since = time - lastEnd;
      return since >= 0 && since < PAUSE_S ? until + since : until;
    };
    return {
      // Mic samples from a frame ({data, endTime}).
      add(frameSamples) {
        if (!frameSamples || !frameSamples.data.length) return;
        const { data, endTime } = frameSamples;
        const sampleRate = Engine.ctx.sampleRate;
        if (startTime == null) startTime = until = endTime - data.length / sampleRate;
        until += data.length / sampleRate;
        lastEnd = endTime;
        const chunk = new Int16Array(data.length);
        for (let i = 0; i < data.length; i++) chunk[i] = Math.round(clamp(data[i], -1, 1) * 32767);
        chunks.push(chunk);
        samples += chunk.length;
        while (samples > maxSeconds * sampleRate && chunks.length > 1) {
          const old = chunks.shift();
          samples -= old.length;
          startTime += old.length / sampleRate;
        }
      },
      event(type, extra = {}) {
        events.push({ t: now(), type, ...extra });
      },
      // A finished strum (see strumJudge's onStrum).
      strum(chord, result, { peak, gate, real }) {
        const round = value => Math.round(value * 10) / 10;
        strums.push({
          t: now(),
          chord: chord.key,
          real,
          clean: result.clean,
          notesOk: result.notesOk,
          heard: result.r.heard,
          score: Math.round(result.r.score * 1000) / 1000,
          missing: result.r.missing,
          enough: result.enough,
          bodyMs: Math.round(result.bodyMs),
          strings: result.strings.map(x => [x.string, round(x.median)]),
          muted: (result.muted || []).map(x => [x.string, round(x.median)]),
          dead: result.dead.map(x => x.label),
          ringing: (result.ringing || []).map(x => x.label),
          peak: Math.round(peak * 1e5) / 1e5,
          gate: Math.round(gate * 1e5) / 1e5,
        });
      },
      get seconds() {
        return Engine.ctx ? samples / Engine.ctx.sampleRate : 0;
      },
      // The WAV with the details; `info` adds what the mode knows (kind, chords, ...).
      blob(info) {
        const sampleRate = Engine.ctx.sampleRate;
        const from = startTime == null ? 0 : startTime;
        return wavBlob(sampleRate, {
          version: 1,
          sampleRate,
          captureStartTime: startTime,
          sensitivity: micSensitivity(),
          appVersion: APP_VERSION,
          ...info,
          // What was asked for when the kept audio starts still matters: keep the last of each.
          events: events.filter((e, i) => e.t >= from || (ASKING_EVENTS.includes(e.type) && !events.slice(i + 1).some(n => n.type === e.type && n.t < from))),
          strums: strums.filter(x => x.t >= from),
        }, chunks);
      },
      save(kind, keys, info = {}) {
        if (!samples) {
          toast('Nothing recorded yet: the mic needs to be on.');
          return;
        }
        const name = `fretwise-${kind}-${fileStamp()}-${keys.map(fileSafeKey).join('_')}.wav`;
        downloadBlob(name, this.blob({ kind, chords: keys, ...info }));
      },
    };
  }

  // "Save recording (this session)": records the current session (its last 5 minutes) while
  // detection details are on, and `button` saves it at any time, until startOver() begins the
  // next session.
  // kind: for the file name; keys(): what is played, for the file name; asked(): events
  // ([type, extra]) that say what is being asked for when the recording begins.
  function createRollingRecording(button, { kind, mode, keys, asked }) {
    let recorder = null; // null until the session's first sound
    let played = null;   // keys() of the recorded session
    button.addEventListener('click', () => {
      if (recorder) recorder.save(kind, played, { mode });
      else toast('Nothing recorded yet: start the mic and play.');
    });
    return {
      add(frameSamples) {
        if (!state.prefs.showDetail || !frameSamples) return;
        if (!recorder) {
          recorder = createSessionRecorder();
          played = [...keys()];
          asked().forEach(([type, extra]) => recorder.event(type, extra));
        }
        recorder.add(frameSamples);
      },
      startOver() { recorder = null; },
      event(type, extra) { if (recorder) recorder.event(type, extra); },
      strum(...args) { if (recorder) recorder.strum(...args); },
      showButton(show = true) { button.hidden = !(show && state.prefs.showDetail); },
    };
  }

  // ===================================================================== shared UI and judging helpers

  // Fills `container` with one toggle button per key, labelled with the key unless
  // labelOf(key) gives another label.
  function chips(container, keys, isOn, onTap, labelOf = key => key) {
    container.innerHTML = '';
    keys.forEach(key => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = labelOf(key);
      button.setAttribute('aria-pressed', String(isOn(key)));
      button.addEventListener('click', () => onTap(key));
      container.appendChild(button);
    });
  }

  // How a chord is named on screen: `name` for the big chord display ("G"), `chip` where
  // grips must be told apart (lists, pickers, results: "Big G", "Rock G").
  const chordName = key => (Music.CHORD_BY_KEY[key] || { name: key }).name;
  const chordLabel = key => (Music.CHORD_BY_KEY[key] || { chip: key }).chip;
  // A one-minute pair key ("C ⇄ G") with chip labels.
  const pairLabel = pairKey => pairKey.split(' ⇄ ').map(chordLabel).join(' ⇄ ');
  // A metronome drill's storage key ("C · G-big @ 60", see Metro) with chip labels.
  const drillLabel = drillKey => {
    const [chords, bpm] = drillKey.split(' @ ');
    return `${chords.split(' · ').map(chordLabel).join(' · ')} @ ${bpm} BPM`;
  };

  // Chord pickers: one collapsible group per course module. Grade 1 starts open, and so does
  // every group with a chosen chord; groups opened or closed by hand stay that way.
  const openGroups = {}; // container id -> Set of open group ids
  function chordChips(container, isOn, onTap) {
    const open = openGroups[container.id] || (openGroups[container.id] = new Set(
      Music.CHORD_GROUPS.filter(group => group.id === 'grade1'
        || Music.CHORDS.some(chord => chord.group === group.id && isOn(chord.key))).map(group => group.id)));
    container.innerHTML = '';
    container.classList.add('chord-groups');
    Music.CHORD_GROUPS.forEach(group => {
      const keys = Music.CHORDS.filter(chord => chord.group === group.id).map(chord => chord.key);
      const details = document.createElement('details');
      details.className = 'chord-group';
      details.open = open.has(group.id);
      details.addEventListener('toggle', () => {
        if (details.open) open.add(group.id);
        else open.delete(group.id);
      });
      const summary = document.createElement('summary');
      const chosen = keys.filter(isOn).length;
      summary.textContent = group.name;
      if (chosen) {
        const count = document.createElement('span');
        count.className = 'chord-group-count';
        count.textContent = `${chosen} chosen`;
        summary.appendChild(count);
      }
      const row = document.createElement('div');
      row.className = 'chips';
      chips(row, keys, isOn, onTap, chordLabel);
      details.append(summary, row);
      container.appendChild(details);
    });
  }

  // Per-strum chord judging lives in music.js so the offline tests run the same code.
  // Each finished strum is also recorded for the weak-spot statistics (see recordStrum).
  // onStrum(chord, result, {peak, gate, real}): optional, called for every finished strum with
  // its last judgement (session recordings log them).
  function strumJudge(onStrum) {
    const judge = Music.createStrumJudge();
    let strumId = -1;        // onsetId of the strum being judged
    let lastResult = null;   // latest judgement of that strum
    let lastChord = null;
    let strumPeak = 0;       // loudest RMS of that strum
    let strumGate = 0;       // loudness threshold when it started

    function recordFinishedStrum() {
      const real = strumPeak >= strumGate * Music.REAL_STRUM_OVER_GATE;
      if (lastResult && real) {
        recordStrum(lastChord, lastResult);
        notePlaying();
      }
      if (lastResult && onStrum) onStrum(lastChord, lastResult, { peak: strumPeak, gate: strumGate, real });
      lastResult = null;
    }

    return {
      reset() {
        recordFinishedStrum();
        judge.reset();
      },
      feed(frame, chord) {
        if (frame.onsetId !== strumId) {
          recordFinishedStrum();
          strumId = frame.onsetId;
          strumPeak = 0;
          strumGate = frame.gate;
        }
        if (frame.loud) strumPeak = Math.max(strumPeak, frame.rms);
        const result = judge.feed(frame, chord);
        if (result) {
          lastResult = result;
          lastChord = chord;
        }
        return result;
      },
    };
  }

  // ---- weak-spot statistics: which strings of a chord often don't ring

  const STRUM_HISTORY = 50;     // strums kept per chord, so the numbers follow recent playing
  const MIN_STRUMS_SHOWN = 5;   // strums of a chord needed before its weak spots are shown
  const WEAK_SHARE = 0.15;      // a string counts as a weak spot when it fails this often

  // Stores which strings of the chord did not ring in one strum. Only real attempts at the
  // chord count: enough sound to judge every string, and either recognized as clean or
  // long enough and roughly sounding like the chord (so background noise, talking or a
  // different chord don't distort the numbers). A clean chord is recognized quickly, so it
  // is exempt from the minimum length.
  function recordStrum(chord, result) {
    if (!result.enough) return;
    const realAttempt = result.clean || (result.bodyMs >= 300 && result.r.score >= 0.7);
    if (!realAttempt) return;
    let deadMask = 0;
    result.strings.forEach(s => { if (!s.ok) deadMask |= 1 << s.string; });
    // A muted string's bit means it rang (muted strings have no "doesn't ring").
    (result.muted || []).forEach(s => { if (s.ringing) deadMask |= 1 << s.string; });
    const history = state.strings[chord.key] || (state.strings[chord.key] = []);
    history.push(deadMask);
    if (history.length > STRUM_HISTORY) history.splice(0, history.length - STRUM_HISTORY);
    save();
  }

  // [{chord, string, label, fret, share, strums}] for strings failing at least WEAK_SHARE,
  // worst first.
  function weakSpots() {
    const spots = [];
    Object.entries(state.strings).forEach(([key, history]) => {
      const chord = Music.CHORD_BY_KEY[key];
      if (!chord || history.length < MIN_STRUMS_SHOWN) return;
      chord.frets.forEach((fret, string) => {
        const failed = history.filter(mask => mask & (1 << string)).length;
        const share = failed / history.length;
        if (share >= WEAK_SHARE) {
          spots.push({ chord: key, string, label: Music.STRING_LABELS[string], fret, share, strums: history.length });
        }
      });
    });
    return spots.sort((a, b) => b.share - a.share);
  }

  // Accumulates how long a condition has been (mostly) true: a single bad frame
  // takes time off instead of starting over, so real, slightly noisy strums still count.
  function holdTimer() {
    let ms = 0;
    return {
      add(ok, dt) {
        ms = ok ? ms + dt : Math.max(0, ms - dt);
        return ms;
      },
      reset() { ms = 0; },
    };
  }

  // ===================================================================== tabs
  const TAB_NAMES = ['tune', 'chords', 'drills', 'strum', 'progress'];
  let currentTab = 'tune';
  const tabHandlers = {}; // tab name -> function run each time the tab is shown

  function showTab(name) {
    if (currentTab === 'drills' && name !== 'drills') {
      Metro.stop(false);
      Minute.stop(false);
      SongBook.stop();
    }
    if (currentTab === 'strum' && name !== 'strum') Strum.stop(false);
    if (currentTab === 'chords' && name !== 'chords') {
      Practice.finish();
      Practice.startNewRecording();
    }
    currentTab = name;
    document.querySelectorAll('.view').forEach(view => { view.hidden = view.dataset.view !== name; });
    document.querySelectorAll('.tabbar button').forEach(button => {
      if (button.dataset.tab === name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (name === 'tune') Engine.mode = 'pitch';
    else if (name === 'strum') Engine.mode = 'samples';
    else Engine.mode = 'chroma';
    if (tabHandlers[name]) tabHandlers[name]();
    try {
      localStorage.setItem(TAB_KEY, name);
    } catch (e) { /* ignore */ }
    window.scrollTo(0, 0);
  }

  document.querySelectorAll('.tabbar button').forEach(button => {
    button.addEventListener('click', () => showTab(button.dataset.tab));
  });

  // ===================================================================== tuner
  (function setupTuner() {
    const IN_TUNE_CENTS = 5;      // within ±5 cents counts as in tune
    const IN_TUNE_HOLD_MS = 700;  // must stay in tune this long to tick the string off
    const SILENCE_RESET_MS = 700; // no clear pitch this long: reset the display

    const wrap = document.querySelector('.tuner');
    const recentFreqs = [];       // last few detected pitches, for a median
    let lastPitchAt = 0;
    const inTune = holdTimer();
    const tunedStrings = new Set();

    // One reference button per string; tapping plays the target note.
    const stringButtons = Music.STRINGS.map(string => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'string-btn';
      button.setAttribute('role', 'listitem');
      button.innerHTML = `${string.name.toUpperCase()}<small>${string.label}</small>`;
      button.setAttribute('aria-label', `Play reference ${string.label}`);
      button.addEventListener('click', () => pluck([Music.midiToFreq(string.midi)], { gain: 0.35 }));
      byId('tStrings').appendChild(button);
      return button;
    });

    function tuningHint(cents, target, ok) {
      if (ok) return `${target} string is in tune`;
      if (cents < -50) return `Much too low: tighten toward ${target}`;
      if (cents > 50) return `Much too high: loosen toward ${target}`;
      if (cents < 0) return `A bit low: tighten slightly`;
      return `A bit high: loosen slightly`;
    }

    function showPitch(freq, dt) {
      const pitch = Music.describePitch(freq);
      const cents = pitch.stringCents;
      const ok = Math.abs(cents) < IN_TUNE_CENTS;
      const stringInfo = Music.STRINGS[pitch.stringIdx];

      byId('tNote').textContent = pitch.note;
      byId('tOct').textContent = pitch.octave;
      byId('tNeedle').style.left = (50 + clamp(cents, -50, 50)) + '%';
      byId('tHz').textContent = `${freq.toFixed(1)} Hz · ${cents > 0 ? '+' : ''}${cents.toFixed(0)} cents from ${stringInfo.label}`;

      const target = stringInfo.name.toUpperCase();
      byId('tHint').textContent = tuningHint(cents, target, ok);
      byId('tHint').classList.toggle('in', ok);
      wrap.classList.add('live');
      wrap.classList.toggle('in', ok);
      stringButtons.forEach((button, i) => {
        button.classList.toggle('near', i === pitch.stringIdx && !ok);
        button.classList.toggle('ok', i === pitch.stringIdx && ok);
      });

      if (inTune.add(ok, dt) > IN_TUNE_HOLD_MS && !tunedStrings.has(pitch.stringIdx)) {
        tunedStrings.add(pitch.stringIdx);
        stringButtons[pitch.stringIdx].classList.add('done');
        if (tunedStrings.size === 6) {
          toast('All six strings in tune. Ready to play!');
          markDay();
        }
      }
    }

    function showIdle() {
      recentFreqs.length = 0;
      inTune.reset();
      wrap.classList.remove('live', 'in');
      stringButtons.forEach(button => button.classList.remove('near', 'ok'));
      if (Engine.running) {
        byId('tHint').textContent = 'Pluck one string and let it ring.';
        byId('tHint').classList.remove('in');
      }
    }

    function onFrame(frame) {
      if (currentTab !== 'tune') return;
      const now = performance.now();
      const pitch = frame.pitch;
      const clearPitch = pitch && pitch.clarity > 0.8 && pitch.freq > 70 && pitch.freq < 1000;
      if (clearPitch) {
        // Median of the last 5 readings smooths out single wrong readings.
        recentFreqs.push(pitch.freq);
        if (recentFreqs.length > 5) recentFreqs.shift();
        lastPitchAt = now;
        const freq = [...recentFreqs].sort((a, b) => a - b)[Math.floor(recentFreqs.length / 2)];
        showPitch(freq, frame.dt);
      } else if (now - lastPitchAt > SILENCE_RESET_MS) {
        showIdle();
      }
    }

    Engine.listeners.add(onFrame);
  })();

  // ===================================================================== chord practice
  // ---- what the app hears while you play a chord (chord practice, one-minute changes)
  // One bar per note name (the chord's own notes in the accent colour), a hint line saying
  // what to fix, and with "Show detection details" on a technical line about the analysis.
  // els: { notes, status, detail } elements.
  function createChordView(els) {
    let chord = null;
    let peak = 0;             // loudest RMS of the current strum
    let hints = {};           // hint text -> how many body frames suggested it
    let hintStrum = -1;       // strum (onsetId) the collected hints belong to
    let mutedStrum = -1;      // strum still ringing from before this chord: no hints for it
    let lastMsgAt = 0;        // when the hint line last changed
    let lastJudge = null;     // latest judge result, for the detail line
    let detailAt = 0;         // when the detail line was last updated

    const noteBars = [];
    const noteCols = Music.NOTE_NAMES.map(name => {
      const col = document.createElement('div');
      col.className = 'note-col';
      col.innerHTML = `<div class="note-bar"></div><span>${name}</span>`;
      els.notes.appendChild(col);
      noteBars.push(col.firstChild);
      return col;
    });

    function status(text, kind = '') {
      els.status.textContent = text;
      els.status.className = 'status' + (kind ? ' ' + kind : '');
    }

    function forget() {
      peak = 0;
      hints = {};
      lastMsgAt = 0;
      lastJudge = null;
    }

    // "Show detection details": a technical line about what the app hears, 4x per second.
    function detail(frame) {
      const el = els.detail;
      if (!state.prefs.showDetail) {
        el.hidden = true;
        return;
      }
      const now = performance.now();
      if (now - detailAt < 250) return;
      detailAt = now;
      el.hidden = false;

      const levelText = `level ${(frame.rms * 1000).toFixed(1)} / threshold ${(frame.gate * 1000).toFixed(1)}`;
      if (!frame.loud) {
        el.textContent = `${levelText} · too quiet, not listening`;
        return;
      }
      const result = lastJudge;
      if (!result || !frame.chroma) {
        el.textContent = `${levelText} · listening…`;
        return;
      }
      const parts = [levelText, `heard ${result.r.heard || '?'} ${Math.round(result.r.score * 100)}%`];
      if (result.notesOk) parts.push('notes OK');
      else if (result.r.missing.length) parts.push(`missing ${result.r.missing.join(', ')}`);
      else parts.push('notes not steady yet');
      if (result.strings.length) {
        const perString = result.strings.map(s => {
          const where = s.fret ? '(' + s.fret + ')' : '(o)';
          const mark = s.ok ? '✓' : '✗';
          return `${s.label}${where} ${mark}${s.median.toFixed(0)}`;
        });
        parts.push('strings: ' + perString.join(', ') + ` dB (needs ${Music.STRING_RING_DB})`);
      }
      if (result.muted && result.muted.length) {
        const perMuted = result.muted.map(m => `${m.label}(x) ${m.ringing ? '✗' : '✓'}${m.median.toFixed(0)}`);
        parts.push('muted: ' + perMuted.join(', ') + ` dB (rings from ${Music.MUTED_RING_DB})`);
      }
      el.textContent = parts.join(' · ');
    }

    return {
      status,
      // A new chord to play: mark its notes, forget the last one's hints. The last chord may
      // still ring while you change; judged against the new chord it would "miss" notes, so
      // hints wait for the next strum.
      setChord(newChord) {
        chord = newChord;
        mutedStrum = hintStrum;
        const tones = new Set(Music.chordNotesMidi(chord).map(Music.pitchClass));
        noteCols.forEach((col, i) => col.classList.toggle('tone', tones.has(i)));
        forget();
      },
      // Every frame: the note bars and the detail line.
      show(frame) {
        noteBars.forEach((bar, i) => {
          const value = frame.chroma ? frame.chroma[i] : 0;
          bar.style.height = Math.max(4, value * 100).toFixed(0) + '%';
        });
        detail(frame);
      },
      // Hints and the peak level belong to one strum: start over when the sound goes quiet
      // or a new strum begins while the last one still rings. False while it's quiet.
      track(frame) {
        if (!frame.loud || !frame.chroma) {
          peak = 0;
          hints = {};
          return false;
        }
        if (frame.onsetId !== hintStrum) {
          hintStrum = frame.onsetId;
          peak = 0;
          hints = {};
        }
        peak = Math.max(peak, frame.rms);
        return true;
      },
      // A judge result that isn't clean: collect the hint and show the most common one.
      judged(frame, result) {
        lastJudge = result;
        if (result.clean || frame.onsetId === mutedStrum) return;
        // Note hints come from the body of the strum (not the fading tail).
        if (!result.r.ok && frame.rms >= peak * 0.3) {
          const hint = Music.noteHint(result.r, chord);
          hints[hint] = (hints[hint] || 0) + 1;
        }
        // Give the strum a moment before complaining, and don't change the message too often.
        const now = performance.now();
        if (result.bodyMs > 350 && now - lastMsgAt > 400) {
          lastMsgAt = now;
          const stringsHint = Music.stringsHint(result, chord);
          if (stringsHint) {
            status(stringsHint, 'warn');
          } else {
            const mostCommon = Object.entries(hints).sort((a, b) => b[1] - a[1])[0];
            if (mostCommon) status(mostCommon[0], 'warn');
          }
        }
      },
    };
  }

  const STRUM_PROMPT = 'Strum the chord and let it ring.';
  const MIC_PROMPT = 'Start the mic, then strum the chord.';

  const Practice = (() => {
    let current = null;       // chord being practised
    let count = 0;            // clean chords this session
    let recordedCount = 0;    // part of `count` already written to the history
    let locked = false;       // true after a clean chord, until the next one is shown
    let order = 0;            // position in the list when not shuffling
    const recording = createRollingRecording(byId('pSave'), {
      kind: 'chords', mode: 'practice',
      keys: () => state.prefs.practice,
      asked: () => [['chord', { key: current.key }]],
    });
    const judge = strumJudge(recording.strum);
    const view = createChordView({ notes: byId('pNotes'), status: byId('pStatus'), detail: byId('pDetail') });
    let nextTimer = null;     // pending move to the next chord after a clean one

    // A recording holds one session: it ends with leaving the screen, starting the mic again or
    // choosing other chords.
    function startNewRecording() {
      judge.reset(); // a strum still sounding belongs to the session before
      recording.startOver();
    }

    // ---- chord picker
    function renderPicker() {
      chordChips(byId('pChips'), key => state.prefs.practice.includes(key), toggleChord);
      byId('pShuffle').checked = state.prefs.shuffle;
    }

    function toggleChord(key) {
      const list = state.prefs.practice;
      if (list.includes(key)) {
        if (list.length > 1) list.splice(list.indexOf(key), 1);
        else toast('Keep at least one chord.');
      } else {
        list.push(key);
      }
      save();
      renderPicker();
      startNewRecording();
      if (!list.includes(current.key)) next();
    }

    byId('pEdit').addEventListener('click', () => {
      const picker = byId('pPicker');
      picker.hidden = !picker.hidden;
      byId('pEdit').textContent = picker.hidden ? 'Choose chords' : 'Done';
      if (!picker.hidden) renderPicker();
    });

    byId('pShuffle').addEventListener('change', e => {
      state.prefs.shuffle = e.target.checked;
      save();
    });

    // ---- showing a chord
    function show(key) {
      current = Music.CHORD_BY_KEY[key];
      recording.event('chord', { key });
      byId('pName').textContent = current.name;
      const gripName = current.chip !== current.name && !(current.note || '').startsWith(current.chip) ? current.chip : '';
      byId('pNote').textContent = [gripName, current.note].filter(Boolean).join('. ') || NBSP;
      byId('pUnjudged').textContent = Music.unjudgedNote(current);
      byId('pDiagram').innerHTML = diagram(current);
      view.setChord(current);
      locked = false;
      judge.reset();
      view.status(Engine.running ? STRUM_PROMPT : MIC_PROMPT);
    }

    // Random (never the same chord twice in a row, common changes more likely) or in list order.
    function next() {
      clearTimeout(nextTimer); // "Next chord" during the celebration moves on only once
      nextTimer = null;
      const list = state.prefs.practice;
      let key;
      if (state.prefs.shuffle && list.length > 1) {
        key = Music.pickNextChord(list, current && current.key);
      } else {
        order = (order + 1) % list.length;
        key = list[order];
      }
      show(key);
    }

    byId('pSkip').addEventListener('click', next);

    // ---- listening
    function onFrame(frame) {
      if (currentTab !== 'chords' || !current) return;
      recording.add(frame.samples);
      view.show(frame);
      if (locked || !view.track(frame)) return;
      const result = judge.feed(frame, current);
      if (!result) return;
      view.judged(frame, result);
      if (result.clean) celebrateClean();
    }

    function celebrateClean() {
      recording.event('clean', { key: current.key });
      locked = true;
      count++;
      countCleanChord();
      byId('pCount').textContent = count;
      view.status(`Clean ${current.chip}!`, 'good');
      restartFlash(document.querySelector('.practice'));
      nextTimer = setTimeout(next, 1100);
    }

    Engine.listeners.add(onFrame);

    // The prompt says to start the mic until it runs; update it when the mic turns on or off.
    micListeners.add(micState => {
      if (micState === 'on') startNewRecording();
      const prompting = [STRUM_PROMPT, MIC_PROMPT].includes(byId('pStatus').textContent);
      if (current && !locked && prompting) view.status(Engine.running ? STRUM_PROMPT : MIC_PROMPT);
    });

    tabHandlers.chords = () => {
      recording.showButton();
      if (!current) {
        order = -1; // so next() starts at the first chord of the list
        next();
      } else if (!locked) {
        view.status(Engine.running ? STRUM_PROMPT : MIC_PROMPT);
      }
    };

    return {
      startNewRecording,
      // Called when leaving the tab and when the page is hidden. That can happen several
      // times in one session, so only the clean chords not yet recorded are added, instead
      // of the whole count again.
      finish() {
        const newClean = count - recordedCount;
        if (newClean > 0) addRecent(`Chord practice: ${newClean} clean`);
        recordedCount = count;
      },
    };
  })();

  // ===================================================================== drills: shared

  // Segment control: Metronome | One-minute changes | Songs | Riffs (both SongBook).
  function setSeg(which) {
    byId('segMetro').setAttribute('aria-selected', String(which === 'metro'));
    byId('segMinute').setAttribute('aria-selected', String(which === 'minute'));
    byId('segSongs').setAttribute('aria-selected', String(which === 'songs'));
    byId('segRiffs').setAttribute('aria-selected', String(which === 'riffs'));
    byId('metroPanel').hidden = which !== 'metro';
    byId('minutePanel').hidden = which !== 'minute';
    byId('songsPanel').hidden = which !== 'songs' && which !== 'riffs';
    if (which !== 'metro') Metro.stop(false);
    if (which !== 'minute') Minute.stop(false);
    if (which === 'songs' || which === 'riffs') SongBook.show(which);
    else SongBook.stop();
  }
  byId('segSongs').addEventListener('click', () => setSeg('songs'));
  byId('segRiffs').addEventListener('click', () => setSeg('riffs'));
  byId('segMetro').addEventListener('click', () => setSeg('metro'));
  byId('segMinute').addEventListener('click', () => setSeg('minute'));

  // Shows one screen of a drill. panels: screen name -> element id.
  function showPanel(panels, which) {
    Object.entries(panels).forEach(([name, id]) => { byId(id).hidden = name !== which; });
  }

  // One metronome click at `time` (AudioContext seconds): a short sine blip of `freq` Hz
  // that fades out within `length` seconds. Returns its gain node (the test harness taps it).
  function playClick(time, { freq, gain, length }) {
    const ctx = Engine.ctx;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(gain, time + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + length + 0.01);
    return amp;
  }

  // " New best!" or " Best: <previous>." for the results line (nothing for a first score).
  function bestText(isBest, previous) {
    if (previous == null) return '';
    return isBest ? ' New best!' : ` Best: ${previous}.`;
  }

  // A tempo suggestion from the share (0..1) that went well.
  function tempoAdvice(share) {
    if (share >= 0.85) return ' Try 5 BPM faster next time.';
    if (share < 0.5) return ' Try 5–10 BPM slower.';
    return '';
  }

  // ---- the phone's sound delay
  // Phones play a click and hear the guitar with a delay (speaker + microphone, often
  // 100–250 ms). Every mode with clicks measures it from its count-in and saves it.

  // The saved measurement, or a guess from what the browser reports (see Music.soundDelayFrom).
  function soundDelay() {
    const ctx = Engine.ctx;
    return Music.soundDelayFrom({ saved: state.prefs.strumLatency, outputLatency: ctx.outputLatency, baseLatency: ctx.baseLatency });
  }

  // The AudioContext time of the sound you hear right now, for the screen (see
  // Music.heardTimeFrom). measuredDelay: the delay measured for this session (or null).
  function heardTime(measuredDelay) {
    const ctx = Engine.ctx;
    return Music.heardTimeFrom({
      currentTime: ctx.currentTime,
      outputLatency: ctx.outputLatency,
      baseLatency: ctx.baseLatency,
      stamp: ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null,
      perfNow: performance.now(),
      measuredDelay,
    });
  }

  // Seconds the chord analysis trails the sound reaching the mic (the FFT window); the
  // metronome drill and songs add the phone's sound delay to it.
  const LAG = 0.17;
  const chordDelay = strumTimer => strumTimer.soundDelay + LAG;

  // The findings of a results screen: [{ text, tip (optional) }], one list item each.
  function renderFindings(list, findings) {
    list.innerHTML = '';
    findings.forEach(({ text, tip }) => {
      const item = element('li');
      item.appendChild(element('p', '', text));
      if (tip) item.appendChild(element('p', 'coach-tip', tip));
      list.appendChild(item);
    });
  }

  // One line of results: a name, a bar with the clean share (blue) vs misses (red), and a note.
  function statRow(name, ok, total, note) {
    const row = element('div', 'stat-row');
    const bar = element('span', 'stat-bar');
    const fill = element('span', 'stat-fill');
    fill.style.width = (total ? Math.round(100 * ok / total) : 0) + '%';
    bar.appendChild(fill);
    row.append(element('span', 'stat-chord', name), bar, element('span', 'stat-text', note));
    return row;
  }

  // Counts clean chords: keys and results (true or false) in playing order -> [{ key, ok, total }].
  function countPerChord(keys, results) {
    const perChord = {};
    keys.forEach((key, i) => {
      const entry = perChord[key] || (perChord[key] = { key, ok: 0, total: 0 });
      entry.total++;
      if (results[i]) entry.ok++;
    });
    return Object.values(perChord);
  }

  // Per-chord results at the end of a drill: one row per chord, weakest first.
  // rows: [{key, ok, total, note, score?, tip?}], sorted by score (higher = better; defaults
  // to the clean share).
  function renderChordStats(el, rows) {
    el.innerHTML = '';
    if (!rows.length) return;
    const score = row => (row.score != null ? row.score : row.ok / row.total);
    rows = rows.slice().sort((a, b) => score(a) - score(b) || a.key.localeCompare(b.key));

    el.appendChild(element('div', 'stats-head', 'Per chord'));
    rows.forEach(row => el.appendChild(statRow(chordLabel(row.key), row.ok, row.total, row.note)));

    // Only suggest a chord when one really was weaker than another.
    const weakest = rows[0];
    if (rows.length > 1 && score(weakest) < score(rows[rows.length - 1])) {
      el.appendChild(element('p', 'fine stat-tip', weakest.tip || `Practise ${chordLabel(weakest.key)} next: it was your weakest chord in this drill.`));
    }
  }

  // Appends one result box (a chord name, styled by className) to `container`.
  function resultBox(container, key, className) {
    const box = document.createElement('div');
    box.className = className;
    box.textContent = chordLabel(key);
    container.appendChild(box);
    return box;
  }

  // ===================================================================== shared by the drill, songs and Strum
  // Metronome clicks at 3.2 and 4 kHz: above the strum detector's range (it cuts above
  // 1.2 kHz), so the phone hearing its own click doesn't count as a strum, and far above the
  // chord analysis (up to about 1 kHz).
  const CLICK_FREQ = { accent: 4000, normal: 3200 };
  function metronomeClick(time, accent) {
    const amp = playClick(time, { freq: accent ? CLICK_FREQ.accent : CLICK_FREQ.normal, gain: accent ? 0.6 : 0.4, length: 0.04 });
    // Test harness: let the "microphone" hear the click after fretTest.loopback seconds.
    if (window.fretTest && window.fretTest.loopback != null && Engine.analyser) {
      const delay = Engine.ctx.createDelay(1);
      delay.delayTime.value = window.fretTest.loopback;
      amp.connect(delay);
      delay.connect(Engine.analyser);
    }
  }

  // Plays `total` clicks from t0 on, the first of every `beats` accented. They are scheduled
  // slightly ahead, so timers never make them late. Returns the interval to clear at the end.
  function startClicks({ t0, beatDur, beats, total }) {
    let next = 0;
    const schedule = () => {
      while (next < total && t0 + next * beatDur < Engine.ctx.currentTime + 0.12) {
        metronomeClick(t0 + next * beatDur, next % beats === 0);
        next++;
      }
    };
    schedule();
    return setInterval(schedule, 25);
  }

  // Hears and judges the strums over those clicks (see Music.createStrumTimer), and measures
  // the phone's sound delay from the count-in (unless measureDelay is false).
  function startStrumTimer({ t0, beatDur, beats, countIn, slotLength, expects, onTime, measureDelay = true }) {
    return Music.createStrumTimer({
      sampleRate: Engine.ctx.sampleRate,
      start: t0 + countIn * beatDur,
      slotLength, expects, onTime, beatDur,
      soundDelay: soundDelay(),
      countInClicks: Array.from({ length: measureDelay ? countIn : 0 }, (_, b) => ({ time: t0 + b * beatDur, freq: b % beats === 0 ? CLICK_FREQ.accent : CLICK_FREQ.normal })),
    });
  }

  // Feeds new mic samples to a strum timer; a newly measured delay is saved for next time.
  function hearStrums(timer, { data, endTime }) {
    const heard = timer.feed(data, endTime, Engine.ctx.currentTime);
    if (heard.delay != null) {
      state.prefs.strumLatency = heard.delay;
      save();
    }
    return heard;
  }

  // Live timing feedback for strums: a big line ("On time", "90 ms late", "Not heard") and a
  // meter with the last few strums from early (left) to late (right); the blue zone is on time.
  const METER_DOTS = 8;
  function createTimingFeedback(lineEl, meterEl) {
    let meterKey = '';
    let slot = 0.5; // slot length (s)
    let shownMisses = 0; // strums not heard already announced
    return {
      reset(slotLength, onTime = Music.onTimeWindow(slotLength)) {
        slot = slotLength;
        meterKey = '';
        shownMisses = 0;
        lineEl.textContent = NBSP;
        lineEl.className = 'sg-feedback';
        meterEl.querySelectorAll('.tm-dot').forEach(dot => dot.remove());
        const zone = 100 * onTime / slot; // the meter spans ±half a slot
        meterEl.querySelector('.tm-zone').style.cssText = `left:${50 - zone}%;width:${2 * zone}%`;
      },
      // One judged strum (offset in seconds, null for none).
      show(result, offset) {
        const ms = offset == null ? 0 : Math.round(Math.abs(offset) * 1000);
        const texts = { ontime: 'On time', early: `${ms} ms early`, late: `${ms} ms late`, miss: 'Not heard', extra: 'Extra strum' };
        lineEl.textContent = texts[result];
        lineEl.className = 'sg-feedback ' + (result === 'ontime' ? 'good' : 'bad');
        restartFlash(lineEl);
      },
      // timing: the latest Music.judgeStrums outcome. Announces strums not heard and draws the meter.
      update({ judged, misses }) {
        if (misses > shownMisses) this.show('miss', null);
        shownMisses = misses;
        const recent = judged.filter(strum => strum.offset != null).slice(-METER_DOTS);
        const key = recent.map(strum => strum.result + strum.offset.toFixed(3)).join();
        if (key === meterKey) return;
        meterKey = key;
        meterEl.querySelectorAll('.tm-dot').forEach(dot => dot.remove());
        recent.forEach((strum, i) => {
          const dot = document.createElement('span');
          const latest = i === recent.length - 1;
          dot.className = 'tm-dot ' + (strum.result === 'ontime' ? 'good' : 'bad') + (latest ? ' latest' : '');
          dot.style.left = clamp(50 + 100 * strum.offset / slot, 2, 98) + '%';
          dot.style.opacity = String(0.35 + 0.65 * (i + 1) / recent.length);
          meterEl.appendChild(dot);
        });
      },
    };
  }

  // ---- chords in time (metronome drill, songs)
  // One more chord played clean, for the Progress tab.
  function countCleanChord() {
    state.clean++;
    save();
    markDay();
  }

  // One frame of a run through chords over the clicks: judges the chord whose turn it is and
  // logs it in `recorder` (null: not recording). Returns the slot if it was played clean just
  // now, else null.
  function hearChords(slotJudge, frame, delay, recorder) {
    const heard = slotJudge.feed(frame, delay);
    if (!heard) return null;
    const { slot, key, chord } = heard;
    if (heard.first && recorder) recorder.event('chord', { key, slot, capo: chord.capo });
    if (!heard.clean) return null;
    if (recorder) recorder.event('clean', { key, slot });
    countCleanChord();
    return slot;
  }

  // ===================================================================== metronome drill
  // Timeline in beats: a count-in (at least 4 beats), then `rounds` slots of `beats` beats,
  // one chord per slot. The chord counts if a clean strum is heard during its slot.
  const Metro = (() => {
    let run = null; // the drill in progress, or null
    const feedback = createTimingFeedback(byId('mFeedback'), byId('mMeter'));

    // Storage key for bests: chord set (order-independent) and tempo.
    function seqKey() {
      return [...state.prefs.metroSeq].sort().join(' · ') + ` @ ${state.prefs.bpm}`;
    }

    // A fresh random order for every drill: random first chord, never the same chord twice in
    // a row, common changes more likely (see Music.pickNextChord).
    function randomOrder(set, n) {
      const out = [];
      for (let i = 0; i < n; i++) out.push(Music.pickNextChord(set, out[i - 1]));
      return out;
    }

    // ---- setup screen
    function renderSetup() {
      chordChips(byId('mChips'), key => state.prefs.metroSeq.includes(key), key => {
        const seq = state.prefs.metroSeq;
        if (seq.includes(key)) seq.splice(seq.indexOf(key), 1);
        else seq.push(key);
        save();
        renderSetup();
      });
      renderSequence();
      byId('mBpm').textContent = state.prefs.bpm;
      byId('mBeats').value = String(state.prefs.beats);
      byId('mRounds').value = String(state.prefs.rounds);
      const best = state.metro[seqKey()];
      byId('mBestLine').textContent = best ? `Best at this tempo: ${best.score} of ${best.of} clean` : NBSP;
    }

    // "G · C · D (random order)"
    function renderSequence() {
      const seqEl = byId('mSeq');
      const addSpan = (text, className) => {
        const span = document.createElement('span');
        if (className) span.className = className;
        span.textContent = text;
        seqEl.appendChild(span);
      };
      seqEl.innerHTML = '';
      state.prefs.metroSeq.forEach((key, i) => {
        if (i) addSpan('·', 'arrow');
        addSpan(chordLabel(key));
      });
      if (state.prefs.metroSeq.length) addSpan('(random order)', 'arrow');
    }

    document.querySelectorAll('[data-bpm]').forEach(button => button.addEventListener('click', () => {
      state.prefs.bpm = clamp(state.prefs.bpm + +button.dataset.bpm, 30, 160);
      save();
      renderSetup();
    }));
    byId('mBeats').addEventListener('change', e => {
      state.prefs.beats = +e.target.value;
      save();
    });
    byId('mRounds').addEventListener('change', e => {
      state.prefs.rounds = +e.target.value;
      save();
    });

    const panel = which => showPanel({ setup: 'mSetup', run: 'mRun', done: 'mDone' }, which);

    // ---- running
    async function start() {
      if (state.prefs.metroSeq.length < 2) {
        toast('Pick at least two chords.');
        return;
      }
      if (!(await startMic())) return;
      if (run || currentTab !== 'drills') return; // started twice, or left the tab meanwhile
      const ctx = Engine.ctx;
      const beatDur = 60 / state.prefs.bpm;
      const beats = state.prefs.beats;
      const countIn = Math.max(4, beats);
      run = {
        order: randomOrder(state.prefs.metroSeq, state.prefs.rounds), // chord per slot
        bpm: state.prefs.bpm,
        beats,
        beatDur,
        countIn,
        rounds: state.prefs.rounds,
        t0: ctx.currentTime + 0.35,      // AudioContext time of the first beat
        key: seqKey(),
        countInShown: false,             // next-chord diagram drawn for the count-in
        recorder: state.prefs.showDetail ? createSessionRecorder(600) : null, // detection details on
      };
      run.total = countIn + run.rounds * beats;
      run.slotJudge = Music.createSlotJudge({
        slots: run.order.map((key, i) => ({ key, start: i * beats, beats })),
        chords: Music.CHORD_BY_KEY,
        start: run.t0 + countIn * beatDur,
        beatDur,
        judge: strumJudge((chord, result, extra) => { if (run && run.recorder) run.recorder.strum(chord, result, extra); }),
      });
      // Strum timing: one down-strum expected on every click, judged like in the strumming tab
      // with one slot per click (a strum belongs to the nearest click, so even a very late strum
      // counts as late, not as an extra strum between clicks).
      const onTime = Music.drillOnTimeWindow(beatDur);
      run.strumTimer = startStrumTimer({ ...run, slotLength: beatDur, expects: new Array(run.rounds * beats).fill('D'), onTime });
      feedback.reset(beatDur, onTime);
      run.clickTimer = startClicks(run);

      byId('mBeatDots').innerHTML = '';
      for (let i = 0; i < beats; i++) {
        const dot = document.createElement('div');
        dot.className = 'beat' + (i === 0 ? ' first' : '');
        byId('mBeatDots').appendChild(dot);
      }
      byId('mResults').innerHTML = '';
      run.resEls = run.order.map(key => resultBox(byId('mResults'), key, 'res'));

      panel('run');
      run.raf = requestAnimationFrame(draw);
    }

    function draw() {
      if (!run) return;
      // The screen follows the clicks you hear.
      const { beat, inCountIn, countLeft, slot, beatInBar } = Music.metroPosition({ ...run, time: heardTime(run.strumTimer.soundDelay) });
      const chordAt = s => run.order[clamp(s, 0, run.rounds - 1)];

      if (inCountIn) {
        byId('mProgress').textContent = `Get ready… ${countLeft}`;
        byId('mNow').textContent = chordName(chordAt(0));
        byId('mNext').textContent = chordName(chordAt(1));
        if (!run.countInShown) {
          run.countInShown = true;
          byId('mNextDia').innerHTML = diagram(Music.CHORD_BY_KEY[chordAt(1)]);
        }
      } else if (slot < run.rounds) {
        byId('mProgress').textContent = `Change ${slot + 1} of ${run.rounds}`;
        if (byId('mNow').textContent !== chordName(chordAt(slot)) || run.shown !== slot) {
          run.shown = slot;
          byId('mNow').textContent = chordName(chordAt(slot));
          const nextKey = slot + 1 < run.rounds ? chordAt(slot + 1) : '–';
          byId('mNext').textContent = nextKey !== '–' ? chordName(nextKey) : nextKey;
          byId('mNextDia').innerHTML = nextKey !== '–' ? diagram(Music.CHORD_BY_KEY[nextKey]) : '';
        }
        run.resEls.forEach((el, i) => el.classList.toggle('cur', i === slot));
      }

      [...byId('mBeatDots').children].forEach((dot, i) => dot.classList.toggle('on', beat >= 0 && i === beatInBar));

      // Strum timing: strums not heard, and the meter of the last few strums.
      run.strumTimer.judge(Engine.ctx.currentTime);
      feedback.update(run.strumTimer.timing);

      // Mark misses once a slot (plus the delay until its sound is analysed) is over.
      run.slotJudge.close(Engine.ctx.currentTime, chordDelay(run.strumTimer)).forEach(slot => run.resEls[slot].classList.add('miss'));

      if (beat >= run.total + 0.3) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'drills') return;
      if (frame.samples) {
        hearStrums(run.strumTimer, frame.samples).strums.forEach(({ result, offset }) => feedback.show(result, offset));
      }
      if (run.recorder) run.recorder.add(frame.samples);
      const clean = hearChords(run.slotJudge, frame, chordDelay(run.strumTimer), run.recorder);
      if (clean != null) run.resEls[clean].classList.add('ok');
    }
    Engine.listeners.add(onFrame);

    // The summary of the strum timing on the results screen.
    function renderTiming(finished) {
      const summary = Music.drillTiming({ slots: finished.strumTimer.timing.slots, beats: finished.beats, order: finished.order });
      const heardAny = summary.total > summary.missed;
      byId('mTiming').hidden = false;
      const percent = Math.round(100 * summary.onTime / Math.max(1, summary.total));
      byId('mTimingLine').textContent = heardAny
        ? `${summary.onTime} of ${summary.total} strums on time (${percent}%)`
        : 'No strums were heard on the clicks.';
      const describe = offset => (Math.abs(offset) < 0.01 ? 'on the beat' : `${Math.round(Math.abs(offset) * 1000)} ms ${offset < 0 ? 'early' : 'late'}`);
      const parts = [];
      if (summary.changeOffset != null) parts.push(`First strum after a change: ${describe(summary.changeOffset)} on average`);
      if (summary.otherOffset != null) parts.push(`other strums: ${describe(summary.otherOffset)}`);
      let line = parts.length ? parts.join(' · ') + '.' : '';
      if (summary.hardest) line += ` Hardest change: ${chordLabel(summary.hardest.from)} → ${chordLabel(summary.hardest.to)} (about ${Math.round(summary.hardest.offset * 1000)} ms late).`;
      byId('mChangeLine').textContent = line;
      byId('mChangeLine').hidden = !line;

      let findings = summary.findings;
      if (!heardAny) {
        findings = [{ text: 'The app listens for one down-strum on every click.', tip: 'Strum a little firmer, and keep the phone close to the guitar.' }];
      } else if (!findings.length) {
        findings = [{ text: 'Nice and steady: no timing problems stood out.', tip: 'Try it 5 BPM faster next time.' }];
      }
      renderFindings(byId('mCoach'), findings);
      return summary;
    }

    // ---- results
    function finish() {
      run.strumTimer.judge(Infinity); // the last strums get a verdict too
      const finished = run;
      const { results } = finished.slotJudge;
      halt();
      lastRecorder = finished.recorder ? { recorder: finished.recorder, finished } : null;
      byId('mSave').hidden = !lastRecorder;
      const score = results.filter(Boolean).length;
      // Compared as a share, since drills of 8, 16 or 32 changes share one best.
      const prev = state.metro[finished.key];
      const isBest = !prev || score / finished.rounds > prev.score / (prev.of || finished.rounds);
      if (isBest) state.metro[finished.key] = { score, of: finished.rounds, at: Date.now() };
      const timing = renderTiming(finished);
      const onTimeText = timing.total > timing.missed ? `, ${Math.round(100 * timing.onTime / timing.total)}% on time` : '';
      addRecent(`Metronome ${drillLabel(finished.key)}: ${score}/${finished.rounds}${onTimeText}`);
      save();

      byId('mScore').textContent = score;
      byId('mDoneLine').textContent = `${score} of ${finished.rounds} changes clean at ${finished.bpm} BPM.` +
        bestText(isBest, prev && `${prev.score} of ${prev.of}`) + tempoAdvice(score / finished.rounds);

      renderChordStats(byId('mStats'), countPerChord(finished.order, results).map(p => ({
        ...p,
        note: `${p.ok} of ${p.total} clean · ${Math.round(100 * p.ok / p.total)}%`,
      })));

      byId('mDoneResults').innerHTML = '';
      results.forEach((ok, i) => {
        resultBox(byId('mDoneResults'), finished.order[i], 'res ' + (ok ? 'ok' : 'miss'));
      });
      panel('done');
      Engine.stop(); // after panel(), or stopSessions would go back to the setup
    }

    // Ends the drill in progress: timers off, nothing saved, screens unchanged.
    function halt() {
      if (!run) return;
      clearInterval(run.clickTimer);
      cancelAnimationFrame(run.raf);
      run = null;
    }

    // Stops the drill without saving. toSetup = false: stop quietly (tab change, page
    // hidden): back to the setup screen only if the drill was visibly running, so a results
    // screen is left alone.
    function stop(toSetup = true) {
      const wasRunning = !byId('mRun').hidden;
      halt();
      if (toSetup || wasRunning) {
        panel('setup');
        renderSetup();
      }
    }

    byId('mStart').addEventListener('click', start);
    byId('mStop').addEventListener('click', () => {
      stop(true);
      Engine.stop();
    });
    byId('mAgain').addEventListener('click', () => {
      panel('setup');
      renderSetup();
    });
    let lastRecorder = null; // the finished drill's session recording (detection details on)
    byId('mSave').addEventListener('click', () => {
      if (!lastRecorder) return;
      const { recorder, finished } = lastRecorder;
      recorder.save('metro', [...new Set(finished.order)], { mode: 'metronome', bpm: finished.bpm, order: finished.order, results: finished.slotJudge.results });
    });
    renderSetup();
    return { stop, renderSetup, testRun: () => run }; // testRun: for the test harness only
  })();

  // ===================================================================== one-minute drill
  // Alternate between two chords for 60 s (after a 3 s count-down); each clean chord counts.
  // Perfect fast changes: pairs suggested per course module (keys of Music.CHORDS).
  const PFC_SUGGESTED = [
    { module: 'Module 8', pairs: [['G-big', 'D'], ['Cadd9', 'Dsus4']] },
    { module: 'Module 9', pairs: [['C', 'Fmaj7'], ['C', 'Fmaj7/C'], ['D', 'F']] },
    { module: 'Module 10', pairs: [['C', 'G-weak'], ['G', 'Am'], ['C', 'F'], ['G', 'F'], ['Am', 'F']] },
    { module: 'Module 13', pairs: [['E7-2', 'B7'], ['B7', 'A7-mini'], ['G7', 'C7'], ['C7', 'D7']] },
  ];
  const PFC_LENGTHS = [1, 2];          // minutes
  const PFC_HARDEST_MIN_CHANGES = 4;   // changes in a pair's last session before it can be "hardest"

  const Minute = (() => {
    const COUNTDOWN_MS = 3000;
    const DRILL_MS = 60000;
    let run = null; // the drill in progress, or null
    const pfcMode = () => state.prefs.minuteMode === 'pfc';

    // Storage key for a pair, independent of which chord is first.
    const canon = (a, b) => [a, b].sort().join(' ⇄ ');
    const bestFor = (a, b) => (state.minute[canon(a, b)] || {}).best;

    // ---- setup screen
    function renderSetup() {
      // Picking the chord that is already the other one swaps the pair.
      chordChips(byId('oChipsA'), key => key === state.prefs.pairA, key => {
        if (key === state.prefs.pairB) state.prefs.pairB = state.prefs.pairA;
        state.prefs.pairA = key;
        save();
        renderSetup();
      });
      chordChips(byId('oChipsB'), key => key === state.prefs.pairB, key => {
        if (key === state.prefs.pairA) state.prefs.pairA = state.prefs.pairB;
        state.prefs.pairB = key;
        save();
        renderSetup();
      });
      const pfc = pfcMode();
      byId('oModeMinute').setAttribute('aria-selected', String(!pfc));
      byId('oModePfc').setAttribute('aria-selected', String(pfc));
      byId('oPfcSetup').hidden = !pfc;
      const pairText = `${chordLabel(state.prefs.pairA)} and ${chordLabel(state.prefs.pairB)}`;
      if (pfc) {
        byId('oIntro').textContent = 'Change between two chords as fast as you can, but keep every chord clean: quality over speed. Strum slowly so you can hear every string. A change is perfect when its first strum is clean.';
        const minutes = state.prefs.pfcMinutes;
        chips(byId('oLength'), PFC_LENGTHS, m => m === minutes, m => {
          state.prefs.pfcMinutes = m;
          save();
          renderSetup();
        }, m => `${m} min`);
        renderSuggestions();
        byId('oStart').textContent = `Start ${minutes} minute${minutes > 1 ? 's' : ''}`;
        const entry = state.pfc[canon(state.prefs.pairA, state.prefs.pairB)];
        byId('oBestLine').textContent = entry
          ? `Your best for ${pairText}: ${perMinute(entry.best).toFixed(1)} perfect changes per minute`
          : NBSP;
      } else {
        byId('oIntro').textContent = 'Switch between two chords as fast as you can for one minute. Each clean chord counts.';
        byId('oStart').textContent = 'Start one minute';
        const best = bestFor(state.prefs.pairA, state.prefs.pairB);
        byId('oBestLine').textContent = best != null ? `Your best for ${pairText}: ${best} changes` : NBSP;
      }
    }

    const perMinute = session => session.perfect / session.minutes;

    // Suggested pairs per module, plus your hardest pairs: the lowest share of perfect changes
    // in your last session of a pair, or (before any) your lowest one-minute bests.
    function hardestPairs() {
      const fromPfc = Object.entries(state.pfc)
        .filter(([, entry]) => entry.last && entry.last.total >= PFC_HARDEST_MIN_CHANGES)
        .sort((x, y) => x[1].last.perfect / x[1].last.total - y[1].last.perfect / y[1].last.total)
        .map(([pairKey]) => pairKey);
      const fromMinute = Object.entries(state.minute).sort((x, y) => x[1].best - y[1].best).map(([pairKey]) => pairKey);
      const keys = (fromPfc.length ? fromPfc : fromMinute)
        .map(pairKey => pairKey.split(' ⇄ '))
        .filter(pair => pair.every(key => Music.CHORD_BY_KEY[key]));
      return keys.slice(0, 3);
    }

    function renderSuggestions() {
      const box = byId('oSuggest');
      box.innerHTML = '';
      const groups = PFC_SUGGESTED.map(g => ({ title: g.module, pairs: g.pairs }));
      const hardest = hardestPairs();
      if (hardest.length) groups.unshift({ title: 'Your hardest pairs', pairs: hardest });
      const current = canon(state.prefs.pairA, state.prefs.pairB);
      groups.forEach(group => {
        const row = document.createElement('div');
        row.className = 'pfc-suggest-group';
        const title = document.createElement('span');
        title.className = 'lbl';
        title.textContent = group.title;
        row.appendChild(title);
        const holder = document.createElement('div');
        holder.className = 'chips';
        chips(holder, group.pairs.map(pair => pair.join('|')), id => canon(...id.split('|')) === current, id => {
          const [a, b] = id.split('|');
          state.prefs.pairA = a;
          state.prefs.pairB = b;
          save();
          renderSetup();
        }, id => id.split('|').map(chordLabel).join(' ⇄ '));
        row.appendChild(holder);
        box.appendChild(row);
      });
    }

    const setMode = mode => {
      state.prefs.minuteMode = mode;
      save();
      renderSetup();
    };
    byId('oModeMinute').addEventListener('click', () => setMode('minute'));
    byId('oModePfc').addEventListener('click', () => setMode('pfc'));

    const panel = which => showPanel({ setup: 'oSetup', run: 'oRun', done: 'oDone' }, which);

    // ---- running
    const expectedKey = () => (run.expect ? run.b : run.a);
    const view = createChordView({ notes: byId('oNotes'), status: byId('oStatus'), detail: byId('oDetail') });
    const HIT_SHOWN_MS = 900; // how long "Clean C!" stays in the hint line after a chord counts

    async function start() {
      if (!(await startMic())) return;
      if (run || currentTab !== 'drills') return; // started twice, or left the tab meanwhile
      const pfc = pfcMode();
      const minutes = pfc ? state.prefs.pfcMinutes : 1;
      run = {
        a: state.prefs.pairA,
        b: state.prefs.pairB,
        pfc,
        minutes,
        expect: Math.random() < 0.5 ? 0 : 1, // 0 = waiting for a, 1 = waiting for b
        count: 0,
        judge: strumJudge((chord, result, extra) => { if (run && run.recorder) run.recorder.strum(chord, result, extra); }),
        startAt: performance.now() + COUNTDOWN_MS,
        endAt: performance.now() + (COUNTDOWN_MS + minutes * DRILL_MS),
        lastChange: performance.now() + COUNTDOWN_MS,
        times: {}, // key -> seconds it took to switch to that chord, per change
        // Perfect fast changes: the first chord only starts the clock; every change after it
        // is graded on its first strum.
        grader: Music.createChangeGrader(),
        prevKey: null,      // the last clean chord (null before the first one)
        ringingOnset: null, // its strum, still ringing after the change
        changes: [],        // [{from, to, grade, problems, changeSec, cleanSec}]
        recorder: state.prefs.showDetail ? createSessionRecorder(600) : null, // detection details on
      };
      byId('oCount').textContent = '0';
      byId('oCountLabel').textContent = pfc ? 'changes · 0 perfect' : 'changes';
      byId('oDots').hidden = !pfc;
      renderDots(null, null);
      setChord(expectedKey());
      view.status('Get ready…');
      panel('run');
      run.raf = requestAnimationFrame(draw);
    }

    // Six dots above the diagram for the last judged strum: blue = rings, red = doesn't ring,
    // red with a cross = should be muted but rings, grey = not played (or quiet, as it should).
    function renderDots(result, chord) {
      const { width, left, stringGap } = DIAGRAM;
      const parts = [`<svg viewBox="0 0 ${width} 20" xmlns="${SVGNS}" role="img">`];
      const labels = [];
      for (let string = 0; string < 6; string++) {
        let kind = 'none';
        if (result && chord) {
          const played = result.strings.find(x => x.string === string);
          const muted = (result.muted || []).find(x => x.string === string);
          if (played) kind = played.ok ? 'rings' : 'dead';
          else if (muted && muted.ringing) kind = 'ringing';
        }
        const x = left + string * stringGap;
        parts.push(`<circle class="string-dot ${kind}" cx="${x}" cy="10" r="7"/>`);
        if (kind === 'ringing') {
          parts.push(`<path class="string-cross" d="M${x - 3.5},6.5 L${x + 3.5},13.5 M${x + 3.5},6.5 L${x - 3.5},13.5"/>`);
        }
        const name = Music.STRING_LABELS[string];
        labels.push({ rings: `${name} rings`, dead: `${name} doesn't ring`, ringing: `${name} rings but should be muted`, none: `${name} not played` }[kind]);
      }
      parts.push('</svg>');
      const box = byId('oDots');
      box.innerHTML = parts.join('');
      box.setAttribute('aria-label', 'Last strum: ' + labels.join(', '));
    }

    function setChord(key) {
      if (run && run.recorder) run.recorder.event('chord', { key });
      byId('oNow').textContent = chordName(key);
      byId('oDia').innerHTML = diagram(Music.CHORD_BY_KEY[key]);
      view.setChord(Music.CHORD_BY_KEY[key]);
    }

    // "high E", "A rang", "notes": what needed fixing on the first strum.
    function problemText(problems) {
      const first = (problems || [])[0];
      if (!first) return 'strum again';
      if (first.kind === 'ringing') return `${first.label} rang`;
      return first.label;
    }

    // A chord counted: a big blue "✓ C" pops up over the chord for a moment, the card lights
    // up blue and the hint line says so, then the next chord's prompt comes back.
    function showHit(key, change) {
      const badge = byId('oHit');
      badge.classList.toggle('fixed', Boolean(change && change.grade === 'fixed'));
      if (!change) badge.textContent = `✓ ${chordName(key)}`;
      else if (change.grade === 'perfect') badge.textContent = '✓ Perfect';
      else badge.textContent = `Fixed · ${problemText(change.problems)}`;
      restartAnimation(badge, 'show');
      restartAnimation(byId('oRun'), 'hit');
      restartAnimation(byId('oCount'), 'bump');
      view.status(`Clean ${chordLabel(key)}!`, 'good');
      clearTimeout(run.hitTimer);
      run.hitTimer = setTimeout(() => {
        if (run && byId('oStatus').classList.contains('good')) view.status(STRUM_PROMPT);
      }, HIT_SHOWN_MS);
    }

    function draw() {
      if (!run) return;
      const now = performance.now();
      if (now < run.startAt) {
        byId('oTimer').textContent = 'Ready… ' + Math.ceil((run.startAt - now) / 1000);
      } else {
        byId('oTimer').textContent = Math.max(0, Math.ceil((run.endAt - now) / 1000)) + 's';
        if (!run.started) {
          run.started = true;
          view.status(STRUM_PROMPT);
        }
      }
      if (now >= run.endAt) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'drills') return;
      if (run.recorder) run.recorder.add(frame.samples);
      view.show(frame);
      if (performance.now() < run.startAt || !view.track(frame)) return;
      const key = expectedKey();
      const chord = Music.CHORD_BY_KEY[key];
      const result = run.judge.feed(frame, chord);
      const now = performance.now();
      if (run.pfc && run.prevKey) run.grader.feed(frame.onsetId, result, now);
      if (!result) return;
      view.judged(frame, result);
      if (run.pfc && result.enough && frame.onsetId !== run.ringingOnset) renderDots(result, chord);
      if (result.clean) {
        if (run.recorder) run.recorder.event('clean', { key });
        (run.times[key] = run.times[key] || []).push((now - run.lastChange) / 1000);
        run.lastChange = now;
        let change = null;
        if (run.pfc && run.prevKey) {
          change = { from: run.prevKey, to: key, ...run.grader.clean(now) };
          run.changes.push(change);
        }
        if (run.pfc) {
          run.prevKey = key;
          run.ringingOnset = frame.onsetId;
          run.grader.start(now, frame.onsetId);
        }
        run.count = run.pfc ? run.changes.length : run.count + 1;
        run.expect = 1 - run.expect; // switch to the other chord
        run.judge.reset();
        countCleanChord();
        byId('oCount').textContent = run.count;
        if (run.pfc) {
          const perfect = run.changes.filter(c => c.grade === 'perfect').length;
          byId('oCountLabel').textContent = `change${run.count === 1 ? '' : 's'} · ${perfect} perfect`;
        }
        setChord(expectedKey());
        showHit(key, change);
      }
    }
    Engine.listeners.add(onFrame);

    // ---- results
    function doneLine(isBest, prev) {
      if (isBest && prev != null) return `New best! Previous: ${prev}.`;
      if (prev != null) return `Your best is ${prev}.`;
      return 'First score saved. Beat it next time.';
    }

    function finish() {
      const finished = run;
      halt();
      lastRecorder = finished.recorder ? { recorder: finished.recorder, finished } : null;
      byId('oSave').hidden = !lastRecorder;
      if (finished.pfc) {
        finishPfc(finished);
        Engine.stop();
        return;
      }
      byId('oPfcDone').hidden = true;
      byId('oStats').hidden = false;
      byId('oScoreLabel').textContent = 'changes in one minute';
      const pairKey = canon(finished.a, finished.b);
      const prev = (state.minute[pairKey] || {}).best;
      const isBest = prev == null || finished.count > prev;
      if (isBest) state.minute[pairKey] = { best: finished.count, at: Date.now() };
      recordMinuteDay(pairKey, finished.count);
      addRecent(`One minute ${chordLabel(finished.a)} ⇄ ${chordLabel(finished.b)}: ${finished.count}`);
      save();
      byId('oScore').textContent = finished.count;

      // Both chords come up equally often, so compare by count and by average switch time.
      const perChord = [finished.a, finished.b].map(key => {
        const times = finished.times[key] || [];
        const avg = times.length ? times.reduce((sum, t) => sum + t, 0) / times.length : null;
        return { key, ok: times.length, avg };
      });
      const mostClean = Math.max(1, ...perChord.map(c => c.ok));
      renderChordStats(byId('oStats'), perChord.map(c => ({
        key: c.key,
        ok: c.ok,
        total: mostClean,
        note: c.avg != null ? `${c.ok} clean · ${c.avg.toFixed(1)} s per change` : 'no clean change yet',
        // Faster average switch = better; the count only breaks ties.
        score: c.avg != null ? -c.avg + c.ok * 0.01 : -Infinity,
        tip: c.avg != null
          ? `Practise switching to ${chordLabel(c.key)}: it took you longest.`
          : `Practise switching to ${chordLabel(c.key)}: it didn't come out clean yet.`,
      })));

      byId('oDoneLine').textContent = doneLine(isBest, prev);
      panel('done');
      Engine.stop();
    }

    // ---- perfect fast changes results
    function finishPfc(finished) {
      const summary = Music.pfcSummary(finished.changes);
      const pairKey = canon(finished.a, finished.b);
      const session = { perfect: summary.perfect, total: summary.total, minutes: finished.minutes, at: Date.now() };
      const entry = state.pfc[pairKey] || {};
      const previous = entry.last || null;
      const prevBest = entry.best || null;
      const isBest = summary.total > 0 && (!prevBest || perMinute(session) > perMinute(prevBest));
      if (summary.total > 0) {
        state.pfc[pairKey] = { best: isBest ? session : prevBest, last: session };
        const days = state.pfcDays[pairKey] || (state.pfcDays[pairKey] = {});
        const today = dayStr(new Date());
        if (!days[today] || perMinute(session) > perMinute(days[today])) days[today] = { perfect: session.perfect, total: session.total, minutes: session.minutes };
      }
      const pairText = `${chordLabel(finished.a)} ⇄ ${chordLabel(finished.b)}`;
      addRecent(`Perfect fast changes ${pairText}: ${summary.perfect} of ${summary.total} perfect (${finished.minutes} min)`);
      save();

      byId('oScore').textContent = summary.perfect;
      byId('oScoreLabel').textContent = `perfect change${summary.perfect === 1 ? '' : 's'} in ${finished.minutes} minute${finished.minutes > 1 ? 's' : ''}`;
      byId('oStats').hidden = true;
      byId('oPfcDone').hidden = false;
      byId('oDoneLine').textContent = NBSP;

      if (!summary.total) {
        byId('oPfcLine').textContent = 'No changes yet.';
        byId('oPfcTimes').textContent = 'A change counts once the new chord is clean. Strum slowly and let every string ring.';
        byId('oPfcDirections').innerHTML = '';
        byId('oPfcString').textContent = '';
        byId('oPfcTips').innerHTML = '';
        byId('oPfcCompare').textContent = '';
        panel('done');
        return;
      }
      const share = Math.round(summary.perfectShare * 100);
      byId('oPfcLine').textContent = `${summary.perfect} of ${summary.total} changes perfect on the first strum (${share}%)`;
      byId('oPfcTimes').textContent = `Average change time: ${summary.avgChange.toFixed(1)} s from the last clean chord to the first strum of the next, ${summary.avgClean.toFixed(1)} s until it was clean.`;

      const dirBox = byId('oPfcDirections');
      dirBox.innerHTML = '';
      summary.directions.forEach(d => {
        const row = document.createElement('div');
        row.className = 'pfc-direction';
        const name = document.createElement('span');
        name.textContent = `${chordLabel(d.from)} → ${chordLabel(d.to)}`;
        const text = document.createElement('span');
        text.textContent = `${d.avgChange.toFixed(1)} s · ${d.perfect} of ${d.count} perfect`;
        row.append(name, text);
        dirBox.appendChild(row);
      });

      const worst = summary.worstString;
      let stringText = '';
      if (worst && worst.kind === 'ringing') stringText = `Most fixes: the ${worst.label} string rang in ${chordLabel(worst.chord)} although it should be muted (${worst.count}×).`;
      else if (worst && worst.kind === 'notes') stringText = `Most fixes: ${chordLabel(worst.chord)} didn't sound like the chord on the first strum (${worst.count}×).`;
      else if (worst) stringText = `Most fixes: the ${worst.label} string in ${chordLabel(worst.chord)} didn't ring (${worst.count}×).`;
      else stringText = 'Every change was perfect on the first strum.';
      byId('oPfcString').textContent = stringText;

      const tips = summary.tips.length ? summary.tips
        : [summary.perfectShare >= 0.8 ? 'Most changes were perfect: try changing a little faster next time.' : 'Keep going: strum slowly, and only once the whole shape is in place.'];
      renderFindings(byId('oPfcTips'), tips.map(text => ({ text })));

      let compare = `${perMinute(session).toFixed(1)} perfect changes per minute.`;
      if (previous) {
        const prevShare = Math.round(100 * previous.perfect / Math.max(1, previous.total));
        compare += ` Last time on this pair: ${perMinute(previous).toFixed(1)} per minute, ${prevShare}% perfect.`;
      }
      if (isBest && prevBest) compare += ' New best!';
      else if (prevBest && !isBest) compare += ` Your best: ${perMinute(prevBest).toFixed(1)} per minute.`;
      else if (!prevBest) compare += ' First session on this pair saved.';
      byId('oPfcCompare').textContent = compare;
      panel('done');
    }

    // Ends the drill in progress: timer off, nothing saved, screens unchanged.
    function halt() {
      if (!run) return;
      cancelAnimationFrame(run.raf);
      clearTimeout(run.hitTimer);
      run = null;
    }

    // Stops the drill without saving. toSetup = false: stop quietly (tab change, page
    // hidden): back to the setup screen only if the drill was visibly running, so a results
    // screen is left alone.
    function stop(toSetup = true) {
      const wasRunning = !byId('oRun').hidden;
      halt();
      if (toSetup || wasRunning) {
        panel('setup');
        renderSetup();
      }
    }

    byId('oStart').addEventListener('click', start);
    byId('oStop').addEventListener('click', () => {
      stop(true);
      Engine.stop();
    });
    byId('oAgain').addEventListener('click', () => {
      panel('setup');
      renderSetup();
    });
    let lastRecorder = null; // the finished drill's session recording (detection details on)
    byId('oSave').addEventListener('click', () => {
      if (!lastRecorder) return;
      const { recorder, finished } = lastRecorder;
      recorder.save(finished.pfc ? 'pfc' : 'minute', [finished.a, finished.b], { mode: finished.pfc ? 'pfc' : 'minute', changes: finished.changes });
    });
    renderSetup();
    return { stop, renderSetup, testRun: () => run }; // testRun: for the test harness only
  })();

  // ===================================================================== songs
  // Your own songs as chords per bar: list, import, text editor, and a play-along with the
  // metronome that checks every chord and one down-strum per beat, like the metronome drill.
  // The text format and all rules are in songs.js. Riffs (tab) are practised note by note: the
  // app waits until each note is played right (riffs.js).
  const SongBook = (() => {
    const RUNS_KEPT = 50;          // play-alongs remembered per song
    const STOP_MIN_CHORDS = 4;     // stopping after this many chords still shows a summary
    const TIMES_CHOICES = [1, 2, 4, 8];
    const BAR_ROWS_SHOWN = 3;      // rows of bars on screen while playing along: before, now, next
    const TAB_ROWS_SHOWN = 2;      // rows of tab on screen while practising a riff: now, next
    // Songs (chords to play along to) and riffs (tab to learn) have a section each, with the
    // same screens. A song with both is in both lists, each showing its own part.
    let shelf = 'songs';           // 'songs' or 'riffs'
    let run = null;                // the play-along in progress, or null
    let riffRun = null;            // the riff practice in progress, or null
    let openId = null;             // the song on screen
    let editId = null;             // the song being edited (null = adding)
    let picked = [];               // names of the sections to play; none = the whole song
    let importSongs = [];          // new and changed songs of the file being imported
    const feedback = createTimingFeedback(byId('gFeedback'), byId('gMeter'));

    const panel = which => {
      showPanel({
        list: 'gList', song: 'gSong', edit: 'gEdit', import: 'gImport', run: 'gRun', done: 'gDone', riff: 'gRiff', riffDone: 'gRiffDone',
      }, which);
      recording.showButton(!['list', 'edit', 'import'].includes(which));
    };
    // One recording per song or riff played, see tools/chord_replay.js and
    // tools/riff_replay.js.
    const recording = createRollingRecording(byId('gSave'), {
      kind: 'songs', mode: 'songs',
      keys: () => [openId],
      asked: () => askedNow(),
    });
    // The song or riff being played, for the recording. No chord is asked for until it starts.
    function askedNow() {
      const what = run
        ? ['song', { song: run.song.id, bpm: run.bpm, capo: run.song.capo, beats: run.beats, part: run.part, startsIn: run.start - Engine.ctx.currentTime }]
        : ['riff', { song: riffRun.song.id, name: riffRun.name, midis: riffRun.midis, lengths: riffRun.parts.map(({ from, to }) => to - from), index: riffRun.index }];
      return [what, ['chord', { key: null }]];
    }
    const readSong = id => (Songs.scale(id) ? Songs.scaleSong(id) : Songs.parseSongs(state.songs[id].text)[0]);
    const isOn = (which, song) => (which === 'riffs' ? Songs.songRiffs(song) : Songs.songParts(song)).length > 0;
    const WHOLE_SONG = 'Whole song';
    const word = () => (shelf === 'riffs' ? 'riff' : 'song');
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const percent = (n, of) => Math.round(100 * n / Math.max(1, of));
    const slotLabel = key => (key ? chordLabel(key) : '–');

    // Adds the song, or replaces the text of the one with this id (its history stays).
    function store(id, text) {
      state.songs[id] = { ...state.songs[id], text: Songs.withId(text, id), at: Date.now() };
    }

    // ---- list
    function renderList() {
      const list = byId('gSongs');
      list.innerHTML = '';
      const songs = Object.keys(state.songs).map(readSong).filter(song => isOn(shelf, song))
        .sort((a, b) => a.title.localeCompare(b.title));
      const addRow = (box, song, facts) => {
        const button = element('button', 'song-row');
        button.type = 'button';
        button.append(
          element('span', 'song-title', song.title),
          element('span', 'song-sub', [...facts, lastText(song.id)].filter(Boolean).join(' · ')));
        button.addEventListener('click', () => openSong(song.id));
        box.appendChild(button);
      };
      songs.forEach(song => addRow(list, song, [song.artist, `${song.bpm} BPM`]));
      byId('gScalesBox').hidden = shelf !== 'riffs';
      byId('gScales').innerHTML = '';
      Songs.SCALES.forEach(({ id }) => addRow(byId('gScales'), readSong(id), []));
      byId('gEmpty').hidden = songs.length > 0;
    }

    // Rounds of a riff played in total; counted while playing, so stopped ones are in too.
    const riffRounds = (id, name) => Riffs.roundsPlayed(state.riffRounds[id], state.riffRuns[id], name);
    const totalText = rounds => (rounds ? `Played ${count(rounds, 'time')} in total.` : 'Not played yet.');
    const playedText = rounds => (rounds ? `played ${count(rounds, 'time')}` : 'not played yet');

    function lastText(id) {
      const last = (state.songRuns[id] || []).slice(-1)[0];
      if (shelf === 'riffs') {
        const riffs = Songs.songRiffs(readSong(id));
        const total = riffs.reduce((sum, { name }) => sum + riffRounds(id, name), 0);
        return riffs.length > 1 && total ? `${count(total, 'section')} played` : playedText(total);
      }
      return last ? `last: ${percent(last.clean, last.total)}% clean` : 'not played yet';
    }

    function showList() {
      openId = null;
      renderList();
      panel('list');
    }

    // Section picked: its list, unless it was open already (then the screen stays as it is).
    // Something being typed or imported stays open too.
    function show(which) {
      if (which !== shelf) {
        stop();
        shelf = which;
        const riffs = shelf === 'riffs';
        byId('gEmptyText').textContent = riffs
          ? 'No riffs of your own yet. Import a file, paste a tab, or start with a short example.'
          : 'No songs yet. Import a file, type one in, or start with two short examples.';
        byId('gExamples').textContent = riffs ? 'Add the example' : 'Add the examples';
        byId('gAdd').textContent = riffs ? 'Type or paste a tab' : 'Type or paste a song';
        byId('gImportOpen').textContent = riffs ? 'Import riffs' : 'Import songs';
        byId('gBack').textContent = riffs ? '‹ Riffs' : '‹ Songs';
        // What to play: below the chords, but above the tabs, which can be very long.
        if (riffs) byId('gSheet').before(byId('gPlayBox'));
        else byId('gSheet').after(byId('gPlayBox'));
        byId('gRiffPlay').hidden = !riffs;
        byId('gChordPlay').hidden = riffs;
        if (byId('gEdit').hidden && byId('gImport').hidden) showList();
      }
      render();
    }

    byId('gExamples').addEventListener('click', () => {
      Songs.parseSongs(Songs.EXAMPLES).filter(song => isOn(shelf, song)).forEach(song => store(song.id, song.text));
      save();
      showList();
    });

    // ---- one song: its chords, what to play, tempo
    function openSong(id) {
      if (id !== openId) {
        picked = [];
        recording.startOver();
      }
      const song = readSong(id);
      if (!isOn(shelf, song)) setSeg(shelf === 'riffs' ? 'songs' : 'riffs'); // saved under the other section
      openId = id;
      const both = isOn('songs', song) && isOn('riffs', song);
      byId('gDelete').textContent = both ? 'Delete this song and its riff' : `Delete this ${word()}`;
      byId('gDeleteText').textContent = `${byId('gDelete').textContent}, with all results?`;
      byId('gDeleteConfirm').hidden = true;
      renderSong();
      panel('song');
      window.scrollTo(0, 0);
    }

    const practiceBpm = song => (state.songs[song.id] || song).bpm || song.bpm;

    // The sections to choose from on this shelf, and the chosen ones, in song order:
    // [{ index, name }]; none chosen means the whole song.
    const partsOf = song => (shelf === 'riffs' ? Songs.songRiffs(song) : Songs.songParts(song));
    const chosenParts = song => partsOf(song).filter(({ name }) => picked.includes(name));
    // What is played, as saved with the results: "Verse", "Intro + Verse", or null for the whole song.
    const partName = song => chosenParts(song).map(({ name }) => name).join(' + ') || null;

    function slotsToPlay(song) {
      const chosen = chosenParts(song);
      return Songs.songSlots(song, { parts: chosen.length ? chosen.map(({ index }) => index) : null, times: state.prefs.songTimes });
    }

    // One bar as a box: every chord as wide as it lasts, with a dot per beat under its name.
    // Returns { el, cells: [{ el, dots }] }, one cell per chord.
    function barBox(bar) {
      const el = element('div', 'song-bar');
      const cells = bar.map(({ key, beats }) => {
        const cell = element('div', beats === 1 ? 'song-cell short' : 'song-cell');
        cell.style.flexGrow = beats;
        const dotRow = element('span', 'song-dots');
        const dots = Array.from({ length: beats }, () => dotRow.appendChild(element('i')));
        cell.append(element('span', 'song-cell-name', slotLabel(key)), dotRow);
        el.appendChild(cell);
        return { el: cell, dots };
      });
      return { el, cells };
    }

    // Bars per row: four like a chord chart, or two when bars are shared by several chords.
    const barsPerRow = song => (song.sections.some(({ bars }) => bars.some(bar => bar.length > 1)) ? 2 : 4);

    function renderSong() {
      const song = readSong(openId);
      byId('gTitle').textContent = song.title;
      byId('gArtist').textContent = song.artist;
      byId('gArtist').hidden = !song.artist;
      const scale = Songs.scale(song.id);
      byId('gEditOpen').hidden = byId('gDelete').hidden = !!scale;
      const facts = [`${song.time} time`, `song tempo ${song.bpm} BPM`];
      if (song.pattern && shelf === 'songs') facts.push(`strumming pattern ${Strum.patternLabel(song.pattern)}`);
      byId('gFacts').textContent = scale ? scale.tip : facts.join(' · ');
      byId('gCapo').hidden = !song.capo;
      byId('gCapo').textContent = `Capo on fret ${song.capo}. The chord shapes are counted from the capo.`;

      const sheet = byId('gSheet');
      sheet.innerHTML = '';
      const shown = new Set();
      song.sections.filter(section => Boolean(section.riff) === (shelf === 'riffs')).forEach(section => {
        if (section.riff && shown.has(section.riff)) return; // each riff once; the whole song plays its repeats
        const row = element('div', 'song-section');
        row.appendChild(element('span', 'song-section-name', section.name + (section.repeat > 1 ? ` ×${section.repeat}` : '')));
        if (shown.has(section.bars)) {
          row.appendChild(element('span', 'fine', 'as before'));
        } else if (section.riff) {
          const tab = element('div', 'tab');
          drawTab(tab, section.riff);
          const learn = element('button', 'btn primary', `Learn: ${section.name}`);
          learn.type = 'button';
          learn.addEventListener('click', () => startRiff(section.name, [section]));
          const total = riffRounds(song.id, section.name);
          row.append(tab, element('p', 'fine', totalText(total)), learn);
          shown.add(section.riff);
        } else {
          const bars = element('div', `song-bars per-${barsPerRow(song)}`);
          section.bars.forEach(bar => bars.appendChild(barBox(bar).el));
          row.appendChild(bars);
          shown.add(section.bars);
        }
        sheet.appendChild(row);
      });

      const riffs = shelf === 'riffs';
      const parts = partsOf(song);
      byId('gPlayBox').hidden = riffs && parts.length < 2;
      byId('gPartsBox').hidden = parts.length < 2;
      const WHOLE = '';
      chips(byId('gParts'), [WHOLE, ...parts.map(p => p.name)], name => (name === WHOLE ? !partName(song) : picked.includes(name)), name => {
        if (name === WHOLE) picked = [];
        else picked = picked.includes(name) ? picked.filter(other => other !== name) : [...picked, name];
        renderSong();
      }, name => name || WHOLE_SONG);
      const chosen = chosenParts(song).map(({ name }) => name);
      byId('gPartsLine').textContent = chosen.length > 1 ? `Plays ${chosen.join(', then ')}.`
        : chosen.length ? `Plays only ${chosen[0]}. Tap more sections to add them.`
          : riffs ? `Plays ${count(Songs.riffOrder(song).length, 'section')} one after another, as written in the song. Tap one or more sections to play only those.`
            : 'Plays the whole song with all repeats. Tap one or more sections to play only those.';
      if (riffs) {
        byId('gRiffStart').textContent = chosen.length > 1 ? 'Play these sections' : chosen.length ? `Play ${chosen[0]}` : 'Play the whole song';
        byId('gRiffTotal').textContent = totalText(riffRounds(song.id, partName(song) || WHOLE_SONG));
        return;
      }

      byId('gBpm').textContent = practiceBpm(song);
      byId('gTimes').value = String(state.prefs.songTimes);
      const seconds = Songs.totalBeats(slotsToPlay(song)) * 60 / practiceBpm(song);
      const last = lastRun(song.id, partName(song));
      byId('gLastLine').textContent = `Takes ${Songs.clockText(seconds)}.` + (last ? ` Last time: ${last.clean} of ${last.total} chords clean at ${last.bpm} BPM.` : '');
    }

    // The latest play-along of the same part of a song (named as by partName).
    function lastRun(id, part) {
      return (state.songRuns[id] || []).filter(r => (r.part || null) === part).pop() || null;
    }

    byId('gRiffStart').addEventListener('click', () => {
      const song = readSong(openId);
      const chosen = chosenParts(song);
      startRiff(partName(song) || WHOLE_SONG, Songs.riffOrder(song, chosen.length ? chosen.map(({ index }) => index) : null), !chosen.length);
    });
    byId('gTimes').append(...TIMES_CHOICES.map(n => element('option', '', String(n))));
    byId('gTimes').addEventListener('change', e => {
      state.prefs.songTimes = +e.target.value;
      save();
      renderSong();
    });
    document.querySelectorAll('[data-gbpm]').forEach(button => button.addEventListener('click', () => {
      state.songs[openId].bpm = clamp(practiceBpm(readSong(openId)) + +button.dataset.gbpm, Songs.MIN_BPM, Songs.MAX_BPM);
      save();
      renderSong();
    }));
    byId('gBack').addEventListener('click', showList);
    byId('gDelete').addEventListener('click', () => { byId('gDeleteConfirm').hidden = false; });
    byId('gDeleteNo').addEventListener('click', () => { byId('gDeleteConfirm').hidden = true; });
    byId('gDeleteYes').addEventListener('click', () => {
      delete state.songs[openId];
      delete state.songRuns[openId];
      delete state.riffRuns[openId];
      delete state.riffRounds[openId];
      save();
      showList();
    });

    // ---- text editor (add or change a song)
    function openEditor(id) {
      editId = id;
      byId('gEditTitle').textContent = `${id ? 'Edit' : 'Add a'} ${word()}`;
      byId('gText').value = id ? state.songs[id].text : '';
      byId('gText').defaultValue = byId('gText').value; // to notice unsaved changes, see goUp
      checkText();
      panel('edit');
      window.scrollTo(0, 0);
    }

    // Reads the text and shows what's wrong with it, or what it holds. Returns the songs if
    // they can be saved, else null.
    function checkText() {
      const songs = Songs.parseSongs(byId('gText').value);
      const messages = songs.flatMap(song => song.errors.map(error => `Line ${error.line}: ${error.message}`));
      if (editId && songs.length > 1) messages.push('There are two "title:" lines. Add the second song on its own.');
      const box = byId('gCheck');
      box.innerHTML = '';
      const empty = !songs.length;
      box.className = 'song-check' + (messages.length ? ' bad' : empty ? '' : ' good');
      if (empty) box.appendChild(element('p', '', 'Type or paste a song.'));
      messages.forEach(message => box.appendChild(element('p', '', message)));
      if (!messages.length) {
        songs.forEach(song => {
          const bars = song.sections.reduce((sum, section) => sum + section.bars.length * section.repeat, 0);
          const replaces = !editId && state.songs[song.id] ? ' Replaces the version you already have.' : '';
          box.appendChild(element('p', '', `✓ ${song.title}: ${[bars && count(bars, 'bar'), ...Songs.songRiffs(song).map(({ name, riff }) => `${name} with ${count(riff.notes.length, 'note')}`)].filter(Boolean).join(', ')}.${song.ignored ? ` Left out ${count(song.ignored, 'line')} that ${song.ignored === 1 ? "isn't" : "aren't"} tab.` : ''}${replaces}`));
        });
      }
      const ok = !messages.length && !empty;
      byId('gSaveText').disabled = !ok;
      return ok ? songs : null;
    }

    byId('gText').addEventListener('input', checkText);
    byId('gAdd').addEventListener('click', () => openEditor(null));
    byId('gEditOpen').addEventListener('click', () => openEditor(openId));
    byId('gCancelText').addEventListener('click', () => (editId ? openSong(editId) : showList()));
    byId('gSaveText').addEventListener('click', () => {
      const songs = checkText();
      if (!songs) return;
      songs.forEach(song => store(editId || song.id, song.text));
      save();
      if (songs.length === 1) openSong(editId || songs[0].id);
      else showList();
    });

    // ---- import a file
    byId('gImportOpen').addEventListener('click', () => byId('gFile').click());
    byId('gFile').addEventListener('change', async e => {
      const file = e.target.files[0];
      e.target.value = ''; // so the same file can be picked again
      if (file) showImport(await file.text());
    });

    function showImport(text) {
      if (Songs.readBackup(text, defaults())) {
        toast('That is a backup of the whole app. Restore it under Progress → Settings.', 5000);
        return;
      }
      const plan = Songs.planImport(state.songs, Songs.parseSongs(text));
      importSongs = [...plan.added, ...plan.changed];
      const box = byId('gImportPlan');
      box.innerHTML = '';
      const group = (heading, songs, className, describe = song => song.title) => {
        if (!songs.length) return;
        const section = element('div', 'import-group ' + className);
        section.appendChild(element('div', 'stats-head', `${heading} (${songs.length})`));
        songs.forEach(song => section.appendChild(element('p', '', describe(song))));
        box.appendChild(section);
      };
      group('New', plan.added, 'good');
      group('Changed: replaces your version', plan.changed, 'good');
      group('Already up to date', plan.same, '');
      group('Skipped: has mistakes', plan.broken, 'bad', song => `${song.title}, line ${song.errors[0].line}: ${song.errors[0].message}`);
      if (!box.children.length) box.appendChild(element('p', '', 'No songs or riffs found in this file.'));
      byId('gImportYes').hidden = !importSongs.length;
      byId('gImportYes').textContent = `Import ${importSongs.length === 1 ? 'it' : `all ${importSongs.length}`}`;
      byId('gImportNo').textContent = importSongs.length ? 'Cancel' : 'Back';
      panel('import');
      window.scrollTo(0, 0);
    }
    byId('gImportNo').addEventListener('click', showList);
    byId('gImportYes').addEventListener('click', () => {
      importSongs.forEach(song => store(song.id, song.text));
      save();
      const songs = importSongs.filter(song => isOn('songs', song)).length;
      const riffs = importSongs.filter(song => isOn('riffs', song)).length;
      toast(`Imported: ${[songs && count(songs, 'song'), riffs && count(riffs, 'riff')].filter(Boolean).join(' and ')}.`);
      showList();
      if (!(shelf === 'riffs' ? riffs : songs)) setSeg(shelf === 'riffs' ? 'songs' : 'riffs'); // show what came in
    });

    // ---- play-along
    async function start() {
      if (!(await startMic())) return;
      if (run || currentTab !== 'drills' || byId('gSong').hidden) return; // started twice, or left meanwhile
      const ctx = Engine.ctx;
      const song = readSong(openId);
      const slots = slotsToPlay(song);
      const bpm = practiceBpm(song);
      const beatDur = 60 / bpm;
      const countIn = song.beats === 3 ? 6 : 4; // whole bars, and enough clicks to measure the delay
      const chords = {}; // key -> the chord as the judge should hear it (capo)
      slots.forEach(({ key }) => { if (key) chords[key] = Songs.withCapo(Music.CHORD_BY_KEY[key], song.capo); });
      run = {
        song, slots, bpm, beatDur, countIn,
        part: partName(song),
        beats: song.beats,
        totalBeats: Songs.totalBeats(slots),
        t0: ctx.currentTime + 0.35,        // AudioContext time of the first count-in click
        shown: null,                       // slot on screen
        rows: [],                          // rows of bars: { el, slots }, see drawBars
        boxes: {},                         // slot -> its cell in the bars, see barBox
        changeAt: 0,                       // beat of the next different chord (or the end)
        shownBeat: null,
      };
      run.start = run.t0 + countIn * beatDur;
      drawBars();
      run.slotJudge = Music.createSlotJudge({ slots, chords, start: run.start, beatDur, judge: strumJudge(recording.strum) });
      const onTime = Music.drillOnTimeWindow(beatDur);
      run.strumTimer = startStrumTimer({ ...run, slotLength: beatDur, expects: Songs.expectedStrums(slots), onTime });
      recording.startOver();
      feedback.reset(beatDur, onTime);

      byId('gBeatDots').innerHTML = '';
      for (let i = 0; i < run.beats; i++) byId('gBeatDots').appendChild(element('div', 'beat' + (i === 0 ? ' first' : '')));
      byId('gRunPattern').hidden = !song.pattern;
      byId('gRunPattern').textContent = song.pattern ? `Song pattern: ${Strum.patternLabel(song.pattern)} (strum once per beat here)` : '';
      byId('gRunCapo').hidden = !song.capo;
      byId('gRunCapo').textContent = `Capo on fret ${song.capo}`;
      run.clickTimer = startClicks({ ...run, total: countIn + run.totalBeats });
      panel('run');
      byId('gRun').scrollIntoView(); // past the header, so the bars and the timing fit on a phone
      run.raf = requestAnimationFrame(draw);
    }

    function draw() {
      if (!run) return;
      const now = Engine.ctx.currentTime;
      const beat = (heardTime(run.strumTimer.soundDelay) - run.start) / run.beatDur; // follows the clicks you hear
      const slot = Math.min(Music.slotAt(run.slots, beat), run.slots.length - 1);
      if (slot !== run.shown) {
        run.shown = slot;
        showSlot(slot);
      }
      if (Math.floor(beat) !== run.shownBeat) {
        run.shownBeat = Math.floor(beat);
        showBeat(run.shownBeat);
      }
      if (beat < 0) byId('gPlace').textContent = `Get ready… ${clamp(Math.ceil(-beat), 1, run.countIn)}`;
      // During the count-in the beats count up to whole bars, so the same formula fits.
      const beatInBar = Math.floor(Math.max(0, beat + run.countIn)) % run.beats;
      [...byId('gBeatDots').children].forEach((dot, i) => dot.classList.toggle('on', i === beatInBar));

      run.strumTimer.judge(now);
      feedback.update(run.strumTimer.timing);

      // Chords whose time is over without a clean strum.
      run.slotJudge.close(now, chordDelay(run.strumTimer)).forEach(showResult);
      if (run.slotJudge.slotOfSound(now, chordDelay(run.strumTimer)) >= run.slots.length) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    // Songs and riffs: shows the rows around the current one, see Songs.rowsInView.
    function showRows(rows, current, before, shown) {
      const { first, end } = Songs.rowsInView(rows.length, current, before, shown);
      rows.forEach((el, i) => el.classList.toggle('off', i < first || i >= end));
    }

    // All bars of the run, section by section. showSlot shows the rows around the current bar.
    function drawBars() {
      const perRow = barsPerRow(run.song);
      const container = byId('gResults');
      container.innerHTML = '';
      run.rows = Songs.barRows(run.slots, run.beats, perRow).map(({ section, bars }) => {
        const el = element('div', 'bar-row');
        if (section) el.appendChild(element('div', 'bar-row-name', section));
        const grid = element('div', `song-bars per-${perRow}`);
        bars.forEach(slots => {
          const bar = barBox(slots.map(s => run.slots[s]));
          grid.appendChild(bar.el);
          bar.cells.forEach((cell, i) => { run.boxes[slots[i]] = cell; });
        });
        el.appendChild(grid);
        container.appendChild(el);
        return { el, slots: bars.flat() };
      });
    }

    // The current chord, the next one, and the bars around it with their results.
    // slot -1 = count-in (shows the first chord).
    function showSlot(slot) {
      const index = Math.max(0, slot);
      const current = run.slots[index];
      if (slot >= 0) byId('gPlace').textContent = `${current.section} · bar ${current.bar} of ${current.bars}`;
      byId('gNow').textContent = current.key ? chordName(current.key) : 'Rest';
      byId('gNowDia').innerHTML = current.key ? diagram(Music.CHORD_BY_KEY[current.key]) : '';

      const stretch = Songs.chordStretch(run.slots, index);
      byId('gNowLength').textContent = `for ${Songs.lengthText(stretch.beats, run.beats)}`;
      const next = Songs.nextChange(run.slots, index);
      if (!next) byId('gNext').textContent = 'End';
      else byId('gNext').textContent = next.slot.key ? chordName(next.slot.key) : 'Rest';
      byId('gNextLength').textContent = next ? `for ${Songs.lengthText(next.beats, run.beats)}` : '';
      byId('gNextDia').innerHTML = next && next.slot.key ? diagram(Music.CHORD_BY_KEY[next.slot.key]) : '';
      run.changeAt = stretch.start + stretch.beats;

      // Three rows at a time: the one before, this one and the next, so the next bar always
      // shows, also when it belongs to the next section.
      const row = run.rows.findIndex(({ slots }) => slots.includes(index));
      showRows(run.rows.map(({ el }) => el), row, 1, BAR_ROWS_SHOWN);
      Object.entries(run.boxes).forEach(([s, { el }]) => el.classList.toggle('cur', +s === slot));
    }

    // Every beat: how long until the next chord, and the dot of this beat in the bars.
    function showBeat(beat) {
      const left = run.changeAt - Math.max(0, beat);
      byId('gNextLabel').textContent = run.changeAt >= run.totalBeats || left <= 0 ? 'Next' : `Next, in ${left} ${left === 1 ? 'beat' : 'beats'}`;
      Object.entries(run.boxes).forEach(([s, { dots }]) => dots.forEach((dot, i) => dot.classList.toggle('on', run.slots[s].start + i === beat)));
    }

    // Colours the slot's chord in the bars, once it is judged.
    function showResult(slot) {
      const result = run.slotJudge.results[slot];
      if (result !== null) run.boxes[slot].el.classList.add(result ? 'ok' : 'miss');
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'drills') return;
      if (frame.samples) {
        // Strumming on through a rest or between the beats isn't a mistake here.
        hearStrums(run.strumTimer, frame.samples).strums.filter(strum => strum.result !== 'extra')
          .forEach(({ result, offset }) => feedback.show(result, offset));
      }
      recording.add(frame.samples);
      const clean = hearChords(run.slotJudge, frame, chordDelay(run.strumTimer), recording);
      if (clean != null) showResult(clean);
    }
    Engine.listeners.add(onFrame);

    // ---- results. stopped: the player ended it early; only the part played counts, and it
    // isn't kept for comparison.
    function finish(stopped = false) {
      const over = clamp(run.slotJudge.slotOfSound(Engine.ctx.currentTime, chordDelay(run.strumTimer)), 0, run.slots.length);
      run.strumTimer.judge(stopped ? Engine.ctx.currentTime : Infinity);
      const finished = run;
      halt();
      const { song, bpm } = finished;
      const slots = finished.slots.slice(0, over);
      const summary = Songs.songSummary({ slots, results: finished.slotJudge.results, strums: finished.strumTimer.timing.slots });
      const previous = lastRun(song.id, finished.part);
      if (!stopped) {
        const runs = state.songRuns[song.id] || (state.songRuns[song.id] = []);
        runs.push({ at: Date.now(), bpm, part: finished.part, clean: summary.clean, total: summary.total, onTime: summary.onTime, strums: summary.strums });
        runs.splice(0, runs.length - RUNS_KEPT);
        addRecent(`${song.title}${finished.part ? ` (${finished.part})` : ''} @ ${bpm} BPM: ${percent(summary.clean, summary.total)}% clean, ${percent(summary.onTime, summary.strums)}% on time`);
      }
      save();
      renderDone(summary, finished, previous, stopped);
      panel('done');
      Engine.stop(); // the song is over; after panel(), or stopSessions would reopen the song
      window.scrollTo(0, 0);
    }

    function renderDone(summary, { song, bpm, part: played, slotJudge: { results }, slots }, previous, stopped) {
      byId('gDoneTitle').textContent = `${song.title}${played ? `: ${played}` : ''}${stopped ? ' (stopped early)' : ''}`;
      byId('gScore').textContent = percent(summary.clean, summary.total);
      byId('gDoneLine').textContent = `${summary.clean} of ${summary.total} chords clean at ${bpm} BPM.`;
      byId('gTimingLine').textContent = summary.heard
        ? `${summary.onTime} of ${summary.strums} strums on time (${percent(summary.onTime, summary.strums)}%).`
        : 'No strums were heard on the beats. Strum a little firmer, and keep the phone close to the guitar.';
      const now = percent(summary.clean, summary.total);
      const before = previous && percent(previous.clean, previous.total);
      let compare = '';
      if (previous && !stopped) {
        compare = `Last time: ${before}% clean at ${previous.bpm} BPM. `;
        if (now > before) compare += 'Better this time!';
        else if (now === before) compare += bpm > previous.bpm ? 'The same, but faster!' : 'The same as last time.';
        else compare += bpm > previous.bpm ? 'You played faster this time.' : 'A bit less this time.';
      }
      byId('gCompare').textContent = compare;
      byId('gCompare').hidden = !compare;

      const sections = byId('gSections');
      sections.innerHTML = '';
      if (summary.sections.length > 1) {
        sections.appendChild(element('div', 'stats-head', 'Per section'));
        summary.sections.forEach(section => {
          sections.appendChild(statRow(section.name, section.clean, section.total, `${section.clean} of ${section.total} clean`));
        });
        if (summary.weakest) sections.appendChild(element('p', 'fine stat-tip', `Your weakest section: ${summary.weakest.name}. Play it on its own a few times.`));
      }

      renderFindings(byId('gTips'), summary.tips);

      const judged = slots.map((slot, i) => ({ key: slot.key, ok: results[i] })).filter(({ key, ok }) => key && ok !== null);
      renderChordStats(byId('gStats'), countPerChord(judged.map(p => p.key), judged.map(p => p.ok))
        .map(p => ({ ...p, note: `${p.ok} of ${p.total} clean` })));
    }

    // ---- riffs: the tab waits for each note
    // Both drawings show all six strings with the high E on top, as in tab books.
    const VIEW_WIDTH = 320;
    const LABEL_WIDTH = 20;
    const STRING_NAMES = Music.STRINGS.map(string => string.name);
    const svgLine = (x1, y1, x2, y2, className) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
    const svgText = (x, y, text, className) => `<text x="${x}" y="${y}" class="${className}">${text}</text>`;

    // Draws the tab, one .tab-line per row (see Riffs.tabLayout). Returns the notes' elements
    // in playing order, each with .row = the row it is in.
    function drawTab(container, riff) {
      const several = Riffs.hasTogether(riff); // notes above each other: smaller, so they don't overlap
      const GAP = 19, NOTE = several ? 9 : 10.5;
      const rows = Riffs.tabLayout(riff);
      const top = riff.timed ? 34 : 14;
      const height = top + 5 * GAP + 13;
      const yOf = string => top + (5 - string) * GAP;
      const xOf = x => LABEL_WIDTH + 4 + x * (VIEW_WIDTH - LABEL_WIDTH - 10);
      const right = VIEW_WIDTH - 2;
      container.innerHTML = rows.map(row => {
        const strings = STRING_NAMES.map((name, string) =>
          svgText(8, yOf(string) + 5, name, 'tab-name') + svgLine(LABEL_WIDTH, yOf(string), right, yOf(string), 'tab-string')).join('');
        const edges = (row.bar ? svgLine(LABEL_WIDTH, yOf(5), LABEL_WIDTH, yOf(0), 'tab-bar') : '') + (row.end ? svgLine(right, yOf(5), right, yOf(0), 'tab-bar') : '');
        const counts = row.counts.map(({ x, text }) => svgText(xOf(x), 14, text, text === '&' ? 'tab-count' : 'tab-count beat')).join('');
        const notes = row.notes.map(({ index, x }) => {
          const { string, fret } = riff.notes[index];
          return `<g class="tab-note" data-index="${index}"><circle cx="${xOf(x)}" cy="${yOf(string)}" r="${NOTE}"/>${svgText(xOf(x), yOf(string) + 5, fret, '')}</g>`;
        }).join('');
        return `<svg class="tab-line${several ? ' several' : ''}" viewBox="0 0 ${VIEW_WIDTH} ${height}" aria-hidden="true">${counts}${strings}${edges}${notes}</svg>`;
      }).join('');
      const elements = [];
      [...container.children].forEach((line, r) => line.querySelectorAll('.tab-note').forEach(el => {
        elements[+el.dataset.index] = Object.assign(el, { row: r });
      }));
      return elements;
    }

    // The neck with every place the riff uses (grey), the notes to play now (orange, with their
    // fret) and the ones after them (orange ring). Low frets are on the left.
    function drawNeck(container, notes, now, next) {
      const GAP = 17, TOP = 10;
      const { from, to } = Riffs.fretRange(notes);
      const left = LABEL_WIDTH + 20; // room for open strings
      const width = (VIEW_WIDTH - 4 - left) / (to - from + 1);
      const yOf = string => TOP + (5 - string) * GAP;
      const xOf = fret => (fret ? left + (fret - from + 0.5) * width : LABEL_WIDTH + 7);
      const parts = [];
      for (let fret = from; fret <= to; fret++) {
        const x = left + (fret - from + 1) * width;
        parts.push(svgLine(x, yOf(5), x, yOf(0), 'neck-fret'));
        // On a long stretch of neck only the frets with markers get a number.
        if (to - from < 12 || [3, 5, 7, 9, 12, 15, 17, 19, 21, 24].includes(fret)) parts.push(svgText(xOf(fret), TOP + 5 * GAP + 21, fret, 'neck-number'));
      }
      parts.push(svgLine(left, yOf(5), left, yOf(0), from === 1 ? 'neck-nut' : 'neck-fret'));
      STRING_NAMES.forEach((name, string) => {
        parts.push(svgText(6, yOf(string) + 5, name, 'tab-name'), svgLine(left, yOf(string), VIEW_WIDTH - 4, yOf(string), 'tab-string'));
      });
      const dot = (note, className, radius) => `<circle cx="${xOf(note.fret)}" cy="${yOf(note.string)}" r="${radius}" class="${className}"/>`;
      const places = new Map(notes.map(note => [`${note.string}/${note.fret}`, note]));
      places.forEach(note => parts.push(dot(note, 'neck-place', 5)));
      next.forEach(note => {
        const again = now.some(other => other.string === note.string && other.fret === note.fret); // a wider ring around the dot
        parts.push(dot(note, 'neck-next', again ? 14 : 8));
      });
      now.forEach(note => {
        // Two strings next to each other: smaller dots, so they don't overlap.
        parts.push(dot(note, 'neck-now', now.length > 1 ? 8 : 10));
        parts.push(svgText(xOf(note.fret), yOf(note.string) + (now.length > 1 ? 4.5 : 5), note.fret, now.length > 1 ? 'neck-now-text small' : 'neck-now-text'));
      });
      container.innerHTML = `<svg viewBox="0 0 ${VIEW_WIDTH} ${TOP + 5 * GAP + 27}" aria-hidden="true">${parts.join('')}</svg>`;
    }

    // Plays riffs one after another. name: as saved with the results; sections: [{ name, riff }];
    // once: ends after the last note (the whole song) instead of starting again.
    async function startRiff(name, sections, once = false) {
      if (!(await startMic())) return;
      if (run || riffRun || currentTab !== 'drills' || byId('gSong').hidden) return; // left meanwhile
      const song = readSong(openId);
      const steps = sections.flatMap(({ riff }) => riff.steps.map(step => step.map(index => riff.notes[index])));
      let from = 0;
      const parts = sections.map(section => {
        const part = { name: section.name, riff: section.riff, from, to: from + section.riff.steps.length };
        from = part.to;
        return part;
      });
      const midis = steps.map(step => step.map(note => Riffs.noteMidi(note, song.capo)));
      const several = parts.some(part => Riffs.hasTogether(part.riff));
      riffRun = {
        song, name, once,
        parts,         // the sections: { name, riff, from, to (its steps: from <= index < to) }
        part: null,    // the one on screen
        several,       // whether any step has several notes
        unit: several ? 'step' : 'note', // what the screens call a step
        steps, midis,  // per step of all sections: its notes, and how they sound (with the capo)
        follower: Riffs.createFollower(Engine.ctx.sampleRate, parts.map(part => midis.slice(part.from, part.to))),
        events: [],
        index: 0,      // the step being waited for
        round: 0,
      };
      recording.startOver();
      Engine.mode = 'samples'; // the follower does its own analysis
      Engine.sampleStream.reset();
      byId('rCapo').hidden = !song.capo;
      byId('rCapo').textContent = `Capo on fret ${song.capo}`;
      byId('rHeard').textContent = NBSP;
      byId('rHeard').className = 'riff-heard';
      byId('rEnd').textContent = once ? 'Tap "Finish" to stop earlier.' : 'It starts again by itself.';
      panel('riff');
      showNote();
      byId('gRiff').scrollIntoView(); // past the header, so both rows of tab fit on a phone
    }

    const namesOf = midis => midis.map(Riffs.midiName).join(' + ');
    const stringsOf = notes => `${Music.joinWithAnd(notes.map(note => Music.STRING_LABELS[note.string]))} string${notes.length > 1 ? 's' : ''}`;

    const partAt = (parts, index) => parts.find(part => index < part.to);

    // The notes to play now, big and in the tab.
    function showNote() {
      const { index, round, once, parts, unit, steps, midis } = riffRun;
      const now = steps[index];
      const next = steps[(index + 1) % steps.length];
      const part = partAt(parts, index);
      if (part !== riffRun.part) {
        riffRun.part = part;
        riffRun.elements = drawTab(byId('rTab'), part.riff);
        drawThen();
      }
      const { elements } = riffRun;
      const { riff } = part;
      const indexInPart = index - part.from;
      const stepText = `${unit} ${indexInPart + 1} of ${riff.steps.length}`;
      byId('rPlace').textContent = parts.length === 1 ? `Round ${round + 1} · ${stepText}`
        : `${once ? 'Section' : `Round ${round + 1} · section`} ${parts.indexOf(part) + 1} of ${parts.length}`;
      byId('rSection').hidden = parts.length === 1;
      byId('rSection').textContent = `${part.name} · ${stepText}`;
      byId('rNote').textContent = namesOf(midis[index]);
      byId('rNote').classList.toggle('several', now.length > 1);
      byId('rWhere').textContent = now.length > 1 ? `${stringsOf(now)} together` : Riffs.notePlace(now[0]);
      riff.steps.forEach((step, i) => step.forEach(note => {
        elements[note].classList.toggle('played', i < indexInPart);
        elements[note].classList.toggle('cur', i === indexInPart);
      }));
      drawNeck(byId('rNeck'), [...riff.notes, ...next], now, next); // next may be in the next section
      // The next section's first row counts as one more row of this one.
      const rows = [...byId('rTab').children, byId('rThen')].filter(el => !el.hidden);
      showRows(rows, elements[riff.steps[indexInPart][0]].row, 0, TAB_ROWS_SHOWN);
    }

    // Below the tab: the first row of the section that comes after this one.
    function drawThen() {
      const { part, parts, once } = riffRun;
      const after = Riffs.sectionAfter(parts.indexOf(part), parts.length, once);
      byId('rThen').hidden = after == null;
      if (after == null) return;
      byId('rThenName').textContent = parts.length > 1 ? `Next: ${parts[after].name}` : 'Then again from the start';
      drawTab(byId('rThenTab'), parts[after].riff);
    }

    function countRound(id, name) {
      state.riffRounds[id] = { ...state.riffRounds[id], [name]: riffRounds(id, name) + 1 };
      save();
    }

    function nextNote() {
      const { song, name, parts, part, steps, once } = riffRun;
      riffRun.index++;
      if (riffRun.index === part.to) countRound(song.id, part.name);
      if (riffRun.index === steps.length) {
        if (parts.length > 1) countRound(song.id, name); // next to its sections
        riffRun.index = 0;
        riffRun.round++;
        if (once) {
          finishRiff();
          return;
        }
      }
      showNote();
    }

    // What to say about a wrong note, or a step that was only partly heard.
    function wrongText({ midi, missing }, { steps, midis }, index) {
      const notes = steps[index];
      if (missing) {
        const silent = missing.map(place => notes[place]);
        return `I didn't hear the ${stringsOf(silent)}. Pick ${silent.length > 1 ? 'them' : 'it'} again, or the whole step.`;
      }
      const need = notes.length > 1 ? `the ${stringsOf(notes)}` : `${Riffs.midiName(midis[index][0])}: ${Riffs.notePlace(notes[0])}`;
      return `${midi == null ? 'Not quite.' : `That was ${Riffs.midiName(midi)}.`} You need ${need}.`;
    }

    function onRiffFrame(frame) {
      if (!riffRun || currentTab !== 'drills' || !frame.samples) return;
      recording.add(frame.samples);
      riffRun.follower.feed(frame.samples.data).forEach(event => {
        if (!riffRun) return; // the song just ended
        const { midi, missing, index } = event;
        const midis = riffRun.midis[index];
        riffRun.events.push(event);
        recording.event(event.type, { midi, missing: missing && missing.map(place => midis[place]), index });
        const heard = byId('rHeard');
        if (event.type === 'right') {
          heard.textContent = `✓ ${namesOf(midis)}`;
          heard.className = 'riff-heard good';
          notePlaying();
          nextNote();
        } else {
          heard.textContent = wrongText(event, riffRun, index);
          heard.className = 'riff-heard bad';
        }
        restartFlash(heard);
      });
    }
    Engine.listeners.add(onRiffFrame);

    byId('rSkip').addEventListener('click', () => {
      if (!riffRun) return;
      riffRun.follower.skip();
      riffRun.events.push({ type: 'skip', index: riffRun.index });
      recording.event('skip', { index: riffRun.index });
      byId('rHeard').textContent = NBSP;
      nextNote();
    });

    byId('rFinish').addEventListener('click', finishRiff);

    function finishRiff() {
      if (!riffRun) return;
      const finished = riffRun;
      const summary = Riffs.riffSummary(finished.events, finished.steps.length);
      haltRiff();
      if (!summary.notes) {
        openSong(openId);
        Engine.stop();
        return;
      }
      const { song, name } = finished;
      const runs = state.riffRuns[song.id] || (state.riffRuns[song.id] = []);
      const bests = runs.filter(r => r.part === name && r.best != null).map(r => r.best);
      const before = bests.length ? Math.min(...bests) : null;
      runs.push({ at: Date.now(), part: name, notes: summary.notes, rounds: summary.rounds, wrong: summary.wrong, best: summary.best });
      runs.splice(0, runs.length - RUNS_KEPT);
      addRecent(`${song.title} (${name}): ${count(summary.rounds, 'round')}, ${wrongCount(summary, finished)}`);
      save();
      renderRiffDone(summary, finished, before);
      panel('riffDone');
      Engine.stop(); // as after a song
      window.scrollTo(0, 0);
    }

    const wrongCount = ({ unclean, wrong }, { several }) => (several ? `${unclean} not clean at first` : count(wrong, 'wrong note'));

    function renderRiffDone(summary, finished, before) {
      const { song, name, parts, several, unit, steps, midis } = finished;
      byId('rDoneTitle').textContent = `${song.title}: ${name}`;
      // Several sections stopped before their end: how far, instead of "0 rounds".
      const partly = parts.length > 1 && !summary.rounds;
      byId('rRounds').textContent = partly ? summary.notes : summary.rounds;
      byId('rRoundsUnit').textContent = partly ? `of ${count(steps.length, unit)}` : summary.rounds === 1 ? 'round' : 'rounds';
      byId('rDoneLine').textContent = `${count(summary.notes, unit)} right, ${wrongCount(summary, finished)}. ` +
        `Played ${count(riffRounds(song.id, name), 'time')} in total.`;
      let line = '';
      if (summary.best != null) {
        line = `Fastest round: ${summary.best.toFixed(1)} s.`;
        if (before != null) line += summary.best < before ? ` New best! Before: ${before.toFixed(1)} s.` : ` Your best: ${before.toFixed(1)} s.`;
      }
      byId('rBest').textContent = line;
      byId('rBest').hidden = !line;
      byId('rTip').innerHTML = '';
      if (!summary.hardest) return;
      const { index, wrong } = summary.hardest;
      const part = partAt(parts, index);
      const where = (parts.length > 1 ? `${part.name}, ` : '') + `${unit} ${index - part.from + 1}`;
      const strings = steps[index].length > 1 ? stringsOf(steps[index]) : Riffs.notePlace(steps[index][0]);
      renderFindings(byId('rTip'), [{
        text: `Hardest ${unit}: ${where}, ${namesOf(midis[index])} (${strings}). It went wrong ${wrong} times.`,
        tip: several
          ? 'Play just the step before it and this one, slowly, until your fingers find the strings on their own.'
          : 'Play just the note before it and this one, back and forth, until your finger lands on its own.',
      }]);
    }

    byId('rAgain').addEventListener('click', () => openSong(openId));
    byId('rToList').addEventListener('click', showList);

    function haltRiff() {
      if (!riffRun) return;
      riffRun = null;
      if (currentTab === 'drills') Engine.mode = 'chroma'; // as showTab sets it for the drills
    }

    // Ends the play-along: timers off, nothing saved, screens unchanged.
    function halt() {
      if (!run) return;
      clearInterval(run.clickTimer);
      cancelAnimationFrame(run.raf);
      recording.event('chord', { key: null }); // nothing asked for any more
      run = null;
    }

    // Stops without a summary (tab change, page hidden): back to the song if it was running.
    function stop() {
      const wasRunning = !byId('gRun').hidden || !byId('gRiff').hidden;
      halt();
      haltRiff();
      if (wasRunning) openSong(openId);
    }

    byId('gStart').addEventListener('click', start);
    byId('gStop').addEventListener('click', () => {
      if (!run) return;
      const played = run.slotJudge.results.filter(result => result !== null).length;
      if (played >= STOP_MIN_CHORDS && run.slotJudge.slotOfSound(Engine.ctx.currentTime, chordDelay(run.strumTimer)) >= STOP_MIN_CHORDS) finish(true);
      else {
        stop();
        Engine.stop();
      }
    });
    byId('gAgain').addEventListener('click', () => openSong(openId));
    byId('gToList').addEventListener('click', showList);

    // Tab shown: refresh the screen that lists saved numbers.
    function render() {
      const listed = ['gList', 'gEdit', 'gImport'].some(id => !byId(id).hidden);
      recording.showButton(!listed); // detection details may have been switched on or off
      if (!byId('gList').hidden) renderList();
      else if (!byId('gSong').hidden) renderSong();
    }
    return { stop, render, show, showImport, testRun: () => run, testRiff: () => riffRun }; // showImport, testRun: for the test harness
  })();

  tabHandlers.drills = () => {
    Metro.renderSetup();
    Minute.renderSetup();
    SongBook.render();
  };

  // ===================================================================== strumming
  // Strum a pattern along with the metronome. Every strum the app hears is matched to the
  // nearest eighth-note slot of the pattern and judged on time, early or late.
  //
  // Timeline: a count-in of 4 clicks, then `bars` bars of 8 eighth-note slots, one click
  // per beat. Times are AudioContext seconds.
  //
  // Phones play the click and hear the guitar with a delay (speaker + microphone, often
  // 100–250 ms), which is taken off every strum. The app measures it itself in every session:
  // the microphone also hears the 4 count-in clicks, and a click goes through the same two
  // delays as your strum does (played by the speaker, heard by you, played back into the mic).
  // With headphones the mic can't hear the clicks; then the last measured delay is used, and
  // the "timing check" (strum once on each of 8 clicks) can measure it instead.
  const Strum = (() => {
    const PRESETS = [
      { label: 'Downs', pattern: 'D-D-D-D-' },
      { label: 'Down-ups', pattern: 'DUDUDUDU' },
      { label: 'D–DU–UDU', pattern: 'D-DU-UDU' },
      { label: 'D–D–DUDU', pattern: 'D-D-DUDU' },
    ];
    const SLOTS = Music.SLOTS_PER_BAR;  // eighth notes per bar
    const COUNT_IN_BEATS = 4;
    const CALIB_BPM = 60;
    const CALIB_CLICKS = 8;             // clicks to strum on during the timing check
    const GLYPH = { D: '↓', U: '↑', '-': '·' };
    const SLOT_NOTES = { ontime: '✓', early: 'early', late: 'late', miss: '?', extra: 'extra' };

    let run = null; // the session or timing check in progress, or null

    const patternLabel = pattern => pattern.split('').map(c => (c === '-' ? '–' : c)).join(' ');
    const bestKey = () => `${state.prefs.strumPattern} @ ${state.prefs.strumBpm}`;

    // ---- pattern cells (the setup editor and the run display share them)
    // Classes of a slot cell: rests and beats look different; `extra` adds e.g. 'ontime cur'.
    function slotClass(stroke, i, extra = '') {
      return 'slot' + (stroke === '-' ? ' rest' : '') + (i % 2 === 0 ? ' on-beat' : '') + (extra ? ' ' + extra : '');
    }

    // Returns the 8 cell elements; each has .glyph and .note children.
    function renderCells(container, pattern, onTap) {
      container.innerHTML = '';
      return pattern.split('').map((stroke, i) => {
        const cell = document.createElement(onTap ? 'button' : 'div');
        if (onTap) {
          cell.type = 'button';
          cell.setAttribute('aria-label', `Slot ${Music.COUNT_LABELS[i]}: ${Music.STROKE_NAMES[stroke] || 'no strum'}`);
          cell.addEventListener('click', () => onTap(i));
        }
        cell.className = slotClass(stroke, i);
        cell.innerHTML = `<span class="count">${Music.COUNT_LABELS[i]}</span>` +
          `<span class="glyph">${GLYPH[stroke]}</span><span class="note">${NBSP}</span>`;
        container.appendChild(cell);
        return cell;
      });
    }

    // ---- setup screen
    function renderSetup() {
      const pattern = state.prefs.strumPattern;
      const labelOf = presetPattern => PRESETS.find(preset => preset.pattern === presetPattern).label;
      chips(byId('sgPresets'), PRESETS.map(preset => preset.pattern), presetPattern => presetPattern === pattern, presetPattern => {
        state.prefs.strumPattern = presetPattern;
        save();
        renderSetup();
      }, labelOf);

      // Tapping a slot cycles: no strum -> down -> up -> no strum.
      renderCells(byId('sgEdit'), pattern, i => {
        const next = { '-': 'D', D: 'U', U: '-' };
        const chars = state.prefs.strumPattern.split('');
        chars[i] = next[chars[i]];
        state.prefs.strumPattern = chars.join('');
        save();
        renderSetup();
      });

      byId('sgBpm').textContent = state.prefs.strumBpm;
      byId('sgBars').value = String(state.prefs.strumBars);
      const best = state.strum[bestKey()];
      byId('sgBestLine').textContent = best ? `Best with this pattern and tempo: ${best.score}% on time` : NBSP;
    }

    document.querySelectorAll('[data-sbpm]').forEach(button => button.addEventListener('click', () => {
      state.prefs.strumBpm = clamp(state.prefs.strumBpm + +button.dataset.sbpm, 40, 140);
      save();
      renderSetup();
    }));
    byId('sgBars').addEventListener('change', e => {
      state.prefs.strumBars = +e.target.value;
      save();
    });

    const panel = which => showPanel({ setup: 'sgSetup', run: 'sgRun', calibDone: 'sgCalibDone', done: 'sgDone' }, which);

    const feedback = createTimingFeedback(byId('sgFeedback'), byId('sgMeter'));

    // ---- running (session and timing check share the clock, clicks and detector)
    async function begin(kind) {
      const pattern = state.prefs.strumPattern;
      if (kind === 'play' && !/[DU]/.test(pattern)) {
        toast('Put at least one strum into the pattern.');
        return;
      }
      if (!(await startMic())) return;
      if (run || currentTab !== 'strum') return; // started twice, or left the tab meanwhile
      const ctx = Engine.ctx;
      const bpm = kind === 'calib' ? CALIB_BPM : state.prefs.strumBpm;
      const beat = 60 / bpm;
      const eighth = beat / 2;
      const playBeats = kind === 'calib' ? CALIB_CLICKS : state.prefs.strumBars * 4;
      run = {
        kind,
        pattern,
        bpm,
        bars: state.prefs.strumBars,
        beat,
        eighth,
        t0: ctx.currentTime + 0.4,                   // first count-in click
        start: 0,                                    // first click after the count-in (set below)
        totalBeats: COUNT_IN_BEATS + playBeats,
        latencyFrom: state.prefs.strumLatency != null ? 'saved' : 'guess', // 'clicks' once measured
        calibOffsets: new Array(CALIB_CLICKS).fill(null),
        // Debug recording ("Show detection details" on): all mic audio of the session and
        // details of every strum and of the screen timing, saved from the results screen.
        capture: state.prefs.showDetail ? { chunks: [], samples: 0, startTime: null, onsets: [], screenLead: [] } : null,
      };
      run.start = run.t0 + COUNT_IN_BEATS * beat;
      run.end = run.t0 + run.totalBeats * beat;
      // One slot per eighth note. The timing check has none to judge: it measures the delay from
      // your strums, not from the clicks (which the mic can't hear with headphones).
      const slotCount = kind === 'play' ? run.bars * SLOTS : 0;
      run.strumTimer = startStrumTimer({
        t0: run.t0, beatDur: beat, beats: 4, countIn: COUNT_IN_BEATS, slotLength: eighth,
        expects: Array.from({ length: slotCount }, (_, i) => pattern[i % SLOTS]),
        measureDelay: kind === 'play',
      });
      Engine.sampleStream.reset();
      run.clickTimer = startClicks({ t0: run.t0, beatDur: beat, beats: 4, total: run.totalBeats });

      const isCalib = kind === 'calib';
      byId('sgRunHint').hidden = !isCalib;
      byId('sgPattern').hidden = isCalib;
      byId('sgMeter').hidden = isCalib;
      run.cells = isCalib ? [] : renderCells(byId('sgPattern'), pattern);
      feedback.reset(eighth);
      panel('run');
      run.raf = requestAnimationFrame(draw);
    }

    function draw() {
      if (!run) return;
      const now = Engine.ctx.currentTime; // for judging: strums are timed on this clock
      const heard = heardTime(run.kind === 'calib' ? state.prefs.strumLatency : run.strumTimer.soundDelay); // for the screen
      if (run.capture && run.capture.screenLead.length < 3000) run.capture.screenLead.push(+(now - heard).toFixed(4));
      const screen = Music.strumScreen({ ...run, countIn: COUNT_IN_BEATS, time: heard });
      if (screen.countLeft) {
        byId('sgProgress').textContent = `Get ready… ${screen.countLeft}`;
      } else if (run.kind === 'calib') {
        const click = Math.min(CALIB_CLICKS, Math.floor((heard - run.start) / run.beat) + 1);
        byId('sgProgress').textContent = `Strum on the click: ${click} of ${CALIB_CLICKS}`;
      } else {
        drawPlay(now, screen);
      }
      if (now >= run.end + 0.6) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    function drawPlay(now, screen) {
      // The slot whose time has come: it lights up exactly when its click is heard, so you can
      // strum as it lights up. (Lighting up the nearest slot instead made it change half an
      // eighth note early, and strumming with the screen came out about 100 ms early.)
      const slotNow = screen.slot;
      const bar = screen.bar;
      byId('sgProgress').textContent = `Bar ${bar + 1} of ${run.bars}`;

      run.strumTimer.judge(now);
      feedback.update(run.strumTimer.timing);

      run.cells.forEach((cell, i) => {
        const slot = run.strumTimer.timing.slots[bar * SLOTS + i];
        const current = bar * SLOTS + i === slotNow ? 'cur' : '';
        cell.className = slotClass(slot.expect, i, [slot.result, current].filter(Boolean).join(' '));
        cell.querySelector('.note').textContent = SLOT_NOTES[slot.result] || NBSP;
      });
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'strum' || !frame.samples) return;
      captureAudio(frame.samples.data, frame.samples.endTime);
      const { delay, onsets, strums } = hearStrums(run.strumTimer, frame.samples);
      if (delay != null) run.latencyFrom = 'clicks';
      onsets.forEach(({ time, db, rise, weak }) => {
        if (run.capture) run.capture.onsets.push({ time, db, rise, weak });
        notePlaying();
        if (run.kind === 'calib') onCalibStrum(time);
      });
      strums.forEach(({ result, offset }) => {
        feedback.show(result, offset);
        markDay();
      });
    }
    Engine.listeners.add(onFrame);

    // ---- debug recording
    // Long enough for the longest session: 64 bars at 40 BPM is 6.4 minutes plus the count-in.
    const CAPTURE_MAX_SECONDS = 400;

    function captureAudio(data, endTime) {
      const capture = run.capture;
      if (!capture || !data.length) return;
      const sampleRate = Engine.ctx.sampleRate;
      if (capture.samples + data.length > CAPTURE_MAX_SECONDS * sampleRate) return;
      if (capture.startTime == null) capture.startTime = endTime - data.length / sampleRate;
      capture.chunks.push(data);
      capture.samples += data.length;
    }

    // One WAV file with the session details (see wavBlob). tools/strum_replay.js reads both.
    function debugWav(finished) {
      const capture = finished.capture;
      const sampleRate = Engine.ctx.sampleRate;
      const info = {
        version: 1,
        sampleRate,
        captureStartTime: capture.startTime,       // AudioContext time of the first sample
        kind: finished.kind,
        pattern: finished.pattern,
        bpm: finished.bpm,
        bars: finished.bars,
        t0: finished.t0,                           // first count-in click
        start: finished.start,                     // first click after the count-in
        totalBeats: finished.totalBeats,
        beat: finished.beat,
        eighth: finished.eighth,
        latency: finished.strumTimer.soundDelay,
        latencyFrom: finished.latencyFrom,
        countInClicks: finished.strumTimer.clicks.map(({ time, freq, delay }) => ({ time, freq, delay })),
        calibOffsets: finished.calibOffsets,
        onsets: capture.onsets,
        slots: finished.strumTimer.timing.slots.map(({ expect, result, offset }) => ({ expect, result, offset })),
        screenLead: capture.screenLead,            // currentTime minus heard time, per screen update
        outputLatency: Engine.ctx.outputLatency || null,
        baseLatency: Engine.ctx.baseLatency || null,
        sensitivity: micSensitivity(),
      };
      return wavBlob(sampleRate, info, capture.chunks);
    }

    function saveDebugRecording(finished) {
      if (!finished || !finished.capture) return;
      downloadBlob(`fretwise-strum-${fileStamp()}.wav`, debugWav(finished));
    }

    // A strum during the timing check: delay after the click it belongs to. Allows strums up
    // to a quarter beat before a click and delays up to 0.75 beat (750 ms at 60 BPM) after it.
    function onCalibStrum(time) {
      const click = Math.floor((time - run.start) / run.beat + 0.25);
      if (click < 0 || click >= CALIB_CLICKS || run.calibOffsets[click] != null) return;
      run.calibOffsets[click] = time - (run.start + click * run.beat);
      byId('sgFeedback').textContent = '♪';
      byId('sgFeedback').className = 'sg-feedback good';
      restartFlash(byId('sgFeedback'));
    }

    // ---- results
    let lastFinished = null; // for the debug recording buttons on the result screens
    function finish() {
      run.strumTimer.judge(Infinity); // the last strums get a verdict too
      const finished = run;
      lastFinished = finished;
      halt();
      const canSave = !!(finished.capture && finished.capture.samples);
      byId('sgDebugSave').hidden = !canSave;
      byId('sgCalibDebugSave').hidden = !canSave;
      if (finished.kind === 'calib') finishCalib(finished);
      else finishPlay(finished);
      Engine.stop();
    }

    function finishCalib(finished) {
      const result = Music.calibrationResult(finished.calibOffsets);
      let line;
      if (result.reason === 'few') {
        line = `Only ${result.heard} of ${CALIB_CLICKS} strums were heard. Strum a bit louder, one strum per click, and try again.`;
      } else if (result.reason === 'odd') {
        line = 'That didn\'t look like one strum per click. Try again, strumming right on each click.';
      } else {
        state.prefs.strumLatency = result.latency;
        save();
        line = `Your phone's sound delay is about ${Math.round(result.latency * 1000)} ms. ` +
          'The app takes it off every strum.';
        if (result.uneven) line += ' Your strums were a bit uneven, so you may want to check again.';
      }
      byId('sgCalibLine').textContent = line;
      byId('sgCalibGo').hidden = !result.ok;
      panel('calibDone');
    }

    function finishPlay(finished) {
      const { slots, extras } = finished.strumTimer.timing;
      const strums = slots.filter(slot => slot.expect !== '-');
      const count = result => strums.filter(slot => slot.result === result).length;
      const onTime = count('ontime');
      const score = strums.length ? Math.round(100 * onTime / strums.length) : 0;
      const key = `${finished.pattern} @ ${finished.bpm}`;
      const prev = state.strum[key];
      const isBest = !prev || score > prev.score;
      if (isBest) state.strum[key] = { score, at: Date.now() };
      addRecent(`Strumming ${patternLabel(finished.pattern)} @ ${finished.bpm} BPM: ${score}% on time`);
      save();

      byId('sgScore').textContent = score;
      byId('sgDoneLine').textContent = `${onTime} of ${strums.length} strums on time at ${finished.bpm} BPM.` +
        bestText(isBest, prev && `${prev.score}%`) + tempoAdvice(score / 100);

      const counts = byId('sgCounts');
      counts.innerHTML = '';
      [['On time', onTime, 'good'], ['Early', count('early'), 'bad'], ['Late', count('late'), 'bad'],
        ['Not heard', count('miss'), 'bad'], ['Extra', extras, 'bad']].forEach(([label, n, tone]) => {
        const item = document.createElement('span');
        item.className = 'sg-count' + (n ? ' ' + tone : '');
        item.innerHTML = `<b>${n}</b>${label}`;
        counts.appendChild(item);
      });

      byId('sgDelayLine').textContent = delayText(finished);
      renderCoach(finished);
      panel('done');
    }

    // Where the sound delay used for judging came from.
    function delayText(finished) {
      const ms = Math.round(finished.strumTimer.soundDelay * 1000);
      if (finished.latencyFrom === 'clicks') return `Sound delay ${ms} ms, measured from the count-in clicks.`;
      if (finished.latencyFrom === 'saved') {
        return `The app couldn't hear its count-in clicks (headphones?), so it used the last measured delay (${ms} ms).`;
      }
      return 'The app couldn\'t hear its count-in clicks (headphones?) and has no measured delay yet, so the timing ' +
        'may be off. Turn the volume up, or with headphones do the timing check once.';
    }

    // ---- coach: timing per slot and findings with tips
    // One row per slot of the pattern: where its strums landed on average (a dot on a track,
    // early on the left, late on the right, the blue band is on time), how many were on time,
    // and for empty slots how often the strings were hit. Then the coach's findings.
    function renderCoach(finished) {
      const coach = Music.strumCoach({ pattern: finished.pattern, eighth: finished.eighth, slots: finished.strumTimer.timing.slots });
      const window = Music.onTimeWindow(finished.eighth);
      const span = finished.eighth / 2; // the track spans ±half an eighth note
      const percent = offset => clamp(50 + 50 * offset / span, 3, 97);

      const rows = byId('sgSlotTiming');
      rows.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'st-row st-head';
      head.innerHTML = '<span></span><span class="st-axis"><span>early</span><span>on time</span><span>late</span></span><span></span>';
      rows.appendChild(head);

      coach.positions.forEach(position => {
        if (position.stroke === '-' && !position.hits) return;
        const row = document.createElement('div');
        row.className = 'st-row';

        const label = document.createElement('span');
        label.className = 'st-label';
        label.innerHTML = `<b>${Music.COUNT_LABELS[position.i]}</b> ${GLYPH[position.stroke]}`;

        const track = document.createElement('span');
        track.className = 'st-track';
        const band = document.createElement('span');
        band.className = 'st-band';
        band.style.left = percent(-window) + '%';
        band.style.width = (percent(window) - percent(-window)) + '%';
        const centre = document.createElement('span');
        centre.className = 'st-centre';
        track.append(band, centre);

        const text = document.createElement('span');
        text.className = 'st-text';
        if (position.stroke === '-') {
          text.textContent = `hit ${position.hits}×`;
          text.classList.add('bad');
        } else if (position.offset == null) {
          text.textContent = `${position.onTime}/${position.total} on time`;
        } else {
          const offTime = Math.abs(position.offset) > window;
          const dot = document.createElement('span');
          dot.className = 'st-dot ' + (offTime ? 'bad' : 'good');
          dot.style.left = percent(position.offset) + '%';
          track.appendChild(dot);
          const ms = Math.round(Math.abs(position.offset) * 1000);
          const where = ms < 10 ? 'on the beat' : `${ms} ms ${position.offset < 0 ? 'early' : 'late'}`;
          text.textContent = `${position.onTime}/${position.total} · ${where}`;
          if (offTime) text.classList.add('bad');
        }
        row.append(label, track, text);
        rows.appendChild(row);
      });

      const findings = coach.findings.length ? coach.findings : [{
        text: 'Nice and steady: no timing problems stood out.',
        tip: 'Try it 5 BPM faster, or a pattern with more up-strums.',
      }];
      renderFindings(byId('sgCoach'), findings);
    }

    // Ends the session in progress: timers off, nothing saved, screens unchanged.
    function halt() {
      if (!run) return;
      clearInterval(run.clickTimer);
      cancelAnimationFrame(run.raf);
      run = null;
    }

    // Stops the session without saving. toSetup = false: stop quietly (tab change, page
    // hidden): back to the setup screen only if the session was visibly running, so a
    // results screen is left alone.
    function stop(toSetup = true) {
      const wasRunning = !byId('sgRun').hidden;
      halt();
      if (toSetup || wasRunning) {
        renderSetup();
        panel('setup');
      }
    }

    byId('sgStart').addEventListener('click', () => begin('play'));
    byId('sgDebugSave').addEventListener('click', () => saveDebugRecording(lastFinished));
    byId('sgCalibDebugSave').addEventListener('click', () => saveDebugRecording(lastFinished));
    byId('sgCalib').addEventListener('click', () => begin('calib'));
    byId('sgCalibAgain').addEventListener('click', () => begin('calib'));
    byId('sgCalibGo').addEventListener('click', () => begin('play'));
    byId('sgStop').addEventListener('click', () => {
      stop(true);
      Engine.stop();
    });
    byId('sgAgain').addEventListener('click', () => begin('play'));
    byId('sgChange').addEventListener('click', () => {
      renderSetup();
      panel('setup');
    });

    // currentRun: for the test harness (the clock of the session in progress).
    return { renderSetup, stop, patternLabel, currentRun: () => run };
  })();

  tabHandlers.strum = () => {
    if (!byId('sgSetup').hidden) Strum.renderSetup();
  };

  // ===================================================================== progress

  // "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago".
  function ago(timestamp) {
    const minutes = Math.round((Date.now() - timestamp) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes + ' min ago';
    const hours = Math.round(minutes / 60);
    if (hours < 24) return hours + ' h ago';
    const days = Math.round(hours / 24);
    return days === 1 ? 'yesterday' : days + ' days ago';
  }

  // rows: [[text, when], ...]; shows `emptyText` when there are none.
  function renderList(el, rows, emptyText) {
    el.innerHTML = '';
    if (!rows.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = emptyText;
      el.appendChild(li);
      return;
    }
    rows.forEach(([text, when]) => {
      const li = document.createElement('li');
      const textEl = document.createElement('span');
      textEl.textContent = text;
      const whenEl = document.createElement('span');
      whenEl.className = 'when';
      whenEl.textContent = when;
      li.append(textEl, whenEl);
      el.appendChild(li);
    });
  }

  // ---- one-minute changes over time

  // Keeps the best score per chord pair and day.
  function recordMinuteDay(pairKey, count) {
    const days = state.minuteDays[pairKey] || (state.minuteDays[pairKey] = {});
    const today = dayStr(new Date());
    days[today] = Math.max(days[today] || 0, count);
  }

  // Scores saved before the daily history existed become the first point of each chart.
  function seedMinuteDays() {
    Object.entries(state.minute).forEach(([pairKey, entry]) => {
      if (!state.minuteDays[pairKey]) state.minuteDays[pairKey] = { [dayStr(new Date(entry.at))]: entry.best };
    });
  }

  const CHART_DAYS = 14; // most recent practice days shown per pair

  function shortDate(day) {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  // Results per chord pair and day ({ pairKey: { day: result } }) for the charts:
  // [{ pairKey, days: [[day, result], ...] }], days in order, the pair played last first.
  function pairsByDay(results) {
    const lastDay = pair => pair.days[pair.days.length - 1][0];
    return Object.entries(results)
      .map(([pairKey, days]) => ({ pairKey, days: Object.entries(days).sort((a, b) => a[0].localeCompare(b[0])) }))
      .filter(pair => pair.days.length)
      .sort((a, b) => lastDay(b).localeCompare(lastDay(a)));
  }

  // One card per chord pair: a bar per practice day (best score that day), the latest and the
  // best bar labelled, and a line that shows the value of the bar you tap.
  function renderMinuteCharts(container) {
    container.innerHTML = '';
    const pairs = pairsByDay(state.minuteDays);
    if (!pairs.length) {
      container.appendChild(element('p', 'fine', 'No one-minute drills yet. Your daily best per chord pair will show up here as a chart.'));
      return;
    }
    pairs.forEach(pair => container.appendChild(minuteChart(pair.pairKey, pair.days.slice(-CHART_DAYS))));
  }

  // Perfect fast changes per pair: best session per day, as perfect changes per minute.
  function renderPfcCharts(container) {
    container.innerHTML = '';
    const pairs = pairsByDay(state.pfcDays);
    if (!pairs.length) {
      container.appendChild(element('p', 'fine', 'No perfect fast changes yet. Pick "Perfect fast changes" in the one-minute changes screen.'));
      return;
    }
    const round = value => Math.round(value * 10) / 10;
    pairs.forEach(pair => {
      const days = pair.days.slice(-CHART_DAYS);
      const sessions = Object.fromEntries(days);
      container.appendChild(minuteChart(pair.pairKey, days.map(([day, s]) => [day, round(s.perfect / s.minutes)]), {
        describe: (day, value) => {
          const s = sessions[day];
          return `${shortDate(day)}: ${value} perfect changes per minute · ${s.perfect} of ${s.total} perfect (${Math.round(100 * s.perfect / Math.max(1, s.total))}%)`;
        },
        aria: 'perfect changes per minute, best session per day',
        latestNote: (s => `(${Math.round(100 * s.perfect / Math.max(1, s.total))}% perfect)`)(days[days.length - 1][1]),
      }));
    });
  }

  function minuteChart(pairKey, days, options = {}) {
    const describe = options.describe || ((day, score) => `${shortDate(day)}: ${score} changes`);
    const card = document.createElement('div');
    card.className = 'mchart';
    const scores = days.map(([, best]) => best);
    const best = Math.max(...scores);
    const latest = scores[scores.length - 1];
    const first = scores[0];

    const head = document.createElement('div');
    head.className = 'mchart-head';
    const title = document.createElement('span');
    title.className = 'mchart-title';
    title.textContent = pairLabel(pairKey);
    const summary = document.createElement('span');
    summary.className = 'mchart-summary';
    let summaryText = `latest ${latest}${options.latestNote ? ' ' + options.latestNote : ''} · best ${best}`;
    if (days.length > 1) {
      const change = Math.round((latest - first) * 10) / 10;
      summaryText += ` · ${change >= 0 ? '+' : ''}${change} since ${shortDate(days[0][0])}`;
    }
    summary.textContent = summaryText;
    head.append(title, summary);

    // Geometry (viewBox units; the SVG scales to the card width).
    const W = 320, H = 120, top = 16, bottom = 20, left = 4, right = 4;
    const plotH = H - top - bottom;
    const slot = (W - left - right) / CHART_DAYS;
    const barW = Math.min(18, slot - 4);
    const scaleMax = Math.max(best, 1);
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${pairLabel(pairKey)}: ${options.aria || 'one-minute best per day'}, latest ${latest}, best ${best}`);

    const baseline = document.createElementNS(SVGNS, 'line');
    baseline.setAttribute('x1', left); baseline.setAttribute('x2', W - right);
    baseline.setAttribute('y1', H - bottom); baseline.setAttribute('y2', H - bottom);
    baseline.setAttribute('class', 'mchart-axis');
    svg.appendChild(baseline);

    const caption = document.createElement('p');
    caption.className = 'mchart-caption';
    caption.textContent = 'Tap a bar to see its day.';

    const latestIndex = days.length - 1;
    const bestIndex = scores.lastIndexOf(best);
    days.forEach(([day, score], i) => {
      const x = left + slot * i + (slot - barW) / 2;
      const h = Math.max(2, plotH * score / scaleMax);
      const y = H - bottom - h;
      const r = Math.min(4, barW / 2, h);
      // Bar with rounded top corners, square at the baseline.
      const bar = document.createElementNS(SVGNS, 'path');
      bar.setAttribute('d', `M${x},${H - bottom} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${H - bottom} Z`);
      bar.setAttribute('class', 'mchart-bar' + (i === latestIndex ? ' latest' : ''));
      const tip = document.createElementNS(SVGNS, 'title');
      tip.textContent = describe(day, score);
      bar.appendChild(tip);
      svg.appendChild(bar);

      // Hit target taller and wider than the bar, so a tap on a short bar still works.
      const hit = document.createElementNS(SVGNS, 'rect');
      hit.setAttribute('x', left + slot * i); hit.setAttribute('y', 0);
      hit.setAttribute('width', slot); hit.setAttribute('height', H);
      hit.setAttribute('class', 'mchart-hit');
      hit.addEventListener('click', () => {
        caption.textContent = describe(day, score);
        svg.querySelectorAll('.mchart-bar').forEach((b, j) => b.classList.toggle('picked', j === i));
      });
      svg.appendChild(hit);

      if (i === latestIndex || i === bestIndex) {
        const label = document.createElementNS(SVGNS, 'text');
        label.setAttribute('x', x + barW / 2);
        label.setAttribute('y', y - 4);
        label.setAttribute('class', 'mchart-value');
        label.textContent = score;
        svg.appendChild(label);
      }
    });

    // Date labels for the first and the latest day only, to keep the axis readable.
    // With a single day there is only one label, anchored at its left so it isn't cut off.
    const dateLabels = latestIndex === 0 ? [[0, 'start']] : [[0, 'start'], [latestIndex, 'end']];
    dateLabels.forEach(([i, anchor]) => {
      const label = document.createElementNS(SVGNS, 'text');
      const centre = left + slot * i + slot / 2;
      label.setAttribute('x', anchor === 'end' ? Math.min(W - right, centre + barW / 2) : Math.max(left, centre - barW / 2));
      label.setAttribute('y', H - 5);
      label.setAttribute('text-anchor', anchor);
      label.setAttribute('class', 'mchart-date');
      label.textContent = shortDate(days[i][0]);
      svg.appendChild(label);
    });

    card.append(head, svg, caption);
    return card;
  }

  // ---- weak spots list

  function renderWeakSpots(container) {
    container.innerHTML = '';
    const spots = weakSpots();
    const tracked = Object.values(state.strings).filter(h => h.length >= MIN_STRUMS_SHOWN).length;
    if (!spots.length) {
      const empty = document.createElement('p');
      empty.className = 'fine';
      empty.textContent = tracked
        ? 'No weak spots: every string rings (and every muted string stays quiet) in at least 85% of your recent strums.'
        : `Play chords in Chord practice or the drills. After ${MIN_STRUMS_SHOWN} strums of a chord, strings that often don't ring (or ring although they should be muted) show up here.`;
      container.appendChild(empty);
      return;
    }
    spots.forEach(spot => {
      const row = document.createElement('div');
      row.className = 'weak-row';
      const chord = document.createElement('span');
      chord.className = 'weak-chord';
      chord.textContent = chordLabel(spot.chord);
      const what = document.createElement('span');
      what.className = 'weak-what';
      if (spot.fret < 0) what.textContent = `${spot.label} string rings although it should be muted`;
      else if (spot.fret === 0) what.textContent = `Open ${spot.label} string doesn't ring`;
      else what.textContent = `${spot.label} string (fret ${spot.fret}) not pressed down well`;
      const bar = document.createElement('span');
      bar.className = 'weak-bar';
      const fill = document.createElement('span');
      fill.className = 'weak-fill';
      fill.style.width = Math.round(spot.share * 100) + '%';
      bar.appendChild(fill);
      const share = document.createElement('span');
      share.className = 'weak-share';
      share.textContent = `${Math.round(spot.share * 100)}% of ${spot.strums} strums`;
      row.append(chord, what, bar, share);
      container.appendChild(row);
    });
  }

  // ---- streak and daily goal card
  const GOAL_RING_LENGTH = 2 * Math.PI * 42; // circumference of the ring (r = 42 in the SVG)

  function renderStreakCard() {
    const days = streak();
    const practicedToday = state.days.includes(dayStr(new Date()));
    byId('sStreak').textContent = days;
    byId('sStreakUnit').textContent = days === 1 ? 'day in a row' : 'days in a row';
    const best = Math.max(Music.bestStreak(state.days), days);
    byId('sBestStreak').textContent = best > days ? `Best: ${best} days` : (days > 1 ? 'Your best streak!' : '');
    let line;
    if (practicedToday) line = days > 1 ? 'Done for today: the streak goes on.' : 'Streak started: play again tomorrow.';
    else if (days > 0) line = `Play today to keep your ${days}-day streak.`;
    else line = 'Play today to start a streak.';
    byId('sStreakLine').textContent = line;

    const goal = Music.DAILY_GOAL_MINUTES;
    const minutes = playedToday();
    const done = minutes >= goal;
    const ring = byId('sGoalRing');
    ring.style.strokeDasharray = `${GOAL_RING_LENGTH * Math.min(1, minutes / goal)} ${GOAL_RING_LENGTH}`;
    ring.classList.toggle('done', done);
    byId('sGoalMinutes').textContent = minutes;
    byId('sGoalOf').textContent = `of ${goal} min`;
    byId('sGoalLine').textContent = done ? 'Daily goal done!' : `${goal - minutes} min to go today`;
    byId('sGoalLine').classList.toggle('good', done);
  }

  tabHandlers.progress = () => {
    renderStreakCard();
    byId('sDays').textContent = state.days.length;
    byId('sClean').textContent = state.clean;

    seedMinuteDays();
    renderMinuteCharts(byId('sMinute'));
    renderPfcCharts(byId('sPfc'));
    renderWeakSpots(byId('sWeak'));

    const metroRows = Object.entries(state.metro)
      .map(([key, entry]) => [`${drillLabel(key)}: ${entry.score}/${entry.of}`, ago(entry.at)]);
    renderList(byId('sMetro'), metroRows, 'No metronome drills yet.');

    const strumRows = Object.entries(state.strum)
      .map(([key, entry]) => {
        const [pattern, bpm] = key.split(' @ ');
        return [`${Strum.patternLabel(pattern)} @ ${bpm} BPM: ${entry.score}%`, ago(entry.at)];
      });
    renderList(byId('sStrum'), strumRows, 'No strumming yet.');

    const recentRows = state.recent.map(entry => [entry.text, ago(entry.at)]);
    renderList(byId('sRecent'), recentRows, 'Nothing yet. Go play!');

    byId('sSens').value = state.prefs.sens;
    byId('sAutoSens').checked = state.prefs.autoSens;
    byId('sSens').disabled = state.prefs.autoSens;
    byId('sDetail').checked = state.prefs.showDetail;
  };

  // ---- settings
  byId('sAutoSens').addEventListener('change', e => {
    state.prefs.autoSens = e.target.checked;
    byId('sSens').disabled = e.target.checked;
    save();
  });
  byId('sSens').addEventListener('input', e => {
    state.prefs.sens = +e.target.value;
    save();
  });
  byId('sDetail').addEventListener('change', e => {
    state.prefs.showDetail = e.target.checked;
    save();
    if (!e.target.checked) ['pDetail', 'oDetail'].forEach(id => { byId(id).hidden = true; });
  });

  // ---- backup: everything the app saved, as one file
  byId('sBackup').addEventListener('click', () => {
    downloadBlob(`fretwise-backup-${fileStamp()}.json`, new Blob([Songs.makeBackup(state)], { type: 'application/json' }));
  });
  let backupToRestore = null;
  byId('sRestore').addEventListener('click', () => byId('sRestoreFile').click());
  byId('sRestoreFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) offerRestore(await file.text());
  });
  function offerRestore(text) {
    backupToRestore = Songs.readBackup(text, defaults());
    byId('sRestoreConfirm').hidden = !backupToRestore;
    if (!backupToRestore) {
      toast('This is not a Fretwise backup. Songs are imported under Drills → Songs.', 5000);
      return;
    }
    const { at, state: saved } = backupToRestore;
    const made = isNaN(new Date(at)) ? '' : ` from ${new Date(at).toLocaleDateString()}`;
    byId('sRestoreText').textContent = `Replace everything on this phone with the backup${made} (${saved.days.length} practice days, ${Object.keys(saved.songs).length} songs)? What you have now is lost.`;
  }
  byId('sRestoreNo').addEventListener('click', () => { byId('sRestoreConfirm').hidden = true; });
  byId('sRestoreYes').addEventListener('click', () => {
    const strumLatency = state.prefs.strumLatency; // belongs to this phone, not to the backup
    state = backupToRestore.state;
    state.prefs.strumLatency = strumLatency;
    save();
    location.reload(); // every screen starts afresh with the restored data
  });

  // ---- reset progress (keeps the settings and the songs)
  byId('sReset').addEventListener('click', () => { byId('sResetConfirm').hidden = false; });
  byId('sResetNo').addEventListener('click', () => { byId('sResetConfirm').hidden = true; });
  byId('sResetYes').addEventListener('click', () => {
    const { prefs, songs } = state;
    state = defaults();
    state.prefs = prefs;
    state.songs = songs;
    save();
    byId('sResetConfirm').hidden = true;
    tabHandlers.progress();
    toast('Progress reset.');
  });

  window.addEventListener('pagehide', () => Practice.finish());

  // ===================================================================== phone's Back button
  // Back goes up one screen inside the app instead of leaving the page. On a tab's first
  // screen it says so, and only the next Back leaves.
  //
  // The browser only lets a page catch Back while it has history entries of its own. So every
  // tap fills them up to BACK_STEPS, and each Back uses one. They are added on taps only,
  // because Chrome skips entries that were added without one.
  const BACK_STEPS = 4; // the longest way out: song playing, results, song, list

  // Screen or box -> its own button that closes it. The first visible one counts, so boxes
  // come before the screens they are in.
  const CLOSE_BUTTONS = {
    pPicker: 'pEdit',
    gDeleteConfirm: 'gDeleteNo', sRestoreConfirm: 'sRestoreNo', sResetConfirm: 'sResetNo',
    mRun: 'mStop', mDone: 'mAgain',
    oRun: 'oStop', oDone: 'oAgain',
    gRun: 'gStop', gDone: 'gAgain', gRiff: 'rFinish', gRiffDone: 'rAgain',
    gEdit: 'gCancelText', gImport: 'gImportNo', gSong: 'gBack',
    sgRun: 'sgStop', sgCalibDone: 'sgChange', sgDone: 'sgChange',
  };

  // Closes the innermost open screen or box. Returns false if there is none.
  function goUp() {
    const open = Object.keys(CLOSE_BUTTONS).find(id => byId(id).getClientRects().length > 0);
    if (!open) return false;
    const text = byId('gText');
    if (open === 'gEdit' && text.value !== text.defaultValue) toast('Your changes are not saved yet. Tap Save or Cancel.');
    else byId(CLOSE_BUTTONS[open]).click();
    return true;
  }

  const stepInHistory = () => (history.state && history.state.backStep) || 0;
  let backStep = stepInHistory(); // own entries before the current one; not 0 after a reload

  window.addEventListener('click', e => {
    if (!e.isTrusted) return; // a click() by the app itself, not a tap
    while (backStep < BACK_STEPS) history.pushState({ backStep: ++backStep }, '');
  });

  window.addEventListener('popstate', () => {
    const wentBack = stepInHistory() < backStep;
    backStep = stepInHistory();
    if (!wentBack || goUp()) return;
    toast('Go back once more to leave Fretwise.');
    const left = backStep;
    backStep = 0;
    if (left) history.go(-left); // use up the other entries, so the next Back really leaves
  });

  // ===================================================================== test harness (?test)
  // Used by the maintainer's browser tests: plays synthetic tones into the analyser
  // instead of using the microphone.
  if (new URLSearchParams(location.search).has('test')) {
    window.__fretTestMode = true;
    window.fretTest = {
      Engine,
      Strum,
      Metro,
      Minute,
      SongBook,
      offerRestore,
      diagram,
      S: state,
      start: () => Engine.start(true),
      chord(key) {
        const freqs = Music.chordNotesMidi(Music.CHORD_BY_KEY[key]).map(Music.midiToFreq);
        pluck(freqs, { dest: Engine.analyser, gain: 0.6, dur: 3 });
      },
      // A strum at AudioContext time `at`: a down-strum of all strings of the chord, or a lighter
      // up-strum of the top three strings.
      strumAt(at, { key = 'G', up = false, gain = 0.6 } = {}) {
        let freqs = Music.chordNotesMidi(Music.CHORD_BY_KEY[key]).map(Music.midiToFreq);
        if (up) freqs = freqs.slice(-3).reverse();
        pluck(freqs, { dest: Engine.analyser, gain: up ? gain * 0.5 : gain, dur: 2, strum: 0.008, at });
      },
      note(freq) {
        pluck([freq], { dest: Engine.analyser, gain: 0.5, dur: 3 });
      },
      frets(frets, dest) {
        const freqs = frets
          .map((fret, string) => (fret < 0 ? null : Music.midiToFreq(Music.STRINGS[string].midi + fret)))
          .filter(Boolean);
        pluck(freqs, { dest: dest || Engine.analyser, gain: 0.6, dur: 3 });
      },
    };
  }

  // ===================================================================== boot
  let startTab = 'tune';
  try {
    startTab = localStorage.getItem(TAB_KEY) || 'tune';
  } catch (e) { /* ignore */ }
  showTab(TAB_NAMES.includes(startTab) ? startTab : 'tune');

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  window.fretwiseStarted = true; // see bootError in index.html
})();
