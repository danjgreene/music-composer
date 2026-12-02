import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { DURATIONS, beatsPerBar, insertMono, keySharps, noteName, prettyChord, usesFlats } from '../music'

// Diatonic geometry ---------------------------------------------------------------
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11] // C D E F G A B
const SHARP_SPELL: [number, number][] = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [3, 0], [3, 1], [4, 0], [4, 1], [5, 0], [5, 1], [6, 0]]
const FLAT_SPELL: [number, number][] = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [4, -1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]]
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]
const SHARP_POS = [38, 35, 39, 36, 33, 37, 34]
const FLAT_POS = [34, 37, 33, 36, 32, 35, 31]

function keyAccidentals(key: KeySig) {
  const n = keySharps(key)
  const acc = [0, 0, 0, 0, 0, 0, 0]
  if (n > 0) SHARP_ORDER.slice(0, n).forEach((l) => (acc[l] = 1))
  if (n < 0) FLAT_ORDER.slice(0, -n).forEach((l) => (acc[l] = -1))
  return acc
}

function spell(pitch: number, key: KeySig) {
  const [letter, acc] = (usesFlats(key) ? FLAT_SPELL : SHARP_SPELL)[pitch % 12]
  const oct = Math.floor(pitch / 12) - 1
  return { step: oct * 7 + letter, letter, acc }
}

function stepToPitch(step: number, accidental: number) {
  const letter = ((step % 7) + 7) % 7
  const oct = Math.floor(step / 7)
  return (oct + 1) * 12 + LETTER_PC[letter] + accidental
}

// Layout ---------------------------------------------------------------------------
const LEFT = 96
const TOP = 70 // y of top staff line (F5)
const GAP = 10
const HEIGHT = 230
const RULER = 34
// Bottom staff line: E4 in treble clef, G2 in bass clef (diatonic step numbers)
const BOTTOM = { treble: 30, bass: 18 }
export type Clef = 'treble' | 'bass'

export function autoClef(notes: Note[]): Clef {
  if (!notes.length) return 'treble'
  const mean = notes.reduce((a, n) => a + n.pitch, 0) / notes.length
  return mean < 57 ? 'bass' : 'treble'
}

export interface StaffEditorProps {
  notes: Note[]
  chords: ChordEvent[]
  keySig: KeySig
  ts: [number, number]
  onNotesChange: (n: Note[]) => void
  onChordsChange: (c: ChordEvent[]) => void
  playhead: number | null
  cursor: number
  onCursor: (b: number) => void
  duration: number
  onDuration: (d: number) => void
  onPreview: (pitch: number) => void
  clef: Clef
}

