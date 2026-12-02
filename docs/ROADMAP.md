# Roadmap

## ✅ Built so far

* A shared score model, a local web app, and a one-command launcher.
* Inputs:
  * humming, singing or single notes, transcribed with pYIN, corrected for tuning and snapped to the beat
  * strummed chords from audio
  * ASCII tabs, read as a melody or as a chord progression
  * an on-screen keyboard, your computer keyboard, or a MIDI keyboard, by step entry or live recording
  * an interactive staff editor
  * MIDI, MusicXML and ABC imports
* A harmonizer that suits the chosen style, chord-chart entry, and key detection.
* An arranger with 7 styles (3 cinematic, 3 classic rock, 1 hybrid). It builds across passes, keeps
  voice-leading smooth, keeps parts in range and below the melody, and adds an ending.
* Claude as music director through your local Claude Code login, with structured plans.
* Playback with sampled instruments, hall reverb, humanized timing, and a mixer with mute, solo, volume and
  instrument swaps.
* Exports: WAV, MIDI (multitrack, with chord markers), MusicXML, and an engraved score in the browser.
* Undo and redo, autosave, and project files.

## Next up (suggested order)

1. **Song sections.** Name sections like Intro, Verse, Chorus and Bridge, each with its own style and
   intensity. Claude would plan the whole form: "verse A, chorus B, bridge, final chorus up a key".
2. **Better sound.** Optional higher-quality sample sets (VSCO 2 CE and Sonatina, loaded locally),
   articulations (legato, staccato, tremolo, swells) and dynamics curves (MIDI CC1/CC11) in the MIDI export.
3. **Claude as co-writer.** "Write a B section that answers this theme", countermelodies, variations, and a
   rock solo built from the melody. Claude would write the notes, then the engine would check the ranges.
4. **Guitar-first tools.** A tab view of guitar parts, polyphonic audio transcription with Basic Pitch for
   recordings that mix chords and melody, and Guitar Pro (.gp) import with alphaTab.
5. **Reading sheet music.** Turn a photo or PDF of printed sheet music into notes with Audiveris.
6. **Editing the arrangement.** Edit any instrument's notes in a piano roll, and lock parts you like before
   asking for changes.
7. **Printed parts.** Per-instrument parts as PDFs, transposed for horns, trumpets and clarinets.
8. **Desktop app.** Package it with Tauri or Electron so it opens like a regular app.
