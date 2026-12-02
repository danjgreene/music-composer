import { useEffect, useRef, useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { api } from '../api'
import { engine, recordMicrophone } from '../audio/engine'

export type Source = 'voice' | 'guitar' | 'chords'

interface Props {
  source: Source
  tempo: number
  onTempo: (t: number) => void
  beatsPerBar: number
  onMelody: (notes: Note[], key?: KeySig) => void
  onChords: (chords: ChordEvent[]) => void
  onPlayMelody: () => void
  onNext: () => void
  toast: (msg: string, kind?: 'ok' | 'error' | 'info') => void
}

const COPY: Record<Source, { how: string; tips: string[] }> = {
  voice: {
    how: 'Hum, sing or whistle your melody.',
    tips: ['Use a clear syllable like "doo" or "da".', 'Small pitch wobbles are fine: auto-tune snaps notes to your key.', 'Leave a tiny gap between repeated notes.'],
  },
  guitar: {
    how: 'Play your melody or riff one note at a time.',
    tips: ['Tune your guitar first.', 'Clean tone works best; pick each note clearly.', 'Hammer-ons and slides are fine.'],
  },
  chords: {
    how: 'Strum your chord progression.',
    tips: ['Change chords on the first beat of each bar.', 'One chord per bar works best.', 'Strum steadily with the click.'],
  },
}

export default function HumRecorder(p: Props) {
  const { source, tempo, beatsPerBar } = p
  const [state, setState] = useState<'idle' | 'countin' | 'rec' | 'working'>('idle')
  const [click, setClick] = useState(true)
  const [countIn, setCountIn] = useState(true)
  const [autotune, setAutotune] = useState(true)
  const [grid, setGrid] = useState(0)
  const [level, setLevel] = useState(0)
  const [lastWav, setLastWav] = useState<string | null>(null)
  const [result, setResult] = useState<{ text: string; melody: boolean } | null>(null)
  const [beat, setBeat] = useState<number | null>(null)
  const session = useRef<Awaited<ReturnType<typeof recordMicrophone>> | null>(null)
  const beatZero = useRef(0)
  const raf = useRef(0)
  const audioEl = useRef<HTMLAudioElement>(null)
  const taps = useRef<number[]>([])

  useEffect(() => () => cancelAnimationFrame(raf.current), [])
  useEffect(() => setResult(null), [source])

  const tap = () => {
    const now = performance.now()
    taps.current = [...taps.current.filter((t) => now - t < 3000), now]
    if (taps.current.length >= 3) {
      const iv = taps.current.slice(1).map((t, i) => t - taps.current[i])
      p.onTempo(Math.round(60000 / (iv.reduce((a, b) => a + b, 0) / iv.length)))
    }
  }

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
        const b = (engine.ctx!.currentTime - beatZero.current) / spb
        setBeat(b)
        if (b >= 0) setState((st) => (st === 'countin' ? 'rec' : st))
        raf.current = requestAnimationFrame(loop)
      }
      loop()
    } catch {
      p.toast('Microphone blocked. Click the camera/mic icon in your browser’s address bar, choose Allow, then try again.', 'error')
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
    try {
      const mode = source === 'voice' ? 'melody' : source
      const r = await api.transcribe(audio, { tempo, mode, offset, grid, beatsPerBar, alignToStart, autotune })
      if (source !== 'chords') {
        if (!r.notes.length) {
          p.toast(source === 'guitar' ? 'No clear notes heard. Play a bit louder and closer to the mic.' : 'No clear notes heard. Hum a bit louder and closer to the mic.', 'error')
        } else {
          p.onMelody(r.notes, r.key)
          const fixed = Number(r.info?.snapped ?? 0)
          setResult({ melody: true, text: `${r.notes.length} notes${r.keyName ? ` in ${r.keyName}` : ''}${fixed ? ` · auto-tune fixed ${fixed}` : ''}` })
        }
      } else if (!r.chords?.length) {
        p.toast('No chords heard. Strum a little louder.', 'error')
      } else {
        p.onChords(r.chords)
        setResult({ melody: false, text: r.chords.map((c) => c.symbol).join('  ') })
      }
    } catch (e) {
      p.toast(`Couldn’t analyse the recording: ${(e as Error).message}`, 'error')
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
  const recording = state === 'countin' || state === 'rec'

  return (
    <div className="recorder">
      <p className="lead">{COPY[source].how}</p>

      <div className="field-row">
        <div className="field">
          <label htmlFor="tempo">Tempo</label>
          <div className="stepper-input">
            <button aria-label="Slower" onClick={() => p.onTempo(Math.max(40, tempo - 4))} disabled={recording}>−</button>
            <input id="tempo" type="number" min={40} max={220} value={tempo} disabled={recording}
              onChange={(e) => p.onTempo(Number(e.target.value) || 90)} />
            <span className="unit">BPM</span>
            <button aria-label="Faster" onClick={() => p.onTempo(Math.min(220, tempo + 4))} disabled={recording}>+</button>
          </div>
        </div>
        <button className="btn-secondary" onClick={tap} disabled={recording} title="Tap 4 times at your song’s speed">Tap tempo</button>
      </div>

      <div className="record-zone">
        {state === 'idle' && (
          <button className="rec-btn" onClick={start} aria-label="Start recording"><span className="rec-dot" /> Record</button>
        )}
        {recording && (
          <button className="rec-btn live" onClick={stop} aria-label="Stop recording"><span className="rec-square" /> Stop</button>
        )}
        {state === 'working' && <button className="rec-btn" disabled><span className="spinner" /> Listening…</button>}
        <div className="rec-status" aria-live="polite">
          {state === 'idle' && !result && <span>Press Record. {countIn ? 'You’ll hear 4 clicks first.' : ''}</span>}
          {state === 'countin' && <span className="big-count">{countdown}</span>}
          {state === 'rec' && beat !== null && <span>Recording, bar {Math.floor(beat / beatsPerBar) + 1}. Press Stop when you’re done.</span>}
          {state === 'working' && <span>Turning your recording into notes…</span>}
          {recording && <div className="meter" aria-label="Input level"><div style={{ width: `${Math.min(100, level * 140)}%` }} /></div>}
        </div>
      </div>

      {result && state === 'idle' && (
        <div className="result-card" role="status">
          <div>
            <b>{result.melody ? 'Got it: ' : 'Chords: '}</b>{result.text}
          </div>
          <div className="actions">
            {result.melody && <button className="btn-secondary" onClick={p.onPlayMelody}>▶ Play the notes</button>}
            {lastWav && <button className="btn-secondary" onClick={() => audioEl.current?.play()}>▶ Play my recording</button>}
            <button className="btn-primary" onClick={p.onNext}>{result.melody ? 'Next: check the notes →' : 'Next →'}</button>
          </div>
        </div>
      )}
      {lastWav && <audio ref={audioEl} src={lastWav} className="sr-only-audio" />}

      <ul className="tips">{COPY[source].tips.map((t) => <li key={t}>{t}</li>)}</ul>

      <details className="disclosure">
        <summary>More options</summary>
        <div className="options-grid">
          <label className="check"><input type="checkbox" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} /> Count in (4 clicks before recording)</label>
          <label className="check"><input type="checkbox" checked={click} onChange={(e) => setClick(e.target.checked)} /> Metronome while recording (wear headphones)</label>
          {source === 'voice' && (
            <label className="check"><input type="checkbox" checked={autotune} onChange={(e) => setAutotune(e.target.checked)} /> Auto-tune to the key</label>
          )}
          {source !== 'chords' && (
            <div className="field">
              <label htmlFor="grid">Rhythm detail</label>
              <select id="grid" value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
                <option value={0}>Automatic: 8ths, 16ths and dotted rhythms</option>
                <option value={0.5}>Simple: 8th notes at most</option>
                <option value={1 / 3}>Swing or triplets</option>
                <option value={0.125}>Very detailed: down to 32nd notes</option>
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="upload">Or use an existing recording</label>
            <input id="upload" type="file" accept="audio/*" onChange={(e) => onFile(e.target.files?.[0])} />
          </div>
        </div>
      </details>
    </div>
  )
}
