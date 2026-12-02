// Playback + offline rendering.
// Real sampled instruments (MusyngKite soundfonts, LinnDrum-style kit) via smplr,
// a hall reverb, per-track volume/pan and gentle humanization. If samples can't be
// downloaded (offline), a built-in synth stands in so you can always hear your idea.

import { CacheStorage, DrumMachine, Soundfont } from 'smplr'
import type { Instrument, Score, Track } from '../types'

export interface Voice {
  start(ev: { note: number; time: number; duration: number; velocity: number }): void
  stop(): void
  ready: Promise<unknown>
  fallback?: boolean
}

let storage: InstanceType<typeof CacheStorage> | undefined
function getStorage() {
  if (!storage) {
    try {
      storage = new CacheStorage('music-composer-samples')
    } catch {
      storage = undefined
    }
  }
  return storage
}

// ----------------------------------------------------------------------------- fallback synth

const FAMILY_WAVE: Record<string, OscillatorType> = {
  strings: 'sawtooth', brass: 'sawtooth', woodwinds: 'triangle', choir: 'triangle', keys: 'triangle',
  synth: 'sawtooth', guitar: 'square', bass: 'triangle', percussion: 'sine',
}

function synthVoice(ctx: BaseAudioContext, dest: AudioNode, inst: Instrument): Voice {
  const sources = new Set<AudioScheduledSourceNode>()
  const isDrums = inst.program < 0
  return {
    ready: Promise.resolve(),
    fallback: true,
    start({ note, time, duration, velocity }) {
      const g = ctx.createGain()
      const v = (velocity / 127) * 0.18
      if (isDrums) {
        const noise = ctx.createBufferSource()
        const len = Math.floor(ctx.sampleRate * 0.3)
        const buf = ctx.createBuffer(1, len, ctx.sampleRate)
        const d = buf.getChannelData(0)
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * (note === 36 ? 0.08 : 0.15)))
        noise.buffer = buf
        const f = ctx.createBiquadFilter()
        f.type = note === 36 || note === 41 ? 'lowpass' : note === 38 ? 'bandpass' : 'highpass'
        f.frequency.value = note === 36 ? 150 : note === 38 ? 1800 : 7000
        noise.connect(f).connect(g).connect(dest)
        g.gain.setValueAtTime(v * 3, time)
        noise.start(time)
        sources.add(noise)
        noise.onended = () => sources.delete(noise)
        return
      }
      const osc = ctx.createOscillator()
      osc.type = FAMILY_WAVE[inst.family] ?? 'triangle'
      osc.frequency.value = 440 * Math.pow(2, (note - 69) / 12)
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = 1200 + velocity * 15
      const attack = inst.sustain ? 0.06 : 0.005
      const rel = inst.sustain ? 0.35 : 0.2
      const end = time + (inst.sustain ? duration : Math.min(duration, 1.2))
      g.gain.setValueAtTime(0, time)
      g.gain.linearRampToValueAtTime(v, time + attack)
      if (!inst.sustain) g.gain.exponentialRampToValueAtTime(v * 0.05, end)
      g.gain.setValueAtTime(inst.sustain ? v : v * 0.05, end)
      g.gain.linearRampToValueAtTime(0, end + rel)
      osc.connect(f).connect(g).connect(dest)
      osc.start(time)
      osc.stop(end + rel + 0.05)
      sources.add(osc)
      osc.onended = () => sources.delete(osc)
    },
    stop() {
      sources.forEach((s) => {
        try {
          s.stop()
        } catch {
          /* already stopped */
        }
      })
      sources.clear()
    },
  }
}

// ----------------------------------------------------------------------------- sampled voices

const DRUM_GROUPS: Record<number, string[]> = {
  35: ['kick', 'bd'], 36: ['kick', 'bd'], 37: ['rim', 'stick', 'clap', 'snare'], 38: ['snare', 'sd'], 40: ['snare', 'sd'],
  42: ['hihat-close', 'hh-close', 'closed', 'hihat', 'hh', 'ch'], 44: ['hihat-close', 'closed', 'hihat', 'hh'],
  46: ['hihat-open', 'open', 'oh', 'hihat'], 49: ['crash', 'cymbal', 'ride'], 57: ['crash', 'cymbal'],
  51: ['ride', 'cymbal', 'crash'], 41: ['tom-low', 'tom-3', 'tom', 'conga'], 43: ['tom-low', 'tom-3', 'tom'],
  45: ['tom-mid', 'tom-2', 'tom'], 47: ['tom-mid', 'tom-2', 'tom'], 48: ['tom-hi', 'tom-1', 'tom'], 50: ['tom-hi', 'tom-1', 'tom'],
}

