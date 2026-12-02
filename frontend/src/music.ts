import type { ChordEvent, KeySig, Note, Project, Score } from './types'

export const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
export const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B']
const ASCII_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const ASCII_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6])
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3])

export function usesFlats(key: KeySig) {
  return (key.mode === 'major' ? FLAT_MAJOR : FLAT_MINOR).has(key.tonic)
}

export function pcName(pc: number, key?: KeySig, ascii = false) {
  const flats = key ? usesFlats(key) : false
  const names = ascii ? (flats ? ASCII_FLAT : ASCII_SHARP) : flats ? FLAT_NAMES : SHARP_NAMES
  return names[((pc % 12) + 12) % 12]
}

export function noteName(pitch: number, key?: KeySig) {
  return `${pcName(pitch, key)}${Math.floor(pitch / 12) - 1}`
}

export function keyName(key: KeySig) {
  return `${pcName(key.tonic, key)} ${key.mode}`
}

export const ALL_KEYS: KeySig[] = Array.from({ length: 24 }, (_, i) => ({
  tonic: i % 12,
  mode: i < 12 ? 'major' : 'minor',
}))

/** Number of sharps (+) or flats (-) in the key signature. */
export function keySharps(key: KeySig) {
  const majorTonic = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12
  const table: Record<number, number> = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }
  return table[majorTonic]
}

// Number keys follow MuseScore: 7 whole … 2 thirty-second.
export const DURATIONS = [
  { beats: 4, label: 'Whole', short: 'Whole', glyph: '𝅝', key: '7' },
  { beats: 2, label: 'Half', short: 'Half', glyph: '𝅗𝅥', key: '6' },
  { beats: 1, label: 'Quarter', short: 'Quarter', glyph: '♩', key: '5' },
  { beats: 0.5, label: 'Eighth', short: '8th', glyph: '♪', key: '4' },
  { beats: 0.25, label: 'Sixteenth', short: '16th', glyph: '𝅘𝅥𝅯', key: '3' },
  { beats: 0.125, label: 'Thirty-second', short: '32nd', glyph: '𝅘𝅥𝅰', key: '2' },
]

const TINY = 1 / 48

/**
 * Put a note on a single-line melody, overwriting what's under it.
 * A note it partly covers is trimmed rather than deleted, so lengthening a note
 * shortens the one after it (8th + 8th → dotted 8th + 16th).
 */
export function placeNote(notes: Note[], n: Note): Note[] {
  return [...clearRange(notes, n.start, n.start + n.duration), n].sort((a, b) => a.start - b.start)
}

/** Remove everything in [s, e): notes inside go, notes crossing an edge are trimmed. */
export function clearRange(notes: Note[], s: number, e: number): Note[] {
  const out: Note[] = []
  for (const m of notes) {
    const mEnd = m.start + m.duration
    if (mEnd <= s + 1e-6 || m.start >= e - 1e-6) out.push(m)
    else if (m.start < s - 1e-6) out.push({ ...m, duration: s - m.start })
    else if (mEnd > e + TINY) out.push({ ...m, start: e, duration: mEnd - e })
  }
  return out
}

/** Pitch one scale step up (+1) or down (-1) in the key. */
export function scaleStep(pitch: number, dir: 1 | -1, key: KeySig): number {
  const pcs = new Set((key.mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]).map((s) => (key.tonic + s) % 12))
  let q = pitch
  for (let i = 0; i < 3; i++) {
    q += dir
    if (pcs.has(((q % 12) + 12) % 12)) return q
  }
  return pitch + dir
}

export function beatsPerBar(ts: [number, number]) {
  return (ts[0] * 4) / ts[1]
}

export function endBeat(notes: Note[], chords: ChordEvent[] = []) {
  let e = 0
  for (const n of notes) e = Math.max(e, n.start + n.duration)
  for (const c of chords) e = Math.max(e, c.start + c.duration)
  return e
}

