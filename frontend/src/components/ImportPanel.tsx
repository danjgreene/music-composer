import { useState } from 'react'
import type { ChordEvent, Score } from '../types'
import { api } from '../api'

interface Props {
  onScore: (score: Score, trackId: string, chords: ChordEvent[]) => void
  onProject: (json: unknown) => void
  setStatus: (s: string) => void
}

export default function ImportPanel({ onScore, onProject, setStatus }: Props) {
  const [pending, setPending] = useState<{ score: Score; chords: ChordEvent[] } | null>(null)
  const [trackId, setTrackId] = useState('')
  const [useChords, setUseChords] = useState(true)
  const [abc, setAbc] = useState('')

  const onFile = async (f?: File) => {
    if (!f) return
    if (f.name.endsWith('.json')) {
      try {
        onProject(JSON.parse(await f.text()))
        setStatus(`Opened project ${f.name}`)
      } catch (e) {
        setStatus(`Couldn't open project: ${(e as Error).message}`)
      }
      return
    }
    try {
      const r = await api.importFile(f)
      const mel = r.score.tracks.find((t) => t.role === 'melody') ?? r.score.tracks[0]
      setPending({ score: r.score, chords: r.chords })
      setTrackId(mel?.id ?? '')
      setStatus(`Read ${r.score.tracks.length} track(s) from ${f.name} · ${r.keyName}. Pick the melody track below.`)
    } catch (e) {
      setStatus(`Import failed: ${(e as Error).message}`)
    }
  }

  const onAbc = async () => {
    try {
      const r = await api.importAbc(abc)
      const mel = r.score.tracks[0]
      onScore(r.score, mel.id, [])
      setStatus(`Imported ABC tune · ${r.keyName}`)
    } catch (e) {
      setStatus(`ABC import failed: ${(e as Error).message}`)
    }
  }

  return (
    <div className="panel-body">
      <label className="file">Open a MIDI, MusicXML (from MuseScore/Sibelius/Finale), ABC or saved project file
        <input type="file" accept=".mid,.midi,.xml,.musicxml,.mxl,.abc,.json" onChange={(e) => onFile(e.target.files?.[0])} />
      </label>
      {pending && (
        <div className="row">
          <label>Melody track
            <select value={trackId} onChange={(e) => setTrackId(e.target.value)}>
              {pending.score.tracks.map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({t.notes.length} notes)</option>
              ))}
            </select>
          </label>
          {pending.chords.length > 0 && (
            <label><input type="checkbox" checked={useChords} onChange={(e) => setUseChords(e.target.checked)} /> Use chords from the other tracks</label>
          )}
          <button className="primary" onClick={() => {
            onScore(pending.score, trackId, useChords ? pending.chords : [])
            setPending(null)
          }}>Import</button>
        </div>
      )}
      <details>
        <summary>Type it in ABC notation</summary>
        <textarea className="mono" rows={5} value={abc} onChange={(e) => setAbc(e.target.value)}
          placeholder={'X:1\nM:4/4\nL:1/8\nK:Dm\nD2 EF G2 A2 | B2 AG F2 E2 | D8 |'} />
        <button onClick={onAbc}>Import ABC</button>
      </details>
    </div>
  )
}