function drumVoice(ctx: BaseAudioContext, dest: AudioNode, inst: Instrument): Voice {
  const dm = DrumMachine(ctx as AudioContext, { instrument: 'LM-2', destination: dest, storage: getStorage() })
  let map: Record<number, string> = {}
  let fb: Voice | null = null
  const ready = dm.ready
    .then(() => {
      const groups = dm.getGroupNames().map((g) => g.toLowerCase())
      const orig = dm.getGroupNames()
      map = {}
      for (const [k, prefs] of Object.entries(DRUM_GROUPS)) {
        for (const p of prefs) {
          const i = groups.findIndex((g) => g.includes(p))
          if (i >= 0) {
            map[Number(k)] = orig[i]
            break
          }
        }
      }
    })
    .catch(() => {
      fb = synthVoice(ctx, dest, inst)
    })
  return {
    ready,
    start(ev) {
      if (fb) return fb.start(ev)
      const name = map[ev.note]
      if (name) dm.start({ note: name, time: ev.time, velocity: ev.velocity })
    },
    stop() {
      fb?.stop()
      dm.stop()
    },
  }
}

const RELEASE: Record<string, number> = { strings: 0.5, brass: 0.25, woodwinds: 0.25, choir: 0.6, synth: 0.6, keys: 0.4 }

function sampleVoice(ctx: BaseAudioContext, dest: AudioNode, inst: Instrument): Voice {
  if (inst.program < 0) return drumVoice(ctx, dest, inst)
  const sf = Soundfont(ctx as AudioContext, { instrument: inst.sample, kit: 'MusyngKite', destination: dest, storage: getStorage() })
  let fb: Voice | null = null
  const ready = sf.ready.catch(() => {
    fb = synthVoice(ctx, dest, inst)
  })
  const rel = RELEASE[inst.family]
  return {
    ready,
    get fallback() {
      return fb !== null
    },
    start(ev) {
      if (fb) return fb.start(ev)
      sf.start({ note: ev.note, time: ev.time, duration: ev.duration, velocity: ev.velocity, ...(rel ? { ampRelease: rel } : {}) })
    },
    stop() {
      fb?.stop()
      sf.stop()
    },
  }
}

// ----------------------------------------------------------------------------- mixing graph

function makeImpulse(ctx: BaseAudioContext, seconds = 3.2, decay = 3.0) {
  const len = Math.floor(ctx.sampleRate * seconds)
  const ir = ctx.createBuffer(2, len, ctx.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch)
    for (let i = 0; i < len; i++) {
      const t = i / len
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < ctx.sampleRate * 0.012 ? i / (ctx.sampleRate * 0.012) : 1)
    }
  }
  return ir
}

interface Bus {
  input: GainNode
  reverbSend: GainNode
}

function buildMaster(ctx: BaseAudioContext, reverbAmount: number) {
  const input = ctx.createGain()
  input.gain.value = 0.9
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -14
  comp.ratio.value = 3
  comp.attack.value = 0.02
  comp.release.value = 0.25
  const reverb = ctx.createConvolver()
  reverb.buffer = makeImpulse(ctx)
  const wet = ctx.createGain()
  wet.gain.value = reverbAmount
  const reverbSend = ctx.createGain()
  reverbSend.connect(reverb).connect(wet).connect(comp)
  input.connect(comp)
  comp.connect(ctx.destination)
  return { input, reverbSend } as Bus
}

const FAMILY_REVERB: Record<string, number> = {
  strings: 1, brass: 0.9, woodwinds: 0.9, choir: 1.1, keys: 0.7, percussion: 0.8, synth: 0.7, guitar: 0.45, bass: 0.15, drums: 0.35,
}

interface Strip {
  gain: GainNode
  pan: StereoPannerNode
  send: GainNode
}

function makeStrip(ctx: BaseAudioContext, bus: Bus): Strip {
  const gain = ctx.createGain()
  const pan = ctx.createStereoPanner()
  const send = ctx.createGain()
  gain.connect(pan)
  pan.connect(bus.input)
  pan.connect(send).connect(bus.reverbSend)
  return { gain, pan, send }
}

function setStrip(strip: Strip, track: Track, inst: Instrument) {
  strip.gain.gain.value = track.volume
  strip.pan.pan.value = track.pan
  strip.send.gain.value = FAMILY_REVERB[inst.family] ?? 0.6
}

// ----------------------------------------------------------------------------- humanize

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

interface ScheduleOpts {
  fromBeat: number
  solo?: Set<string>
  humanize?: boolean
}

