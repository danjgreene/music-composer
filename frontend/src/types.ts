// Mirrors backend/composer/model.py. Time is in beats (quarter notes).

export interface Note {
  pitch: number
  start: number
  duration: number
  velocity: number
}

export type Role = 'melody' | 'counter' | 'pad' | 'arp' | 'ostinato' | 'bass' | 'chords' | 'drums' | 'perc' | 'other'

export interface Track {
  id: string
  name: string
  instrument: string
  role: Role
  notes: Note[]
  volume: number
  pan: number
  muted: boolean
}

export interface ChordEvent {
  symbol: string
  start: number
  duration: number
}

export interface KeySig {
  tonic: number
  mode: 'major' | 'minor'
}

export interface Score {
  title: string
  tempo: number
  timeSignature: [number, number]
  key: KeySig
  tracks: Track[]
  chords: ChordEvent[]
  style?: string | null
}

export interface Instrument {
  id: string
  name: string
  family: string
  low: number
  high: number
  sweet_low: number
  sweet_high: number
  program: number
  sample: string
  clef: string
  sustain: boolean
}

export interface StyleInfo {
  id: string
  name: string
  family: 'cinematic' | 'rock' | 'hybrid'
  description: string
  instruments: string[]
}

export interface ClaudePlan {
  explanation: string
  style: string
  passes: number
  tempo?: number
  intensity?: number[]
  chords?: { bar: number; beat: number; symbol: string }[]
}

/** The user's project: the sketch (melody + chords) and the latest arrangement. */
export interface Project {
  title: string
  tempo: number
  timeSignature: [number, number]
  key: KeySig
  melody: Note[]
  chords: ChordEvent[]
  style: string
  passes: number
  arrangement: Score | null
}
