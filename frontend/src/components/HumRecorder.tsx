import { useEffect, useRef, useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { api } from '../api'
import { engine, recordMicrophone } from '../audio/engine'

interface Props {
  tempo: number
  beatsPerBar: number
  onMelody: (notes: Note[], key?: KeySig, keyName?: string) => void
  onChords: (chords: ChordEvent[]) => void
  setStatus: (s: string) => void
}

export default function HumRecorder({ tempo, beatsPerBar, onMelody, onChords, setStatus }: Props) {
  const [state, setState] = useState<'idle' | 'countin' | 'rec' | 'working'>('idle')
  const [mode, setMode] = useState<'melody' | 'chords'>('melody')
  const [click, setClick] = useState(true)
  const [countIn, setCountIn] = useState(true)
  const [grid, setGrid] = useState(0.25)
  const [level, setLevel] = useState(0)
  const [lastWav, setLastWav] = useState<string | null>(null)
  const session = useRef<Awaited<ReturnType<typeof recordMicrophone>> | null>(null)
  const beatZero = useRef(0)
  const raf = useRef(0)

  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  const start = async () => {
    try {
      const s = await recordMicrophone()
      session.current = s
      const spb = 60 / tempo
      const t0 = click || countIn ? engine.startClick(tempo, beatsPerBar, 0.15) : engine.ensure().currentTime
      beatZero.current = t0 + (countIn ? beatsPerBar * spb : 0)
      if (!click && countIn) {
        window.setTimeout(() => engine.stopClick(), (beatsPerBar * spb + 0.1) * 1000)
      }
      setState(countIn ? 'countin' : 'rec')
      if (countIn) window.setTimeout(() => setState((st) => (st === 'countin' ? 'rec' : st)), (beatZero.current - engine.ctx!.currentTime) * 1000)
      const loop = () => {
        setLevel(s.level())
        raf.current = requestAnimationFrame(loop)
      }
      loop()
    } catch (e) {
      setStatus(`Microphone unavailable: ${(e as Error).message}`)
    }
  }

  const stop = async () => {
    cancelAnimationFrame(raf.current)
    engine.stopClick()
    const s = session.current
    session.current = null
    if (!s) return
    setState('working')
    const { wav, startedAt } = await s.stop()
    setLastWav((old) => {
      if (old) URL.revokeObjectURL(old)
      return URL.createObjectURL(wav)
    })
    await analyse(wav, Math.max(0, beatZero.current - startedAt), !countIn)
  }

  const analyse = async (audio: Blob, offset: number, alignToStart: boolean) => {
    setState('working')
    setStatus(mode === 'melody' ? 'Listening to your melody…' : 'Listening for chords…')
    try {
      const r = await api.transcribe(audio, { tempo, mode, offset, grid, beatsPerBar, alignToStart })
      if (mode === 'melody') {
        if (!r.notes.length) setStatus("I couldn't hear clear notes - try humming closer to the mic with a clear 'doo' or 'la'.")
        else {
          onMelody(r.notes, r.key, r.keyName)
          setStatus(`Got ${r.notes.length} notes${r.keyName ? ` · sounds like ${r.keyName}` : ''}. Fix anything on the staff, then add chords.`)
        }
      } else {
        onChords(r.chords ?? [])
        setStatus(`Heard ${r.chords?.length ?? 0} chords: ${(r.chords ?? []).map((c) => c.symbol).join(' ')}`)
      }
    } catch (e) {
      setStatus(`Transcription failed: ${(e as Error).message}`)
    }
    setState('idle')
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    await analyse(f, 0, true)
  }

  return (
    <div className="panel-body">
      <div className="row">
        <div className="seg">
          <button className={mode === 'melody' ? 'on' : ''} onClick={() => setMode('melody')}>🎤 Hum / sing / single notes</button>
          <button className={mode === 'chords' ? 'on' : ''} onClick={() => setMode('chords')}>🎸 Strummed chords</button>
        </div>
      </div>
      <div className="row">
        <label><input type="checkbox" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} /> 1-bar count-in</label>
        <label><input type="checkbox" checked={click} onChange={(e) => setClick(e.target.checked)} /> Click while recording (use headphones)</label>
        {mode === 'melody' && (
          <label>Rhythm detail
            <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
              <option value={0.5}>Simple (8ths)</option>
              <option value={0.25}>Detailed (16ths)</option>
            </select>
          </label>
        )}
      </div>
      <div className="row big">
        {state === 'idle' && <button className="record" onClick={start}>● Record at {tempo} bpm</button>}
        {(state === 'countin' || state === 'rec') && (
          <button className="record on" onClick={stop}>{state === 'countin' ? 'Get ready…' : '■ Stop'}</button>
        )}
        {state === 'working' && <button className="record" disabled>Analysing…</button>}
        <div className="meter"><div style={{ width: `${Math.min(100, level * 140)}%` }} /></div>
      </div>
      <div className="row">
        <label className="file">…or upload a recording (WAV/MP3/M4A)
          <input type="file" accept="audio/*" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        {lastWav && <audio src={lastWav} controls />}
      </div>
      <p className="hint">
        Tips: set the tempo first, hum on a clear syllable ("doo", "da"), and leave tiny gaps between repeated notes.
        Polyphonic audio (full band recordings) won't transcribe well - use one line at a time.
      </p>
    </div>
  )
}