/** Insert a note into a monophonic line, trimming/removing anything it overlaps. */
export function insertMono(notes: Note[], n: Note): Note[] {
  const out: Note[] = []
  for (const m of notes) {
    const mEnd = m.start + m.duration
    const nEnd = n.start + n.duration
    if (mEnd <= n.start + 1e-6 || m.start >= nEnd - 1e-6) out.push(m)
    else if (m.start < n.start) out.push({ ...m, duration: n.start - m.start })
    else if (mEnd > nEnd + 1e-6 && m.start >= n.start) continue
  }
  out.push(n)
  return out.sort((a, b) => a.start - b.start)
}

export function chordsToChart(chords: ChordEvent[], bpb: number): string {
  if (!chords.length) return ''
  const bars: string[][] = []
  for (const c of chords) {
    const first = Math.floor(c.start / bpb + 1e-6)
    const last = Math.max(first, Math.ceil((c.start + c.duration) / bpb - 1e-6) - 1)
    for (let b = first; b <= last; b++) {
      bars[b] = bars[b] || []
      if (b === first) {
        const within = c.start - first * bpb
        if (within > 1e-6 && bars[b].length === 0) bars[b].push('/')
        bars[b].push(c.symbol)
      } else if (bars[b].length === 0) {
        bars[b].push('%')
      }
    }
  }
  return '| ' + Array.from(bars, (b) => (b && b.length ? b.join(' ') : '%')).join(' | ') + ' |'
}

export function projectToScore(p: Project): Score {
  return {
    title: p.title,
    tempo: p.tempo,
    timeSignature: p.timeSignature,
    key: p.key,
    chords: p.chords,
    style: p.style,
    tracks: [
      { id: 'melody', name: 'Melody', instrument: 'piano', role: 'melody', notes: p.melody, volume: 0.9, pan: 0, muted: false },
    ],
  }
}

/** A quick listening version of the sketch: melody on piano + soft strings on the chords. */
export function sketchScore(p: Project): Score {
  const s = projectToScore(p)
  const pad: Note[] = []
  for (const c of p.chords) {
    const pcs = chordPcs(c.symbol)
    if (!pcs) continue
    const root = 48 + pcs[0]
    pad.push({ pitch: root - 12, start: c.start, duration: c.duration, velocity: 60 })
    for (const pc of pcs) {
      let q = 55 + ((pc - 55 % 12 + 12) % 12)
      if (q > 67) q -= 12
      pad.push({ pitch: q, start: c.start, duration: c.duration, velocity: 50 })
    }
  }
  s.tracks.push({ id: 'sketch-chords', name: 'Chords', instrument: 'strings_pad', role: 'pad', notes: pad, volume: 0.45, pan: 0, muted: false })
  return s
}

const QUALITIES: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], '5': [0, 7], sus2: [0, 2, 7], sus4: [0, 5, 7], sus: [0, 5, 7],
  '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9], add9: [0, 4, 7, 2], madd9: [0, 3, 7, 2], '9': [0, 4, 7, 10, 2], maj9: [0, 4, 7, 11, 2], m9: [0, 3, 7, 10, 2],
  '7sus4': [0, 5, 7, 10], min: [0, 3, 7], maj: [0, 4, 7],
}
const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

