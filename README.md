# 🎼 Music Composer

Get the melodies in your head into orchestrated music: **hum it, play it, tab it or write it on a staff**,
pick chords, choose a film-score or classic-rock style, and hear it played by a full ensemble.
Then export audio, MIDI for your DAW, or an engraved score.

It runs on your own computer. The **Ask Claude** feature uses your existing Claude login through
Claude Code, so you don't need an API key.

---

## Always-on link (recommended)

The app can live at one permanent web address that updates itself every time new code is pushed.
It's hosted free on Hugging Face Spaces. One-time setup:

1. Create a free account at **huggingface.co** (sign up).
2. Go to **huggingface.co/settings/tokens** → **Create new token** → choose **Write** → **Create** → **copy** the token.
3. On GitHub, open this repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
   Name: `HF_TOKEN`, Secret: paste the token → **Add secret**.
4. Open the repo's **Actions** tab → **Deploy to Hugging Face** → **Run workflow** (only needed this first time).

After 5–10 minutes the app is live at `https://<your-hf-username>-music-composer.hf.space`. Bookmark it.
Every later update deploys automatically; the version is shown in the bottom-right corner of the app.
(The free Space sleeps after a couple of days unused. The first visit after that takes about a minute to wake it.)

## Or: GitHub Codespaces (nothing to install)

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

The app walks you through four steps, shown across the top. A short guide opens the first time; reopen it with **Help**.
The **player bar** at the bottom is always there: press ▶ or the **Space bar** to hear your melody or the orchestra.

1. **Capture**: choose how to get your idea in:
   - **Sing or hum**: auto-tune snaps off-pitch notes to your key
   - **Guitar melody**: single notes or riffs
   - **Guitar chords**: a strummed progression
   - **Keyboard**: on-screen, computer keys or a MIDI keyboard
   - **Guitar tab**: paste it in
   - **Open a file**: MIDI, MusicXML, ABC or a saved project

   Set the tempo, press **Record**, wait for the 4 clicks, play, then press **Stop**.
2. **Edit**: listen back and fix notes on the staff (click to add, drag to move). If your melody is in a key with
   lots of sharps or flats, the app offers an easier key. You'll also find transpose, **Fix notes outside the key**,
   and treble or bass clef here.
3. **Arrange**: get suggested chords (or type your own per bar), pick a style, and choose how much it builds up.
   Then press **🎼 Orchestrate**.
4. **Listen**: play the orchestra, change instruments, mute or solo parts, read the sheet music, ask Claude for
   changes in plain words, and export audio, MIDI or MusicXML.

Your work saves automatically in the browser. **File → Save project file** keeps a copy as a file. The app checks
for updates every time `start.sh` runs, and the version is shown at the bottom right.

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