export default function StaffEditor(p: StaffEditorProps) {
  const { notes, chords, keySig, ts } = p
  const bpb = beatsPerBar(ts)
  const [zoom, setZoom] = useState(52)
  const [dotted, setDotted] = useState(false)
  const [accTool, setAccTool] = useState<number | null>(null) // null = follow key
  const [sel, setSel] = useState<number | null>(null)
  const [hover, setHover] = useState<{ beat: number; step: number } | null>(null)
  const drag = useRef<{ idx: number; x0: number; y0: number; note: Note; moved: boolean } | null>(null)
  const [dragPreview, setDragPreview] = useState<Note | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const keyAcc = useMemo(() => keyAccidentals(keySig), [keySig])
  const ppb = zoom
  const bottom = BOTTOM[p.clef]
  const yOf = (step: number) => TOP + 4 * GAP - ((step - bottom) * GAP) / 2
  const stepOf = (y: number) => Math.round(bottom + ((TOP + 4 * GAP - y) * 2) / GAP)
  const ksShift = p.clef === 'bass' ? -14 : 0
  const dur = p.duration * (dotted ? 1.5 : 1)
  const snap = p.duration <= 0.25 || dotted ? 0.25 : 0.5

  const end = Math.max(...notes.map((n) => n.start + n.duration), ...chords.map((c) => c.start + c.duration), 0)
  const bars = Math.max(8, Math.ceil(end / bpb) + 2)
  const width = LEFT + bars * bpb * ppb + 40

  // keep playhead visible
  useEffect(() => {
    if (p.playhead == null || !scroller.current) return
    const x = LEFT + p.playhead * ppb
    const el = scroller.current
    if (x > el.scrollLeft + el.clientWidth - 80 || x < el.scrollLeft) el.scrollLeft = x - 120
  }, [p.playhead, ppb])

  const toLocal = (e: React.PointerEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const beatAt = (x: number) => Math.max(0, Math.floor(((x - LEFT) / ppb) / snap + 1e-6) * snap)

  const commitNotes = (n: Note[]) => p.onNotesChange([...n].sort((a, b) => a.start - b.start))

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = toLocal(e)
    if (x < LEFT) return
    const target = (e.target as Element).closest('[data-idx]')
    if (target) {
      const idx = Number(target.getAttribute('data-idx'))
      setSel(idx)
      drag.current = { idx, x0: x, y0: y, note: notes[idx], moved: false }
      ;(e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId)
      p.onPreview(notes[idx].pitch)
      return
    }
    if ((e.target as Element).closest('[data-chord]')) return
    const beat = beatAt(x)
    if (y < RULER) {
      p.onCursor(beat)
      return
    }
    const step = stepOf(y)
    const acc = accTool ?? keyAcc[((step % 7) + 7) % 7]
    const pitch = Math.max(21, Math.min(108, stepToPitch(step, acc)))
    const n: Note = { pitch, start: beat, duration: dur, velocity: 90 }
    const next = insertMono(notes, n)
    commitNotes(next)
    setSel(next.indexOf(n))
    p.onCursor(beat + dur)
    p.onPreview(pitch)
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = toLocal(e)
    const d = drag.current
    if (d) {
      const dSteps = Math.round(((d.y0 - y) * 2) / GAP)
      const dBeats = Math.round((x - d.x0) / ppb / snap) * snap
      if (dSteps || dBeats) d.moved = true
      const sp = spell(d.note.pitch, keySig)
      const newStep = sp.step + dSteps
      const pitch = dSteps === 0 ? d.note.pitch : stepToPitch(newStep, keyAcc[((newStep % 7) + 7) % 7])
      const np = { ...d.note, pitch, start: Math.max(0, d.note.start + dBeats) }
      if (!dragPreview || np.pitch !== dragPreview.pitch) {
        if (dSteps) p.onPreview(np.pitch)
      }
      setDragPreview(np)
      return
    }
    if (x > LEFT && y > RULER) setHover({ beat: beatAt(x), step: stepOf(y) })
    else setHover(null)
  }

  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (d && d.moved && dragPreview) {
      const rest = notes.filter((_, i) => i !== d.idx)
      const next = insertMono(rest, dragPreview)
      commitNotes(next)
      setSel(next.indexOf(dragPreview))
    }
    setDragPreview(null)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const durKey = DURATIONS.find((d) => d.key === e.key)
    if (durKey) {
      p.onDuration(durKey.beats)
      if (sel != null) {
        const n = notes[sel]
        commitNotes(insertMono(notes.filter((_, i) => i !== sel), { ...n, duration: durKey.beats * (dotted ? 1.5 : 1) }))
      }
      e.preventDefault()
      return
    }
    if (e.key === '.') {
      setDotted((d) => !d)
      return
    }
    if (sel == null || !notes[sel]) return
    const n = notes[sel]
    let changed: Note | null = null
    if (e.key === 'Delete' || e.key === 'Backspace') {
      commitNotes(notes.filter((_, i) => i !== sel))
      setSel(null)
      e.preventDefault()
      return
    }
    if (e.key === 'ArrowUp') changed = { ...n, pitch: Math.min(108, n.pitch + (e.shiftKey ? 12 : 1)) }
    if (e.key === 'ArrowDown') changed = { ...n, pitch: Math.max(21, n.pitch - (e.shiftKey ? 12 : 1)) }
    if (e.key === 'ArrowRight') changed = { ...n, start: n.start + snap }
    if (e.key === 'ArrowLeft') changed = { ...n, start: Math.max(0, n.start - snap) }
    if (e.key === 'Escape') setSel(null)
    if (changed) {
      e.preventDefault()
      const next = insertMono(notes.filter((_, i) => i !== sel), changed)
      commitNotes(next)
      setSel(next.indexOf(changed))
      if (changed.pitch !== n.pitch) p.onPreview(changed.pitch)
    }
  }

  const editChord = (i: number | null, beat: number) => {
    const cur = i != null ? chords[i].symbol : ''
    const sym = window.prompt('Chord symbol (e.g. Am, Fmaj7, D5, C/E). Leave empty to remove.', cur)
    if (sym === null) return
    let next = chords.filter((_, j) => j !== i)
    if (sym.trim()) {
      const start = i != null ? chords[i].start : Math.floor(beat / bpb) * bpb
      const duration = i != null ? chords[i].duration : bpb
      next = next.filter((c) => c.start + c.duration <= start + 1e-6 || c.start >= start + duration - 1e-6)
      next.push({ symbol: sym.trim(), start, duration })
    }
    p.onChordsChange(next.sort((a, b) => a.start - b.start))
  }

  // ---- drawing helpers
  const renderNote = (n: Note, idx: number, ghost = false) => {
    const { step, letter, acc } = spell(n.pitch, keySig)
    const x = LEFT + n.start * ppb + 9
    const y = yOf(step)
    const selected = idx === sel && !ghost
    const color = ghost ? 'var(--ghost)' : selected ? 'var(--accent)' : 'var(--ink)'
    const base = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25].find((b) => Math.abs(b - n.duration) < 1e-6)
    const isDot = base != null && [3, 1.5, 0.75, 0.375].includes(base)
    const core = base != null ? (isDot ? base / 1.5 : base) : n.duration >= 2 ? 2 : n.duration >= 1 ? 1 : n.duration >= 0.5 ? 0.5 : 0.25
    const hollow = core >= 2
    const stem = core < 4
    const up = step < bottom + 4
    const flags = core === 0.5 ? 1 : core <= 0.25 ? 2 : 0
    const ledgers: number[] = []
    for (let s = bottom - 2; s >= step; s -= 2) ledgers.push(s)
    for (let s = bottom + 10; s <= step; s += 2) ledgers.push(s)
    const showAcc = acc !== keyAcc[letter]
    const accGlyph = acc === 1 ? '♯' : acc === -1 ? '♭' : '♮'
    const sx = up ? x + 6 : x - 6
    const sy2 = up ? y - 32 : y + 32
    return (
      <g key={`${ghost ? 'g' : 'n'}${idx}`} data-idx={ghost ? undefined : idx} className="note" style={{ cursor: 'grab' }}>
        <rect x={x - 8} y={y - 3} width={Math.max(4, n.duration * ppb - 4)} height={6} rx={3}
          fill={selected ? 'var(--accent)' : 'var(--note-bar)'} opacity={ghost ? 0.25 : 0.35} />
        {ledgers.map((s) => (
          <line key={s} x1={x - 11} x2={x + 11} y1={yOf(s)} y2={yOf(s)} stroke="var(--staff)" strokeWidth={1.2} />
        ))}
        {showAcc && (
          <text x={x - 20} y={y + 5} fontSize={16} fill={color} textAnchor="middle">{accGlyph}</text>
        )}
        <ellipse cx={x} cy={y} rx={6.6} ry={4.8} transform={`rotate(-20 ${x} ${y})`}
          fill={hollow ? 'var(--paper)' : color} stroke={color} strokeWidth={hollow ? 2 : 1} />
        {stem && <line x1={sx} x2={sx} y1={y} y2={sy2} stroke={color} strokeWidth={1.4} />}
        {Array.from({ length: flags }).map((_, k) => (
          <path key={k} d={up ? `M${sx} ${sy2 + k * 7} q 9 6 7 16` : `M${sx} ${sy2 - k * 7} q 9 -6 7 -16`}
            stroke={color} strokeWidth={2} fill="none" />
        ))}
        {isDot && <circle cx={x + 11} cy={step % 2 === 0 ? y - 4 : y} r={2} fill={color} />}
        <rect x={x - 10} y={y - 9} width={22} height={18} fill="transparent" />
      </g>
    )
  }

  const sharps = keySharps(keySig)
  const ksGlyphs = sharps > 0
    ? SHARP_POS.slice(0, sharps).map((s, i) => ({ s: s + ksShift, i, g: '♯' }))
    : FLAT_POS.slice(0, -sharps).map((s, i) => ({ s: s + ksShift, i, g: '♭' }))

  return (
    <div className="staff-editor">
      <div className="staff-toolbar" role="toolbar" aria-label="Note entry">
        <div className="tool-group">
          <span className="tool-label">Note length</span>
          <div className="seg">
            {DURATIONS.map((d) => (
              <button key={d.beats} className={p.duration === d.beats ? 'on' : ''} title={`${d.label} note (shortcut: ${d.key})`}
                aria-pressed={p.duration === d.beats} onClick={() => p.onDuration(d.beats)}>
                {d.short}
              </button>
            ))}
            <button className={dotted ? 'on' : ''} aria-pressed={dotted} title="Dotted: 1.5× longer (shortcut: .)" onClick={() => setDotted(!dotted)}>Dotted</button>
          </div>
        </div>
        <div className="tool-group">
          <span className="tool-label">New notes</span>
          <div className="seg">
            <button className={accTool === null ? 'on' : ''} aria-pressed={accTool === null} title="Use the key's sharps/flats" onClick={() => setAccTool(null)}>In key</button>
            <button className={accTool === 1 ? 'on' : ''} aria-pressed={accTool === 1} title="Sharp" onClick={() => setAccTool(1)}>♯</button>
            <button className={accTool === -1 ? 'on' : ''} aria-pressed={accTool === -1} title="Flat" onClick={() => setAccTool(-1)}>♭</button>
            <button className={accTool === 0 ? 'on' : ''} aria-pressed={accTool === 0} title="Natural" onClick={() => setAccTool(0)}>♮</button>
          </div>
        </div>
        <div className="tool-group">
          <span className="tool-label">Zoom</span>
          <div className="seg">
            <button aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(24, z - 8))}>−</button>
            <button aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(120, z + 8))}>+</button>
          </div>
        </div>
        <span className="hover-note" aria-live="polite">
          {hover ? noteName(stepToPitch(hover.step, accTool ?? keyAcc[((hover.step % 7) + 7) % 7]), keySig) : ''}
        </span>
      </div>
      <div className="staff-scroll" ref={scroller} tabIndex={0} onKeyDown={onKeyDown}>
        <svg width={width} height={HEIGHT} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerLeave={() => setHover(null)} style={{ touchAction: 'none' }}>
          <rect x={0} y={0} width={width} height={HEIGHT} fill="var(--paper)" />
          {/* bars */}
          {Array.from({ length: bars + 1 }).map((_, b) => {
            const x = LEFT + b * bpb * ppb
            return (
              <g key={b}>
                <line x1={x} x2={x} y1={TOP} y2={TOP + 4 * GAP} stroke="var(--staff)" strokeWidth={b === 0 ? 1 : 1.3} />
                {b < bars && <text x={x + 4} y={RULER - 6} fontSize={10} fill="var(--muted)">{b + 1}</text>}
                {b < bars && Array.from({ length: Math.round(bpb) }).map((_, k) => (
                  <line key={k} x1={x + k * ppb} x2={x + k * ppb} y1={RULER - 3} y2={RULER} stroke="var(--muted)" opacity={0.5} />
                ))}
              </g>
            )
          })}
          <line x1={0} x2={width} y1={RULER} y2={RULER} stroke="var(--muted)" opacity={0.3} />
          {/* staff lines */}
          {[0, 1, 2, 3, 4].map((i) => (
            <line key={i} x1={8} x2={width - 20} y1={TOP + i * GAP} y2={TOP + i * GAP} stroke="var(--staff)" strokeWidth={1} />
          ))}
          {p.clef === 'treble'
            ? <text x={10} y={TOP + 37} fontSize={46} fill="var(--ink)" fontFamily="'Noto Music', 'Bravura', serif">𝄞</text>
            : <text x={12} y={TOP + 31} fontSize={36} fill="var(--ink)" fontFamily="'Noto Music', 'Bravura', serif">𝄢</text>}
          {ksGlyphs.map(({ s, i, g }) => (
            <text key={i} x={44 + i * 8} y={yOf(s) + 5} fontSize={16} fill="var(--ink)">{g}</text>
          ))}
          <text x={44 + Math.abs(sharps) * 8 + 2} y={TOP + 17} fontSize={20} fontWeight={700} fill="var(--ink)">{ts[0]}</text>
          <text x={44 + Math.abs(sharps) * 8 + 2} y={TOP + 38} fontSize={20} fontWeight={700} fill="var(--ink)">{ts[1]}</text>
          {/* chords */}
          {chords.map((c, i) => (
            <g key={`c${i}`} data-chord onClick={() => editChord(i, c.start)} style={{ cursor: 'pointer' }}>
              <rect x={LEFT + c.start * ppb + 2} y={RULER + 4} width={Math.max(20, c.duration * ppb - 6)} height={20} rx={4}
                fill="var(--chord-bg)" />
              <text x={LEFT + c.start * ppb + 7} y={RULER + 19} fontSize={14} fontWeight={600} fill="var(--chord)">
                {prettyChord(c.symbol)}
              </text>
            </g>
          ))}
          {Array.from({ length: bars }).map((_, b) =>
            chords.some((c) => c.start < (b + 1) * bpb - 1e-6 && c.start + c.duration > b * bpb + 1e-6) ? null : (
              <text key={`add${b}`} data-chord x={LEFT + b * bpb * ppb + 7} y={RULER + 19} fontSize={12} fill="var(--muted)"
                opacity={0.5} style={{ cursor: 'pointer' }} onClick={() => editChord(null, b * bpb)}>+ chord</text>
            ),
          )}
          {/* hover ghost */}
          {hover && !drag.current && renderNote({ pitch: stepToPitch(hover.step, accTool ?? keyAcc[((hover.step % 7) + 7) % 7]), start: hover.beat, duration: dur, velocity: 90 }, -1, true)}
          {notes.map((n, i) => (dragPreview && drag.current?.idx === i ? null : renderNote(n, i)))}
          {dragPreview && renderNote(dragPreview, sel ?? -1)}
          {/* cursor & playhead */}
          <line x1={LEFT + p.cursor * ppb} x2={LEFT + p.cursor * ppb} y1={RULER} y2={HEIGHT - 10} stroke="var(--cursor)"
            strokeDasharray="4 3" strokeWidth={1.5} />
          {p.playhead != null && (
            <line x1={LEFT + p.playhead * ppb} x2={LEFT + p.playhead * ppb} y1={0} y2={HEIGHT} stroke="var(--playhead)" strokeWidth={2} />
          )}
        </svg>
      </div>
    </div>
  )
}
