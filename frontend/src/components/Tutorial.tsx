import { useEffect, useRef, useState } from 'react'

const SLIDES = [
  {
    icon: '🎼',
    title: 'From the idea in your head to a full orchestra',
    text: 'Four steps, shown across the top of the screen. Go through them in order; you can always go back.',
    points: ['1. Capture: sing, play guitar, use the keyboard or paste tab', '2. Edit: listen back and fix any notes', '3. Arrange: pick chords and a style', '4. Listen: hear the orchestra, tweak it, export it'],
  },
  {
    icon: '▶',
    title: 'Listen any time',
    text: 'The player bar at the bottom of the screen is always there. Press ▶ (or the Space bar) to hear your melody, or the full orchestra once you’ve made one.',
    points: ['Off-pitch singing is auto-tuned to your key.', 'Too many sharps or flats? The Edit step suggests an easier key.', 'Made a mistake? Undo is in the top bar (Ctrl+Z).'],
  },
  {
    icon: '💬',
    title: 'Shape it in plain words',
    text: 'In the Listen step you can ask Claude for changes like “darker”, “bigger ending” or “give the tune to the horns”.',
    points: ['There’s a demo melody loaded so you can try everything right away.', 'Reopen this guide with “Help” in the top bar.'],
  },
]

export default function Tutorial({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0)
  const primary = useRef<HTMLButtonElement>(null)
  useEffect(() => primary.current?.focus(), [i])
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const s = SLIDES[i]
  const last = i === SLIDES.length - 1
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="tut-title">
        <div className="modal-body">
          <div className="big-ico" aria-hidden>{s.icon}</div>
          <h2 id="tut-title">{s.title}</h2>
          <p>{s.text}</p>
          <ul>{s.points.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
        <div className="modal-foot">
          <div className="dots" aria-label={`Page ${i + 1} of ${SLIDES.length}`}>
            {SLIDES.map((_, k) => <span key={k} className={k === i ? 'on' : ''} />)}
          </div>
          <span className="spacer" />
          {!last && <button className="btn-ghost" onClick={onClose}>Skip</button>}
          {i > 0 && <button className="btn-secondary" onClick={() => setI(i - 1)}>Back</button>}
          <button ref={primary} className="btn-primary" onClick={() => (last ? onClose() : setI(i + 1))}>{last ? 'Get started' : 'Next'}</button>
        </div>
      </div>
    </div>
  )
}
