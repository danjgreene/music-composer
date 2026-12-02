import { useEffect, useRef, useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { api } from '../api'
import { engine, recordMicrophone } from '../audio/engine'

type Source = 'voice' | 'guitar' | 'chords'

interface Props {
  tempo: number
  beatsPerBar: number
  onMelody: (notes: Note[], key?: KeySig, keyName?: string) => void
  onChords: (chords: ChordEvent[]) => void
  onPlayMelody: () => void
  setStatus: (s: string) => void
}

const SOURCES: { id: Source; icon: string; title: string; text: string }[] = [
  { id: 'voice', icon: '🎤', title: 'Voice', text: 'Hum, sing or whistle a melody' },
  { id: 'guitar', icon: '🎸', title: 'Guitar melody', text: 'Pick a single-note line or riff' },
  { id: 'chords', icon: '🎶', title: 'Guitar chords', text: 'Strum a chord progression' },
]

export default function HumRecorder({ tempo, beatsPerBar, onMelody, onChords, onPlayMelody, setStatus }: Props) {
  const [state, setState] = useState<'idle' | 'countin' | 'rec' | 'working'>('idle')
  const [source, setSource] = useState<Source>(() => (localStorage.getItem('mc-source') as Source) || 'voice')
  const [click, setClick] = useState(true)
  const [countIn, setCountIn] = useState(true)
  const [grid, setGrid] = useState(0.25)
  const [level, setLevel] = useState(0)
  const [lastWav, setLastWav] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [beat, setBeat] = useState<number | null>(null)
  const session = useRef<Awaited<ReturnType<typeof recordMicrophone>> | null>(null)
  const beatZero = useRef(0)
  const raf = useRef(0)
  const audioEl = useRef<HTMLAudioElement>(null)

  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  useEffect(() => localStorage.setItem('mc-source', source), [source])

  const start = async () => {
    try {
      setResult(null)
      const s = await recordMicrophone(source !== 'voice')
      session.current = s
      const spb = 60 / tempo
      const t0 = click || countIn ? engine.startClick(tempo, beatsPerBar, 0.15) : engine.ensure().currentTime
      beatZero.current = t0 + (countIn ? beatsPerBar * spb : 0)
      if (!click && countIn) window.setTimeout(() => engine.stopClick(), (beatsPerBar * spb + 0.1) * 1000)
      setState(countIn ? 'countin' : 'rec')
      const loop = () => {
        setLevel(s.level())
        const now = engine.ctx!.currentTime
        const b = (now - beatZero.current) / spb
        setBeat(b)
        if (b >= 0) setState((st) => (st === 'countin' ? 'rec' : st))
        raf.current = requestAnimationFrame(loop)
      }
      loop()
    } catch (e) {
      setStatus(`Microphone unavailable: ${(e as Error).message}. Allow microphone access in your browser's address bar.`)
    }
  }

  const stop = async () => {
    cancelAnimationFrame(raf.current)
    engine.stopClick()
    setBeat(null)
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
    setStatus(source === 'chords' ? 'Listening for chords…' : 'Listening to your melody…')
    try {
      const mode = source === 'voice' ? 'melody' : source
      const r = await api.transcribe(audio, { tempo, mode, offset, grid, beatsPerBar, alignToStart })
      if (source !== 'chords') {
        if (!r.notes.length) {
          const msg = source === 'guitar'
            ? "I couldn't hear clear notes. Play a little louder, closer to the mic, and let each note sound."
            : "I couldn't hear clear notes. Hum closer to the mic on a clear 'doo' or 'la'."
          setResult(null)
          setStatus(msg)
        } else {
          onMelody(r.notes, r.key, r.keyName)
          const msg = `Got ${r.notes.length} notes${r.keyName ? ` in ${r.keyName}` : ''} - they're on the staff below.`
          setResult(msg)
          setStatus(`${msg} Press ▶ Play my melody to hear it.`)
        }
      } else {
        onChords(r.chords ?? [])
        const msg = `Heard ${r.chords?.length ?? 0} chords: ${(r.chords ?? []).map((c) => c.symbol).join(' ')}`
        setResult(msg)
        setStatus(msg)
      }
    } catch (e) {
      setStatus(`Transcription failed: ${(e as Error).message}`)
    }
    setState('idle')
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    setLastWav((old) => {
      if (old) URL.revokeObjectURL(old)
      return URL.createObjectURL(f)
    })
    await analyse(f, 0, true)
  }

  const countdown = state === 'countin' && beat !== null ? Math.max(1, Math.ceil(-beat)) : null

  return (
    <div className="panel-body">
      <div className="source-grid">
        {SOURCES.map((s) => (
          <button key={s.id} className={`source ${source === s.id ? 'on' : ''}`} onClick={() => setSource(s.id)} disabled={state !== 'idle'}>
            <span className="ico">{s.icon}</span>
            <b>{s.title}</b>
            <span>{s.text}</span>
          </button>
        ))}
      </div>

      <div className="row big">
        {state === 'idle' && <button className="record" onClick={start}>● Record</button>}
        {(state === 'countin' || state === 'rec') && (
          <button className="record on" onClick={stop}>
            {state === 'countin' ? `Get ready… ${countdown ?? ''}` : '■ Stop recording'}
          </button>
        )}
        {state === 'working' && <button className="record" disabled>Listening…</button>}
        <div className="meter" title="Input level"><div style={{ width: `${Math.min(100, level * 140)}%` }} /></div>
        {state === 'rec' && beat !== null && <span className="pill">bar {Math.floor(beat / beatsPerBar) + 1}</span>}
      </div>

      {result && state === 'idle' && (
        <div className="result">
          <span>✓ {result}</span>
          <div className="row">
            {source !== 'chords' && <button className="primary" onClick={onPlayMelody}>▶ Play my melody</button>}
            {lastWav && <button onClick={() => audioEl.current?.play()}>▶ Hear the original recording</button>}
          </div>
        </div>
      )}
      {lastWav && <audio ref={audioEl} src={lastWav} controls />}

      <details className="opts">
        <summary>Recording options</summary>
        <div className="row">
          <label><input type="checkbox" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} /> 1-bar count-in</label>
          <label><input type="checkbox" checked={click} onChange={(e) => setClick(e.target.checked)} /> Metronome click while recording (use headphones)</label>
          {source !== 'chords' && (
            <label>Rhythm detail
              <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
                <option value={0.5}>Simple (8th notes)</option>
                <option value={0.25}>Detailed (16th notes)</option>
              </select>
            </label>
          )}
        </div>
        <div className="row">
          <label className="file">Or upload a recording (WAV/MP3/M4A)
            <input type="file" accept="audio/*" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
        </div>
      </details>

      <p className="hint">
        {source === 'voice' && <>Set the <b>Tempo</b> at the top first. You'll hear 4 clicks, then start humming on a clear "doo" or "da".</>}
        {source === 'guitar' && <>Play one note at a time (riffs, licks, melodies). Pick each note clearly; hammer-ons and slides work too. Clean tone works best. Tune to A440 first.</>}
        {source === 'chords' && <>Strum steadily, changing chords on the bar line (one chord per bar). You'll get the progression in the chord box on the right.</>}
      </p>
    </div>
  )
}
