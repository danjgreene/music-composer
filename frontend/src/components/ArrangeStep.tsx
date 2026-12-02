import { useEffect, useState } from 'react'
import type { ChordEvent, StyleInfo } from '../types'
import { chordsToChart, prettyChord } from '../music'

interface Props {
  styles: StyleInfo[]
  style: string
  onStyle: (s: string) => void
  passes: number
  onPasses: (n: number) => void
  chords: ChordEvent[]
  bars: number
  beatsPerBar: number
  onChords: (c: ChordEvent[]) => void
  onChart: (text: string) => Promise<boolean>
  onSuggest: (perBar: number) => Promise<void>
  busy: string | null
  hasMelody: boolean
  onPlaySketch: () => void
}

const FAMILY: Record<string, { label: string; icon: string }> = {
  cinematic: { label: 'Film score', icon: '🎬' },
  rock: { label: 'Classic rock', icon: '🎸' },
  hybrid: { label: 'Hybrid', icon: '⚡' },
}

const BUILD = [
  { n: 1, label: 'Once', sub: 'Grows within one play-through' },
  { n: 2, label: 'Twice', sub: 'Soft, then full' },
  { n: 3, label: '3 times', sub: 'Soft → full → epic' },
  { n: 4, label: '4 times', sub: 'Intro → verse → build → finale' },
]

const CHORD_RE = /^[A-G][#b♯♭]?(m|maj|min|dim|aug|sus2|sus4|sus|5|6|7|9|maj7|m7|m7b5|dim7|add9|madd9|maj9|m9|m6|7sus4|M7|-|\+|°|ø)*(\/[A-G][#b♯♭]?)?$/

export default function ArrangeStep(p: Props) {
  const { bars, beatsPerBar: bpb } = p
  const [perBar, setPerBar] = useState(1)
  const [chart, setChart] = useState('')
  const [chartOpen, setChartOpen] = useState(false)
  useEffect(() => setChart(chordsToChart(p.chords, bpb)), [p.chords, bpb])

  // One editable cell per bar (first chord of each bar; extra chords shown read-only)
  const cells = Array.from({ length: Math.max(bars, 1) }, (_, b) => {
    const inBar = p.chords.filter((c) => c.start >= b * bpb - 1e-6 && c.start < (b + 1) * bpb - 1e-6)
    const held = p.chords.find((c) => c.start < b * bpb - 1e-6 && c.start + c.duration > b * bpb + 1e-6)
    return { bar: b, chords: inBar, held }
  })

  const setBarChord = (bar: number, value: string) => {
    const v = value.trim()
    const others = p.chords.filter((c) => !(c.start >= bar * bpb - 1e-6 && c.start < (bar + 1) * bpb - 1e-6))
      .map((c) => (c.start < bar * bpb && c.start + c.duration > bar * bpb ? { ...c, duration: bar * bpb - c.start } : c))
    const next = v ? [...others, { symbol: v, start: bar * bpb, duration: bpb }] : others
    p.onChords(next.sort((a, b) => a.start - b.start))
  }

  return (
    <div className="arrange-step">
      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>Chords</h2>
            <p className="sub">The harmony under your melody. Let the app suggest them, or type your own.</p>
          </div>
          <div className="actions">
            <select aria-label="Chords per bar" value={perBar} onChange={(e) => setPerBar(Number(e.target.value))}>
              <option value={1}>1 chord per bar</option>
              <option value={2}>2 chords per bar</option>
            </select>
            <button className="btn-secondary" disabled={!p.hasMelody || !!p.busy} onClick={() => p.onSuggest(perBar)}>
              {p.busy === 'harmonize' ? 'Thinking…' : p.chords.length ? '✨ Suggest different chords' : '✨ Suggest chords'}
            </button>
            {p.chords.length > 0 && <button className="btn-ghost" onClick={p.onPlaySketch}>▶ Hear with chords</button>}
          </div>
        </header>
        <div className="bars" role="list">
          {cells.map(({ bar, chords, held }) => {
            const first = chords[0]
            const value = first?.symbol ?? ''
            const invalid = value !== '' && !CHORD_RE.test(value)
            return (
              <div className="bar-cell" role="listitem" key={bar}>
                <span className="bar-num">Bar {bar + 1}</span>
                <input aria-label={`Chord for bar ${bar + 1}`} className={invalid ? 'invalid' : ''} defaultValue={value} key={`${bar}-${value}`}
                  placeholder={held ? `(${prettyChord(held.symbol)})` : '-'}
                  onBlur={(e) => e.target.value.trim() !== value && setBarChord(bar, e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                {chords.slice(1).map((c, i) => <span key={i} className="extra-chord">+ {prettyChord(c.symbol)}</span>)}
              </div>
            )
          })}
        </div>
        <button className="link" onClick={() => setChartOpen(!chartOpen)} aria-expanded={chartOpen}>
          {chartOpen ? 'Hide chord chart' : 'Paste a chord chart instead'}
        </button>
        {chartOpen && (
          <div className="chart-box">
            <textarea className="mono" rows={2} value={chart} onChange={(e) => setChart(e.target.value)}
              placeholder="| Am | F | C | G |" aria-label="Chord chart" />
            <button className="btn-secondary" onClick={async () => { if (await p.onChart(chart)) setChartOpen(false) }}>Use this chart</button>
          </div>
        )}
      </section>

      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>Style</h2>
            <p className="sub">Which band or orchestra should play it?</p>
          </div>
        </header>
        {(['cinematic', 'rock', 'hybrid'] as const).map((f) => (
          <div key={f} className="style-group">
            <h3>{FAMILY[f].icon} {FAMILY[f].label}</h3>
            <div className="style-grid" role="radiogroup" aria-label={FAMILY[f].label}>
              {p.styles.filter((s) => s.family === f).map((s) => (
                <button key={s.id} role="radio" aria-checked={p.style === s.id} className={`choice ${p.style === s.id ? 'on' : ''}`} onClick={() => p.onStyle(s.id)}>
                  <b>{s.name}</b>
                  <span>{s.description}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>

      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>Build-up</h2>
            <p className="sub">How many times your theme plays. Each time it gets bigger, then it ends on a final chord.</p>
          </div>
        </header>
        <div className="build-grid" role="radiogroup" aria-label="Build-up">
          {BUILD.map((b) => (
            <button key={b.n} role="radio" aria-checked={p.passes === b.n} className={`choice compact ${p.passes === b.n ? 'on' : ''}`} onClick={() => p.onPasses(b.n)}>
              <b>{b.label}</b><span>{b.sub}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
