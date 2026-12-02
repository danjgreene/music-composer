import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { api } from './api'
import { engine } from './audio/engine'
import type { LoadState } from './audio/engine'
import ArrangeStep from './components/ArrangeStep'
import HumRecorder from './components/HumRecorder'
import type { Source } from './components/HumRecorder'
import ImportPanel from './components/ImportPanel'
import Mixer from './components/Mixer'
import ScoreView from './components/ScoreView'
import StaffEditor, { autoClef } from './components/StaffEditor'
import type { Clef } from './components/StaffEditor'
import TabInput from './components/TabInput'
import Tutorial from './components/Tutorial'
import VirtualKeyboard from './components/VirtualKeyboard'
import {
  ALL_KEYS, beatsPerBar, download, endBeat, insertMono, keyName, keySignatureLabel, projectToScore, safeName, sketchScore,
  snapToKey, suggestEasierKey, transposeChord, transposeNotes,
} from './music'
import type { ChordEvent, Instrument, KeySig, Note, Project, Score, StyleInfo, Track } from './types'

const STORAGE_KEY = 'music-composer-project-v1'

const NEW_PROJECT: Project = {
  title: 'Untitled piece', tempo: 84, timeSignature: [4, 4], key: { tonic: 2, mode: 'minor' },
  melody: [], chords: [], style: 'cinematic_epic', passes: 3, arrangement: null,
}

const DEMO_MELODY: Note[] = [
  [62, 0, 1], [65, 1, 1], [69, 2, 2], [70, 4, 1.5], [69, 5.5, 0.5], [67, 6, 1], [65, 7, 1],
  [67, 8, 1], [69, 9, 1], [65, 10, 2], [62, 12, 3], [64, 15, 1],
  [65, 16, 1], [67, 17, 1], [69, 18, 2], [74, 20, 1.5], [72, 21.5, 0.5], [70, 22, 1], [69, 23, 1],
  [67, 24, 1], [65, 25, 1], [64, 26, 2], [62, 28, 4],
].map(([pitch, start, duration]) => ({ pitch, start, duration, velocity: 90 }))

type Step = 0 | 1 | 2 | 3
type Method = Source | 'keys' | 'tab' | 'file'
type Toast = { id: number; msg: string; kind: 'ok' | 'error' | 'info' }

const STEPS = [
  { title: 'Capture', sub: 'Get your idea in' },
  { title: 'Edit', sub: 'Listen and fix notes' },
  { title: 'Arrange', sub: 'Chords and style' },
  { title: 'Listen', sub: 'Hear it, tweak, export' },
]

const METHODS: { id: Method; icon: string; title: string; text: string }[] = [
  { id: 'voice', icon: '🎤', title: 'Sing or hum', text: 'Record your voice' },
  { id: 'guitar', icon: '🎸', title: 'Guitar melody', text: 'Record single notes or a riff' },
  { id: 'chords', icon: '🎶', title: 'Guitar chords', text: 'Record a strummed progression' },
  { id: 'keys', icon: '🎹', title: 'Keyboard', text: 'On-screen, computer keys or MIDI' },
  { id: 'tab', icon: '📝', title: 'Guitar tab', text: 'Paste tab from anywhere' },
  { id: 'file', icon: '📂', title: 'Open a file', text: 'MIDI, MusicXML, ABC or a saved project' },
]

function loadProject(): Project {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...NEW_PROJECT, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return { ...NEW_PROJECT, title: 'Demo theme', melody: DEMO_MELODY }
}

