import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { DURATIONS, beatsPerBar, clearRange, keySharps, noteName, placeNote, prettyChord, scaleStep, usesFlats } from '../music'
import { beamGroups, durationName, durationParts, layout, tupletGroups } from '../notation'
import type { Piece } from '../notation'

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

const clampPitch = (p: number) => Math.max(21, Math.min(108, p))

// Layout ---------------------------------------------------------------------------
const TOP = 84 // y of top staff line
const GAP = 10
const HEIGHT = 250
const RULER = 34
const STEM = 32
const HEAD_DX = 9 // notehead centre sits this far right of its start time
// Bottom staff line: E4 in treble clef, G2 in bass clef (diatonic step numbers)
const BOTTOM = { treble: 30, bass: 18 }
export type Clef = 'treble' | 'bass'

export function autoClef(notes: Note[]): Clef {
  if (!notes.length) return 'treble'
  const mean = notes.reduce((a, n) => a + n.pitch, 0) / notes.length
  return mean < 57 ? 'bass' : 'treble'
}

const GRIDS: { v: number; label: string }[] = [
  { v: 1, label: 'Beat' }, { v: 0.5, label: '8th' }, { v: 0.25, label: '16th' }, { v: 0.125, label: '32nd' },
  { v: 1 / 3, label: '8th triplet' }, { v: 1 / 6, label: '16th triplet' },
]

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

type Drag =
  | { kind: 'move'; x0: number; y0: number; orig: Note[]; moved: boolean; lastPitch: number }
  | { kind: 'resize'; x0: number; orig: Note }
  | { kind: 'band'; x0: number; y0: number; add: boolean }

const byStart = (a: Note, b: Note) => a.start - b.start

