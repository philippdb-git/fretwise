// Fretwise app: tuner, chord practice, chord-change drills, progress.
//
// Contents:
//   - Helpers, storage, toast
//   - Audio engine (microphone -> analysis frames for the views)
//   - Shared UI pieces (chord diagram, chips, judging helpers)
//   - Tabs
//   - Tuner, Chord practice, Drills (metronome, one-minute), Progress
//   - Test harness (?test) and boot
//
// The audio engine produces one "frame" about every 40 ms and passes it to every
// listener in Engine.listeners. Each view registers a listener and ignores frames
// while its tab isn't shown.
(() => {
  'use strict';

  const Music = window.Music;
  const byId = id => document.getElementById(id);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  // Non-breaking space: an "empty" text line that still keeps its height in the layout.
  const NBSP = '\u00a0';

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
    strings: {},  // per chord, the last STRUM_HISTORY judged strums: key -> [deadMask, ...]
                  // (deadMask bit s set = string s did not ring; bit 0 = low E)
    metro: {},    // metronome bests: '<chords> @ <bpm>' -> {score, of, at}
    recent: [],   // latest sessions: [{at, text}], newest first
    prefs: {
      practice: ['C', 'G', 'D', 'Em', 'Am'], shuffle: true,
      metroSeq: ['G', 'C', 'D'], bpm: 60, beats: 4, rounds: 16,
      pairA: 'C', pairB: 'G', sens: 5, autoSens: true, showDetail: false,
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
  function dayStr(date) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  function markDay() {
    const today = dayStr(new Date());
    if (!state.days.includes(today)) {
      state.days.push(today);
      save();
    }
  }

  // Consecutive practice days up to today (or up to yesterday if today has no practice yet).
  function streak() {
    const practiced = new Set(state.days);
    const date = new Date();
    if (!practiced.has(dayStr(date))) date.setDate(date.getDate() - 1);
    let count = 0;
    while (practiced.has(dayStr(date))) {
      count++;
      date.setDate(date.getDate() - 1);
    }
    return count;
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
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  // ===================================================================== audio engine
  const TICK_MS = 40;          // analyse at most every 40 ms (~25 frames per second)
  const RMS_WINDOW = 2048;     // samples used for the loudness (RMS) of a frame
  // Samples handed to YIN: a 2048-sample window plus the longest period it searches
  // (60 Hz at 48 kHz = 800 samples).
  const PITCH_WINDOW = 2848;

  const Engine = {
    ctx: null, analyser: null, stream: null, src: null, running: false,
    timeBuf: null, freqBuf: null, listeners: new Set(), mode: 'pitch', // 'pitch' (tuner) or 'chroma' (chords)
    last: 0, wake: null, levels: Music.createLevelTracker(),

    ensureCtx() {
      if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },

    // test = true: no microphone; the test harness plays tones straight into the analyser.
    async start(test = false) {
      if (this.running) return true;
      try {
        if (!test) {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
          }
          // Raw signal: the browser's voice processing would remove or flatten the guitar.
          this.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          });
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

    stop() {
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

    gate() {
      return this.levels.gate(micSensitivity());
    },

    // Analyses the latest audio and sends one frame to every listener.
    // frame: {time, dt, rms, loud, level, sinceOnset, onsetId, gate}
    //        + chroma and spectrum (chords mode) or pitch (tuner mode) when loud.
    tick() {
      const now = performance.now();
      if (now - this.last < TICK_MS) return;
      const dt = this.last ? now - this.last : TICK_MS;
      this.last = now;

      const analyser = this.analyser;
      const buf = this.timeBuf;
      const sampleRate = this.ctx.sampleRate;
      analyser.getFloatTimeDomainData(buf);

      const rms = rmsOfLatest(buf, RMS_WINDOW);
      const levelInfo = this.levels.update(rms, now, micSensitivity());
      const loud = levelInfo.loud;
      const frame = {
        time: this.ctx.currentTime,
        dt,
        rms,
        loud,
        level: Math.sqrt(clamp(rms / 0.15, 0, 1)), // 0..1 for the level meter (sqrt so quiet sound still shows)
        sinceOnset: levelInfo.sinceOnset,
        onsetId: levelInfo.onsetId,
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

  // 'auto' (follow the room's noise level) unless the user set the slider manually.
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

  // The browser drops the wake lock when the page is hidden; take it again on return.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Engine.running) Engine.requestWake();
  });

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
  }

  // Resolves to true when the mic is (or already was) running.
  async function startMic() {
    if (Engine.running) return true;
    return Engine.start(!!window.__fretTestMode);
  }

  byId('micBtn').addEventListener('click', () => {
    if (Engine.running) Engine.stop();
    else startMic();
  });

  // Plucked reference tone (also used by the test harness).
  // freqs are started one after the other, `strum` seconds apart, like a strum.
  let pluckWave = null;
  function pluck(freqs, { dest, gain = 0.25, dur = 2.2, strum = 0.018 } = {}) {
    const ctx = Engine.ensureCtx();
    if (!pluckWave) {
      // Harmonics falling off as 1/h^1.3: a soft, string-like timbre.
      const harmonics = 12;
      const real = new Float32Array(harmonics), imag = new Float32Array(harmonics);
      for (let h = 1; h < harmonics; h++) imag[h] = 1 / Math.pow(h, 1.3);
      pluckWave = ctx.createPeriodicWave(real, imag);
    }
    const startTime = ctx.currentTime + 0.02;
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

  // SVG markup of a chord box: strings left (low E) to right, nut at the top.
  function diagram(chord) {
    const width = 140, height = 172;
    const left = 22, stringGap = 19.2;   // x of the low E string, distance between strings
    const top = 34, fretGap = 26;        // y of the nut, distance between frets
    const fretCount = 5;
    const right = left + stringGap * 5;
    const bottom = top + fretCount * fretGap;
    const stringX = string => left + string * stringGap;

    const parts = [`<svg viewBox="0 0 ${width} ${height}" xmlns="${SVGNS}" role="img" aria-label="${chord.key} chord diagram">`];

    // Nut and frets.
    parts.push(`<rect x="${left}" y="${top - 4}" width="${stringGap * 5}" height="5" rx="1.5" fill="var(--ink)"/>`);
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

    // Finger dots. The same finger on the same fret across several strings is a barre,
    // drawn as one pill behind the dots.
    const groups = {}; // 'finger@fret' -> {fret, strings: [...]}
    chord.frets.forEach((fret, string) => {
      if (fret <= 0) return;
      const groupKey = chord.fingers[string] + '@' + fret;
      if (!groups[groupKey]) groups[groupKey] = { fret, strings: [] };
      groups[groupKey].strings.push(string);
    });
    Object.values(groups).forEach(({ fret, strings }) => {
      const y = top + (fret - 0.5) * fretGap;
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

  // ===================================================================== shared UI and judging helpers

  // Fills `container` with one toggle button per key.
  function chips(container, keys, isOn, onTap) {
    container.innerHTML = '';
    keys.forEach(key => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = key;
      button.setAttribute('aria-pressed', String(isOn(key)));
      button.addEventListener('click', () => onTap(key));
      container.appendChild(button);
    });
  }

  const ALL_KEYS = Music.CHORDS.map(chord => chord.key);

  // Per-strum chord judging lives in music.js so the offline tests run the same code.
  // Every string of the shape is always checked (open strings ringing, fretted strings
  // pressed down). An older "strictOpen" value in saved settings is ignored.
  // Each finished strum is also recorded for the weak-spot statistics (see recordStrum).
  function strumJudge() {
    const judge = Music.createStrumJudge();
    let strumId = -1;        // onsetId of the strum being judged
    let lastResult = null;   // latest judgement of that strum
    let lastChord = null;
    let strumPeak = 0;       // loudest RMS of that strum
    let strumGate = 0;       // loudness threshold when it started

    // A real strum rises well above the threshold. The fading tail of a strum can dip below
    // the threshold and come back, which counts as a new "strum", but it never gets this
    // loud, so it isn't recorded (it would look like dead strings).
    const REAL_STRUM_OVER_GATE = 4; // about 12 dB

    function recordFinishedStrum() {
      if (lastResult && strumPeak >= strumGate * REAL_STRUM_OVER_GATE) recordStrum(lastChord, lastResult);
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
        const result = judge.feed(frame, chord, true);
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
        if (fret < 0) return;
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

  // "a", "a and b", "a, b and c".
  function joinWithAnd(items) {
    if (items.length > 1) return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
    return items[0];
  }

  // ===================================================================== tabs
  const TAB_NAMES = ['tune', 'chords', 'drills', 'progress'];
  let currentTab = 'tune';
  const tabHandlers = {}; // tab name -> function run each time the tab is shown

  function showTab(name) {
    if (currentTab === 'drills' && name !== 'drills') {
      Metro.stop(false);
      Minute.stop(false);
    }
    currentTab = name;
    document.querySelectorAll('.view').forEach(view => { view.hidden = view.dataset.view !== name; });
    document.querySelectorAll('.tabbar button').forEach(button => {
      if (button.dataset.tab === name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    Engine.mode = name === 'tune' ? 'pitch' : 'chroma';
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
  const Practice = (() => {
    let current = null;       // chord being practised
    let count = 0;            // clean chords this session
    let recordedCount = 0;    // part of `count` already written to the history
    let locked = false;       // true after a clean chord, until the next one is shown
    let lastMsgAt = 0;        // when the status hint last changed
    let order = 0;            // position in the list when not shuffling
    let peak = 0;             // loudest RMS of the current sound
    let hints = {};           // hint text -> how many body frames suggested it
    let detailAt = 0;         // when the detail line was last updated
    let lastJudge = null;     // latest judge result, for the detail line
    let hintStrum = -1;       // strum (onsetId) the collected hints belong to
    const judge = strumJudge();

    const STRUM_PROMPT = 'Strum the chord and let it ring.';
    const MIC_PROMPT = 'Start the mic, then strum the chord.';

    // One bar per note name, showing what the app hears.
    const noteCols = [];
    const noteBars = [];
    Music.NOTE_NAMES.forEach(name => {
      const col = document.createElement('div');
      col.className = 'note-col';
      col.innerHTML = `<div class="note-bar"></div><span>${name}</span>`;
      byId('pNotes').appendChild(col);
      noteCols.push(col);
      noteBars.push(col.firstChild);
    });

    // ---- chord picker
    function renderPicker() {
      chips(byId('pChips'), ALL_KEYS, key => state.prefs.practice.includes(key), toggleChord);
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
      byId('pName').textContent = current.key;
      byId('pNote').textContent = current.note || NBSP;
      byId('pDiagram').innerHTML = diagram(current);
      const shapePitchClasses = new Set(Music.chordNotesMidi(current).map(Music.pitchClass));
      noteCols.forEach((col, i) => col.classList.toggle('tone', shapePitchClasses.has(i)));

      locked = false;
      judge.reset();
      peak = 0;
      hints = {};
      lastMsgAt = 0;
      status(Engine.running ? STRUM_PROMPT : MIC_PROMPT);
    }

    // Random (never the same chord twice in a row) or in list order.
    function next() {
      const list = state.prefs.practice;
      let key;
      if (state.prefs.shuffle && list.length > 1) {
        do {
          key = list[Math.floor(Math.random() * list.length)];
        } while (current && key === current.key);
      } else {
        order = (order + 1) % list.length;
        key = list[order];
      }
      show(key);
    }

    // kind: '' | 'good' | 'warn'
    function status(text, kind = '') {
      const el = byId('pStatus');
      el.textContent = text;
      el.className = 'status' + (kind ? ' ' + kind : '');
    }

    byId('pSkip').addEventListener('click', next);

    // ---- listening
    function onFrame(frame) {
      if (currentTab !== 'chords' || !current) return;
      noteBars.forEach((bar, i) => {
        const value = frame.chroma ? frame.chroma[i] : 0;
        bar.style.height = Math.max(4, value * 100).toFixed(0) + '%';
      });
      detail(frame);
      if (locked) return;
      // Hints and the peak level belong to one strum: start over when the sound goes
      // quiet or when a new strum begins while the last one still rings.
      if (!frame.loud || !frame.chroma) {
        peak = 0;
        hints = {};
        return;
      }
      if (frame.onsetId !== hintStrum) {
        hintStrum = frame.onsetId;
        peak = 0;
        hints = {};
      }
      peak = Math.max(peak, frame.rms);

      const result = judge.feed(frame, current);
      if (!result) return;
      lastJudge = result;
      if (result.clean) {
        celebrateClean();
        return;
      }

      // Note hints come from the body of the strum (not the fading tail); show the most common.
      if (!result.r.ok && frame.rms >= peak * 0.3) {
        const hint = hintFor(result.r);
        hints[hint] = (hints[hint] || 0) + 1;
      }

      // Give the strum a moment before complaining, and don't change the message too often.
      const now = performance.now();
      if (result.bodyMs > 350 && now - lastMsgAt > 400) {
        lastMsgAt = now;
        if (result.dead.length) {
          status(stringHint(result.dead), 'warn');
        } else {
          const mostCommon = Object.entries(hints).sort((a, b) => b[1] - a[1])[0];
          if (mostCommon) status(mostCommon[0], 'warn');
        }
      }
    }

    function celebrateClean() {
      locked = true;
      count++;
      state.clean++;
      save();
      markDay();
      byId('pCount').textContent = count;
      status(`Clean ${current.key}!`, 'good');
      restartFlash(document.querySelector('.practice'));
      setTimeout(next, 1100);
    }

    // Names the strings that don't ring, with what to do about each kind.
    function stringHint(dead) {
      const open = dead.filter(d => d.fret === 0);
      const fretted = dead.filter(d => d.fret > 0);
      const sentences = [];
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

    function hintFor(match) {
      if (match.missing.length) return `Missing ${match.missing.join(' and ')}. Check that every string rings clearly.`;
      if (match.heard && match.heard !== current.key) return `Sounds like ${match.heard}. Check your finger positions.`;
      return 'Almost. Strum again and let it ring.';
    }

    // "Show detection details": a technical line about what the app hears, 4x per second.
    function detail(frame) {
      const el = byId('pDetail');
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
      el.textContent = parts.join(' · ');
    }

    Engine.listeners.add(onFrame);

    tabHandlers.chords = () => {
      if (!current) {
        order = -1; // so next() starts at the first chord of the list
        next();
      } else if (!locked) {
        status(Engine.running ? STRUM_PROMPT : MIC_PROMPT);
      }
    };

    return {
      // Called when the page is hidden. That can happen several times in one session (for
      // example when the page goes into the back/forward cache and comes back), so only the
      // clean chords not yet recorded are added, instead of the whole count again.
      finish() {
        const newClean = count - recordedCount;
        if (newClean > 0) addRecent(`Chord practice: ${newClean} clean`);
        recordedCount = count;
      },
    };
  })();

  // ===================================================================== drills: shared

  // Segment control: Metronome | One-minute changes.
  function setSeg(which) {
    byId('segMetro').setAttribute('aria-selected', String(which === 'metro'));
    byId('segMinute').setAttribute('aria-selected', String(which === 'minute'));
    byId('metroPanel').hidden = which !== 'metro';
    byId('minutePanel').hidden = which !== 'minute';
    if (which === 'metro') Minute.stop(false);
    else Metro.stop(false);
  }
  byId('segMetro').addEventListener('click', () => setSeg('metro'));
  byId('segMinute').addEventListener('click', () => setSeg('minute'));

  // One metronome click at `time` (AudioContext seconds); accented clicks are higher and louder.
  function click(time, accent) {
    const ctx = Engine.ctx;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? 2400 : 1800;
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, time + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
  }

  const LAG = 0.17; // seconds the FFT window trails the live sound

  // Per-chord results at the end of a drill: one row per chord, weakest first.
  // rows: [{key, ok, total, note, score?, tip?}] -> bar shows the clean share (blue) vs
  // misses (red). Sorted by score (higher = better; defaults to the clean share).
  function renderChordStats(el, rows) {
    el.innerHTML = '';
    if (!rows.length) return;
    const score = row => (row.score != null ? row.score : row.ok / row.total);
    rows = rows.slice().sort((a, b) => score(a) - score(b) || a.key.localeCompare(b.key));

    const head = document.createElement('div');
    head.className = 'stats-head';
    head.textContent = 'Per chord';
    el.appendChild(head);

    rows.forEach(row => {
      const rowEl = document.createElement('div');
      rowEl.className = 'stat-row';

      const name = document.createElement('span');
      name.className = 'stat-chord';
      name.textContent = row.key;

      const bar = document.createElement('span');
      bar.className = 'stat-bar';
      const fill = document.createElement('span');
      fill.className = 'stat-fill';
      fill.style.width = (row.total ? Math.round(100 * row.ok / row.total) : 0) + '%';
      bar.appendChild(fill);

      const text = document.createElement('span');
      text.className = 'stat-text';
      text.textContent = row.note;

      rowEl.append(name, bar, text);
      el.appendChild(rowEl);
    });

    // Only suggest a chord when one really was weaker than another.
    const weakest = rows[0];
    if (rows.length > 1 && score(weakest) < score(rows[rows.length - 1])) {
      const tip = document.createElement('p');
      tip.className = 'fine stat-tip';
      tip.textContent = weakest.tip || `Practise ${weakest.key} next: it was your weakest chord in this drill.`;
      el.appendChild(tip);
    }
  }

  // Appends one result box (a chord name, styled by className) to `container`.
  function resultBox(container, key, className) {
    const box = document.createElement('div');
    box.className = className;
    box.textContent = key;
    container.appendChild(box);
    return box;
  }

  // ===================================================================== metronome drill
  // Timeline in beats: a count-in (at least 4 beats), then `rounds` slots of `beats` beats,
  // one chord per slot. The chord counts if a clean strum is heard during its slot.
  const Metro = (() => {
    let run = null; // the drill in progress, or null

    // Storage key for bests: chord set (order-independent) and tempo.
    function seqKey() {
      return [...state.prefs.metroSeq].sort().join(' · ') + ` @ ${state.prefs.bpm}`;
    }

    // A fresh random order for every drill: random first chord, never the same chord twice in a row.
    function randomOrder(set, n) {
      const out = [];
      for (let i = 0; i < n; i++) {
        const options = set.filter(key => key !== out[i - 1]);
        out.push(options[Math.floor(Math.random() * options.length)]);
      }
      return out;
    }

    // ---- setup screen
    function renderSetup() {
      chips(byId('mChips'), ALL_KEYS, key => state.prefs.metroSeq.includes(key), key => {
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
        addSpan(key);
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

    // which: 'setup' | 'run' | 'done'
    function panel(which) {
      byId('mSetup').hidden = which !== 'setup';
      byId('mRun').hidden = which !== 'run';
      byId('mDone').hidden = which !== 'done';
    }

    // ---- running
    async function start() {
      if (state.prefs.metroSeq.length < 2) {
        toast('Pick at least two chords.');
        return;
      }
      if (!(await startMic())) return;
      const ctx = Engine.ctx;
      const beatDur = 60 / state.prefs.bpm;
      const beats = state.prefs.beats;
      const countIn = Math.max(4, beats);
      run = {
        order: randomOrder(state.prefs.metroSeq, state.prefs.rounds), // chord per slot
        beats,
        beatDur,
        countIn,
        rounds: state.prefs.rounds,
        t0: ctx.currentTime + 0.35,      // AudioContext time of the first beat
        nextBeat: 0,                     // next beat to schedule a click for
        results: new Array(state.prefs.rounds).fill(null), // per slot: null (open), true, false
        judge: strumJudge(),
        judgeSlot: -1,                   // slot the judge is currently listening for
        key: seqKey(),
      };
      run.total = countIn + run.rounds * beats;
      run.timer = setInterval(schedule, 25);
      schedule();

      byId('mBeatDots').innerHTML = '';
      for (let i = 0; i < beats; i++) {
        const dot = document.createElement('div');
        dot.className = 'beat' + (i === 0 ? ' first' : '');
        byId('mBeatDots').appendChild(dot);
      }
      byId('mResults').innerHTML = '';
      run.resEls = run.results.map((_, i) => resultBox(byId('mResults'), run.order[i], 'res'));

      panel('run');
      run.raf = requestAnimationFrame(draw);
    }

    // Schedules clicks slightly ahead (look-ahead scheduling) so timers never make them late.
    function schedule() {
      const ctx = Engine.ctx;
      while (run && run.nextBeat < run.total && run.t0 + run.nextBeat * run.beatDur < ctx.currentTime + 0.12) {
        const beat = run.nextBeat;
        // Accent the first beat of each chord-length bar, in the count-in too, so the clicks
        // match the beat dots (which cycle by beats per chord). The count-in is a whole number
        // of such bars (4 or 8 beats), so counting from the very first beat lines up with both.
        const accent = beat % run.beats === 0;
        click(run.t0 + beat * run.beatDur, accent);
        run.nextBeat++;
      }
    }

    function draw() {
      if (!run) return;
      const now = Engine.ctx.currentTime;
      const beat = (now - run.t0) / run.beatDur; // beats since the first beat (fractional)
      const inCountIn = beat < run.countIn;
      const slot = Math.floor((beat - run.countIn) / run.beats);
      let beatInBar;
      if (inCountIn) beatInBar = Math.floor(Math.max(0, beat)) % run.beats;
      else beatInBar = Math.floor(beat - run.countIn) % run.beats;
      const chordAt = s => run.order[clamp(s, 0, run.rounds - 1)];

      if (inCountIn) {
        byId('mProgress').textContent = `Get ready… ${Math.max(1, Math.ceil(run.countIn - beat))}`;
        byId('mNow').textContent = chordAt(0);
        byId('mNext').textContent = chordAt(1);
        byId('mNextDia').innerHTML = diagram(Music.CHORD_BY_KEY[chordAt(1)]);
      } else if (slot < run.rounds) {
        byId('mProgress').textContent = `Change ${slot + 1} of ${run.rounds}`;
        if (byId('mNow').textContent !== chordAt(slot) || run.shown !== slot) {
          run.shown = slot;
          byId('mNow').textContent = chordAt(slot);
          const nextKey = slot + 1 < run.rounds ? chordAt(slot + 1) : '–';
          byId('mNext').textContent = nextKey;
          byId('mNextDia').innerHTML = nextKey !== '–' ? diagram(Music.CHORD_BY_KEY[nextKey]) : '';
        }
        run.resEls.forEach((el, i) => el.classList.toggle('cur', i === slot));
      }

      [...byId('mBeatDots').children].forEach((dot, i) => dot.classList.toggle('on', beat >= 0 && i === beatInBar));

      // Mark misses once a slot (plus analysis lag) is over.
      const beatHeard = (now - LAG - run.t0) / run.beatDur - run.countIn;
      for (let s = 0; s < run.rounds; s++) {
        if (run.results[s] === null && beatHeard >= (s + 1) * run.beats) {
          run.results[s] = false;
          run.resEls[s].classList.add('miss');
        }
      }

      if (beat >= run.total + 0.3) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'drills') return;
      // Which slot this sound belongs to, allowing for the analysis lag.
      const beat = (frame.time - LAG - run.t0) / run.beatDur - run.countIn;
      if (beat < 0) return;
      const slot = Math.floor(beat / run.beats);
      if (slot >= run.rounds || run.results[slot] !== null) return;
      if (slot !== run.judgeSlot) {
        run.judgeSlot = slot;
        run.judge.reset();
      }
      const chord = Music.CHORD_BY_KEY[run.order[slot]];
      const result = run.judge.feed(frame, chord);
      if (result && result.clean) {
        run.results[slot] = true;
        run.resEls[slot].classList.add('ok');
        run.judge.reset();
        state.clean++;
        markDay();
      }
    }
    Engine.listeners.add(onFrame);

    // ---- results
    function doneLine(score, rounds, bpm, isBest, prev) {
      let text = `${score} of ${rounds} changes clean at ${bpm} BPM.`;
      if (isBest && prev) text += ' New best!';
      else if (prev) text += ` Best: ${prev.score}.`;

      const share = score / rounds;
      if (share >= 0.85) text += ' Try 5 BPM faster next time.';
      else if (share < 0.5) text += ' Try 5–10 BPM slower.';
      return text;
    }

    function finish() {
      const finished = run;
      stop(false);
      const score = finished.results.filter(Boolean).length;
      const prev = state.metro[finished.key];
      const isBest = !prev || score > prev.score;
      if (isBest) state.metro[finished.key] = { score, of: finished.rounds, at: Date.now() };
      addRecent(`Metronome ${finished.key} BPM: ${score}/${finished.rounds}`);
      save();

      byId('mScore').textContent = score;
      byId('mDoneLine').textContent = doneLine(score, finished.rounds, Math.round(60 / finished.beatDur), isBest, prev);

      const perChord = {}; // key -> {key, ok, total}
      finished.results.forEach((ok, i) => {
        const key = finished.order[i];
        perChord[key] = perChord[key] || { key, ok: 0, total: 0 };
        perChord[key].total++;
        if (ok) perChord[key].ok++;
      });
      renderChordStats(byId('mStats'), Object.values(perChord).map(p => ({
        ...p,
        note: `${p.ok} of ${p.total} clean · ${Math.round(100 * p.ok / p.total)}%`,
      })));

      byId('mDoneResults').innerHTML = '';
      finished.results.forEach((ok, i) => {
        resultBox(byId('mDoneResults'), finished.order[i], 'res ' + (ok ? 'ok' : 'miss'));
      });
      panel('done');
    }

    // toSetup = false: stop quietly (tab or segment change). The setup screen is still
    // shown if the drill was visibly running, but a results screen is left alone.
    function stop(toSetup = true) {
      if (!run) {
        if (toSetup) panel('setup');
        return;
      }
      clearInterval(run.timer);
      cancelAnimationFrame(run.raf);
      run = null;
      if (toSetup || !byId('mRun').hidden) {
        panel('setup');
        renderSetup();
      }
    }

    byId('mStart').addEventListener('click', start);
    byId('mStop').addEventListener('click', () => stop(true));
    byId('mAgain').addEventListener('click', () => {
      panel('setup');
      renderSetup();
    });
    renderSetup();
    return { stop, renderSetup };
  })();

  // ===================================================================== one-minute drill
  // Alternate between two chords for 60 s (after a 3 s count-down); each clean chord counts.
  const Minute = (() => {
    const COUNTDOWN_MS = 3000;
    const DRILL_MS = 60000;
    let run = null; // the drill in progress, or null

    // Storage key for a pair, independent of which chord is first.
    const canon = (a, b) => [a, b].sort().join(' ⇄ ');
    const bestFor = (a, b) => (state.minute[canon(a, b)] || {}).best;

    // ---- setup screen
    function renderSetup() {
      // Picking the chord that is already the other one swaps the pair.
      chips(byId('oChipsA'), ALL_KEYS, key => key === state.prefs.pairA, key => {
        if (key === state.prefs.pairB) state.prefs.pairB = state.prefs.pairA;
        state.prefs.pairA = key;
        save();
        renderSetup();
      });
      chips(byId('oChipsB'), ALL_KEYS, key => key === state.prefs.pairB, key => {
        if (key === state.prefs.pairA) state.prefs.pairA = state.prefs.pairB;
        state.prefs.pairB = key;
        save();
        renderSetup();
      });
      const best = bestFor(state.prefs.pairA, state.prefs.pairB);
      byId('oBestLine').textContent = best != null ? `Your best for ${state.prefs.pairA} and ${state.prefs.pairB}: ${best} changes` : NBSP;
    }

    // which: 'setup' | 'run' | 'done'
    function panel(which) {
      byId('oSetup').hidden = which !== 'setup';
      byId('oRun').hidden = which !== 'run';
      byId('oDone').hidden = which !== 'done';
    }

    // ---- running
    const expectedKey = () => (run.expect ? run.b : run.a);

    async function start() {
      if (!(await startMic())) return;
      run = {
        a: state.prefs.pairA,
        b: state.prefs.pairB,
        expect: Math.random() < 0.5 ? 0 : 1, // 0 = waiting for a, 1 = waiting for b
        count: 0,
        judge: strumJudge(),
        startAt: performance.now() + COUNTDOWN_MS,
        endAt: performance.now() + (COUNTDOWN_MS + DRILL_MS),
        lastChange: performance.now() + COUNTDOWN_MS,
        times: {}, // key -> seconds it took to switch to that chord, per change
      };
      byId('oCount').textContent = '0';
      setChord(expectedKey());
      panel('run');
      run.raf = requestAnimationFrame(draw);
    }

    function setChord(key) {
      byId('oNow').textContent = key;
      byId('oDia').innerHTML = diagram(Music.CHORD_BY_KEY[key]);
    }

    function draw() {
      if (!run) return;
      const now = performance.now();
      if (now < run.startAt) byId('oTimer').textContent = 'Ready… ' + Math.ceil((run.startAt - now) / 1000);
      else byId('oTimer').textContent = Math.max(0, Math.ceil((run.endAt - now) / 1000)) + 's';
      if (now >= run.endAt) {
        finish();
        return;
      }
      run.raf = requestAnimationFrame(draw);
    }

    function onFrame(frame) {
      if (!run || currentTab !== 'drills' || performance.now() < run.startAt) return;
      const key = expectedKey();
      const result = run.judge.feed(frame, Music.CHORD_BY_KEY[key]);
      if (result && result.clean) {
        const now = performance.now();
        (run.times[key] = run.times[key] || []).push((now - run.lastChange) / 1000);
        run.lastChange = now;
        run.count++;
        run.expect = 1 - run.expect; // switch to the other chord
        run.judge.reset();
        state.clean++;
        markDay();
        byId('oCount').textContent = run.count;
        setChord(expectedKey());
        restartFlash(byId('oRun'));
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
      stop(false, true);
      const pairKey = canon(finished.a, finished.b);
      const prev = (state.minute[pairKey] || {}).best;
      const isBest = prev == null || finished.count > prev;
      if (isBest) state.minute[pairKey] = { best: finished.count, at: Date.now() };
      recordMinuteDay(pairKey, finished.count);
      addRecent(`One minute ${finished.a} ⇄ ${finished.b}: ${finished.count}`);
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
          ? `Practise switching to ${c.key}: it took you longest.`
          : `Practise switching to ${c.key}: it didn't come out clean yet.`,
      })));

      byId('oDoneLine').textContent = doneLine(isBest, prev);
      panel('done');
    }

    // toSetup = false: stop quietly (tab or segment change); the setup screen is still shown
    // if the drill was visibly running. finishing = true: leave the panels to finish().
    function stop(toSetup = true, finishing = false) {
      if (run) {
        cancelAnimationFrame(run.raf);
        run = null;
      }
      if (finishing) return;
      if (toSetup || !byId('oRun').hidden) {
        panel('setup');
        renderSetup();
      }
    }

    byId('oStart').addEventListener('click', start);
    byId('oStop').addEventListener('click', () => stop(true));
    byId('oAgain').addEventListener('click', () => {
      panel('setup');
      renderSetup();
    });
    renderSetup();
    return { stop, renderSetup };
  })();

  tabHandlers.drills = () => {
    Metro.renderSetup();
    Minute.renderSetup();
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

  // One card per chord pair: a bar per practice day (best score that day), the latest and the
  // best bar labelled, and a line that shows the value of the bar you tap.
  function renderMinuteCharts(container) {
    container.innerHTML = '';
    const pairs = Object.entries(state.minuteDays)
      .map(([pairKey, days]) => ({ pairKey, days: Object.entries(days).sort((a, b) => a[0].localeCompare(b[0])) }))
      .filter(p => p.days.length)
      .sort((a, b) => b.days[b.days.length - 1][0].localeCompare(a.days[a.days.length - 1][0]));
    if (!pairs.length) {
      const empty = document.createElement('p');
      empty.className = 'fine';
      empty.textContent = 'No one-minute drills yet. Your daily best per chord pair will show up here as a chart.';
      container.appendChild(empty);
      return;
    }
    pairs.forEach(pair => container.appendChild(minuteChart(pair.pairKey, pair.days.slice(-CHART_DAYS))));
  }

  function minuteChart(pairKey, days) {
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
    title.textContent = pairKey;
    const summary = document.createElement('span');
    summary.className = 'mchart-summary';
    let summaryText = `latest ${latest} · best ${best}`;
    if (days.length > 1) {
      const change = latest - first;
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
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${pairKey}: one-minute best per day, latest ${latest}, best ${best}`);

    const baseline = document.createElementNS(svgNS, 'line');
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
      const bar = document.createElementNS(svgNS, 'path');
      bar.setAttribute('d', `M${x},${H - bottom} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${H - bottom} Z`);
      bar.setAttribute('class', 'mchart-bar' + (i === latestIndex ? ' latest' : ''));
      const tip = document.createElementNS(svgNS, 'title');
      tip.textContent = `${shortDate(day)}: ${score} changes`;
      bar.appendChild(tip);
      svg.appendChild(bar);

      // Hit target taller and wider than the bar, so a tap on a short bar still works.
      const hit = document.createElementNS(svgNS, 'rect');
      hit.setAttribute('x', left + slot * i); hit.setAttribute('y', 0);
      hit.setAttribute('width', slot); hit.setAttribute('height', H);
      hit.setAttribute('class', 'mchart-hit');
      hit.addEventListener('click', () => {
        caption.textContent = `${shortDate(day)}: ${score} changes`;
        svg.querySelectorAll('.mchart-bar').forEach((b, j) => b.classList.toggle('picked', j === i));
      });
      svg.appendChild(hit);

      if (i === latestIndex || i === bestIndex) {
        const label = document.createElementNS(svgNS, 'text');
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
      const label = document.createElementNS(svgNS, 'text');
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
        ? 'No weak spots: every string rings in at least 85% of your recent strums.'
        : `Play chords in Chord practice or the drills. After ${MIN_STRUMS_SHOWN} strums of a chord, strings that often don't ring show up here.`;
      container.appendChild(empty);
      return;
    }
    spots.forEach(spot => {
      const row = document.createElement('div');
      row.className = 'weak-row';
      const chord = document.createElement('span');
      chord.className = 'weak-chord';
      chord.textContent = spot.chord;
      const what = document.createElement('span');
      what.className = 'weak-what';
      what.textContent = spot.fret === 0
        ? `Open ${spot.label} string doesn't ring`
        : `${spot.label} string (fret ${spot.fret}) not pressed down well`;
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

  tabHandlers.progress = () => {
    byId('sStreak').textContent = streak();
    byId('sDays').textContent = state.days.length;
    byId('sClean').textContent = state.clean;

    seedMinuteDays();
    renderMinuteCharts(byId('sMinute'));
    renderWeakSpots(byId('sWeak'));

    const metroRows = Object.entries(state.metro)
      .map(([seq, entry]) => [`${seq} BPM: ${entry.score}/${entry.of}`, ago(entry.at)]);
    renderList(byId('sMetro'), metroRows, 'No metronome drills yet.');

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
    if (!e.target.checked) byId('pDetail').hidden = true;
  });

  // ---- reset progress (keeps the settings)
  byId('sReset').addEventListener('click', () => { byId('sResetConfirm').hidden = false; });
  byId('sResetNo').addEventListener('click', () => { byId('sResetConfirm').hidden = true; });
  byId('sResetYes').addEventListener('click', () => {
    const prefs = state.prefs;
    state = defaults();
    state.prefs = prefs;
    save();
    byId('sResetConfirm').hidden = true;
    tabHandlers.progress();
    toast('Progress reset.');
  });

  window.addEventListener('pagehide', () => Practice.finish());

  // ===================================================================== test harness (?test)
  // Used by the maintainer's browser tests: plays synthetic tones into the analyser
  // instead of using the microphone.
  if (new URLSearchParams(location.search).has('test')) {
    window.__fretTestMode = true;
    window.fretTest = {
      Engine,
      S: state,
      start: () => Engine.start(true),
      chord(key) {
        const freqs = Music.chordNotesMidi(Music.CHORD_BY_KEY[key]).map(Music.midiToFreq);
        pluck(freqs, { dest: Engine.analyser, gain: 0.6, dur: 3 });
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
})();