export default function App() {
  const [project, setProjectRaw] = useState<Project>(loadProject)
  const history = useRef<{ past: Project[]; future: Project[] }>({ past: [], future: [] })
  const [, force] = useState(0)
  const [styles, setStyles] = useState<StyleInfo[]>([])
  const [instruments, setInstruments] = useState<Instrument[]>([])
  const [claude, setClaude] = useState<boolean | null>(null)
  const [version, setVersion] = useState<string>('')
  const [backendUp, setBackendUp] = useState<boolean | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [explanation, setExplanation] = useState<string | null>(null)
  const [step, setStep] = useState<Step>(() => (Number(localStorage.getItem('mc-step')) as Step) || 0)
  const [method, setMethod] = useState<Method>(() => (localStorage.getItem('mc-method') as Method) || 'voice')
  const [view, setView] = useState<'mixer' | 'score'>('mixer')
  const [playing, setPlaying] = useState<null | 'sketch' | 'arrangement'>(null)
  const [playTarget, setPlayTarget] = useState<'sketch' | 'arrangement'>('sketch')
  const [playhead, setPlayhead] = useState<number | null>(null)
  const [cursor, setCursor] = useState(0)
  const [duration, setDuration] = useState(1)
  const [solo, setSolo] = useState<Set<string>>(new Set())
  const [loadState, setLoadState] = useState<LoadState>({ loading: false, fallback: false })
  const [arrangedFrom, setArrangedFrom] = useState<string | null>(null)
  const [showHelp, setShowHelp] = useState(() => !localStorage.getItem('mc-tutorial-seen'))
  const [confirm, setConfirm] = useState<{ title: string; body: string; action: string; onYes: () => void } | null>(null)
  const [clefChoice, setClefChoice] = useState<'auto' | Clef>('auto')
  const [ask, setAsk] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [keyHintDismissed, setKeyHintDismissed] = useState<string | null>(null)

  const p = project
  const bpb = beatsPerBar(p.timeSignature)

  // ---------------------------------------------------------------- toasts
  const toast = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-2), { id, msg, kind }])
    if (kind !== 'error') setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000)
  }, [])

  // ---------------------------------------------------------------- project + undo
  const setProject = useCallback((fn: (p: Project) => Project, record = true) => {
    setProjectRaw((prev) => {
      const next = fn(prev)
      if (record && next !== prev) {
        history.current.past.push(prev)
        if (history.current.past.length > 100) history.current.past.shift()
        history.current.future = []
        force((x) => x + 1)
      }
      return next
    })
  }, [])
  const undo = useCallback(() => {
    const prev = history.current.past.pop()
    if (!prev) return
    setProjectRaw((cur) => {
      history.current.future.push(cur)
      return prev
    })
    force((x) => x + 1)
  }, [])
  const redo = useCallback(() => {
    const next = history.current.future.pop()
    if (!next) return
    setProjectRaw((cur) => {
      history.current.past.push(cur)
      return next
    })
    force((x) => x + 1)
  }, [])

  // ---------------------------------------------------------------- boot & persistence
  useEffect(() => {
    engine.onLoadState = setLoadState
    api.health().then((h) => {
      setBackendUp(true)
      setClaude(h.claude)
      setVersion(h.version ?? '')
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
  useEffect(() => localStorage.setItem('mc-step', String(step)), [step])
  useEffect(() => localStorage.setItem('mc-method', method), [method])

  const sketchSig = useMemo(() => JSON.stringify([p.melody, p.chords, p.key, p.tempo, p.timeSignature]), [p.melody, p.chords, p.key, p.tempo, p.timeSignature])
  const stale = !!p.arrangement && arrangedFrom !== null && arrangedFrom !== sketchSig
  useEffect(() => {
    if (p.arrangement && arrangedFrom === null) setArrangedFrom(sketchSig)
  }, [p.arrangement, arrangedFrom, sketchSig])
  useEffect(() => setPlayTarget(step === 3 && p.arrangement ? 'arrangement' : 'sketch'), [step, p.arrangement])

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
      toast('Nothing to play yet. Capture a melody first.', 'info')
      return
    }
    setPlayTarget(what)
    setPlaying(what)
    await engine.play(score, from, setPlayhead, () => {
      setPlaying(null)
      setPlayhead(null)
    }, solo)
  }, [p, solo, stop, toast])

  const togglePlay = useCallback(() => (playing ? stop() : void play(playTarget)), [playing, stop, play, playTarget])

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.code === 'Space') {
        e.preventDefault()
        togglePlay()
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', kd)
    return () => window.removeEventListener('keydown', kd)
  }, [togglePlay, undo, redo])

  // ---------------------------------------------------------------- capture
  const applyMelody = useCallback((notes: Note[], key?: KeySig) => {
    setProject((pr) => ({ ...pr, melody: notes, key: key ?? pr.key, chords: [] }))
    setCursor(0)
  }, [setProject])

  const applyChords = useCallback((chords: ChordEvent[]) => setProject((pr) => ({ ...pr, chords })), [setProject])

  const onStep = useCallback((n: Note) => {
    setProject((pr) => ({ ...pr, melody: insertMono(pr.melody, n) }))
    setCursor(n.start + n.duration)
  }, [setProject])

  const onRecorded = useCallback((notes: Note[]) => {
    if (!notes.length) return toast('No notes recorded.', 'info')
    setProject((pr) => {
      let melody = pr.melody
      for (const n of notes) melody = insertMono(melody, n)
      return { ...pr, melody }
    })
    toast(`Recorded ${notes.length} notes.`, 'ok')
  }, [setProject, toast])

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
    toast(`Imported “${t.name}”: ${mono.length} notes in ${keyName(score.key)}.`, 'ok')
    setStep(1)
  }, [setProject, toast])

  // ---------------------------------------------------------------- edit tools
  const easier = useMemo(() => suggestEasierKey(p.melody, p.key), [p.melody, p.key])
  const keyHintId = `${p.key.tonic}-${p.key.mode}`

  const transpose = (semis: number, newKey?: KeySig) => {
    setProject((pr) => {
      const key = newKey ?? { tonic: (((pr.key.tonic + semis) % 12) + 12) % 12, mode: pr.key.mode }
      return { ...pr, key, melody: transposeNotes(pr.melody, semis), chords: pr.chords.map((c) => ({ ...c, symbol: transposeChord(c.symbol, semis, key) })) }
    })
  }

  const fixTuning = () => {
    const r = snapToKey(p.melody, p.key)
    if (!r.changed) return toast(`All notes already fit ${keyName(p.key)}.`, 'ok')
    setProject((pr) => ({ ...pr, melody: r.notes }))
    toast(`Moved ${r.changed} note${r.changed > 1 ? 's' : ''} into ${keyName(p.key)}. Press Undo if you preferred them before.`, 'ok')
  }

  const detectKey = async () => {
    try {
      const r = await api.analyze(projectToScore(p))
      setProject((pr) => ({ ...pr, key: r.key }))
      toast(`Your melody sounds like ${r.keyName}.`, 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  // ---------------------------------------------------------------- arrange
  const suggestChords = async (perBar: number) => {
    setBusy('harmonize')
    try {
      const r = await api.harmonize(projectToScore(p), p.style, perBar)
      applyChords(r.chords)
      toast('Chords added. Press “Hear with chords” to listen.', 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
    setBusy(null)
  }

  const onChart = async (text: string) => {
    if (!text.trim()) {
      applyChords([])
      return true
    }
    try {
      const r = await api.parseChords(text, bpb)
      applyChords(r.chords)
      return true
    } catch (e) {
      toast((e as Error).message, 'error')
      return false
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
      setStep(3)
      toast('Your orchestration is ready. Press ▶ to listen.', 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
    setBusy(null)
  }

  const askClaude = async () => {
    if (!ask.trim()) return
    stop()
    setBusy('claude')
    setExplanation(null)
    try {
      const r = await api.direct(projectToScore(p), ask, p.style, p.passes)
      setProject((pr) => ({
        ...pr, style: r.plan.style, passes: r.plan.passes, tempo: r.sketch.tempo, chords: r.sketch.chords,
        melody: r.sketch.tracks.find((t) => t.role === 'melody')?.notes ?? pr.melody, arrangement: r.score,
      }))
      setArrangedFrom(null)
      setExplanation(r.plan.explanation)
      toast('Claude updated your arrangement.', 'ok')
    } catch (e) {
      toast(`Claude: ${(e as Error).message}`, 'error')
    }
    setBusy(null)
  }

  const updateTrack = (t: Track) => {
    engine.setTrackMix(t)
    setProject((pr) => pr.arrangement ? { ...pr, arrangement: { ...pr.arrangement, tracks: pr.arrangement.tracks.map((x) => (x.id === t.id ? t : x)) } } : pr, false)
  }

  // ---------------------------------------------------------------- files
  const currentScore = () => p.arrangement ?? sketchScore(p)
  const exportMidi = async () => download(await api.exportMidi(currentScore()), `${safeName(p.title)}.mid`)
  const exportXml = async () => {
    try {
      const xml = await api.exportMusicXml(currentScore())
      download(new Blob([xml], { type: 'application/xml' }), `${safeName(p.title)}.musicxml`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const exportWav = async () => {
    setBusy('render')
    toast('Rendering audio… this can take a moment.', 'info')
    try {
      download(await engine.renderWav(currentScore()), `${safeName(p.title)}.wav`)
      toast('Audio file saved to your Downloads.', 'ok')
    } catch (e) {
      toast(`Couldn’t render audio: ${(e as Error).message}`, 'error')
    }
    setBusy(null)
  }
  const saveProject = () => {
    download(new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }), `${safeName(p.title)}.json`)
    toast('Project file saved to your Downloads.', 'ok')
  }
  const newProject = () => setConfirm({
    title: 'Start a new piece?',
    body: 'Your current piece will be cleared from this browser. Save it first if you want to keep it.',
    action: 'Start new piece',
    onYes: () => {
      stop()
      setProject(() => ({ ...NEW_PROJECT }))
      setExplanation(null)
      setCursor(0)
      setStep(0)
    },
  })

  // ---------------------------------------------------------------- derived
  const melodyBars = Math.max(1, Math.ceil(endBeat(p.melody) / bpb))
  const hasMelody = p.melody.length > 0
  const clef: Clef = clefChoice === 'auto' ? autoClef(p.melody) : clefChoice
  const done = [hasMelody, hasMelody, !!p.arrangement, !!p.arrangement && !stale]
  const totalBeats = (playTarget === 'arrangement' && p.arrangement ? endBeat(p.arrangement.tracks.flatMap((t) => t.notes)) : endBeat(p.melody, p.chords)) || 1

  const next = (label: string, to: Step, disabled = false) => (
    <div className="step-nav">
      {step > 0 ? <button className="btn-ghost" onClick={() => setStep((step - 1) as Step)}>← Back</button> : <span />}
      <button className="btn-primary lg" disabled={disabled} onClick={() => setStep(to)}>{label}</button>
    </div>
  )

  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="topbar">
        <div className="brand" aria-label="Music Composer">🎼</div>
        <input className="title-input" aria-label="Piece title" value={p.title} onChange={(e) => setProject((pr) => ({ ...pr, title: e.target.value }), false)} />
        <span className="spacer" />
        <button className="btn-ghost icon" onClick={undo} disabled={!history.current.past.length} title="Undo (Ctrl+Z)" aria-label="Undo">↶ Undo</button>
        <button className="btn-ghost icon" onClick={redo} disabled={!history.current.future.length} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">↷</button>
        <div className="menu-wrap">
          <button className="btn-ghost" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>File ▾</button>
          {menuOpen && (
            <div className="menu" role="menu" onClick={() => setMenuOpen(false)}>
              <button role="menuitem" onClick={newProject}>New piece</button>
              <button role="menuitem" onClick={saveProject}>Save project file</button>
              <button role="menuitem" onClick={() => { setMethod('file'); setStep(0) }}>Open…</button>
            </div>
          )}
        </div>
        <button className="btn-ghost" onClick={() => setShowHelp(true)}>Help</button>
      </header>

      <nav className="stepper" aria-label="Steps">
        {STEPS.map((s, i) => (
          <button key={s.title} className={`step ${step === i ? 'current' : ''} ${done[i] && step !== i ? 'done' : ''}`}
            aria-current={step === i ? 'step' : undefined} onClick={() => setStep(i as Step)}>
            <span className="num" aria-hidden>{done[i] && step !== i ? '✓' : i + 1}</span>
            <span className="txt"><b>{s.title}</b><small>{s.sub}</small></span>
          </button>
        ))}
      </nav>

      {backendUp === false && (
        <div className="banner error" role="alert">The composer engine isn’t running. In the Codespace terminal, run <code>./start.sh</code>, then refresh.</div>
      )}

      <main id="main" className="content">
        {/* ------------------------------------------------ STEP 1: CAPTURE */}
        {step === 0 && (
          <div className="page">
            <h1>Capture your idea</h1>
            <p className="page-sub">How do you want to get the music in?</p>
            <div className="method-grid" role="radiogroup" aria-label="Input method">
              {METHODS.map((m) => (
                <button key={m.id} role="radio" aria-checked={method === m.id} className={`choice method ${method === m.id ? 'on' : ''}`} onClick={() => setMethod(m.id)}>
                  <span className="ico" aria-hidden>{m.icon}</span>
                  <b>{m.title}</b>
                  <span>{m.text}</span>
                </button>
              ))}
            </div>
            <section className="panel">
              {(method === 'voice' || method === 'guitar' || method === 'chords') && (
                <HumRecorder source={method} tempo={p.tempo} onTempo={(t) => setProject((pr) => ({ ...pr, tempo: t }), false)} beatsPerBar={bpb}
                  onMelody={applyMelody} onChords={applyChords} onPlayMelody={() => play('sketch', 0)}
                  onNext={() => setStep(method === 'chords' ? 2 : 1)} toast={toast} />
              )}
              {method === 'keys' && (
                <VirtualKeyboard tempo={p.tempo} beatsPerBar={bpb} duration={duration} cursor={cursor} onStep={onStep} onRecorded={onRecorded} sound="piano" />
              )}
              {method === 'tab' && (
                <TabInput beatsPerBar={bpb} onMelody={(n, k) => { applyMelody(n, k); setStep(1) }} onChords={applyChords}
                  setStatus={(s) => toast(s, 'info')} />
              )}
              {method === 'file' && (
                <ImportPanel onScore={onImportScore} setStatus={(s) => toast(s, 'info')} onProject={(j) => {
                  setProject(() => ({ ...NEW_PROJECT, ...(j as Project) }))
                  setStep(1)
                }} />
              )}
            </section>
            {method === 'keys' && hasMelody && (
              <section className="panel">
                <h2 className="small-h">Your notes so far</h2>
                <StaffEditor notes={p.melody} chords={[]} keySig={p.key} ts={p.timeSignature} clef={clef}
                  onNotesChange={(melody) => setProject((pr) => ({ ...pr, melody }))} onChordsChange={() => undefined}
                  playhead={playing === 'sketch' ? playhead : null} cursor={cursor} onCursor={setCursor}
                  duration={duration} onDuration={setDuration} onPreview={(pitch) => void engine.preview('piano', pitch, 0.5)} />
              </section>
            )}
            {next(hasMelody ? 'Next: check the notes →' : 'Skip: write notes on the staff →', 1)}
          </div>
        )}

        {/* ------------------------------------------------ STEP 2: EDIT */}
        {step === 1 && (
          <div className="page">
            <h1>Check and fix your melody</h1>
            <p className="page-sub">Press ▶ in the player bar below to listen. Click a note to fix it: drag it, change its length, or use the buttons that appear.</p>

            {easier && keyHintDismissed !== keyHintId && (
              <div className="callout" role="status">
                <div>
                  <b>Easier to read in {keyName(easier.key)}?</b> Your melody is in {keyName(p.key)} ({keySignatureLabel(p.key)}).
                  {' '}{keyName(easier.key)} has {keySignatureLabel(easier.key)}. Moving it shifts everything {Math.abs(easier.shift)} semitone{Math.abs(easier.shift) > 1 ? 's' : ''} {easier.shift > 0 ? 'up' : 'down'}.
                </div>
                <div className="actions">
                  <button className="btn-primary" onClick={() => transpose(easier.shift, easier.key)}>Move to {keyName(easier.key)}</button>
                  <button className="btn-ghost" onClick={() => setKeyHintDismissed(keyHintId)}>Keep {keyName(p.key)}</button>
                </div>
              </div>
            )}

            <section className="panel">
              <div className="edit-bar">
                <div className="field">
                  <label htmlFor="key">Key</label>
                  <div className="inline">
                    <select id="key" value={`${p.key.tonic}-${p.key.mode}`} onChange={(e) => {
                      const [t, m] = e.target.value.split('-')
                      setProject((pr) => ({ ...pr, key: { tonic: Number(t), mode: m as KeySig['mode'] } }))
                    }}>
                      {ALL_KEYS.map((k) => <option key={`${k.tonic}-${k.mode}`} value={`${k.tonic}-${k.mode}`}>{keyName(k)}</option>)}
                    </select>
                    <button className="btn-ghost" onClick={detectKey} disabled={!hasMelody}>Detect</button>
                  </div>
                </div>
                <div className="field">
                  <label>Transpose</label>
                  <div className="seg">
                    <button onClick={() => transpose(-1)} disabled={!hasMelody} title="Down a semitone">− ½ step</button>
                    <button onClick={() => transpose(1)} disabled={!hasMelody} title="Up a semitone">+ ½ step</button>
                    <button onClick={() => transpose(-12)} disabled={!hasMelody}>Octave −</button>
                    <button onClick={() => transpose(12)} disabled={!hasMelody}>Octave +</button>
                  </div>
                </div>
                <div className="field">
                  <label>Tuning</label>
                  <button className="btn-secondary" onClick={fixTuning} disabled={!hasMelody} title="Move notes that don't belong to the key onto the nearest key note">🎯 Fix notes outside the key</button>
                </div>
                <div className="field">
                  <label htmlFor="clef">Clef</label>
                  <select id="clef" value={clefChoice} onChange={(e) => setClefChoice(e.target.value as 'auto' | Clef)}>
                    <option value="auto">Automatic ({autoClef(p.melody) === 'bass' ? 'bass' : 'treble'})</option>
                    <option value="treble">Treble</option>
                    <option value="bass">Bass</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ts">Time</label>
                  <select id="ts" value={p.timeSignature.join('/')} onChange={(e) => setProject((pr) => ({ ...pr, timeSignature: e.target.value.split('/').map(Number) as [number, number] }))}>
                    {['4/4', '3/4', '2/4', '2/2', '5/4', '6/4', '3/8', '6/8', '7/8', '9/8', '12/8'].map((t) => <option key={t}>{t}</option>)}
                  </select>
                </div>
                <span className="spacer" />
                <button className="btn-ghost danger-text" disabled={!hasMelody} onClick={() => setConfirm({
                  title: 'Clear the melody?', body: 'All notes and chords will be removed. You can undo this.', action: 'Clear melody',
                  onYes: () => setProject((pr) => ({ ...pr, melody: [], chords: [] })),
                })}>Clear</button>
              </div>
              {!hasMelody && <div className="empty-inline">No notes yet. Click on the staff to write one, or go back to <button className="link" onClick={() => setStep(0)}>Capture</button>.</div>}
              <StaffEditor notes={p.melody} chords={p.chords} keySig={p.key} ts={p.timeSignature} clef={clef}
                onNotesChange={(melody) => setProject((pr) => ({ ...pr, melody }))}
                onChordsChange={(chords) => setProject((pr) => ({ ...pr, chords }))}
                playhead={playing === 'sketch' ? playhead : null} cursor={cursor} onCursor={setCursor}
                duration={duration} onDuration={setDuration} onPreview={(pitch) => void engine.preview('piano', pitch, 0.5)} />
              <details className="disclosure">
                <summary>Keyboard shortcuts</summary>
                <ul className="shortcuts">
                  <li><kbd>Space</kbd> play / stop</li>
                  <li><kbd>N</kbd> switch between Select and Write</li>
                  <li><kbd>A</kbd>–<kbd>G</kbd> write that note at the blue line (or replace the selected one)</li>
                  <li><kbd>7</kbd> whole, <kbd>6</kbd> half, <kbd>5</kbd> quarter, <kbd>4</kbd> 8th, <kbd>3</kbd> 16th, <kbd>2</kbd> 32nd</li>
                  <li><kbd>.</kbd> dotted, <kbd>T</kbd> triplet, <kbd>0</kbd> rest</li>
                  <li><kbd>←</kbd><kbd>→</kbd> previous / next note (<kbd>Shift</kbd> to select several)</li>
                  <li><kbd>Alt</kbd>+<kbd>←</kbd><kbd>→</kbd> move the selection earlier / later</li>
                  <li><kbd>↑</kbd><kbd>↓</kbd> semitone, <kbd>Alt</kbd> scale step, <kbd>Shift</kbd> octave</li>
                  <li><kbd>J</kbd> join notes, <kbd>S</kbd> split a note</li>
                  <li><kbd>Delete</kbd> make a rest, <kbd>Shift</kbd>+<kbd>Delete</kbd> remove and close the gap</li>
                  <li><kbd>Ctrl</kbd>+<kbd>C</kbd>/<kbd>V</kbd> copy / paste at the blue line, <kbd>R</kbd> repeat</li>
                  <li><kbd>Ctrl</kbd>+<kbd>A</kbd> select all, <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo</li>
                  <li>Click above the staff (or on a rest) to move the blue line</li>
                </ul>
              </details>
            </section>
            {next('Next: chords and style →', 2, !hasMelody)}
          </div>
        )}

        {/* ------------------------------------------------ STEP 3: ARRANGE */}
        {step === 2 && (
          <div className="page">
            <h1>Arrange it</h1>
            <p className="page-sub">Choose the chords and the sound, then press Orchestrate.</p>
            <ArrangeStep styles={styles} style={p.style} onStyle={(s) => setProject((pr) => ({ ...pr, style: s }))}
              passes={p.passes} onPasses={(n) => setProject((pr) => ({ ...pr, passes: n }))}
              chords={p.chords} bars={melodyBars} beatsPerBar={bpb} onChords={applyChords} onChart={onChart}
              onSuggest={suggestChords} busy={busy} hasMelody={hasMelody} onPlaySketch={() => play('sketch', 0)} />
            <div className="step-nav">
              <button className="btn-ghost" onClick={() => setStep(1)}>← Back</button>
              <div className="nav-right">
                {!p.chords.length && <span className="hint">No chords? Orchestrate will choose them for you.</span>}
                <button className="btn-primary lg" disabled={!!busy || (!hasMelody && !p.chords.length)} onClick={orchestrate}>
                  {busy === 'arrange' ? 'Orchestrating…' : '🎼 Orchestrate'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------ STEP 4: LISTEN */}
        {step === 3 && (
          <div className="page">
            <h1>Listen and refine</h1>
            {!p.arrangement ? (
              <div className="empty">
                <p>No orchestration yet.</p>
                <button className="btn-primary lg" onClick={() => setStep(2)}>Go to Arrange</button>
              </div>
            ) : (
              <>
                <p className="page-sub">
                  {styles.find((s) => s.id === p.arrangement?.style)?.name ?? 'Arrangement'} · {p.arrangement.tracks.length - 1} instruments · press ▶ below to listen.
                </p>
                {stale && (
                  <div className="callout warn" role="status">
                    <div>You changed the melody or chords since this was made.</div>
                    <div className="actions"><button className="btn-primary" onClick={orchestrate} disabled={!!busy}>Update the orchestration</button></div>
                  </div>
                )}
                <div className="listen-grid">
                  <section className="panel">
                    <div className="tabs" role="tablist">
                      <button role="tab" aria-selected={view === 'mixer'} className={view === 'mixer' ? 'on' : ''} onClick={() => setView('mixer')}>Instruments</button>
                      <button role="tab" aria-selected={view === 'score'} className={view === 'score' ? 'on' : ''} onClick={() => setView('score')}>Sheet music</button>
                    </div>
                    {view === 'mixer' ? (
                      <Mixer score={p.arrangement} instruments={instruments} playhead={playing === 'arrangement' ? playhead : null}
                        onTrack={updateTrack} solo={solo}
                        onSolo={(id) => setSolo((s) => {
                          const n = new Set(s)
                          if (n.has(id)) n.delete(id)
                          else n.add(id)
                          return n
                        })}
                        onSeek={(b) => play('arrangement', b)} />
                    ) : <ScoreView score={p.arrangement} />}
                  </section>
                  <aside className="side">
                    <section className="panel">
                      <h2>Ask for changes</h2>
                      {claude === false ? (
                        <p className="sub">To describe changes in words, Claude Code must be installed and logged in where the app runs. See the README. Everything else works without it.</p>
                      ) : (
                        <>
                          <p className="sub">Describe what you want in plain words.</p>
                          <textarea rows={3} value={ask} onChange={(e) => setAsk(e.target.value)} aria-label="Describe your changes"
                            placeholder="e.g. Make it darker and give the theme to the horns" />
                          <div className="chips">
                            {['Darker and more mysterious', 'Bigger, more emotional ending', '80s power ballad', 'Richer film-score chords'].map((i) => (
                              <button key={i} className="chip" onClick={() => setAsk(i)}>{i}</button>
                            ))}
                          </div>
                          <button className="btn-primary full" disabled={!ask.trim() || !!busy} onClick={askClaude}>
                            {busy === 'claude' ? 'Claude is working… (up to a minute)' : 'Ask Claude'}
                          </button>
                          {explanation && <div className="claude-says"><b>Claude:</b> {explanation}</div>}
                        </>
                      )}
                    </section>
                    <section className="panel">
                      <h2>Save and export</h2>
                      <div className="export-list">
                        <button className="btn-secondary" onClick={exportWav} disabled={busy === 'render'}>Audio file (WAV)</button>
                        <button className="btn-secondary" onClick={exportMidi}>MIDI for your DAW</button>
                        <button className="btn-secondary" onClick={exportXml}>Sheet music (MusicXML)</button>
                        <button className="btn-ghost" onClick={saveProject}>Save project file</button>
                      </div>
                    </section>
                    <button className="btn-ghost full" onClick={() => setStep(2)}>← Try a different style</button>
                  </aside>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* ------------------------------------------------ PLAYER BAR */}
      <footer className="player" aria-label="Player">
        <button className={`play-btn ${playing ? 'on' : ''}`} onClick={togglePlay} aria-label={playing ? 'Stop' : 'Play'} title="Play / stop (Space)">
          {playing ? '■' : '▶'}
        </button>
        <div className="seg target" role="radiogroup" aria-label="What to play">
          <button role="radio" aria-checked={playTarget === 'sketch'} className={playTarget === 'sketch' ? 'on' : ''}
            onClick={() => { if (playing) void play('sketch'); else setPlayTarget('sketch') }}>My melody</button>
          <button role="radio" aria-checked={playTarget === 'arrangement'} className={playTarget === 'arrangement' ? 'on' : ''} disabled={!p.arrangement}
            title={p.arrangement ? '' : 'Orchestrate first'}
            onClick={() => { if (playing) void play('arrangement'); else setPlayTarget('arrangement') }}>Orchestra</button>
        </div>
        <div className="progress" aria-hidden>
          <div style={{ width: `${Math.min(100, ((playhead ?? 0) / totalBeats) * 100)}%` }} />
        </div>
        <span className="pos">{playhead != null ? `Bar ${Math.floor(playhead / bpb) + 1}` : `${Math.ceil(totalBeats / bpb)} bars`}</span>
        <span className="meta">{p.tempo} BPM · {keyName(p.key)}</span>
        {loadState.loading && <span className="meta">Loading instruments…</span>}
        {loadState.fallback && <span className="meta warn" title="Instrument samples couldn’t download; using a simple built-in synth">Simple sounds</span>}
        {version && <span className="version" title="App version">v {version}</span>}
      </footer>

      {/* ------------------------------------------------ OVERLAYS */}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span>{t.msg}</span>
            <button aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>✕</button>
          </div>
        ))}
      </div>
      {confirm && (
        <div className="modal-bg" onClick={() => setConfirm(null)}>
          <div className="modal small" role="alertdialog" aria-modal="true" aria-labelledby="cf-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-body">
              <h2 id="cf-title">{confirm.title}</h2>
              <p>{confirm.body}</p>
            </div>
            <div className="modal-foot">
              <span className="spacer" />
              <button className="btn-ghost" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn-danger" onClick={() => { confirm.onYes(); setConfirm(null) }}>{confirm.action}</button>
            </div>
          </div>
        </div>
      )}
      {showHelp && <Tutorial onClose={() => { localStorage.setItem('mc-tutorial-seen', '1'); setShowHelp(false) }} />}
    </div>
  )
}

/** Keep the chords of the first pass when the arranger auto-harmonized. */
function firstPassChords(score: Score, p: Project): ChordEvent[] {
  const bpb = beatsPerBar(p.timeSignature)
  const passLen = Math.ceil(endBeat(p.melody) / bpb) * bpb
  return score.chords.filter((c) => c.start < passLen - 1e-6).map((c) => ({ ...c, duration: Math.min(c.duration, passLen - c.start) }))
}
