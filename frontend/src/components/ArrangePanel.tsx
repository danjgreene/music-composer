import { useEffect, useState } from 'react'
import type { ChordEvent, StyleInfo } from '../types'
import { chordsToChart } from '../music'

interface Props {
  styles: StyleInfo[]
  style: string
  onStyle: (s: string) => void
  passes: number
  onPasses: (n: number) => void
  chords: ChordEvent[]
  beatsPerBar: number
  onChart: (text: string) => Promise<void>
  onHarmonize: (perBar: number) => Promise<void>
  onArrange: () => Promise<void>
  onAsk: (req: string) => Promise<void>
  claude: boolean | null
  busy: string | null
  explanation: string | null
  hasMelody: boolean
}

const FAMILY_LABEL: Record<string, string> = { cinematic: '🎬 Film score', rock: '🎸 Classic rock', hybrid: '⚡ Hybrid' }

const IDEAS = [
  'Make it darker and more mysterious, like a thriller cue',
  'Build to a huge, emotional climax with choir and full brass',
  'Turn it into an 80s power ballad with a soaring guitar solo feel',
  'Reharmonize with richer, more cinematic chords',
  'Make it a 70s arena rock anthem',
  'Start intimate with just piano and solo cello',
]

export default function ArrangePanel(p: Props) {
  const [chart, setChart] = useState('')
  const [ask, setAsk] = useState('')
  const [perBar, setPerBar] = useState(1)
  useEffect(() => setChart(chordsToChart(p.chords, p.beatsPerBar)), [p.chords, p.beatsPerBar])
  const families = ['cinematic', 'rock', 'hybrid']

  return (
    <div className="arrange">
      <section>
        <h3>1 · Chords</h3>
        <textarea className="mono chart" rows={2} value={chart} onChange={(e) => setChart(e.target.value)}
          placeholder="| Dm | Bb | F | C |  (type or paste a chord chart)" onBlur={() => chart !== chordsToChart(p.chords, p.beatsPerBar) && p.onChart(chart)} />
        <div className="row">
          <button disabled={!p.hasMelody || !!p.busy} onClick={() => p.onHarmonize(perBar)} className="primary">
            ✨ Suggest chords for my melody
          </button>
          <select value={perBar} onChange={(e) => setPerBar(Number(e.target.value))} title="Harmonic rhythm">
            <option value={1}>1 per bar</option>
            <option value={2}>2 per bar</option>
          </select>
        </div>
        <p className="hint">Suggestions follow the selected style (film scores lean on ♭VI–♭VII–i and add9 colours; rock on I–♭VII–IV).</p>
      </section>

      <section>
        <h3>2 · Style</h3>
        {families.map((f) => (
          <div key={f} className="style-family">
            <div className="fam">{FAMILY_LABEL[f]}</div>
            <div className="style-grid">
              {p.styles.filter((s) => s.family === f).map((s) => (
                <button key={s.id} className={`style-card ${p.style === s.id ? 'on' : ''}`} onClick={() => p.onStyle(s.id)} title={s.description}>
                  <b>{s.name}</b>
                  <span>{s.description}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        <label className="passes">
          <span>Build over <b>{p.passes}</b> {p.passes === 1 ? 'pass' : 'passes'} of the theme</span>
          <input type="range" min={1} max={4} value={p.passes} onChange={(e) => p.onPasses(Number(e.target.value))} />
          <span className="hint">{p.passes === 1 ? 'One pass that grows from intimate to epic.' : `Each pass gets bigger: ${p.passes === 2 ? 'gentle → full' : p.passes === 3 ? 'intimate → full → epic' : 'intro → verse → build → finale'}.`}</span>
        </label>
        <button className="arrange-btn" disabled={!!p.busy} onClick={p.onArrange}>
          {p.busy === 'arrange' ? 'Orchestrating…' : '🎼 Orchestrate'}
        </button>
      </section>

      <section>
        <h3>3 · Direct it with Claude</h3>
        {p.claude === false && (
          <p className="warn">
            Claude Code wasn't found on this computer. Install it and log in once with your Anthropic account
            (see README), then restart the app. Everything else works without it.
          </p>
        )}
        <textarea rows={3} value={ask} onChange={(e) => setAsk(e.target.value)}
          placeholder="Tell Claude what you hear in your head… e.g. 'Make the second half triumphant, give the theme to the horns'" />
        <div className="chips">
          {IDEAS.map((i) => <button key={i} className="chip" onClick={() => setAsk(i)}>{i}</button>)}
        </div>
        <button className="primary" disabled={!ask.trim() || !!p.busy || p.claude === false} onClick={() => p.onAsk(ask)}>
          {p.busy === 'claude' ? 'Claude is thinking… (up to a minute)' : '💬 Ask Claude to arrange'}
        </button>
        {p.explanation && <div className="claude-says"><b>Claude:</b> {p.explanation}</div>}
      </section>
    </div>
  )
}
