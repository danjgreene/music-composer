import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { api } from './api'
import { engine } from './audio/engine'
import type { LoadState } from './audio/engine'
import ArrangePanel from './components/ArrangePanel'
import HumRecorder from './components/HumRecorder'
import ImportPanel from './components/ImportPanel'
import Mixer from './components/Mixer'
import ScoreView from './components/ScoreView'
import StaffEditor from './components/StaffEditor'
import TabInput from './components/TabInput'
import Tutorial from './components/Tutorial'
import VirtualKeyboard from './components/VirtualKeyboard'
import { ALL_KEYS, beatsPerBar, download, endBeat, insertMono, keyName, projectToScore, safeName, sketchScore } from './music'
import type { ChordEvent, Instrument, KeySig, Note, Project, Score, StyleInfo, Track } from './types'

const STORAGE_KEY = 'music-composer-project-v1'

const NEW_PROJECT: Project = {
  title: 'My Theme',
  tempo: 84,
  timeSignature: [4, 4],
  key: { tonic: 2, mode: 'minor' },
  melody: [],
  chords: [],
  style: 'cinematic_epic',
  passes: 3,
  arrangement: null,
}

// A short demo theme so there's something to play with on first launch.
const DEMO_MELODY: Note[] = [
  [62, 0, 1], [65, 1, 1], [69, 2, 2], [70, 4, 1.5], [69, 5.5, 0.5], [67, 6, 1], [65, 7, 1],
  [67, 8, 1], [69, 9, 1], [65, 10, 2], [62, 12, 3], [64, 15, 1],
  [65, 16, 1], [67, 17, 1], [69, 18, 2], [74, 20, 1.5], [72, 21.5, 0.5], [70, 22, 1], [69, 23, 1],
  [67, 24, 1], [65, 25, 1], [64, 26, 2], [62, 28, 4],
].map(([pitch, start, duration]) => ({ pitch, start, duration, velocity: 90 }))

type InputTab = 'hum' | 'keys' | 'tab' | 'import'

function loadProject(): Project {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...NEW_PROJECT, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return { ...NEW_PROJECT, melody: DEMO_MELODY }
}

