import { useEffect, useRef } from 'react'
import type { Instrument, Score, Track } from '../types'
import { beatsPerBar } from '../music'

const ROLE_COLOR: Record<string, string> = {
  melody: '#f5b942', counter: '#f08a5d', pad: '#6c8cff', arp: '#4fd1c5', ostinato: '#9f7aea', bass: '#48bb78',
  chords: '#ed64a6', drums: '#a0aec0', perc: '#cbd5e0', other: '#90cdf4',
}

interface Props {
  score: Score
  instruments: Instrument[]
  playhead: number | null
  onTrack: (t: Track) => void
  solo: Set<string>
  onSolo: (id: string) => void
  onSeek: (beat: number) => void
}

const LANE = 44
const PPB = 14

function Lane({ track, bars, bpb, playhead }: { track: Track; bars: number; bpb: number; playhead: number | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const w = bars * bpb * PPB
    const dpr = window.devicePixelRatio || 1
    c.width = w * dpr
    c.height = LANE * dpr
    c.style.width = `${w}px`
    c.style.height = `${LANE}px`
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    g.clearRect(0, 0, w, LANE)
    for (let b = 0; b <= bars; b++) {
      g.fillStyle = b % 4 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)'
      g.fillRect(b * bpb * PPB, 0, 1, LANE)
    }
    if (!track.notes.length) return
    let lo = 127
    let hi = 0
    for (const n of track.notes) {
      lo = Math.min(lo, n.pitch)
      hi = Math.max(hi, n.pitch)
    }
    const span = Math.max(12, hi - lo + 2)
    g.fillStyle = ROLE_COLOR[track.role] ?? '#90cdf4'
    g.globalAlpha = track.muted ? 0.25 : 0.9
    for (const n of track.notes) {
      const y = LANE - 4 - ((n.pitch - lo + 1) / span) * (LANE - 8)
      g.fillRect(n.start * PPB, y - 1.5, Math.max(1.5, n.duration * PPB - 1), 3)
    }
  }, [track, bars, bpb])
  return (
    <div className="lane-canvas">
      <canvas ref={ref} />
      {playhead != null && <div className="lane-playhead" style={{ left: playhead * PPB }} />}
    </div>
  )
}

export default function Mixer({ score, instruments, playhead, onTrack, solo, onSolo, onSeek }: Props) {
  const bpb = beatsPerBar(score.timeSignature)
  let end = 0
  for (const t of score.tracks) for (const n of t.notes) end = Math.max(end, n.start + n.duration)
  const bars = Math.ceil(end / bpb) + 1
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (playhead == null || !el) return
    const x = playhead * PPB
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft) el.scrollLeft = x - 80
  }, [playhead])
  const families = [...new Set(instruments.map((i) => i.family))]

  return (
    <div className="mixer">
      <div className="mixer-heads">
        <div className="lane-head ruler-head">Track</div>
        {score.tracks.map((t) => (
          <div key={t.id} className={`lane-head ${t.muted ? 'muted' : ''}`}>
            <span className="dot" style={{ background: ROLE_COLOR[t.role] }} />
            <div className="lane-name">
              <b title={t.name}>{t.name}</b>
              <select value={t.instrument} onChange={(e) => onTrack({ ...t, instrument: e.target.value })}>
                {families.map((f) => (
                  <optgroup key={f} label={f}>
                    {instruments.filter((i) => i.family === f).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
            <button className={`ms ${t.muted ? 'on' : ''}`} title="Mute" onClick={() => onTrack({ ...t, muted: !t.muted })}>M</button>
            <button className={`ms ${solo.has(t.id) ? 'on solo' : ''}`} title="Solo" onClick={() => onSolo(t.id)}>S</button>
            <input type="range" min={0} max={1} step={0.01} value={t.volume} title={`Volume ${Math.round(t.volume * 100)}%`}
              onChange={(e) => onTrack({ ...t, volume: Number(e.target.value) })} />
          </div>
        ))}
      </div>
      <div className="mixer-lanes" ref={scroller}>
        <div className="ruler" style={{ width: bars * bpb * PPB }} onClick={(e) => {
          const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
          onSeek(Math.floor((e.clientX - r.left) / PPB / bpb) * bpb)
        }}>
          {Array.from({ length: bars }).map((_, b) => (
            <span key={b} style={{ left: b * bpb * PPB }}>{b + 1}</span>
          ))}
          {score.chords.map((c, i) => (
            <em key={i} style={{ left: c.start * PPB }}>{c.symbol}</em>
          ))}
        </div>
        {score.tracks.map((t) => <Lane key={t.id} track={t} bars={bars} bpb={bpb} playhead={playhead} />)}
      </div>
    </div>
  )
}
