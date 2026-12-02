// Turns a melody (notes with start/duration in beats) into engraved pieces:
// notes split at barlines with ties, rests filling the gaps, dots, triplets and beams.
import type { Note } from './types'

const E = 1e-3

/** Length of one counted beat in quarter notes (1.5 for 6/8, 9/8, 12/8). */
export function beatUnit(ts: [number, number]) {
  return ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3 ? 1.5 : 4 / ts[1]
}

// [value in quarter notes, base glyph value, dots]
const PLAIN: [number, number, number][] = [
  [4, 4, 0], [3, 2, 1], [2, 2, 0], [1.5, 1, 1], [1, 1, 0], [0.75, 0.5, 1], [0.5, 0.5, 0],
  [0.375, 0.25, 1], [0.25, 0.25, 0], [0.1875, 0.125, 1], [0.125, 0.125, 0],
]
// triplet values: 3 of them fill the time of 2 of the base value
const TRIP: [number, number, number][] = [[4 / 3, 2, 0], [2 / 3, 1, 0], [1 / 3, 0.5, 0], [1 / 6, 0.25, 0], [1 / 12, 0.125, 0]]

const BASE_NAME: Record<string, string> = { 4: 'whole', 2: 'half', 1: 'quarter', 0.5: '8th', 0.25: '16th', 0.125: '32nd' }

/** Describe a length in words, e.g. "dotted 8th", "8th triplet", "quarter tied to 16th". */
export function durationName(d: number): string {
  const p = PLAIN.find(([v]) => Math.abs(v - d) < E)
  if (p) return `${p[2] ? 'dotted ' : ''}${BASE_NAME[p[1]]}`
  const t = TRIP.find(([v]) => Math.abs(v - d) < E)
  if (t) return `${BASE_NAME[t[1]]} triplet`
  return `${Math.round(d * 100) / 100} beats`
}

/** Split a length into toolbar settings (base, dotted, triplet) when it is a single written value. */
export function durationParts(d: number): { base: number; dot: boolean; trip: boolean } | null {
  const p = PLAIN.find(([v]) => Math.abs(v - d) < E)
  if (p) return { base: p[1], dot: !!p[2], trip: false }
  const t = TRIP.find(([v]) => Math.abs(v - d) < E)
  if (t) return { base: t[1], dot: false, trip: true }
  return null
}

const on = (x: number, g: number) => Math.abs(x / g - Math.round(x / g)) < E

export interface Piece {
  start: number
  dur: number
  base: number // 4 whole … 0.125 32nd
  dots: number
  tuplet: boolean
  rest: boolean
  wholeBar?: boolean
  idx: number // note index (-1 for rests)
  tieNext: boolean
  tiePrev: boolean
  bar: number
}

/** Break [s, e) inside one bar into readable written values. */
function decompose(s: number, e: number, b0: number, bpb: number, unit: number, isRest: boolean) {
  const out: { start: number; dur: number; base: number; dots: number; tuplet: boolean }[] = []
  // rests are written plainer than notes: no dotted rests (except the beat itself in 6/8 etc.)
  const restVals = PLAIN.filter(([v, , d]) => !d || (unit === 1.5 && (v === 1.5 || v === 3)))
  let t = s
  let guard = 0
  while (e - t > E && guard++ < 64) {
    const rel = t - b0
    const beatStart = b0 + Math.floor(rel / unit + E) * unit
    const nextBeat = beatStart + unit
    let vals = PLAIN
    let limit = e
    if (!on(rel, 0.125)) {
      vals = TRIP
      limit = Math.min(e, nextBeat)
    } else if (!on(e - b0, 0.125)) {
      const eb = b0 + Math.floor((e - b0) / unit + E) * unit
      if (eb - t > E) limit = eb
      else {
        vals = TRIP
        limit = Math.min(e, nextBeat)
      }
    }
    if (vals === PLAIN) {
      const onBeat = on(rel, unit)
      // off the beat: don't hide where the next beat falls, except the common 8th–quarter–8th syncopation
      const offbeatQuarter = !isRest && unit === 1 && on(rel - 0.5, 1) && limit - t >= 1 - E
      if (offbeatQuarter) limit = t + 1
      else if (!onBeat) limit = Math.min(limit, nextBeat)
      if (isRest) {
        vals = restVals
        // in 4/4 and 2/2, a rest doesn't cross the middle of the bar
        const half = bpb / 2
        if (on(half, unit) && bpb / unit >= 4 && rel < half - E) limit = Math.min(limit, b0 + half)
      }
    }
    const pick = vals.find(([v]) => v <= limit - t + E) ?? null
    if (!pick) {
      const rest = limit - t
      if (rest > 1 / 24) out.push({ start: t, dur: rest, base: 0.125, dots: 0, tuplet: false })
      t = limit
      continue
    }
    out.push({ start: t, dur: pick[0], base: pick[1], dots: pick[2], tuplet: vals === TRIP })
    t += pick[0]
  }
  return out
}

