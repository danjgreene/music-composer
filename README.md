# 🎼 Music Composer

Get the melodies in your head into orchestrated music: **hum it, play it, tab it or write it on a staff**,
pick chords, choose a film-score or classic-rock style, and hear it played by a full ensemble.
Then export audio, MIDI for your DAW, or an engraved score.

It runs on your own computer. The **Ask Claude** feature uses your existing Claude login through
Claude Code, so you don't need an API key.

---

## Quickest way to try it: GitHub Codespaces (nothing to install)

1. On GitHub, open this repo and switch to the branch `ccr-261c6347-3jq2az`.
2. Click **Code → Codespaces → Create codespace on ccr-261c6347-3jq2az**.
3. Wait a few minutes the first time. The app opens in a new browser tab by itself.
   If it doesn't, open the **Ports** tab at the bottom of the editor and click the 🌐 icon next to port 8000.

Codespaces is free for personal accounts for many hours a month. Stop the codespace when you're done
(github.com/codespaces) so it doesn't use up your hours.

## Quick start (run it on your own computer)

You need **Python 3.11+** and **Node.js 18+**. The app runs on your own computer at **http://localhost:8000**,
and only while its launcher window is open.

**Windows**
1. Install [Python](https://www.python.org/downloads/) and tick **"Add python.exe to PATH"** in the installer.
   Then install [Node.js LTS](https://nodejs.org).
2. Get the code: `git clone -b ccr-261c6347-3jq2az https://github.com/danjgreene/music-composer.git`.
   Or, on GitHub, switch to that branch, then **Code → Download ZIP** and unzip it.
3. Double-click **`start.bat`** in the `music-composer` folder. The first run installs everything, which takes a
   few minutes. Then your browser opens the app. Keep the black window open while you use it.

**Mac / Linux**: `./start.sh`

Use **Chrome or Edge** for the best microphone and MIDI support.

### Turn on "Ask Claude"

```bash
npm install -g @anthropic-ai/claude-code   # once
claude                                     # once: log in with your Anthropic account, then /exit
./start.sh                                 # restart the app
```

Claude runs through your own login with no extra setup. To pick a model, start with `CLAUDE_MODEL=opus ./start.sh`.

### Optional
* **ffmpeg** (`brew install ffmpeg`) lets you upload MP3/M4A voice memos. WAV works without it.
* A **USB/Bluetooth MIDI keyboard** works automatically in Chrome or Edge.

---

## How to use it

1. **Capture the idea** (top panel)
   * 🎤 **Hum / Record**: set the tempo, press record, hum on "doo" or "da". You get a 1-bar count-in and a
     click (wear headphones). It also hears **strummed guitar chords** and turns them into a chord progression,
     and you can upload a voice memo instead.
   * 🎹 **Keyboard**: click the on-screen piano, use your computer keys (`A W S E D F T G Y H U J K`,
     `Z`/`X` change octave) or a MIDI keyboard. **Step entry** adds one note per key at the cursor using the
     chosen note length. **Live record** plays along with a click and snaps your timing to the grid.
   * 🎸 **Tab**: paste guitar or bass tab. Use its top line as the melody, or read it as a chord progression.
   * 📁 **Import**: MIDI, MusicXML (from MuseScore, Sibelius or Finale), ABC, or a saved project.
2. **Fix it on the staff.** Click to add notes, drag to move them, `↑`/`↓` to nudge (add `Shift` for an
   octave), `⌫` to delete, and `1`–`5` to pick note lengths. Click above the staff to set the cursor, and click
   a chord to change it.
3. **Chords**: press **✨ Suggest chords**, which suits the style you've picked, or type a chart like
   `| Dm | Bb | F | C |`.
4. **Style**: choose one of these:
   * 🎬 **Epic Cinematic**, **Emotional / Intimate**, **Adventure / Heroic**
   * 🎸 **70s Arena Rock**, **80s Power Ballad**, **90s Alt Rock**
   * ⚡ **Rock + Orchestra**

   **Build over N passes** plays your theme N times and grows it each time, for example
   intimate → full → epic, then adds an ending on the home chord.
5. **🎼 Orchestrate** writes the arrangement. Press **Space** to play it. In **Tracks & mixer** you can swap
   instruments, mute, solo and balance the mix. **Full score** shows the engraved score.
6. **💬 Ask Claude** for musical direction, for example "make it darker", "give the theme to the horns",
   "make the ending huge" or "reharmonize with more cinematic chords". Claude reworks the chords, style,
   build and instruments, and explains what it changed.
7. **Export**: WAV audio, **MIDI** (one track per instrument, with chord names as markers, so it drops straight
   into Logic, Cubase, Studio One or Reaper) or **MusicXML** for notation apps.

Your work saves automatically in the browser. Use **Save** to keep a copy as a file.

### Once you have a DAW
Export MIDI and load each track with better sample libraries. Free options to start with:
Spitfire LABS, BBC Symphony Orchestra Discover, and the VSCO 2 Community Orchestra.
The app's built-in sounds are General MIDI soundfonts, which are fine for sketching. A DAW with good libraries
is how the final version will sound polished.

---

## How it works

```
 INPUTS                             ENGINE (Python, backend/)                     OUTPUT
 🎤 hum / voice memo ── pYIN pitch tracking ─┐
 🎸 strummed chords ─── chroma + templates ──┤
 🎸 tabs ───────────── tab parser ───────────┤                                   🔊 play in browser
 🎹 keyboard / MIDI ─── (browser) ───────────┼─► shared score ─► harmonizer ─►     🎧 WAV
 ✏️ staff ──────────── (browser) ───────────┤      (notes,     arranger    ─►    🎛 MIDI
 📁 MIDI/MusicXML/ABC ─ music21 / mido ──────┘      chords)        ▲             🎼 MusicXML / score
                                                                   │
                                              💬 Claude (your login) picks style,
                                                 chords, dynamics, instruments
```

* `backend/composer/theory.py`: chord symbols, key detection, chord detection, and a style-aware **harmonizer**.
  It searches for the best chord sequence (Viterbi search), scoring how well each chord fits the melody and how
  typical each chord change is for the style.
* `backend/composer/arranger.py`: the **orchestration engine**. Seven ensemble styles are built from part
  writers: melody doublings, chord pads, arpeggios, ostinatos, basslines, power chords, counter-lines,
  timpani, taiko and drum patterns. It keeps voice-leading smooth, holds every note inside the instrument's
  real range, keeps accompaniment below the tune, and builds intensity across passes.
* `backend/composer/ai.py`: Claude acts as **music director**. It returns a structured plan (style, chords,
  intensity per bar, instrument changes, and an optional new melody). The engine then turns that plan into
  notes, so everything stays playable.
* `backend/composer/transcribe.py`, `tabs.py`, `fileio.py`: the input and output converters.
* `frontend/`: React + TypeScript. It has the staff editor, the virtual or MIDI keyboard, the recorder, the
  mixer and piano roll, Verovio for engraving, and smplr for sampled instruments, with a built-in synth
  fallback for when you're offline.

### Development

```bash
./start.sh dev                               # hot reload: UI on :5173, engine on :8000
cd backend && .venv/bin/python -m pytest     # engine tests
```

See [`docs/ROADMAP.md`](docs/ROADMAP.md) for what's next.
