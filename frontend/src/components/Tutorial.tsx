import { useState } from 'react'

const STEPS = [
  {
    icon: '🎤',
    title: 'Capture your idea',
    body: (
      <>
        <p>In the <b>Capture</b> panel, choose how you want to get the music in:</p>
        <ul>
          <li><b>🎤 Record</b>: choose <b>Voice</b> to hum or sing, <b>Guitar melody</b> to pick a riff or melody, or
            <b> Guitar chords</b> to strum a progression. Press <b>● Record</b>, wait for the 4 count-in clicks, play, then press <b>■ Stop</b>.</li>
          <li><b>🎹 Keyboard</b>: click the on-screen piano or use your computer keys (A S D F G H J K).</li>
          <li><b>🎸 Tab</b>: paste guitar tab. <b>📁 Import</b>: open MIDI or MusicXML files.</li>
        </ul>
        <p className="tip">Set the <b>Tempo</b> (top bar) before recording so the rhythm comes out right.</p>
      </>
    ),
  },
  {
    icon: '▶',
    title: 'Listen back and fix it',
    body: (
      <>
        <p>Your notes appear on the <b>staff</b>. Press <b>▶ Play my melody</b> (above the staff) or the <b>Space bar</b> to hear them.
          A red line follows along.</p>
        <ul>
          <li><b>Click</b> the staff to add a note, <b>drag</b> a note to move it.</li>
          <li>Select a note, then use <b>↑ ↓</b> to change pitch and <b>Delete</b> to remove it.</li>
          <li>Pick note lengths with the buttons above the staff.</li>
          <li><b>↶ Undo</b> (Ctrl+Z) is always there.</li>
        </ul>
      </>
    ),
  },
  {
    icon: '🎶',
    title: 'Choose chords and a style',
    body: (
      <>
        <p>On the right:</p>
        <ul>
          <li><b>✨ Suggest chords</b> harmonizes your melody automatically. Or type your own, e.g. <code>| Am | F | C | G |</code>.</li>
          <li>Pick a <b>style</b>: Epic Cinematic, Emotional, Adventure, 70s Arena Rock, 80s Power Ballad, 90s Alt Rock or Rock + Orchestra.</li>
          <li><b>Build over N passes</b> repeats your theme, getting bigger each time (quiet → full → epic).</li>
        </ul>
      </>
    ),
  },
  {
    icon: '🎼',
    title: 'Orchestrate and listen',
    body: (
      <>
        <p>Press <b>🎼 Orchestrate</b>, then <b>▶ Orchestra</b> (top bar) or Space to hear the full arrangement.</p>
        <ul>
          <li>In <b>Tracks &amp; mixer</b>, change any instrument, mute (M), solo (S) or adjust volume.</li>
          <li><b>Full score</b> shows the sheet music.</li>
          <li><b>💬 Ask Claude</b> lets you describe changes in words ("darker", "give the theme to the horns").</li>
          <li><b>Export</b> saves audio, MIDI for a DAW, or MusicXML for notation software.</li>
        </ul>
        <p className="tip">There's a demo melody loaded. Try ▶ Play my melody, then 🎼 Orchestrate, then ▶ Orchestra.</p>
      </>
    ),
  },
]

export default function Tutorial({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0)
  const s = STEPS[i]
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="How to use Music Composer">
        <div className="modal-head">
          <span className="dots">
            {STEPS.map((_, k) => (
              <button key={k} className={k === i ? 'on' : ''} onClick={() => setI(k)} aria-label={`Step ${k + 1}`}>{k + 1}</button>
            ))}
          </span>
          <button className="x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">
          <div className="big-ico">{s.icon}</div>
          <h2>Step {i + 1}: {s.title}</h2>
          {s.body}
        </div>
        <div className="modal-foot">
          <button onClick={onClose}>Skip</button>
          <span className="spacer" />
          {i > 0 && <button onClick={() => setI(i - 1)}>← Back</button>}
          {i < STEPS.length - 1 ? (
            <button className="primary" onClick={() => setI(i + 1)}>Next →</button>
          ) : (
            <button className="primary" onClick={onClose}>Start composing</button>
          )}
        </div>
      </div>
    </div>
  )
}
