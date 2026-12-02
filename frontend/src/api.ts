import type { ChordEvent, ClaudePlan, Instrument, KeySig, Note, Score, StyleInfo } from './types'

async function req<T>(path: string, body?: unknown, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body instanceof FormData || body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    ...init,
  })
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`
    try {
      const j = await r.json()
      msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail)
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  const ct = r.headers.get('content-type') || ''
  if (ct.includes('application/json')) return (await r.json()) as T
  return (await r.blob()) as T
}

export const api = {
  health: () => req<{ ok: boolean; claude: boolean; version?: string }>('/health'),
  styles: () => req<StyleInfo[]>('/styles'),
  instruments: () => req<Instrument[]>('/instruments'),
  analyze: (score: Score) => req<{ key: KeySig; keyName: string }>('/analyze', { score }),
  harmonize: (score: Score, style: string, chordsPerBar: number, locked: Record<number, string> = {}) =>
    req<{ chords: ChordEvent[]; romans: string[] }>('/harmonize', { score, style, chordsPerBar, locked }),
  parseChords: (text: string, beatsPerBar: number) => req<{ chords: ChordEvent[] }>('/chords/parse', { text, beatsPerBar }),
  arrange: (score: Score, style: string, passes: number, shape = 'build', overrides: Record<string, string> = {}) =>
    req<Score>('/arrange', { score, style, passes, shape, overrides }),
  direct: (score: Score, request: string, style: string, passes: number) =>
    req<{ plan: ClaudePlan; score: Score; sketch: Score }>('/ai/direct', { score, request, style, passes }),
  transcribe: (audio: Blob, opts: { tempo: number; mode: 'melody' | 'guitar' | 'chords'; offset: number; grid: number; beatsPerBar: number; alignToStart: boolean; autotune?: boolean }) => {
    const fd = new FormData()
    fd.append('file', audio, (audio as File).name || 'recording.wav')
    fd.append('tempo', String(opts.tempo))
    fd.append('mode', opts.mode)
    fd.append('offset', String(opts.offset))
    fd.append('grid', String(opts.grid))
    fd.append('beatsPerBar', String(opts.beatsPerBar))
    fd.append('alignToStart', String(opts.alignToStart))
    fd.append('autotune', String(opts.autotune ?? true))
    return req<{ notes: Note[]; chords?: ChordEvent[]; key?: KeySig; keyName?: string; info?: Record<string, unknown> }>('/transcribe', fd)
  },
  importTab: (text: string, beatsPerBar: number) =>
    req<{ notes: Note[]; melody: Note[]; chords: ChordEvent[]; key: KeySig; keyName: string; polyphonic: boolean; warnings: string[] }>(
      '/import/tab',
      { text, beatsPerBar },
    ),
  importFile: (file: File) => {
    const fd = new FormData()
    fd.append('file', file, file.name)
    return req<{ score: Score; chords: ChordEvent[]; keyName: string }>('/import/file', fd)
  },
  importAbc: (text: string) => req<{ score: Score; keyName: string }>('/import/abc', { text }),
  exportMidi: (score: Score) => req<Blob>('/export/midi', { score }),
  exportMusicXml: (score: Score, includeMuted = false) =>
    fetch('/api/export/musicxml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score, includeMuted }),
    }).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => ({ detail: r.statusText }))).detail)
      return r.text()
    }),
}