export default function StaffEditor(p: StaffEditorProps) {
  const { notes, chords, keySig, ts } = p
  const bpb = beatsPerBar(ts)
  const [zoom, setZoom] = useState(80)
  const [tool, setTool] = useState<'select' | 'write'>(() => (notes.length ? 'select' : 'write'))
  const [dot, setDot] = useState(false)
  const [trip, setTrip] = useState(false)
  const [accTool, setAccTool] = useState<number | null>(null) // null = follow key
  const [gridChoice, setGridChoice] = useState<number | 'auto'>('auto')
  const [selRaw, setSel] = useState<Note[]>([])
  const [hover, setHover] = useState<{ beat: number; step: number } | null>(null)
  const [preview, setPreview] = useState<{ from: Note[]; to: Note[] } | null>(null)
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const drag = useRef<Drag | null>(null)
  const clip = useRef<Note[]>([])
  // the note just written by typing/clicking: length keys then set up the NEXT note (MuseScore input)
  const entered = useRef<Note | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const keyAcc = useMemo(() => keyAccidentals(keySig), [keySig])

  const sel = useMemo(() => selRaw.filter((n) => notes.includes(n)).sort(byStart), [selRaw, notes])
  const editing = () => (sel.length === 1 && sel[0] === entered.current ? [] : sel) // notes the length/rest tools act on
  const selSet = useMemo(() => new Set(preview ? preview.to : sel), [sel, preview])

  const base = p.duration
  const eff = base * (dot ? 1.5 : 1) * (trip ? 2 / 3 : 1)
  const autoGrid = trip ? (base <= 0.25 ? 1 / 6 : 1 / 3) : base <= 0.125 ? 0.125 : 0.25
  const grid = gridChoice === 'auto' ? autoGrid : gridChoice
  const ppb = zoom
  const bottom = BOTTOM[p.clef]
  const mid = bottom + 4
  const sharps = keySharps(keySig)
  const LEFT = Math.max(96, 44 + Math.abs(sharps) * 8 + 40)
  const yOf = (step: number) => TOP + 4 * GAP - ((step - bottom) * GAP) / 2
  const stepOf = (y: number) => Math.round(bottom + ((TOP + 4 * GAP - y) * 2) / GAP)
  const xOf = (beat: number) => LEFT + beat * ppb
  const ksShift = p.clef === 'bass' ? -14 : 0

  const shown = useMemo(() => {
    if (!preview) return notes
    return [...notes.filter((n) => !preview.from.includes(n)), ...preview.to].sort(byStart)
  }, [notes, preview])

  const end = Math.max(...shown.map((n) => n.start + n.duration), ...chords.map((c) => c.start + c.duration), p.cursor, 0)
  const bars = Math.max(8, Math.ceil(end / bpb - 1e-6) + 2)
  const width = LEFT + bars * bpb * ppb + 40

  // keep playhead visible
  useEffect(() => {
    if (p.playhead == null || !scroller.current) return
    const x = LEFT + p.playhead * ppb
    const el = scroller.current
    if (x > el.scrollLeft + el.clientWidth - 80 || x < el.scrollLeft) el.scrollLeft = x - 120
  }, [p.playhead, ppb, LEFT])

  const reveal = (beat: number) => {
    const el = scroller.current
    if (!el) return
    const x = xOf(beat)
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft + LEFT) el.scrollLeft = x - el.clientWidth / 3
  }

  // Toolbar follows the selected note, like MuseScore's palette
  const selKey = sel.map((n) => n.duration).join(',')
  useEffect(() => {
    if (!sel.length || !sel.every((n) => Math.abs(n.duration - sel[0].duration) < 1e-6)) return
    const parts = durationParts(sel[0].duration)
    if (!parts) return
    if (parts.base !== p.duration) p.onDuration(parts.base)
    setDot(parts.dot)
    setTrip(parts.trip)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey])

  // ---- editing primitives
  const commit = (next: Note[], select?: Note[]) => {
    p.onNotesChange([...next].sort(byStart))
    if (select) setSel(select)
  }
  const replaceAll = (from: Note[], to: Note[]) => {
    let next = notes.filter((n) => !from.includes(n))
    for (const t of [...to].sort(byStart)) next = placeNote(next, t)
    commit(next, to)
  }
  const pitchByStep = (n: Note, dSteps: number) => {
    const sp = spell(n.pitch, keySig)
    const s = sp.step + dSteps
    return clampPitch(stepToPitch(s, keyAcc[((s % 7) + 7) % 7]))
  }
  const newPitch = (step: number) => clampPitch(stepToPitch(step, accTool ?? keyAcc[((step % 7) + 7) % 7]))

  const applyLength = (b: number, d: boolean, t: boolean) => {
    p.onDuration(b)
    setDot(d)
    setTrip(t)
    const target = editing()
    if (!target.length) return
    const len = b * (d ? 1.5 : 1) * (t ? 2 / 3 : 1)
    replaceAll(target, target.map((n) => ({ ...n, duration: len })))
  }

  const toRest = () => {
    const target = editing()
    if (target.length) {
      commit(notes.filter((n) => !target.includes(n)), [])
      return
    }
    commit(clearRange(notes, p.cursor, p.cursor + eff), [])
    entered.current = null
    p.onCursor(p.cursor + eff)
    reveal(p.cursor + eff)
  }

  const makeRest = () => {
    if (!sel.length) return
    p.onCursor(sel[0].start)
    commit(notes.filter((n) => !sel.includes(n)), [])
  }

  const deleteCloseGap = () => {
    let next = notes
    for (const n of [...sel].reverse()) {
      const e = n.start + n.duration
      next = next.filter((x) => x !== n).map((x) => (x.start >= e - 1e-6 ? { ...x, start: Math.max(0, x.start - n.duration) } : x))
    }
    commit(next, [])
  }

  const setPitches = (fn: (n: Note) => number) => {
    if (!sel.length) return
    const to = sel.map((n) => ({ ...n, pitch: clampPitch(fn(n)) }))
    commit(notes.map((n) => to[sel.indexOf(n)] ?? n), to)
    p.onPreview(to[to.length - 1].pitch)
  }

  const setAccidental = (acc: number | null) => {
    setAccTool(acc)
    if (!sel.length) return
    setPitches((n) => {
      const { step, letter } = spell(n.pitch, keySig)
      return stepToPitch(step, acc ?? keyAcc[letter])
    })
  }

  const nudge = (dir: 1 | -1) => {
    if (!sel.length) return
    if (dir < 0 && sel[0].start - grid < -1e-6) return
    replaceAll(sel, sel.map((n) => ({ ...n, start: Math.max(0, n.start + dir * grid) })))
  }

  const join = () => {
    let group = sel
    if (group.length === 1) {
      const n = group[0]
      const nxt = notes.find((x) => x.start >= n.start + n.duration - 1e-6)
      if (!nxt) return
      group = [n, nxt]
    }
    if (group.length < 2) return
    const first = group[0]
    const last = group[group.length - 1]
    const merged = { ...first, duration: last.start + last.duration - first.start }
    const next = notes.filter((n) => !group.includes(n))
    commit(placeNote(next, merged), [merged])
  }

  const split = () => {
    if (!sel.length) return
    const to: Note[] = []
    for (const n of sel) {
      const h = n.duration / 2
      to.push({ ...n, duration: h }, { ...n, start: n.start + h, duration: h })
    }
    replaceAll(sel, to)
  }

  /** Re-time pairs of notes: 0.5 = even, 0.75 = dotted (long–short), 2/3 = swing, 0.25 = short–long. */
  const rhythm = (ratio: number) => {
    let group = sel
    if (group.length === 1) {
      const nxt = notes.find((x) => x.start >= group[0].start + group[0].duration - 1e-6)
      if (!nxt) return
      group = [group[0], nxt]
    }
    if (group.length < 2) return
    const to: Note[] = []
    for (let i = 0; i + 1 < group.length; i += 2) {
      const a = group[i]
      const b = group[i + 1]
      const span = b.start + b.duration - a.start
      to.push({ ...a, duration: span * ratio }, { ...b, start: a.start + span * ratio, duration: span * (1 - ratio) })
    }
    if (group.length % 2) to.push(group[group.length - 1])
    replaceAll(group, to)
  }

  const go = (dir: 1 | -1, extend: boolean) => {
    if (!notes.length) return
    let target: Note | undefined
    if (sel.length) {
      const anchor = dir > 0 ? sel[sel.length - 1] : sel[0]
      target = notes[notes.indexOf(anchor) + dir]
    } else {
      target = dir > 0 ? notes.find((n) => n.start >= p.cursor - 1e-6) : [...notes].reverse().find((n) => n.start < p.cursor - 1e-6)
    }
    if (!target) return
    setSel(extend ? [...sel, target] : [target])
    p.onCursor(target.start)
    p.onPreview(target.pitch)
    reveal(target.start)
  }

  const enterLetter = (letterIdx: number) => {
    const prevNote = sel[0] ?? [...notes].reverse().find((n) => n.start < p.cursor - 1e-6)
    const ref = prevNote?.pitch ?? (p.clef === 'bass' ? 50 : 67)
    const acc = accTool ?? keyAcc[letterIdx]
    let best = 0
    for (let oct = 1; oct <= 7; oct++) {
      const q = stepToPitch(oct * 7 + letterIdx, acc)
      if (!best || Math.abs(q - ref) < Math.abs(best - ref)) best = q
    }
    const n: Note = { pitch: clampPitch(best), start: p.cursor, duration: eff, velocity: 90 }
    entered.current = n
    commit(placeNote(notes, n), [n])
    p.onCursor(n.start + n.duration)
    p.onPreview(n.pitch)
    reveal(n.start + n.duration)
  }

  const paste = (at: number, items: Note[]) => {
    if (!items.length) return
    const s0 = items[0].start
    const to = items.map((n) => ({ ...n, start: at + n.start - s0 }))
    let next = notes
    for (const t of to) next = placeNote(next, t)
    commit(next, to)
    const last = to[to.length - 1]
    p.onCursor(last.start + last.duration)
    reveal(last.start + last.duration)
  }

  // ---- keyboard (MuseScore-style)
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key
    const handled = () => e.preventDefault()
    if (mod) {
      const lk = k.toLowerCase()
      if (lk === 'a') { setSel([...notes]); handled() }
      if (lk === 'c' && sel.length) { clip.current = sel.map((n) => ({ ...n })); handled() }
      if (lk === 'x' && sel.length) { clip.current = sel.map((n) => ({ ...n })); makeRest(); handled() }
      if (lk === 'v') { paste(p.cursor, clip.current); handled() }
      if (k === 'ArrowUp') { setPitches((n) => n.pitch + 12); handled() }
      if (k === 'ArrowDown') { setPitches((n) => n.pitch - 12); handled() }
      return
    }
    const durKey = DURATIONS.find((d) => d.key === k)
    if (durKey) return handled(), applyLength(durKey.beats, false, trip)
    if (k === '.') return handled(), applyLength(base, !dot, trip)
    if (k === 't' || k === 'T') return handled(), applyLength(base, false, !trip)
    if (k === '0') return handled(), toRest()
    const letter = 'cdefgab'.indexOf(k.toLowerCase())
    if (letter >= 0 && k.length === 1) return handled(), enterLetter(letter)
    if (k === 'n' || k === 'N') return handled(), setTool(tool === 'write' ? 'select' : 'write')
    if (k === 'j' || k === 'J' || k === '+') return handled(), join()
    if (k === 's' || k === 'S') return handled(), split()
    if (k === 'r' || k === 'R') {
      handled()
      if (sel.length) paste(sel[sel.length - 1].start + sel[sel.length - 1].duration, sel.map((n) => ({ ...n })))
      return
    }
    if (k === 'Escape') { setSel([]); setTool('select'); return }
    if (k === 'Delete' || k === 'Backspace') {
      handled()
      if (e.shiftKey) deleteCloseGap()
      else makeRest()
      return
    }
    if (k === 'ArrowUp' || k === 'ArrowDown') {
      handled()
      const dir = k === 'ArrowUp' ? 1 : -1
      if (e.shiftKey) setPitches((n) => n.pitch + 12 * dir)
      else if (e.altKey) setPitches((n) => scaleStep(n.pitch, dir, keySig))
      else setPitches((n) => n.pitch + dir)
      return
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      handled()
      const dir = k === 'ArrowRight' ? 1 : -1
      if (e.altKey) nudge(dir)
      else go(dir, e.shiftKey)
      return
    }
    if (k === 'Home') { handled(); p.onCursor(0); setSel([]); reveal(0) }
  }

  // ---- mouse
  const toLocal = (e: React.PointerEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const cellAt = (x: number) => Math.max(0, Math.floor(((x - LEFT) / ppb) / grid + 1e-6) * grid)
  const nearestAt = (x: number) => Math.max(0, Math.round(((x - LEFT) / ppb) / grid) * grid)

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    scroller.current?.focus({ preventScroll: true })
    entered.current = null
    const { x, y } = toLocal(e)
    if (x < LEFT - 10) return
    const t = e.target as Element
    if (t.closest('[data-chord]')) return
    const svg = e.currentTarget
    const resize = t.closest('[data-resize]')
    if (resize) {
      const n = notes[Number(resize.getAttribute('data-resize'))]
      if (!n) return
      setSel([n])
      drag.current = { kind: 'resize', x0: x, orig: n }
      svg.setPointerCapture(e.pointerId)
      return
    }
    const hit = t.closest('[data-idx]')
    if (hit) {
      const n = notes[Number(hit.getAttribute('data-idx'))]
      if (!n) return
      const isSel = sel.includes(n)
      if ((e.ctrlKey || e.metaKey) && isSel) {
        setSel(sel.filter((s) => s !== n))
        return
      }
      let group: Note[]
      if (isSel) group = sel
      else if (e.shiftKey && sel.length) {
        const lo = Math.min(sel[0].start, n.start)
        const hi = Math.max(sel[sel.length - 1].start, n.start)
        group = notes.filter((m) => m.start >= lo - 1e-6 && m.start <= hi + 1e-6)
      } else if (e.ctrlKey || e.metaKey) group = [...sel, n]
      else group = [n]
      setSel(group)
      p.onCursor(n.start)
      p.onPreview(n.pitch)
      drag.current = { kind: 'move', x0: x, y0: y, orig: [...group].sort(byStart), moved: false, lastPitch: n.pitch }
      svg.setPointerCapture(e.pointerId)
      return
    }
    if (y < RULER) {
      p.onCursor(nearestAt(x))
      setSel([])
      return
    }
    const rest = t.closest('[data-rest]')
    if (tool === 'write') {
      const n: Note = { pitch: newPitch(stepOf(y)), start: cellAt(x), duration: eff, velocity: 90 }
      entered.current = n
      commit(placeNote(notes, n), [n])
      p.onCursor(n.start + n.duration)
      p.onPreview(n.pitch)
      // keep dragging to adjust the new note's pitch or position
      drag.current = { kind: 'move', x0: x, y0: y, orig: [n], moved: false, lastPitch: n.pitch }
      svg.setPointerCapture(e.pointerId)
      return
    }
    if (rest) {
      p.onCursor(Number(rest.getAttribute('data-rest')))
      setSel([])
      return
    }
    drag.current = { kind: 'band', x0: x, y0: y, add: e.shiftKey || e.ctrlKey || e.metaKey }
    svg.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = toLocal(e)
    const d = drag.current
    if (d?.kind === 'move') {
      if (!d.moved && Math.abs(x - d.x0) < 4 && Math.abs(y - d.y0) < 4) return
      d.moved = true
      const dSteps = Math.round(((d.y0 - y) * 2) / GAP)
      let dBeats = Math.round((x - d.x0) / ppb / grid) * grid
      dBeats = Math.max(dBeats, -d.orig[0].start)
      const to = d.orig.map((n) => ({ ...n, pitch: dSteps ? pitchByStep(n, dSteps) : n.pitch, start: n.start + dBeats }))
      if (to[0].pitch !== d.lastPitch) {
        d.lastPitch = to[0].pitch
        p.onPreview(to[0].pitch)
      }
      setPreview({ from: d.orig, to })
      return
    }
    if (d?.kind === 'resize') {
      const endRaw = d.orig.start + d.orig.duration + (x - d.x0) / ppb
      const endS = Math.max(d.orig.start + grid, Math.round(endRaw / grid) * grid)
      setPreview({ from: [d.orig], to: [{ ...d.orig, duration: endS - d.orig.start }] })
      return
    }
    if (d?.kind === 'band') {
      setBand({ x0: d.x0, y0: d.y0, x1: x, y1: y })
      return
    }
    if (x > LEFT && y > RULER && tool === 'write') setHover({ beat: cellAt(x), step: stepOf(y) })
    else setHover(null)
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current
    drag.current = null
    if (d?.kind === 'move' && d.moved && preview) replaceAll(preview.from, preview.to)
    if (d?.kind === 'resize' && preview) replaceAll(preview.from, preview.to)
    if (d?.kind === 'band') {
      const { x, y } = toLocal(e)
      if (Math.abs(x - d.x0) < 5 && Math.abs(y - d.y0) < 5) {
        if (!d.add) setSel([])
        p.onCursor(nearestAt(d.x0))
      } else {
        const [x1, x2] = [Math.min(d.x0, x), Math.max(d.x0, x)]
        const [y1, y2] = [Math.min(d.y0, y), Math.max(d.y0, y)]
        const inside = notes.filter((n) => {
          const nx = xOf(n.start) + HEAD_DX
          const ny = yOf(spell(n.pitch, keySig).step)
          return nx >= x1 && nx <= x2 && ny >= y1 - 6 && ny <= y2 + 6
        })
        setSel(d.add ? [...sel, ...inside.filter((n) => !sel.includes(n))] : inside)
        if (inside.length) p.onCursor(inside[0].start)
      }
    }
    setBand(null)
    setPreview(null)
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

  // ---- engraving
  const pieces = useMemo(() => layout(shown, ts, bars), [shown, ts, bars])
  const beams = useMemo(() => beamGroups(pieces, ts), [pieces, ts])
  const tuplets = useMemo(() => tupletGroups(pieces, ts), [pieces, ts])

  const engraved = useMemo(() => {
    const steps = pieces.map((pc) => (pc.rest ? 0 : spell(shown[pc.idx].pitch, keySig).step))
    const up = pieces.map((_, i) => steps[i] < mid)
    const beamOf = new Map<number, number>()
    beams.forEach((g, gi) => {
      const avg = g.reduce((a, i) => a + steps[i], 0) / g.length
      g.forEach((i) => {
        beamOf.set(i, gi)
        up[i] = avg < mid
      })
    })
    // accidentals: carry through the bar, not repeated on tied notes
    const showAcc: (string | null)[] = pieces.map(() => null)
    let bar = -1
    let state = new Map<number, number>()
    pieces.forEach((pc, i) => {
      if (pc.bar !== bar) {
        bar = pc.bar
        state = new Map()
      }
      if (pc.rest || pc.tiePrev) return
      const { step, letter, acc } = spell(shown[pc.idx].pitch, keySig)
      const cur = state.has(step) ? state.get(step)! : keyAcc[letter]
      if (acc !== cur) {
        showAcc[i] = acc === 1 ? '♯' : acc === -1 ? '♭' : '♮'
        state.set(step, acc)
      }
    })
    return { steps, up, beamOf, showAcc }
  }, [pieces, beams, shown, keySig, keyAcc, mid])

  const stemX = (i: number) => xOf(pieces[i].start) + HEAD_DX + (engraved.up[i] ? 6 : -6)

  const beamLines = beams.map((g) => {
    const up = engraved.up[g[0]]
    const xs = g.map(stemX)
    const ys = g.map((i) => yOf(engraved.steps[i]))
    const dx = xs[xs.length - 1] - xs[0]
    let slope = dx > 0 ? (ys[ys.length - 1] - ys[0]) / dx : 0
    slope = Math.max(-0.15, Math.min(0.15, slope))
    const c = up
      ? Math.min(...ys.map((y, k) => y - STEM + 2 - slope * (xs[k] - xs[0])))
      : Math.max(...ys.map((y, k) => y + STEM - 2 - slope * (xs[k] - xs[0])))
    return { g, up, xs, at: (x: number) => c + slope * (x - xs[0]) }
  })

  const levels = (pc: Piece) => (pc.base <= 0.125 ? 3 : pc.base <= 0.25 ? 2 : 1)

  const renderBeams = () =>
    beamLines.map(({ g, up, xs, at }, gi) => {
      const th = up ? 4.5 : -4.5
      const polys: string[] = []
      const seg = (x1: number, x2: number, lvl: number) => {
        const off = (lvl - 1) * (up ? 7 : -7)
        polys.push(`${x1},${at(x1) + off} ${x2},${at(x2) + off} ${x2},${at(x2) + off + th} ${x1},${at(x1) + off + th}`)
      }
      seg(xs[0], xs[xs.length - 1], 1)
      for (const lvl of [2, 3]) {
        g.forEach((i, k) => {
          if (levels(pieces[i]) < lvl) return
          const prev = k > 0 && levels(pieces[g[k - 1]]) >= lvl
          const next = k < g.length - 1 && levels(pieces[g[k + 1]]) >= lvl
          if (next) seg(xs[k], xs[k + 1], lvl)
          else if (!prev) {
            const left = k === g.length - 1 || (k > 0 && pieces[g[k - 1]].dots > 0)
            seg(left ? xs[k] - 10 : xs[k], left ? xs[k] : xs[k] + 10, lvl)
          }
        })
      }
      const hl = g.some((i) => selSet.has(shown[pieces[i].idx]))
      return polys.map((pts, k) => <polygon key={`b${gi}-${k}`} points={pts} fill={hl ? 'var(--accent-strong)' : 'var(--ink)'} />)
    })

  const renderRest = (pc: Piece, i: number) => {
    const x = pc.wholeBar ? xOf(pc.start + pc.dur / 2) : xOf(pc.start) + HEAD_DX
    const c = 'var(--ink)'
    let glyph: React.ReactNode
    if (pc.wholeBar || pc.base === 4) glyph = <rect x={x - 7} y={TOP + 10} width={14} height={5} fill={c} />
    else if (pc.base === 2) glyph = <rect x={x - 7} y={TOP + 15} width={14} height={5} fill={c} />
    else if (pc.base === 1) {
      glyph = (
        <path d={`M${x - 2} ${TOP + 7} l6.5 8 l-5 6 l6 8 c-5 -2 -8 1 -4 7 c-6 -3 -6 -9 0 -9 l-7 -8 l5 -6 z`}
          fill={c} stroke={c} strokeWidth={1} strokeLinejoin="round" />
      )
    } else {
      const flags = pc.base === 0.5 ? 1 : pc.base === 0.25 ? 2 : 3
      glyph = (
        <g>
          {Array.from({ length: flags }).map((_, k) => {
            const yy = TOP + 14 + k * 8
            return (
              <g key={k}>
                <circle cx={x - 3 - k * 1.5} cy={yy} r={2.6} fill={c} />
                <path d={`M${x - 3 - k * 1.5} ${yy + 1.5} Q${x + 1 - k * 1.5} ${yy + 2} ${x + 4 - k * 1.5} ${yy - 2.5}`} stroke={c} strokeWidth={1.4} fill="none" />
              </g>
            )
          })}
          <line x1={x + 4} y1={TOP + 11.5} x2={x - 2 - flags * 2} y2={TOP + 22 + flags * 8} stroke={c} strokeWidth={1.5} />
        </g>
      )
    }
    return (
      <g key={`r${i}`} data-rest={pc.start} style={{ cursor: 'pointer' }}>
        <rect x={x - 10} y={TOP} width={20} height={4 * GAP} fill="transparent" />
        {glyph}
        {pc.dots > 0 && <circle cx={x + 10} cy={TOP + 15} r={2} fill={c} />}
      </g>
    )
  }

  const renderPiece = (pc: Piece, i: number) => {
    const n = shown[pc.idx]
    const step = engraved.steps[i]
    const x = xOf(pc.start) + HEAD_DX
    const y = yOf(step)
    const selected = selSet.has(n)
    const color = selected ? 'var(--accent-strong)' : 'var(--ink)'
    const up = engraved.up[i]
    const hollow = pc.base >= 2
    const beam = engraved.beamOf.get(i)
    const sx = stemX(i)
    const sy2 = beam != null ? beamLines[beam].at(sx) : up ? y - STEM : y + STEM
    const flags = beam != null ? 0 : pc.base === 0.5 ? 1 : pc.base === 0.25 ? 2 : pc.base === 0.125 ? 3 : 0
    const ledgers: number[] = []
    for (let s = bottom - 2; s >= step; s -= 2) ledgers.push(s)
    for (let s = bottom + 10; s <= step; s += 2) ledgers.push(s)
    const acc = engraved.showAcc[i]
    let tie: React.ReactNode = null
    if (pc.tieNext && pieces[i + 1]) {
      const x2 = xOf(pieces[i + 1].start) + HEAD_DX
      const ty = y + (up ? 7 : -7)
      const bend = up ? 7 : -7
      tie = <path d={`M${x + 5} ${ty} Q${(x + x2) / 2} ${ty + bend} ${x2 - 5} ${ty}`} stroke={color} strokeWidth={1.6} fill="none" />
    }
    return (
      <g key={`p${i}`} data-idx={preview ? undefined : pc.idx} className="note" style={{ cursor: 'grab' }}>
        {ledgers.map((s) => (
          <line key={s} x1={x - 11} x2={x + 11} y1={yOf(s)} y2={yOf(s)} stroke="var(--staff)" strokeWidth={1.2} />
        ))}
        {acc && <text x={x - 17} y={y + 5} fontSize={16} fill={color} textAnchor="middle">{acc}</text>}
        <ellipse cx={x} cy={y} rx={6.6} ry={4.8} transform={`rotate(-20 ${x} ${y})`}
          fill={hollow ? 'var(--paper)' : color} stroke={color} strokeWidth={hollow ? 2 : 1} />
        {pc.base < 4 && <line x1={sx} x2={sx} y1={y} y2={sy2} stroke={color} strokeWidth={1.4} />}
        {Array.from({ length: flags }).map((_, k) => (
          <path key={k} d={up ? `M${sx} ${sy2 + k * 7} q 9 6 7 16` : `M${sx} ${sy2 - k * 7} q 9 -6 7 -16`}
            stroke={color} strokeWidth={2} fill="none" />
        ))}
        {pc.dots > 0 && <circle cx={x + 11} cy={step % 2 === 0 ? y - 4 : y} r={2.2} fill={color} />}
        {tie}
        <rect x={x - 10} y={y - 9} width={22} height={18} fill="transparent" />
      </g>
    )
  }

  const renderTuplets = () =>
    tuplets.map((g, k) => {
      const x1 = xOf(pieces[g[0]].start) + HEAD_DX - 6
      const x2 = xOf(pieces[g[g.length - 1]].start) + HEAD_DX + 6
      let yTop = TOP - 8
      g.forEach((i) => {
        if (pieces[i].rest) return
        const y = yOf(engraved.steps[i])
        const b = engraved.beamOf.get(i)
        const tip = b != null ? beamLines[b].at(stemX(i)) : engraved.up[i] ? y - STEM : y
        yTop = Math.min(yTop, tip - 10, y - 14)
      })
      const m = (x1 + x2) / 2
      return (
        <g key={`t${k}`} stroke="var(--ink)" fill="none" strokeWidth={1}>
          <path d={`M${x1} ${yTop + 5} V${yTop} H${m - 6} M${m + 6} ${yTop} H${x2} V${yTop + 5}`} />
          <text x={m} y={yTop + 4} fontSize={12} fontStyle="italic" fontWeight={700} textAnchor="middle" fill="var(--ink)" stroke="none">3</text>
        </g>
      )
    })

  // piano-roll bars under the notes show the exact length; drag the right edge to change it
  const renderBars = () =>
    shown.map((n, idx) => {
      const x = xOf(n.start) + 1
      const w = Math.max(6, n.duration * ppb - 3)
      const y = yOf(spell(n.pitch, keySig).step)
      const selected = selSet.has(n)
      return (
        <g key={`bar${idx}`}>
          <rect x={x} y={y - 3} width={w} height={6} rx={3} fill={selected ? 'var(--accent)' : 'var(--note-bar)'} opacity={selected ? 0.55 : 0.3} />
          {!preview && (
            <g data-resize={idx} style={{ cursor: 'ew-resize' }}>
              <rect x={x + w - 7} y={y - 8} width={10} height={16} fill="transparent" />
              {selected && <rect x={x + w - 3} y={y - 7} width={4} height={14} rx={2} fill="var(--accent-strong)" />}
            </g>
          )}
        </g>
      )
    })

  const ksGlyphs = sharps > 0
    ? SHARP_POS.slice(0, sharps).map((s, i) => ({ s: s + ksShift, i, g: '♯' }))
    : FLAT_POS.slice(0, -sharps).map((s, i) => ({ s: s + ksShift, i, g: '♭' }))
  const tsX = 44 + Math.abs(sharps) * 8 + 4

  const one = sel.length === 1 ? sel[0] : null
  const where = (b: number) => `bar ${Math.floor(b / bpb + 1e-6) + 1}, beat ${Math.round(((b % bpb) + 1) * 100) / 100}`
  const ghostPitch = hover ? newPitch(hover.step) : null

  return (
    <div className="staff-editor" onKeyDown={onKeyDown}>
      <div className="staff-toolbar" role="toolbar" aria-label="Note entry"
        onMouseDown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}>
        <div className="tool-group">
          <span className="tool-label">Mode <kbd>N</kbd></span>
          <div className="seg">
            <button className={tool === 'select' ? 'on' : ''} aria-pressed={tool === 'select'} onClick={() => setTool('select')}
              title="Select notes to fix them: drag to move, drag the right edge to change length">Select</button>
            <button className={tool === 'write' ? 'on' : ''} aria-pressed={tool === 'write'} onClick={() => setTool('write')}
              title="Click the staff to add notes">Write</button>
          </div>
        </div>
        <div className="tool-group">
          <span className="tool-label">Note length</span>
          <div className="seg">
            {DURATIONS.map((d) => (
              <button key={d.beats} className={base === d.beats ? 'on' : ''} title={`${d.label} note (key ${d.key})`}
                aria-pressed={base === d.beats} onClick={() => applyLength(d.beats, false, trip)}>
                <span className="glyph" aria-hidden>{d.glyph}</span>{d.short}
              </button>
            ))}
          </div>
        </div>
        <div className="tool-group">
          <span className="tool-label">Rhythm</span>
          <div className="seg">
            <button className={dot ? 'on' : ''} aria-pressed={dot} title="Dotted: half as long again (key .)" onClick={() => applyLength(base, !dot, trip)}>Dot</button>
            <button className={trip ? 'on' : ''} aria-pressed={trip} title="Triplet: three in the time of two (key T)" onClick={() => applyLength(base, false, !trip)}>Triplet</button>
            <button title={sel.length ? 'Turn the selected notes into rests (key 0)' : 'Add a rest at the blue line (key 0)'} onClick={toRest}>Rest</button>
          </div>
        </div>
        <div className="tool-group">
          <span className="tool-label">Accidental</span>
          <div className="seg">
            <button className={accTool === null ? 'on' : ''} aria-pressed={accTool === null} title="Use the key's sharps/flats" onClick={() => setAccidental(null)}>In key</button>
            <button className={accTool === 1 ? 'on' : ''} aria-pressed={accTool === 1} title="Sharp" onClick={() => setAccidental(1)}>♯</button>
            <button className={accTool === -1 ? 'on' : ''} aria-pressed={accTool === -1} title="Flat" onClick={() => setAccidental(-1)}>♭</button>
            <button className={accTool === 0 ? 'on' : ''} aria-pressed={accTool === 0} title="Natural" onClick={() => setAccidental(0)}>♮</button>
          </div>
        </div>
        <div className="tool-group">
          <label className="tool-label" htmlFor="snap">Snap to</label>
          <select id="snap" value={String(gridChoice)} onChange={(e) => setGridChoice(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}>
            <option value="auto">Auto ({GRIDS.find((g) => Math.abs(g.v - autoGrid) < 1e-6)?.label})</option>
            {GRIDS.map((g) => <option key={g.label} value={String(g.v)}>{g.label}</option>)}
          </select>
        </div>
        <div className="tool-group">
          <span className="tool-label">Zoom</span>
          <div className="seg">
            <button aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(32, z - 12))}>−</button>
            <button aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(200, z + 12))}>+</button>
          </div>
        </div>
      </div>

      <div className="sel-bar" onMouseDown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault() }}>
        {sel.length ? (
          <>
            <span className="sel-info" aria-live="polite">
              {one ? <><b>{noteName(one.pitch, keySig)}</b> · {durationName(one.duration)} · {where(one.start)}</> : <><b>{sel.length} notes</b> selected</>}
            </span>
            <div className="seg" aria-label="Pitch">
              <button title="Up a semitone (↑)" onClick={() => setPitches((n) => n.pitch + 1)}>▲</button>
              <button title="Down a semitone (↓)" onClick={() => setPitches((n) => n.pitch - 1)}>▼</button>
              <button title="Up an octave (Shift+↑)" onClick={() => setPitches((n) => n.pitch + 12)}>8va ▲</button>
              <button title="Down an octave (Shift+↓)" onClick={() => setPitches((n) => n.pitch - 12)}>8va ▼</button>
            </div>
            <div className="seg" aria-label="Rhythm of note pairs">
              <button title="Make each pair of notes equal (♫)" onClick={() => rhythm(0.5)}>Even</button>
              <button title="Long–short: dotted 8th + 16th (♪. ♬)" onClick={() => rhythm(0.75)}>Dotted</button>
              <button title="Swing: triplet long–short" onClick={() => rhythm(2 / 3)}>Swing</button>
              <button title="Short–long: 16th + dotted 8th" onClick={() => rhythm(0.25)}>Short–long</button>
            </div>
            <div className="seg">
              <button title="Join into one longer note, like a tie (key J)" onClick={join}>Join</button>
              <button title="Split into two equal notes (key S)" onClick={split}>Split</button>
            </div>
            <div className="seg">
              <button title="Replace with a rest (Delete)" onClick={makeRest}>Make rest</button>
              <button title="Remove and pull later notes back (Shift+Delete)" onClick={deleteCloseGap}>Delete, close gap</button>
            </div>
          </>
        ) : (
          <span className="hint" aria-live="polite">
            {tool === 'write'
              ? <>Click the staff to add a <b>{durationName(eff)}</b>{ghostPitch != null ? <> on <b>{noteName(ghostPitch, keySig)}</b></> : null}, or type the letters <kbd>A</kbd>–<kbd>G</kbd>. Press <kbd>N</kbd> to switch to Select.</>
              : <>Click a note to select it (Shift-click or drag a box for several). Drag to move it, drag its right edge to change its length. Press <kbd>N</kbd> to write notes.</>}
          </span>
        )}
      </div>

      <div className={`staff-scroll ${tool}`} ref={scroller} tabIndex={0} aria-label="Melody staff. Use arrow keys to move between notes.">
        <svg width={width} height={HEIGHT} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerLeave={() => setHover(null)} style={{ touchAction: 'none' }}>
          <rect x={0} y={0} width={width} height={HEIGHT} fill="var(--paper)" />
          {/* snap grid while writing or dragging */}
          {(tool === 'write' || preview) && Array.from({ length: Math.round((bars * bpb) / grid) }).map((_, k) => {
            const b = k * grid
            if (Math.abs(b / bpb - Math.round(b / bpb)) < 1e-6) return null
            const beat = Math.abs(b - Math.round(b)) < 1e-6
            return <line key={`g${k}`} x1={xOf(b)} x2={xOf(b)} y1={TOP - 14} y2={TOP + 4 * GAP + 14} stroke="var(--cursor)" opacity={beat ? 0.22 : 0.1} />
          })}
          {/* bars */}
          {Array.from({ length: bars + 1 }).map((_, b) => {
            const x = xOf(b * bpb)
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
          <text x={tsX} y={TOP + 18} fontSize={21} fontWeight={800} fill="var(--ink)">{ts[0]}</text>
          <text x={tsX} y={TOP + 39} fontSize={21} fontWeight={800} fill="var(--ink)">{ts[1]}</text>
          {/* chords */}
          {chords.map((c, i) => (
            <g key={`c${i}`} data-chord onClick={() => editChord(i, c.start)} style={{ cursor: 'pointer' }}>
              <rect x={xOf(c.start) + 2} y={RULER + 4} width={Math.max(20, c.duration * ppb - 6)} height={20} rx={4} fill="var(--chord-bg)" />
              <text x={xOf(c.start) + 7} y={RULER + 19} fontSize={14} fontWeight={600} fill="var(--chord)">{prettyChord(c.symbol)}</text>
            </g>
          ))}
          {Array.from({ length: bars }).map((_, b) =>
            chords.some((c) => c.start < (b + 1) * bpb - 1e-6 && c.start + c.duration > b * bpb + 1e-6) ? null : (
              <text key={`add${b}`} data-chord x={xOf(b * bpb) + 7} y={RULER + 19} fontSize={12} fill="var(--muted)"
                opacity={0.5} style={{ cursor: 'pointer' }} onClick={() => editChord(null, b * bpb)}>+ chord</text>
            ),
          )}
          {renderBars()}
          {/* hover ghost (write mode) */}
          {hover && !drag.current && ghostPitch != null && (() => {
            const gx = xOf(hover.beat) + HEAD_DX
            const gy = yOf(hover.step)
            return (
              <g pointerEvents="none" opacity={0.45}>
                <rect x={xOf(hover.beat) + 1} y={gy - 3} width={Math.max(6, eff * ppb - 3)} height={6} rx={3} fill="var(--ghost)" />
                {Array.from({ length: 12 }).map((_, k) => {
                  const s = hover.step <= bottom - 2 ? bottom - 2 - 2 * k : bottom + 10 + 2 * k
                  const show = hover.step <= bottom - 2 ? s >= hover.step : hover.step >= bottom + 10 && s <= hover.step
                  return show ? <line key={k} x1={gx - 11} x2={gx + 11} y1={yOf(s)} y2={yOf(s)} stroke="var(--ghost)" /> : null
                })}
                <ellipse cx={gx} cy={gy} rx={6.6} ry={4.8} transform={`rotate(-20 ${gx} ${gy})`} fill="var(--ghost)" />
              </g>
            )
          })()}
          {pieces.map((pc, i) => (pc.rest ? renderRest(pc, i) : renderPiece(pc, i)))}
          {renderBeams()}
          {renderTuplets()}
          {band && (
            <rect x={Math.min(band.x0, band.x1)} y={Math.min(band.y0, band.y1)} width={Math.abs(band.x1 - band.x0)} height={Math.abs(band.y1 - band.y0)}
              fill="var(--cursor)" fillOpacity={0.1} stroke="var(--cursor)" strokeDasharray="4 3" />
          )}
          {/* cursor & playhead */}
          <line x1={xOf(p.cursor)} x2={xOf(p.cursor)} y1={RULER} y2={HEIGHT - 10} stroke="var(--cursor)" strokeDasharray="4 3" strokeWidth={1.5} />
          {p.playhead != null && (
            <line x1={xOf(p.playhead)} x2={xOf(p.playhead)} y1={0} y2={HEIGHT} stroke="var(--playhead)" strokeWidth={2} />
          )}
        </svg>
      </div>
    </div>
  )
}