function scheduleScore(voices: Map<string, Voice>, score: Score, t0: number, opts: ScheduleOpts, instMap: Record<string, Instrument>) {
  const spb = 60 / score.tempo
  const rand = rng(1234)
  let last = 0
  for (const tr of score.tracks) {
    const v = voices.get(tr.id)
    if (!v) continue
    const soloActive = opts.solo && opts.solo.size > 0
    if (soloActive ? !opts.solo!.has(tr.id) : tr.muted) continue
    const inst = instMap[tr.instrument]
    const legato = inst?.sustain && ['strings', 'brass', 'woodwinds', 'choir', 'synth'].includes(inst.family) ? 1.04 : 1
    for (const n of tr.notes) {
      if (n.start + n.duration <= opts.fromBeat) continue
      if (n.start < opts.fromBeat) continue
      const jitter = opts.humanize ? (rand() - 0.5) * (tr.role === 'drums' ? 0.008 : 0.016) : 0
      const time = t0 + (n.start - opts.fromBeat) * spb + Math.max(0, jitter)
      const vel = Math.max(1, Math.min(127, Math.round(n.velocity + (opts.humanize ? (rand() - 0.5) * 8 : 0))))
      const duration = n.duration * spb * legato
      v.start({ note: n.pitch, time, duration, velocity: vel })
      last = Math.max(last, time + duration)
    }
  }
  return last
}

// ----------------------------------------------------------------------------- engine

export type LoadState = { loading: boolean; fallback: boolean }

class Engine {
  ctx: AudioContext | null = null
  bus: Bus | null = null
  private voices = new Map<string, Voice>()
  private voiceKeys = new Map<string, string>()
  private startTime = 0
  private startBeat = 0
  private tempo = 90
  private raf = 0
  private clickTimer = 0
  playing = false
  instruments: Record<string, Instrument> = {}
  onLoadState?: (s: LoadState) => void

  ensure() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' })
      this.bus = buildMaster(this.ctx, 0.32)
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    return this.ctx
  }

  private inst(id: string): Instrument {
    return this.instruments[id] ?? { id, name: id, family: 'keys', low: 21, high: 108, sweet_low: 36, sweet_high: 96, program: 0, sample: 'acoustic_grand_piano', clef: 'treble', sustain: true }
  }

  private strips = new Map<string, Strip>()

  /** Get (and cache) a voice + channel strip for every track. */
  private async prepare(score: Score) {
    const ctx = this.ensure()
    const pending: Promise<unknown>[] = []
    for (const tr of score.tracks) {
      const inst = this.inst(tr.instrument)
      let strip = this.strips.get(tr.id)
      if (!strip) {
        strip = makeStrip(ctx, this.bus!)
        this.strips.set(tr.id, strip)
      }
      setStrip(strip, tr, inst)
      const key = `${tr.id}:${inst.id}`
      let v = this.voices.get(tr.id)
      if (!v || this.voiceKeys.get(tr.id) !== key) {
        v?.stop()
        v = sampleVoice(ctx, strip.gain, inst)
        this.voices.set(tr.id, v)
        this.voiceKeys.set(tr.id, key)
      }
      pending.push(v.ready)
    }
    this.onLoadState?.({ loading: true, fallback: false })
    await Promise.all(pending)
    const fallback = [...this.voices.values()].some((v) => v.fallback)
    this.onLoadState?.({ loading: false, fallback })
  }

  /** Live mixer changes while playing. */
  setTrackMix(track: Track) {
    const strip = this.strips.get(track.id)
    if (strip) setStrip(strip, track, this.inst(track.instrument))
  }

  async play(score: Score, fromBeat: number, onBeat: (beat: number) => void, onEnd: () => void, solo = new Set<string>()) {
    this.stop()
    await this.prepare(score)
    const ctx = this.ensure()
    this.tempo = score.tempo
    this.startBeat = fromBeat
    this.startTime = ctx.currentTime + 0.12
    const last = scheduleScore(this.voices, score, this.startTime, { fromBeat, solo, humanize: true }, this.instruments)
    this.playing = true
    const tick = () => {
      if (!this.playing) return
      const beat = this.currentBeat()
      onBeat(beat)
      if (ctx.currentTime > last + 0.3) {
        this.stop()
        onEnd()
        return
      }
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  currentBeat() {
    if (!this.ctx) return 0
    return this.startBeat + ((this.ctx.currentTime - this.startTime) * this.tempo) / 60
  }

  stop() {
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.voices.forEach((v) => v.stop())
    this.stopClick()
  }

  // ---- note preview (keyboard / staff clicks)
  private previewVoices = new Map<string, Voice>()
  async preview(instrumentId: string, pitch: number, seconds = 0.6, velocity = 90) {
    const ctx = this.ensure()
    let v = this.previewVoices.get(instrumentId)
    if (!v) {
      v = sampleVoice(ctx, this.bus!.input, this.inst(instrumentId))
      this.previewVoices.set(instrumentId, v)
      // play instantly with the synth while samples load the first time
      const tmp = synthVoice(ctx, this.bus!.input, this.inst(instrumentId))
      tmp.start({ note: pitch, time: ctx.currentTime, duration: seconds, velocity })
      return
    }
    await v.ready
    v.start({ note: pitch, time: ctx.currentTime, duration: seconds, velocity })
  }

  // ---- metronome
  click(time: number, accent: boolean) {
    const ctx = this.ensure()
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.frequency.value = accent ? 1760 : 1175
    g.gain.setValueAtTime(0.0001, time)
    g.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, time + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.06)
    osc.connect(g).connect(ctx.destination)
    osc.start(time)
    osc.stop(time + 0.08)
  }

  /** Start a metronome; returns the audio time of beat 0. */
  startClick(tempo: number, beatsPerBar: number, startDelay = 0.1) {
    const ctx = this.ensure()
    this.stopClick()
    const t0 = ctx.currentTime + startDelay
    const spb = 60 / tempo
    let next = 0
    const sched = () => {
      while (t0 + next * spb < ctx.currentTime + 0.25) {
        this.click(t0 + next * spb, next % Math.round(beatsPerBar) === 0)
        next++
      }
    }
    sched()
    this.clickTimer = window.setInterval(sched, 50)
    return t0
  }

  stopClick() {
    if (this.clickTimer) window.clearInterval(this.clickTimer)
    this.clickTimer = 0
  }

  // ---- offline render to WAV
  async renderWav(score: Score): Promise<Blob> {
    const spb = 60 / score.tempo
    let end = 0
    for (const t of score.tracks) for (const n of t.notes) end = Math.max(end, n.start + n.duration)
    const seconds = end * spb + 4
    const sr = 44100
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr)
    const bus = buildMaster(ctx, 0.32)
    const voices = new Map<string, Voice>()
    for (const tr of score.tracks) {
      if (tr.muted) continue
      const inst = this.inst(tr.instrument)
      const strip = makeStrip(ctx, bus)
      setStrip(strip, tr, inst)
      voices.set(tr.id, sampleVoice(ctx, strip.gain, inst))
    }
    await Promise.all([...voices.values()].map((v) => v.ready))
    scheduleScore(voices, score, 0.05, { fromBeat: 0, humanize: true }, this.instruments)
    const buf = await ctx.startRendering()
    return audioBufferToWav16(buf)
  }
}