export default function App() {
  const [project, setProjectRaw] = useState<Project>(loadProject)
  const history = useRef<{ past: Project[]; future: Project[] }>({ past: [], future: [] })
  const [styles, setStyles] = useState<StyleInfo[]>([])
  const [instruments, setInstruments] = useState<Instrument[]>([])
  const [claude, setClaude] = useState<boolean | null>(null)
  const [backendUp, setBackendUp] = useState<boolean | null>(null)
  const [status, setStatus] = useState('Hum, play, tab or click in a melody - then orchestrate it.')
  const [busy, setBusy] = useState<string | null>(null)
  const [explanation, setExplanation] = useState<string | null>(null)
  const [inputTab, setInputTab] = useState<InputTab>('hum')
  const [view, setView] = useState<'mixer' | 'score'>('mixer')
  const [playing, setPlaying] = useState<null | 'sketch' | 'arrangement'>(null)
  const [playhead, setPlayhead] = useState<number | null>(null)
  const [cursor, setCursor] = useState(0)
  const [duration, setDuration] = useState(1)
  const [captureMode, setCaptureMode] = useState<'replace' | 'insert'>('replace')
  const [solo, setSolo] = useState<Set<string>>(new Set())
  const [loadState, setLoadState] = useState<LoadState>({ loading: false, fallback: false })
  const [arrangedFrom, setArrangedFrom] = useState<string | null>(null)
  const [showHelp, setShowHelp] = useState(() => !localStorage.getItem('mc-tutorial-seen'))
  const closeHelp = () => {
    localStorage.setItem('mc-tutorial-seen', '1')
    setShowHelp(false)
  }

  const bpb = beatsPerBar(project.timeSignature)
  const p = project

  /** Update the project, recording undo history. */
  const setProject = useCallback((fn: (p: Project) => Project, record = true) => {
    setProjectRaw((prev) => {
      const next = fn(prev)
      if (record && next !== prev) {
        history.current.past.push(prev)
        if (history.current.past.length > 100) history.current.past.shift()
        history.current.future = []
      }
      return next
    })
  }, [])

  const undo = useCallback(() => {
    const h = history.current
    const prev = h.past.pop()
    if (!prev) return
    setProjectRaw((cur) => {
      h.future.push(cur)
      return prev
    })
  }, [])
  const redo = useCallback(() => {
    const h = history.current
    const next = h.future.pop()
    if (!next) return
    setProjectRaw((cur) => {
      h.past.push(cur)
      return next
    })
  }, [])

  // ---------------------------------------------------------------- boot
  useEffect(() => {
    engine.onLoadState = setLoadState
    api.health().then((h) => {
      setBackendUp(true)
      setClaude(h.claude)
    }).catch(() => setBackendUp(false))
    api.styles().then(setStyles).catch(() => undefined)
    api.instruments().then((list) => {
      setInstruments(list)
      engine.instruments = Object.fromEntries(list.map((i) => [i.id, i]))
    }).catch(() => undefined)
  }, [])

  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(project)), 400)
    return () => clearTimeout(t)
  }, [project])

  const sketchSig = useMemo(() => JSON.stringify([p.melody, p.chords, p.key, p.tempo, p.timeSignature]), [p.melody, p.chords, p.key, p.tempo, p.timeSignature])
  const stale = !!p.arrangement && arrangedFrom !== null && arrangedFrom !== sketchSig

  // ---------------------------------------------------------------- playback
  const stop = useCallback(() => {
    engine.stop()
    setPlaying(null)
    setPlayhead(null)
  }, [])

  const play = useCallback(async (what: 'sketch' | 'arrangement', from = 0) => {
    stop()
    const score = what === 'arrangement' && p.arrangement ? p.arrangement : sketchScore(p)
    if (!score.tracks.some((t) => t.notes.length)) {
      setStatus('Nothing to play yet - add a melody first.')
      return
    }
    setPlaying(what)
    await engine.play(score, from, setPlayhead, () => {
      setPlaying(null)
      setPlayhead(null)
    }, solo)
  }, [p, solo, stop])

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.code === 'Space') {
        e.preventDefault()
        if (playing) stop()
        else void play(p.arrangement ? 'arrangement' : 'sketch')
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', kd)
    return () => window.removeEventListener('keydown', kd)
  }, [playing, play, stop, p.arrangement, undo, redo])

  // ---------------------------------------------------------------- inputs
  const applyMelody = useCallback((notes: Note[], key?: KeySig, kName?: string) => {
    setProject((pr) => {
      let melody: Note[]
      if (captureMode === 'replace' || !pr.melody.length) melody = notes
      else {
        const offset = cursor - Math.min(...notes.map((n) => n.start))
        melody = pr.melody
        for (const n of notes) melody = insertMono(melody, { ...n, start: n.start + offset })
      }
      return { ...pr, melody, key: key ?? pr.key, chords: captureMode === 'replace' ? [] : pr.chords }
    })
    if (kName) setStatus((s) => s)
  }, [captureMode, cursor, setProject])

  const applyChords = useCallback((chords: ChordEvent[]) => setProject((pr) => ({ ...pr, chords })), [setProject])

  const onStep = useCallback((n: Note) => {
    setProject((pr) => ({ ...pr, melody: insertMono(pr.melody, n) }))
    setCursor(n.start + n.duration)
  }, [setProject])

  const onRecorded = useCallback((notes: Note[]) => {
    if (!notes.length) return setStatus('No notes recorded.')
    setProject((pr) => {
      let melody = captureMode === 'replace' && cursor === 0 ? [] : pr.melody
      for (const n of notes) melody = insertMono(melody, n)
      return { ...pr, melody }
    })
    setStatus(`Recorded ${notes.length} notes.`)
  }, [setProject, captureMode, cursor])

  const onImportScore = useCallback((score: Score, trackId: string, chords: ChordEvent[]) => {
    const t = score.tracks.find((x) => x.id === trackId) ?? score.tracks[0]
    const mono: Note[] = []
    for (const n of [...t.notes].sort((a, b) => a.start - b.start || b.pitch - a.pitch)) {
      if (mono.length && Math.abs(mono[mono.length - 1].start - n.start) < 1e-6) continue
      mono.push(n)
    }
    setProject((pr) => ({
      ...pr,
      title: score.title || pr.title,
      tempo: Math.round(score.tempo),
      timeSignature: score.timeSignature,
      key: score.key,
      melody: mono.map((n, i) => (i + 1 < mono.length ? { ...n, duration: Math.min(n.duration, mono[i + 1].start - n.start) } : n)),
      chords,
      arrangement: null,
    }))
    setStatus(`Imported "${t.name}" (${mono.length} notes) · ${keyName(score.key)}`)
  }, [setProject])

  // ---------------------------------------------------------------- harmony & arranging
  const detectKey = async () => {
    try {
      const r = await api.analyze(projectToScore(p))
      setProject((pr) => ({ ...pr, key: r.key }))
      setStatus(`Your melody sounds like ${r.keyName}.`)
    } catch (e) {
      setStatus((e as Error).message)
    }
  }

  const harmonize = async (perBar: number) => {
    setBusy('harmonize')
    try {
      const r = await api.harmonize(projectToScore(p), p.style, perBar)
      applyChords(r.chords)
      setStatus(`Suggested: ${r.chords.map((c, i) => `${c.symbol} (${r.romans[i]})`).join('  ')}`)
    } catch (e) {
      setStatus((e as Error).message)
    }
    setBusy(null)
  }

  const onChart = async (text: string) => {
    if (!text.trim()) return applyChords([])
    try {
      const r = await api.parseChords(text, bpb)
      applyChords(r.chords)
    } catch (e) {
      setStatus((e as Error).message)
    }
  }

  const orchestrate = async () => {
    stop()
    setBusy('arrange')
    try {
      const score = await api.arrange(projectToScore(p), p.style, p.passes)
      setProject((pr) => ({ ...pr, arrangement: score, chords: pr.chords.length ? pr.chords : firstPassChords(score, pr) }))
      setArrangedFrom(null)
      setView('mixer')
      const name = styles.find((s) => s.id === p.style)?.name
      setStatus(`Orchestrated as ${name}: ${score.tracks.length - 1} parts. Press Space or ▶ to listen.`)
    } catch (e) {
      setStatus((e as Error).message)
    }
    setBusy(null)
  }

  // record which sketch the arrangement was made from (after state settles)
  useEffect(() => {
    if (p.arrangement && arrangedFrom === null) setArrangedFrom(sketchSig)
  }, [p.arrangement, arrangedFrom, sketchSig])

  const askClaude = async (req: string) => {
    stop()
    setBusy('claude')
    setExplanation(null)
    try {
      const r = await api.direct(projectToScore(p), req, p.style, p.passes)
      setProject((pr) => ({
        ...pr,
        style: r.plan.style,
        passes: r.plan.passes,
        tempo: r.sketch.tempo,
        chords: r.sketch.chords,
        melody: r.sketch.tracks.find((t) => t.role === 'melody')?.notes ?? pr.melody,
        arrangement: r.score,
      }))
      setArrangedFrom(null)
      setExplanation(r.plan.explanation)
      setView('mixer')
      setStatus('Claude re-arranged your piece. Press Space to listen.')
    } catch (e) {
      setStatus(`Claude: ${(e as Error).message}`)
    }
    setBusy(null)
  }

  const updateTrack = (t: Track) => {
    engine.setTrackMix(t)
    setProject((pr) => pr.arrangement ? { ...pr, arrangement: { ...pr.arrangement, tracks: pr.arrangement.tracks.map((x) => (x.id === t.id ? t : x)) } } : pr, false)
  }

  // ---------------------------------------------------------------- export
  const currentScore = () => p.arrangement ?? sketchScore(p)
  const exportMidi = async () => download(await api.exportMidi(currentScore()), `${safeName(p.title)}.mid`)
  const exportXml = async () => {
    try {
      const xml = await api.exportMusicXml(currentScore())
      download(new Blob([xml], { type: 'application/xml' }), `${safeName(p.title)}.musicxml`)
    } catch (e) {
      setStatus((e as Error).message)
    }
  }
  const exportWav = async () => {
    setBusy('render')
    setStatus('Rendering audio… (downloads instrument samples the first time)')
    try {
      download(await engine.renderWav(currentScore()), `${safeName(p.title)}.wav`)
      setStatus('WAV exported.')
    } catch (e) {
      setStatus(`Render failed: ${(e as Error).message}`)
    }
    setBusy(null)
  }
  const saveProject = () => download(new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }), `${safeName(p.title)}.json`)

  const newProject = () => {
    if (!window.confirm('Start a new piece? (Your current one is saved in this browser until you start a new one - save it to a file first if you want to keep it.)')) return
    stop()
    setProject(() => ({ ...NEW_PROJECT, melody: [] }))
    setExplanation(null)
    setCursor(0)
  }

  const melodyEnd = endBeat(p.melody)
  const hasMelody = p.melody.length > 0
  const stepStates = [hasMelody, hasMelody, p.chords.length > 0, !!p.arrangement && !stale]
  const firstTodo = stepStates.findIndex((x) => !x)
  const guideSteps = [
    { label: 'Capture', hint: 'Record, play or type your idea', target: 'card-capture' },
    { label: 'Listen & fix', hint: '▶ Play my melody, edit the staff', target: 'card-staff' },
    { label: 'Chords & style', hint: 'Suggest chords, pick a style', target: 'card-arrange' },
    { label: 'Orchestrate', hint: '🎼 Orchestrate, then ▶ Orchestra', target: 'card-orchestra' },
  ].map((g, i) => ({ ...g, state: i === firstTodo ? 'current' : stepStates[i] ? 'done' : 'todo' }))

  return (
    <div className="app">
      <header>
        <div className="brand">🎼 <input className="title" value={p.title} onChange={(e) => setProject((pr) => ({ ...pr, title: e.target.value }), false)} /></div>
        <div className="transport">
          {playing ? (
            <button className="play on" onClick={stop}>■ Stop</button>
          ) : (
            <>
              <button className="play" onClick={() => play('sketch', 0)} title="Your melody (and chords) on piano">▶ My melody</button>
              <button className="play big" disabled={!p.arrangement} onClick={() => play('arrangement', 0)}
                title={p.arrangement ? 'Full arrangement (Space)' : 'Press 🎼 Orchestrate first'}>▶ Orchestra</button>
            </>
          )}
          {loadState.loading && <span className="pill">loading instruments…</span>}
          {loadState.fallback && <span className="pill warn" title="Couldn't download instrument samples - using the built-in synth">synth fallback</span>}
        </div>
        <div className="meta">
          <label>Tempo <input type="number" min={30} max={240} value={p.tempo} onChange={(e) => setProject((pr) => ({ ...pr, tempo: Number(e.target.value) || 90 }))} /></label>
          <label>Time
            <select value={p.timeSignature.join('/')} onChange={(e) => setProject((pr) => ({ ...pr, timeSignature: e.target.value.split('/').map(Number) as [number, number] }))}>
              {['4/4', '3/4', '6/8', '2/4', '5/4', '12/8'].map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label>Key
            <select value={`${p.key.tonic}-${p.key.mode}`} onChange={(e) => {
              const [t, m] = e.target.value.split('-')
              setProject((pr) => ({ ...pr, key: { tonic: Number(t), mode: m as KeySig['mode'] } }))
            }}>
              {ALL_KEYS.map((k) => <option key={`${k.tonic}-${k.mode}`} value={`${k.tonic}-${k.mode}`}>{keyName(k)}</option>)}
            </select>
          </label>
          <button onClick={detectKey} title="Detect the key from your melody">Detect</button>
        </div>
        <div className="files">
          <button className="help-btn" onClick={() => setShowHelp(true)}>❓ How to use</button>
          <button onClick={undo} title="Undo (Ctrl+Z)">↶</button>
          <button onClick={redo} title="Redo (Ctrl+Shift+Z)">↷</button>
          <button onClick={newProject}>New</button>
          <button onClick={saveProject}>Save</button>
          <details className="menu">
            <summary>Export ▾</summary>
            <div>
              <button onClick={exportWav} disabled={busy === 'render'}>Audio (WAV)</button>
              <button onClick={exportMidi}>MIDI (for your DAW)</button>
              <button onClick={exportXml}>MusicXML (for notation apps)</button>
            </div>
          </details>
        </div>
      </header>

      {backendUp === false && (
        <div className="banner warn">Can't reach the composer engine. Start it with <code>./start.sh</code> (see README).</div>
      )}
      <div className="status">{status}</div>
      <nav className="guide">
        {guideSteps.map((g, i) => (
          <button key={g.label} className={`gstep ${g.state}`} onClick={() => document.getElementById(g.target)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
            <span className="num">{g.state === 'done' ? '✓' : i + 1}</span>
            <span><b>{g.label}</b><small>{g.hint}</small></span>
          </button>
        ))}
      </nav>
      {showHelp && <Tutorial onClose={closeHelp} />}

      <main>
        <div className="left">
          <section className="card" id="card-capture">
            <div className="card-title"><h2>1 · Capture your idea</h2></div>
            <div className="tabs">
              {([['hum', '🎤 Record'], ['keys', '🎹 Keyboard'], ['tab', '🎸 Tab'], ['import', '📁 Import']] as [InputTab, string][]).map(([id, label]) => (
                <button key={id} className={inputTab === id ? 'on' : ''} onClick={() => setInputTab(id)}>{label}</button>
              ))}
              <span className="spacer" />
              <label className="capture">New input
                <select value={captureMode} onChange={(e) => setCaptureMode(e.target.value as 'replace' | 'insert')}>
                  <option value="replace">replaces the melody</option>
                  <option value="insert">goes in at the cursor</option>
                </select>
              </label>
            </div>
            {inputTab === 'hum' && <HumRecorder tempo={p.tempo} beatsPerBar={bpb} onMelody={applyMelody} onChords={applyChords} setStatus={setStatus}
              onPlayMelody={() => play('sketch', 0)} />}
            {inputTab === 'keys' && (
              <VirtualKeyboard tempo={p.tempo} beatsPerBar={bpb} duration={duration} cursor={cursor} onStep={onStep} onRecorded={onRecorded} sound="piano" />
            )}
            {inputTab === 'tab' && <TabInput beatsPerBar={bpb} onMelody={(n, k) => applyMelody(n, k)} onChords={applyChords} setStatus={setStatus} />}
            {inputTab === 'import' && (
              <ImportPanel onScore={onImportScore} setStatus={setStatus} onProject={(j) => {
                setProject(() => ({ ...NEW_PROJECT, ...(j as Project) }))
              }} />
            )}
          </section>

          <section className="card" id="card-staff">
            <div className="card-title">
              <h2>2 · Your melody</h2>
              {playing === 'sketch' ? (
                <button className="play on" onClick={stop}>■ Stop</button>
              ) : (
                <>
                  <button className="play-melody" onClick={() => play('sketch', 0)} disabled={!hasMelody}>▶ Play my melody</button>
                  <button onClick={() => play('sketch', cursor)} disabled={!hasMelody} title="Play from the blue cursor line">▶ From cursor</button>
                </>
              )}
              <span className="hint">{p.melody.length} notes · {Math.ceil(melodyEnd / bpb)} bars · {keyName(p.key)}</span>
              <span className="spacer" />
              <button onClick={() => setProject((pr) => ({ ...pr, melody: pr.melody.map((n) => ({ ...n, pitch: n.pitch + 12 })) }))}>Octave ↑</button>
              <button onClick={() => setProject((pr) => ({ ...pr, melody: pr.melody.map((n) => ({ ...n, pitch: n.pitch - 12 })) }))}>Octave ↓</button>
              <button onClick={() => setProject((pr) => ({ ...pr, melody: [], chords: [] }))}>Clear</button>
            </div>
            <StaffEditor notes={p.melody} chords={p.chords} keySig={p.key} ts={p.timeSignature}
              onNotesChange={(melody) => setProject((pr) => ({ ...pr, melody }))}
              onChordsChange={(chords) => setProject((pr) => ({ ...pr, chords }))}
              playhead={playing === 'sketch' ? playhead : null} cursor={cursor} onCursor={setCursor}
              duration={duration} onDuration={setDuration} onPreview={(pitch) => void engine.preview('piano', pitch, 0.5)} />
          </section>

          <section className="card grow" id="card-orchestra">
            <div className="card-title">
              <h2>4 · Orchestra</h2>
              {p.arrangement && (playing === 'arrangement'
                ? <button className="play on" onClick={stop}>■ Stop</button>
                : <button className="play big" onClick={() => play('arrangement', 0)}>▶ Play orchestra</button>)}
              <div className="tabs inline">
                <button className={view === 'mixer' ? 'on' : ''} onClick={() => setView('mixer')}>Tracks &amp; mixer</button>
                <button className={view === 'score' ? 'on' : ''} onClick={() => setView('score')} disabled={!p.arrangement}>Full score</button>
              </div>
              {stale && <span className="pill warn">Melody/chords changed - press Orchestrate to update</span>}
            </div>
            {!p.arrangement && (
              <div className="empty">
                <p>Your orchestration appears here. Pick chords and a style on the right, then press <b>🎼 Orchestrate</b>.</p>
              </div>
            )}
            {p.arrangement && view === 'mixer' && (
              <Mixer score={p.arrangement} instruments={instruments} playhead={playing === 'arrangement' ? playhead : null}
                onTrack={updateTrack} solo={solo}
                onSolo={(id) => setSolo((s) => {
                  const n = new Set(s)
                  if (n.has(id)) n.delete(id)
                  else n.add(id)
                  return n
                })}
                onSeek={(b) => play('arrangement', b)} />
            )}
            {p.arrangement && view === 'score' && <ScoreView score={p.arrangement} />}
          </section>
        </div>

        <aside className="right card" id="card-arrange">
          <ArrangePanel styles={styles} style={p.style} onStyle={(s) => setProject((pr) => ({ ...pr, style: s }))}
            passes={p.passes} onPasses={(n) => setProject((pr) => ({ ...pr, passes: n }))}
            chords={p.chords} beatsPerBar={bpb} onChart={onChart} onHarmonize={harmonize} onArrange={orchestrate}
            onAsk={askClaude} claude={claude} busy={busy} explanation={explanation} hasMelody={p.melody.length > 0} />
        </aside>
      </main>
    </div>
  )
}

/** Keep the chords of the first pass when the arranger auto-harmonized. */
function firstPassChords(score: Score, p: Project): ChordEvent[] {
  const bpb = beatsPerBar(p.timeSignature)
  const passLen = Math.ceil(endBeat(p.melody) / bpb) * bpb
  return score.chords.filter((c) => c.start < passLen - 1e-6).map((c) => ({ ...c, duration: Math.min(c.duration, passLen - c.start) }))
}
