import { useCallback, useEffect, useRef, useState } from 'react'
import type { Note } from '../types'
import { engine } from '../audio/engine'
import { noteName } from '../music'

// Computer keyboard -> semitone offset from the current octave's C
const KEYMAP: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16, "'": 17,
}

interface Props {
  tempo: number
  beatsPerBar: number
  duration: number // step-entry length in beats
  cursor: number
  onStep: (n: Note) => void // step entry
  onRecorded: (notes: Note[]) => void // live recording (already quantized)
  sound: string
}

const BLACK = new Set([1, 3, 6, 8, 10])

export default function VirtualKeyboard({ tempo, beatsPerBar, duration, cursor, onStep, onRecorded, sound }: Props) {
  const [octave, setOctave] = useState(4)
  const [mode, setMode] = useState<'step' | 'live'>('step')
  const [down, setDown] = useState<Set<number>>(new Set())
  const [recording, setRecording] = useState<'idle' | 'countin' | 'rec'>('idle')
  const [grid, setGrid] = useState(0.25)
  const [midiName, setMidiName] = useState<string | null>(null)
  const rec = useRef<{ t0: number; open: Map<number, { t: number; v: number }>; notes: { pitch: number; s: number; e: number; v: number }[] } | null>(null)

  const noteOn = useCallback((pitch: number, velocity = 96) => {
    setDown((d) => new Set(d).add(pitch))
    void engine.preview(sound, pitch, mode === 'step' ? Math.max(0.3, (duration * 60) / tempo) : 1.2, velocity)
    if (mode === 'step') {
      onStep({ pitch, start: cursor, duration, velocity })
    } else if (rec.current && engine.ctx) {
      rec.current.open.set(pitch, { t: engine.ctx.currentTime, v: velocity })
    }
  }, [sound, mode, duration, tempo, cursor, onStep])

  const noteOff = useCallback((pitch: number) => {
    setDown((d) => {
      const n = new Set(d)
      n.delete(pitch)
      return n
    })
    const r = rec.current
    if (r && engine.ctx) {
      const o = r.open.get(pitch)
      if (o) {
        r.notes.push({ pitch, s: o.t, e: engine.ctx.currentTime, v: o.v })
        r.open.delete(pitch)
      }
    }
  }, [])

  // Computer keyboard
  useEffect(() => {
    const held = new Set<string>()
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey) return
      const k = e.key.toLowerCase()
      if (k === 'z') return setOctave((o) => Math.max(1, o - 1))
      if (k === 'x') return setOctave((o) => Math.min(7, o + 1))
      if (k in KEYMAP && !held.has(k)) {
        held.add(k)
        noteOn((octave + 1) * 12 + KEYMAP[k])
        e.preventDefault()
      }
    }
    const ku = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (k in KEYMAP) {
        held.delete(k)
        noteOff((octave + 1) * 12 + KEYMAP[k])
      }
    }
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    return () => {
      window.removeEventListener('keydown', kd)
      window.removeEventListener('keyup', ku)
    }
  }, [octave, noteOn, noteOff])

  // Web MIDI keyboards
  useEffect(() => {
    if (!('requestMIDIAccess' in navigator)) return
    let access: MIDIAccess | null = null
    const handler = (e: MIDIMessageEvent) => {
      const d = e.data
      if (!d) return
      const [st, n, v] = d
      const cmd = st & 0xf0
      if (cmd === 0x90 && v > 0) noteOn(n, v)
      else if (cmd === 0x80 || (cmd === 0x90 && v === 0)) noteOff(n)
    }
    navigator.requestMIDIAccess().then((a) => {
      access = a
      const bind = () => {
        const names: string[] = []
        a.inputs.forEach((inp) => {
          inp.onmidimessage = handler
          names.push(inp.name ?? 'MIDI')
        })
        setMidiName(names.length ? names.join(', ') : null)
      }
      bind()
      a.onstatechange = bind
    }).catch(() => undefined)
    return () => {
      access?.inputs.forEach((i) => (i.onmidimessage = null))
    }
  }, [noteOn, noteOff])

  const startLive = () => {
    const spb = 60 / tempo
    const t0 = engine.startClick(tempo, beatsPerBar)
    const recordStart = t0 + beatsPerBar * spb // one bar count-in
    rec.current = { t0: recordStart, open: new Map(), notes: [] }
    setRecording('countin')
    window.setTimeout(() => setRecording('rec'), (recordStart - engine.ctx!.currentTime) * 1000)
  }

  const stopLive = () => {
    engine.stopClick()
    const r = rec.current
    rec.current = null
    setRecording('idle')
    if (!r || !engine.ctx) return
    const now = engine.ctx.currentTime
    r.open.forEach((o, pitch) => r.notes.push({ pitch, s: o.t, e: now, v: o.v }))
    const spb = 60 / tempo
    const q = (t: number) => Math.round(((t - r.t0) / spb) / grid) * grid
    const out: Note[] = []
    for (const n of r.notes.sort((a, b) => a.s - b.s)) {
      const s = q(n.s)
      let e = q(n.e)
      if (e <= s) e = s + grid
      if (s < 0) continue
      out.push({ pitch: n.pitch, start: s + cursor, duration: e - s, velocity: n.v })
    }
    onRecorded(out)
  }

  const low = (octave + 1) * 12 - 12
  const range = Array.from({ length: 36 }, (_, i) => low + i)
  const whites = range.filter((p) => !BLACK.has(p % 12))

  return (
    <div className="vkb">
      <div className="row">
        <div className="seg">
          <button className={mode === 'step' ? 'on' : ''} onClick={() => setMode('step')}>Step entry</button>
          <button className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Live record</button>
        </div>
        <div className="seg">
          <button onClick={() => setOctave((o) => Math.max(1, o - 1))}>Oct −</button>
          <span className="pill">C{octave - 1}–B{octave + 1}</span>
          <button onClick={() => setOctave((o) => Math.min(7, o + 1))}>Oct +</button>
        </div>
        {mode === 'live' && (
          <>
            <label>Snap
              <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
                <option value={0.5}>8th</option>
                <option value={0.25}>16th</option>
                <option value={1 / 3}>8th triplet</option>
              </select>
            </label>
            {recording === 'idle' ? (
              <button className="primary" onClick={startLive}>● Record (1-bar count-in)</button>
            ) : (
              <button className="danger" onClick={stopLive}>{recording === 'countin' ? 'Count-in…' : '■ Stop'}</button>
            )}
          </>
        )}
        <span className="hint">
          {mode === 'step' ? 'Each key adds a note at the cursor using the selected length.' : 'Play along with the click; notes are snapped to the grid.'}
          {' '}Computer keys: A W S E D F T G Y H U J K (Z/X = octave).{midiName ? ` MIDI: ${midiName}` : ''}
        </span>
      </div>
      <div className="piano" style={{ '--whites': whites.length } as React.CSSProperties}>
        {whites.map((p) => (
          <div key={p} className={`white ${down.has(p) ? 'down' : ''}`} onPointerDown={() => noteOn(p)} onPointerUp={() => noteOff(p)}
            onPointerLeave={() => down.has(p) && noteOff(p)}>
            {p % 12 === 0 && <span>{noteName(p)}</span>}
          </div>
        ))}
        {range.filter((p) => BLACK.has(p % 12)).map((p) => {
          const whiteIdx = whites.filter((w) => w < p).length
          return (
            <div key={p} className={`black ${down.has(p) ? 'down' : ''}`} style={{ left: `calc(${whiteIdx} * 100% / var(--whites) - 1.1%)` }}
              onPointerDown={() => noteOn(p)} onPointerUp={() => noteOff(p)} onPointerLeave={() => down.has(p) && noteOff(p)} />
          )
        })}
      </div>
    </div>
  )
}