function audioBufferToWav16(buf: AudioBuffer): Blob {
  const n = buf.length
  const chs = buf.numberOfChannels
  const data = new DataView(new ArrayBuffer(44 + n * chs * 2))
  const w = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  data.setUint32(4, 36 + n * chs * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, chs, true)
  data.setUint32(24, buf.sampleRate, true)
  data.setUint32(28, buf.sampleRate * chs * 2, true)
  data.setUint16(32, chs * 2, true)
  data.setUint16(34, 16, true)
  w(36, 'data')
  data.setUint32(40, n * chs * 2, true)
  let peak = 0
  for (let c = 0; c < chs; c++) {
    const d = buf.getChannelData(c)
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]))
  }
  const norm = peak > 0.98 ? 0.98 / peak : 1
  let o = 44
  const channels = Array.from({ length: chs }, (_, c) => buf.getChannelData(c))
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < chs; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i] * norm))
      data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      o += 2
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' })
}

// ----------------------------------------------------------------------------- microphone

export async function recordMicrophone(instrument = false): Promise<{ stop: () => Promise<{ wav: Blob; startedAt: number }>; ctxTimeAtStart: number; level: () => number }> {
  const ctx = engine.ensure()
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: !instrument } })
  const src = ctx.createMediaStreamSource(stream)
  const proc = ctx.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  let lvl = 0
  const startedAt = ctx.currentTime
  proc.onaudioprocess = (e) => {
    const d = e.inputBuffer.getChannelData(0)
    chunks.push(new Float32Array(d))
    let m = 0
    for (let i = 0; i < d.length; i += 16) m = Math.max(m, Math.abs(d[i]))
    lvl = m
  }
  const mute = ctx.createGain()
  mute.gain.value = 0
  src.connect(proc)
  proc.connect(mute).connect(ctx.destination)
  return {
    ctxTimeAtStart: startedAt,
    level: () => lvl,
    stop: async () => {
      proc.disconnect()
      src.disconnect()
      stream.getTracks().forEach((t) => t.stop())
      const total = chunks.reduce((a, c) => a + c.length, 0)
      const buf = ctx.createBuffer(1, Math.max(1, total), ctx.sampleRate)
      const out = buf.getChannelData(0)
      let o = 0
      for (const c of chunks) {
        out.set(c, o)
        o += c.length
      }
      return { wav: audioBufferToWav16(buf), startedAt }
    },
  }
}

export const engine = new Engine()