export function layout(notes: Note[], ts: [number, number], bars: number): Piece[] {
  const bpb = (ts[0] * 4) / ts[1]
  const unit = beatUnit(ts)
  const segs: { s: number; e: number; idx: number }[] = []
  let t = 0
  notes.forEach((n, idx) => {
    const s = Math.max(n.start, t)
    const e = n.start + n.duration
    if (s > t + E) segs.push({ s: t, e: s, idx: -1 })
    if (e > s + E) {
      segs.push({ s, e, idx })
      t = e
    }
  })
  if (bars * bpb > t + E) segs.push({ s: t, e: bars * bpb, idx: -1 })

  const pieces: Piece[] = []
  for (const g of segs) {
    const first = pieces.length
    for (let b = Math.floor(g.s / bpb + E); b * bpb < g.e - E; b++) {
      const b0 = b * bpb
      const s = Math.max(g.s, b0)
      const e = Math.min(g.e, b0 + bpb)
      if (g.idx < 0 && s - b0 < E && b0 + bpb - e < E) {
        pieces.push({ start: s, dur: bpb, base: 4, dots: 0, tuplet: false, rest: true, wholeBar: true, idx: -1, tieNext: false, tiePrev: false, bar: b })
        continue
      }
      for (const d of decompose(s, e, b0, bpb, unit, g.idx < 0)) {
        pieces.push({ ...d, rest: g.idx < 0, idx: g.idx, tieNext: false, tiePrev: false, bar: b })
      }
    }
    if (g.idx >= 0) {
      for (let i = first; i < pieces.length; i++) {
        pieces[i].tiePrev = i > first
        pieces[i].tieNext = i < pieces.length - 1
      }
    }
  }
  return pieces
}

/** Groups of piece indices joined by a beam (8ths and shorter within one beat). */
export function beamGroups(pieces: Piece[], ts: [number, number]): number[][] {
  const bpb = (ts[0] * 4) / ts[1]
  const unit = beatUnit(ts)
  const groups: number[][] = []
  let cur: number[] = []
  let key = ''
  const flush = () => {
    if (cur.length > 1) groups.push(cur)
    cur = []
  }
  pieces.forEach((p, i) => {
    if (p.rest || p.base > 0.5) {
      flush()
      return
    }
    const k = `${p.bar}:${Math.floor((p.start - p.bar * bpb) / unit + E)}`
    const prev = cur.length ? pieces[cur[cur.length - 1]] : null
    if (k !== key || !prev || Math.abs(prev.start + prev.dur - p.start) > E || prev.tuplet !== p.tuplet) flush()
    key = k
    cur.push(i)
  })
  flush()
  return groups
}

/** Runs of triplet pieces that share one "3" bracket. */
export function tupletGroups(pieces: Piece[], ts: [number, number]): number[][] {
  const bpb = (ts[0] * 4) / ts[1]
  const groups: number[][] = []
  let cur: number[] = []
  let key = ''
  pieces.forEach((p, i) => {
    if (!p.tuplet) {
      if (cur.length) groups.push(cur)
      cur = []
      key = ''
      return
    }
    const span = p.base * 2
    const k = `${p.bar}:${span}:${Math.floor((p.start - p.bar * bpb) / span + E)}`
    if (k !== key && cur.length) {
      groups.push(cur)
      cur = []
    }
    key = k
    cur.push(i)
  })
  if (cur.length) groups.push(cur)
  return groups
}