export function chordPcs(symbol: string): number[] | null {
  const m = /^([A-G])([#b♯♭]?)([^/]*)/.exec(symbol.trim())
  if (!m) return null
  let root = LETTER[m[1]]
  if (m[2] === '#' || m[2] === '♯') root += 1
  if (m[2] === 'b' || m[2] === '♭') root -= 1
  const q = QUALITIES[m[3]] ?? QUALITIES['']
  return q.map((i) => (((root + i) % 12) + 12) % 12)
}

export function prettyChord(symbol: string) {
  return symbol.replace(/^([A-G])b/, '$1♭').replace(/^([A-G])#/, '$1♯').replace(/\/([A-G])b/, '/$1♭').replace(/\/([A-G])#/, '/$1♯')
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export function safeName(s: string) {
  return s.replace(/[^\w\- ]+/g, '').trim() || 'score'
}

// ----------------------------------------------------------------------------- key helpers

const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const MINOR = [0, 2, 3, 5, 7, 8, 10]

export function accidentalCount(key: KeySig) {
  return Math.abs(keySharps(key))
}

export function keySignatureLabel(key: KeySig) {
  const n = keySharps(key)
  if (n === 0) return 'no sharps or flats'
  return `${Math.abs(n)} ${n > 0 ? 'sharp' : 'flat'}${Math.abs(n) > 1 ? 's' : ''}`
}

export function transposeNotes(notes: Note[], semis: number): Note[] {
  return notes.map((n) => ({ ...n, pitch: Math.max(21, Math.min(108, n.pitch + semis)) }))
}

export function transposeChord(symbol: string, semis: number, key: KeySig): string {
  const m = /^([A-G][#b♯♭]?)([^/]*)(?:\/([A-G][#b♯♭]?))?$/.exec(symbol.trim())
  if (!m) return symbol
  const pc = (name: string) => {
    let v = LETTER[name[0]]
    if (name[1] === '#' || name[1] === '♯') v += 1
    if (name[1] === 'b' || name[1] === '♭') v -= 1
    return v
  }
  const root = pcName(pc(m[1]) + semis, key, true)
  const bass = m[3] ? '/' + pcName(pc(m[3]) + semis, key, true) : ''
  return root + m[2] + bass
}

/** Suggest a nearby key with fewer sharps/flats that keeps the melody in a comfortable range. */
export function suggestEasierKey(notes: Note[], key: KeySig): { key: KeySig; shift: number } | null {
  const current = accidentalCount(key)
  if (current < 3 || !notes.length) return null
  const mean = notes.reduce((a, n) => a + n.pitch, 0) / notes.length
  let best: { key: KeySig; shift: number; score: number } | null = null
  for (let shift = -6; shift <= 6; shift++) {
    if (shift === 0) continue
    const k: KeySig = { tonic: (((key.tonic + shift) % 12) + 12) % 12, mode: key.mode }
    const acc = accidentalCount(k)
    const m = mean + shift
    const rangePenalty = m < 55 ? (55 - m) * 0.5 : m > 79 ? (m - 79) * 0.5 : 0
    const score = acc * 10 + Math.abs(shift) * 6 + rangePenalty // prefer small moves: keeps it close to how you sang it
    if (!best || score < best.score) best = { key: k, shift, score }
  }
  if (!best || current - accidentalCount(best.key) < 2) return null
  return { key: best.key, shift: best.shift }
}

/** Auto-tune an existing melody: move notes outside the key to the nearest key note. */
export function snapToKey(notes: Note[], key: KeySig): { notes: Note[]; changed: number } {
  const allowed = new Set((key.mode === 'major' ? MAJOR : MINOR).map((s) => (key.tonic + s) % 12))
  if (key.mode === 'minor') allowed.add((key.tonic + 11) % 12)
  let changed = 0
  const out = notes.map((n, i) => {
    if (allowed.has(n.pitch % 12)) return n
    changed++
    const next = notes[i + 1]?.pitch ?? notes[i - 1]?.pitch ?? n.pitch
    const down = allowed.has((n.pitch - 1) % 12) ? n.pitch - 1 : n.pitch - 2
    const up = allowed.has((n.pitch + 1) % 12) ? n.pitch + 1 : n.pitch + 2
    const pick = Math.abs(up - n.pitch) < Math.abs(down - n.pitch) ? up
      : Math.abs(down - n.pitch) < Math.abs(up - n.pitch) ? down
      : next >= n.pitch ? up : down
    return { ...n, pitch: pick }
  })
  return { notes: out, changed }
}
