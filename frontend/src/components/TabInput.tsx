import { useState } from 'react'
import type { ChordEvent, KeySig, Note } from '../types'
import { api } from '../api'

const EXAMPLE = `e|-------0-------|---------------|-------0-------|---------------|
B|-----1---1-----|-----0---0-----|-----1---1-----|-----3---3-----|
G|---2-------2---|---0-------0---|---2-------2---|---2-------2---|
D|---------------|---------------|---------------|---0-----------|
A|-0-------------|---------------|---------------|---------------|
E|---------------|-3-------------|-1-------------|---------------|`

interface Props {
  beatsPerBar: number
  onMelody: (notes: Note[], key?: KeySig) => void
  onChords: (chords: ChordEvent[]) => void
  setStatus: (s: string) => void
}

export default function TabInput({ beatsPerBar, onMelody, onChords, setStatus }: Props) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (use: 'melody' | 'all' | 'chords') => {
    const src = text.trim() || EXAMPLE
    if (!text.trim()) setText(EXAMPLE)
    setBusy(true)
    try {
      const r = await api.importTab(src, beatsPerBar)
      if (r.warnings.length) setStatus(r.warnings.join(' '))
      if (!r.notes.length) return
      if (use === 'chords') {
        onChords(r.chords)
        setStatus(`Chords from tab: ${r.chords.map((c) => c.symbol).join(' ')}`)
      } else {
        onMelody(use === 'melody' ? r.melody : r.notes, r.key)
        if (use === 'melody' && r.chords.length) onChords(r.chords)
        setStatus(`Imported ${use === 'melody' ? r.melody.length : r.notes.length} notes from tab (${r.keyName}).` +
          (use === 'melody' && r.chords.length ? ` Chords detected: ${r.chords.map((c) => c.symbol).join(' ')}` : ''))
      }
    } catch (e) {
      setStatus(`Tab import failed: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel-body">
      <textarea className="mono" rows={8} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={'Paste guitar or bass tab here (standard e B G D A E lines). Leave empty to try an example.\n\n' + EXAMPLE} />
      <div className="row">
        <button disabled={busy} className="primary" onClick={() => run('melody')}>Use top line as melody (+ detect chords)</button>
        <button disabled={busy} onClick={() => run('chords')}>Use as chord progression only</button>
        <button disabled={busy} onClick={() => run('all')}>Import every note</button>
      </div>
      <p className="hint">Rhythm is read from spacing: put bar lines (|) in your tab and space notes evenly for best results.</p>
    </div>
  )
}
