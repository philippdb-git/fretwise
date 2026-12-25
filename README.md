# Fretwise

A small guitar practice web app for beginners: tuner, chord practice, chord-change drills
(metronome-paced and one-minute changes), playing along to your own songs, learning riffs, and
strumming practice. It runs in Chrome on Android and keeps progress in the phone's browser storage. There's no account and nothing is sent anywhere.

## Files

| File | What it is |
|---|---|
| `index.html`, `app.css`, `app.js` | The app |
| `music.js` | Chord shapes, pitch detection (YIN), chord matching (chroma) and strum onsets |
| `riffs.js` | Riffs: reading tab, waiting for each note, summary |
| `songs.js` | Songs: text format, import, playing order, summary, backup |
| `tools/songs.js` | Checks the songs in `songs/` (not in git) and bundles them for the phone: `node tools/songs.js` |
| `sw.js`, `manifest.webmanifest`, `icon*` | Offline cache and "Add to Home screen" support |
| `test/*.test.js` | Tests, one file per topic. All of them: `node test/all.js`. Some also use `recordings/` when it is there |
| `tools/release.js` | Raises the version number everywhere for a release: `node tools/release.js` |
| `tools/record_takes.py` | Guided recording of real guitar takes into `recordings/` (not in git) |
| `tools/analyze.js` | Replays `recordings/*.wav` through the app's detection: `node tools/analyze.js` |
| `tools/onsets.js` | Runs the strum-timing detector over `recordings/*.wav`: `node tools/onsets.js` |
| `tools/riff_replay.js` | Replays the riffs of a songs recording through the riff follower: `node tools/riff_replay.js file.wav` |
| `tools/chord_replay.js` | Replays a recording of chord practice, a drill or a song through the chord judging: `node tools/chord_replay.js file.wav` |
| `tools/strum_replay.js` | Replays a strumming debug recording (Settings → Show detection details, then "Save debug recording" after a session): `node tools/strum_replay.js file.wav` |

## Getting it on your phone

Browsers only allow the microphone on **https** pages (or `localhost`), so the app has to
be opened through one of these routes.

### Option A: GitHub Pages (permanent, recommended)
1. Create a free GitHub account and a new public repository, for example `fretwise`.
2. Upload all files in this folder. `test/`, `tools/` and this README aren't needed on the phone.
   **Never upload `songs/`, `recordings/` or `.claude/`:** the repository is public, and they hold copyrighted
   songs, your own recordings and local settings. (With git this is automatic: `.gitignore` leaves them out.)
3. Go to the repo's Settings → Pages, pick "Deploy from a branch", branch `main`, folder `/`.
4. After a minute, open `https://<your-user>.github.io/fretwise/` in Chrome on the phone.
5. Chrome menu (⋮) → **Add to Home screen** (or **Install app**).

### Option B: quick test over home Wi-Fi (no account)
1. On the computer, in this folder: `python3 -m http.server 8000`
2. On the phone, open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`,
   enter `http://192.168.0.37:8000` (the computer's address), set it to **Enabled** and relaunch Chrome.
3. Open `http://192.168.0.37:8000`. This only works while the computer is on and serving.

### Option C: USB cable
With USB debugging on: `adb reverse tcp:8000 tcp:8000`, then open `http://localhost:8000` on the phone.

## Tips for good detection
- Put the phone 30–60 cm from the guitar, in a quiet room.
- Strum once and let the chord ring. Muted or buzzing strings show up as "Missing …".
- By default the app hears everything but silence. Switch "Set mic sensitivity automatically" off
  (Progress → Settings) only if you want to set the level by hand.
- Detection is deliberately lenient. G7 also counts as G, and Fmaj7 as F.
- Each string of the shape must ring at its exact pitch: open strings not touched by a finger,
  fretted strings pressed down properly. The threshold (13 dB, `STRING_RING_DB` in `music.js`)
  leans generous on purpose.
- Some faults can't be heard reliably: a string whose note a lower string's overtone also produces
  (for example the open B in Em, or the high E in C) may still pass when muted. Chord practice names
  these strings under the chord (`coveredStrings` in `music.js`).
- If a chord isn't recognized, turn on **Show detection details** in Settings to see what the app hears.
- After each strumming session a short coach lists up to three findings with a tip each (rushing
  in part of the bar, speeding up, hitting the strings on empty slots, …) and shows the timing per slot.
- The phone's **Back** button goes up one screen inside the app. On a tab's first screen it takes two
  presses to leave.
- Strumming practice only checks timing, not the chord or the strum direction. The phone's sound
  delay (speaker + mic) is measured from the 4 count-in clicks of every session and taken off every
  strum. With headphones the mic can't hear the clicks: use the timing check (strum on 8 clicks) instead.
- Metronome drills play your chosen chords in a new random order every time (never the same chord twice in a row).

## Songs
Songs are chords per bar in a small text format. On the computer, keep one `.txt` per song in `songs/`
(not in git: the repository is public and most songs are copyrighted), then run `node tools/songs.js`.
It reports mistakes with file and line, and writes `songs/fretwise-songs.txt`. Get that file onto the
phone and open it with Drills → Songs → Import songs (one file can hold songs and riffs; the app sorts them into its two sections). Importing again replaces songs with the same `id`
and keeps their results. Songs can also be typed in or changed in the app.

```
title: My song
artist: Me
id: my-song            (optional; default: the file name, or title and artist)
bpm: 90                (default 80)
time: 3/4              (4/4 or 3/4, default 4/4)
capo: 2                (optional)
pattern: D-DU-UDU      (optional, only shown: D down, U up, - no strum, one per eighth note)

[Verse] x2
| G | D | Em | C |     one chord per bar
[Chorus]
| Am D | G . . C |     two chords share the bar; a dot holds the chord one more beat
| NC | % | G | x2      no chord; same bar again; the whole line twice
[Verse]                no bars: the earlier section again
```

Scales (`SCALES` in `songs.js`) are always at the bottom of the Riffs list, and work like riffs.

Riffs are tab in their own section. Notes in one column are played together (fingerpicking).
The app then checks every note of the step on its own; a note hidden by a ringing lower string an
octave below is let through. Normal tab works (`A|-0-2-3h5-|`); with a count line above it, the tab is drawn in rhythm (the app still waits for each note, however long it takes):

```
title: My riff

[Riff]
    1 & 2 & 3 & 4 &
A | . . . . 2 . . . |
E | 0 . 3 . . . 0 . |
```
`1 e & a` works for sixteenth notes. A string that comes up again, or an empty line, starts the next row.
Pasted tab may have text around it (chord names, `PM----|`, remarks): it is left out, and the app says how many lines.
The sections of a riff can be learned one by one, or played one after another as one song. `[Verse]` without tab repeats the
earlier section, so a list of such headers at the end can hold the order of the song.
Only standard tuning: tab for drop D and other tunings is refused.

(The remarks behind the bars in the first example are only explanations; comments in a song file go on their own line, starting with `#`.)
Chords are the keys in `music.js`, for example `G`, `G-big`, `G5-rock`, `F` (mini F), `F-barre`, `G/B`.

## Updating
For a release, run `node tools/release.js`. It raises the version in `sw.js`, `app.js` and `index.html`
and runs `test/version.test.js`, which checks that they agree: a page with scripts of another version breaks the app.
