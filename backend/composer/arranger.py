"""Rule-based arranger.

Takes a melody + chord progression and writes idiomatic parts for a chosen
ensemble/style. Every part is generated from the chords, voiced with smooth
voice-leading, kept inside each instrument's range and kept below the melody.

The arrangement can *build* over several passes of the melody (intensity
1 = intimate, 2 = full, 3 = epic). Claude (see ai.py) can direct the engine by
choosing the style, intensity curve, chords and instrumentation - the engine
guarantees the result is playable.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable, Optional

from . import instruments as I
from .model import ChordEvent, KeySig, Note, Score, Track
from .theory import Chord, color_chords, harmonize, parse_chord

# ----------------------------------------------------------------------------- context


@dataclass
class Seg:
    """A chord segment clipped to one bar."""

    start: float
    dur: float
    chord: Chord
    bar: int
    first_in_chord: bool  # True if this is where the chord event begins


@dataclass
class Ctx:
    key: KeySig
    bpb: float
    beats_per_beat_unit: float
    melody: list[Note]
    chords: list[tuple[float, float, Chord]]
    intensity: list[float]  # per bar, 1..3
    body_bars: int  # bars before the outro
    total_bars: int
    segs: list[Seg] = field(default_factory=list)

    def bar_of(self, beat: float) -> int:
        return min(self.total_bars - 1, int(beat // self.bpb + 1e-9))

    def inten(self, beat: float) -> float:
        return self.intensity[self.bar_of(beat)]

    def is_outro(self, bar: int) -> bool:
        return bar >= self.body_bars

    def melody_range(self, s: float, e: float) -> tuple[Optional[int], Optional[int]]:
        ps = [n.pitch for n in self.melody if n.start < e and n.start + n.duration > s]
        return (min(ps), max(ps)) if ps else (None, None)

    def melody_pitch_at(self, t: float) -> Optional[int]:
        for n in self.melody:
            if n.start <= t < n.start + n.duration:
                return n.pitch
        return None


def _vel(base: int, intensity: float, accent: int = 0) -> int:
    return max(20, min(127, int(base + (intensity - 2) * 16 + accent)))


def _nearest(pc: int, target: float, lo: int, hi: int) -> int:
    """Pitch with pitch-class `pc` closest to `target` within [lo, hi]."""
    best = None
    for p in range(lo, hi + 1):
        if p % 12 == pc % 12 and (best is None or abs(p - target) < abs(best - target)):
            best = p
    if best is None:
        best = int(target) - (int(target) - pc) % 12
    return best


# ----------------------------------------------------------------------------- voicing


def voice_chord(chord: Chord, n: int, lo: int, hi: int, prev: Optional[list[int]] = None,
                spread: bool = False, target: Optional[float] = None) -> list[int]:
    """Choose an n-note voicing of `chord` in [lo, hi] with minimal movement from
    `prev` (voice-leading) and no muddy low thirds."""
    pcs = list(dict.fromkeys(chord.pcs))
    third = chord.third
    cands: list[list[int]] = []
    for start in range(lo, hi + 1):
        if start % 12 not in pcs:
            continue
        order = sorted(pcs, key=lambda p: (p - start) % 12)
        idx = 0
        v = [start]
        step = 2 if spread and len(order) >= 3 else 1
        while len(v) < n:
            idx += step
            pc = order[idx % len(order)]
            nxt = v[-1] + 1
            while nxt % 12 != pc:
                nxt += 1
            v.append(nxt)
        if v[-1] <= hi:
            cands.append(v)
    if not cands:
        base = _nearest(chord.root, (lo + hi) / 2, lo, hi)
        return [base]
    tgt = target if target is not None else lo + (hi - lo) * 0.45

    def cost(v: list[int]) -> float:
        c = 0.0
        if prev:
            pv = sorted(prev)
            m = min(len(pv), len(v))
            c += sum(abs(a - b) for a, b in zip(pv[:m], v[:m])) * 1.0
            c += abs(sum(v) / len(v) - tgt) * 0.15
        else:
            c += abs(sum(v) / len(v) - tgt) * 1.0
        if third is not None and third not in {p % 12 for p in v}:
            c += 8
        if chord.root not in {p % 12 for p in v}:
            c += 3
        if len(v) > 1 and v[0] < 52 and v[1] - v[0] < 5:
            c += 6  # low-register mud
        for a, b in zip(v, v[1:]):
            if b - a <= 2 and a < 57:
                c += 4  # seconds sound muddy low down
        return c

    return min(cands, key=cost)


# ----------------------------------------------------------------------------- part generators

Gen = Callable[[Ctx, I.Instrument, dict], list[Note]]


def _active(p: dict, intensity: float) -> bool:
    return p.get("min", 0) - 1e-6 <= intensity <= p.get("max", 99) + 1e-6


def gen_melody(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    shift = I.fit_octave([n.pitch for n in ctx.melody], inst) + 12 * p.get("octave", 0)
    out = []
    for n in ctx.melody:
        it = ctx.inten(n.start)
        if not _active(p, it):
            continue
        pitch = I.clamp_to_range(n.pitch + shift, inst)
        accent = (n.velocity - 90) // 3
        out.append(Note(pitch=pitch, start=n.start, duration=n.duration, velocity=_vel(p.get("vel", 92), it, accent)))
    return out


def _range(p: dict, inst: I.Instrument) -> tuple[int, int]:
    return p.get("lo", inst.sweet_low), p.get("hi", inst.sweet_high)


def _under_melody(ctx: Ctx, s: float, e: float, lo: int, hi: int, gap: int = 2) -> int:
    mlo, _ = ctx.melody_range(s, e)
    if mlo is not None and mlo - gap < hi and (mlo - gap) - lo >= 10:
        return mlo - gap
    return hi


def _rhythm_hits(rhythm: str, bpb: float, dur: float, start_in_bar: float) -> list[tuple[float, float, int]]:
    """(offset, length, accent) hits for a rhythm across a segment."""
    pats = {
        "half": [(0, 2, 6), (2, 2, 0)],
        "quarter": [(i, 1, 6 if i == 0 else 0) for i in range(4)],
        "pulse8": [(i * 0.5, 0.45, 8 if i % 2 == 0 else -4) for i in range(8)],
        "stab": [(0, 0.5, 12), (1.5, 0.5, 4), (2.5, 0.5, 8)],
        "drive": [(0, 1, 10), (1, 1, 0), (2, 0.5, 6), (2.5, 0.5, 0), (3, 1, 4)],
        "chug": [(i * 0.5, 0.35, 10 if i % 2 == 0 else -6) for i in range(8)],
        "dotted": [(0, 1.5, 10), (1.5, 1.5, 4), (3, 1, 0)],
    }
    if rhythm == "sustain":
        return [(0, dur, 6)]
    pat = pats.get(rhythm, pats["half"])
    scale = bpb / 4.0
    hits = []
    for off, ln, acc in pat:
        o = off * scale
        if start_in_bar - 1e-6 <= o < start_in_bar + dur - 1e-6:
            hits.append((o - start_in_bar, min(ln * scale, start_in_bar + dur - o), acc))
    return hits


def gen_pad(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    lo, hi = _range(p, inst)
    voices = p.get("voices", 4)
    rhythm = p.get("rhythm", "sustain")
    out: list[Note] = []
    prev = None
    if rhythm == "sustain":
        # One voicing per chord event (legato), clipped to active bars
        for (s, d, ch) in ctx.chords:
            spans = _active_spans(ctx, p, s, s + d)
            for (a, b) in spans:
                h = _under_melody(ctx, a, b, lo, hi)
                v = voice_chord(ch, voices, lo, h, prev, p.get("spread", False))
                prev = v
                it = ctx.inten(a)
                for pitch in v:
                    out.append(Note(pitch=pitch, start=a, duration=b - a, velocity=_vel(p.get("vel", 70), it)))
        return out
    for sg in ctx.segs:
        it = ctx.intensity[sg.bar]
        if not _active(p, it):
            continue
        h = _under_melody(ctx, sg.start, sg.start + sg.dur, lo, hi)
        v = voice_chord(sg.chord, voices, lo, h, prev, p.get("spread", False))
        prev = v
        if ctx.is_outro(sg.bar):
            if sg.start % ctx.bpb < 1e-6 and sg.bar == ctx.body_bars:
                for pitch in v:
                    out.append(Note(pitch=pitch, start=sg.start, duration=(ctx.total_bars - sg.bar) * ctx.bpb,
                                    velocity=_vel(p.get("vel", 70), it, 10)))
            continue
        for off, ln, acc in _rhythm_hits(rhythm, ctx.bpb, sg.dur, sg.start - sg.bar * ctx.bpb):
            for pitch in v:
                out.append(Note(pitch=pitch, start=sg.start + off, duration=ln, velocity=_vel(p.get("vel", 70), it, acc)))
    return out


def _active_spans(ctx: Ctx, p: dict, s: float, e: float) -> list[tuple[float, float]]:
    spans: list[tuple[float, float]] = []
    t = s
    while t < e - 1e-6:
        bar = ctx.bar_of(t)
        bar_end = min(e, (bar + 1) * ctx.bpb)
        if _active(p, ctx.intensity[bar]):
            if spans and abs(spans[-1][1] - t) < 1e-6:
                spans[-1] = (spans[-1][0], bar_end)
            else:
                spans.append((t, bar_end))
        t = bar_end
    return spans


ARP_PATTERNS = {
    "up8": (0.5, [0, 1, 2, 3, 4, 3, 2, 1]),
    "updown8": (0.5, [0, 2, 3, 4, 5, 4, 3, 2]),
    "up16": (0.25, [0, 1, 2, 3, 4, 5, 4, 3, 2, 3, 4, 5, 6, 5, 4, 3]),
    "ballad": (0.5, [0, 2, 4, 5, 3, 4, 2, 4]),
    "waltz": (0.5, [0, 2, 3, 4, 3, 2]),
}


def gen_arp(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    lo, hi = _range(p, inst)
    step, pat = ARP_PATTERNS[p.get("pattern", "up8")]
    out: list[Note] = []
    for sg in ctx.segs:
        it = ctx.intensity[sg.bar]
        if not _active(p, it):
            continue
        # Broad voicing: bass root, then a spread chord above it
        root = _nearest(sg.chord.bass_pc, lo + 5, lo, lo + 12)
        upper = voice_chord(sg.chord, 6, root + 7, hi, None, spread=True, target=root + 16)
        tones = [root] + [u for u in upper if u > root]
        if ctx.is_outro(sg.bar):
            if sg.bar == ctx.body_bars and sg.start % ctx.bpb < 1e-6:
                for i, t in enumerate(tones[:5]):  # rolled final chord
                    out.append(Note(pitch=t, start=sg.start + i * 0.08, duration=ctx.bpb * 2 - i * 0.08,
                                    velocity=_vel(p.get("vel", 66), it, 4)))
            continue
        n_steps = int(round(sg.dur / step))
        offset_in_bar = sg.start - sg.bar * ctx.bpb
        for k in range(n_steps):
            pos = int(round(offset_in_bar / step)) + k
            idx = pat[pos % len(pat)] % len(tones)
            acc = 8 if pos % len(pat) == 0 else (-4 if k % 2 else 0)
            ln = step * (2.5 if inst.sustain is False else 1.0)
            out.append(Note(pitch=tones[idx], start=sg.start + k * step, duration=min(ln, sg.dur - k * step + 1),
                            velocity=_vel(p.get("vel", 66), it, acc)))
    return out


OSTINATO_CELLS = {
    # (step, list of (interval from root, accent)); interval 7 = fifth, 12 = octave, "3" = chord third
    "cine8": (0.5, [(0, 10), (0, -4), (7, 2), (0, -4), (12, 6), (0, -4), (7, 2), (0, -2)]),
    "drive16": (0.25, [(0, 12), (0, -8), (12, 0), (0, -8), (7, 4), (0, -8), (12, 0), (0, -8)] * 2),
    "gallop": (0.25, [(0, 10), (0, -6), (0, -6), (12, 4)] * 4),
    "pulse": (0.5, [(0, 8), (0, -4)] * 4),
}


def gen_ostinato(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    lo, hi = _range(p, inst)
    step, cell = OSTINATO_CELLS[p.get("pattern", "cine8")]
    out: list[Note] = []
    for sg in ctx.segs:
        it = ctx.intensity[sg.bar]
        if not _active(p, it):
            continue
        root = _nearest(sg.chord.bass_pc, lo + 4, lo, max(lo, hi - 12))
        if ctx.is_outro(sg.bar):
            if sg.bar == ctx.body_bars and sg.start % ctx.bpb < 1e-6:
                out.append(Note(pitch=root, start=sg.start, duration=ctx.bpb, velocity=_vel(p.get("vel", 72), it, 10)))
            continue
        offset_in_bar = sg.start - sg.bar * ctx.bpb
        n_steps = int(round(sg.dur / step))
        for k in range(n_steps):
            pos = int(round(offset_in_bar / step)) + k
            iv, acc = cell[pos % len(cell)]
            if iv == 7 and (sg.chord.root + 7) % 12 not in sg.chord.pcs:
                iv = 12
            pitch = root + iv
            if pitch > hi:
                pitch -= 12
            out.append(Note(pitch=pitch, start=sg.start + k * step, duration=step * 0.9,
                            velocity=_vel(p.get("vel", 72), it, acc)))
    return out


def gen_bass(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    lo, hi = _range(p, inst)
    target = p.get("target", lo + 7)
    rhythm_for = p.get("rhythm", "whole")
    out: list[Note] = []
    for i, sg in enumerate(ctx.segs):
        it = ctx.intensity[sg.bar]
        if not _active(p, it):
            continue
        rhythm = rhythm_for if isinstance(rhythm_for, str) else _pick_by_intensity(rhythm_for, it)
        root = _nearest(sg.chord.bass_pc, target, lo, hi)
        base_vel = p.get("vel", 84)
        if ctx.is_outro(sg.bar):
            if sg.bar == ctx.body_bars and sg.start % ctx.bpb < 1e-6:
                out.append(Note(pitch=root, start=sg.start, duration=(ctx.total_bars - sg.bar) * ctx.bpb,
                                velocity=_vel(base_vel, it, 10)))
            continue
        nxt = ctx.segs[i + 1].chord if i + 1 < len(ctx.segs) else None
        if rhythm == "whole":
            out.append(Note(pitch=root, start=sg.start, duration=sg.dur, velocity=_vel(base_vel, it, 6)))
        elif rhythm == "half":
            for off, ln, acc in _rhythm_hits("half", ctx.bpb, sg.dur, sg.start - sg.bar * ctx.bpb):
                out.append(Note(pitch=root, start=sg.start + off, duration=ln * 0.95, velocity=_vel(base_vel, it, acc)))
        elif rhythm in ("8ths", "rock"):
            n = int(round(sg.dur / 0.5))
            for k in range(n):
                pitch = root
                last = k == n - 1
                if rhythm == "rock" and last and nxt is not None and nxt.bass_pc != sg.chord.bass_pc:
                    # approach note into the next chord
                    tgt = _nearest(nxt.bass_pc, root, lo, hi)
                    pitch = tgt - 1 if tgt > root else tgt + 2 if tgt < root else root
                elif rhythm == "rock" and k == n - 3 and n >= 8:
                    pitch = root + 12 if root + 12 <= hi else root
                acc = 8 if k % 2 == 0 else -4
                out.append(Note(pitch=pitch, start=sg.start + k * 0.5, duration=0.45, velocity=_vel(base_vel, it, acc)))
        elif rhythm == "ballad":
            hits = [(0, 1.5, 8), (1.5, 0.5, -4), (2, 2, 4)]
            for off, ln, acc in hits:
                o = off * ctx.bpb / 4
                if o < sg.dur - 1e-6:
                    pitch = root
                    if off == 2 and (sg.chord.root + 7) % 12 in sg.chord.pcs:
                        pitch = root + 7 if root + 7 <= hi else root
                    out.append(Note(pitch=pitch, start=sg.start + o, duration=min(ln * ctx.bpb / 4, sg.dur - o),
                                    velocity=_vel(base_vel, it, acc)))
        elif rhythm == "octaves":
            n = int(round(sg.dur / 0.5))
            for k in range(n):
                pitch = root + 12 if k % 2 and root + 12 <= hi else root
                out.append(Note(pitch=pitch, start=sg.start + k * 0.5, duration=0.45, velocity=_vel(base_vel, it, 6 if k % 2 == 0 else -2)))
    return out


def _pick_by_intensity(table: list, it: float) -> str:
    """table: [[min_intensity, value], ...] sorted ascending."""
    val = table[0][1]
    for thr, v in table:
        if it >= thr - 1e-6:
            val = v
    return val


def gen_power(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    lo, hi = _range(p, inst)
    out: list[Note] = []
    for sg in ctx.segs:
        it = ctx.intensity[sg.bar]
        if not _active(p, it):
            continue
        rhythm = p.get("rhythm", "chug")
        if not isinstance(rhythm, str):
            rhythm = _pick_by_intensity(rhythm, it)
        root = _nearest(sg.chord.bass_pc if p.get("slash", True) else sg.chord.root, lo + 4, lo, lo + 11)
        fifth = root + 7
        stack = [root, fifth, root + 12] if p.get("octave", True) else [root, fifth]
        if sg.chord.quality.startswith("dim") or sg.chord.quality == "m7b5":
            stack = [root, root + 6, root + 12]
        if ctx.is_outro(sg.bar):
            if sg.bar == ctx.body_bars and sg.start % ctx.bpb < 1e-6:
                for q in stack:
                    out.append(Note(pitch=q, start=sg.start, duration=(ctx.total_bars - sg.bar) * ctx.bpb, velocity=_vel(p.get("vel", 90), it, 12)))
            continue
        hits = _rhythm_hits(rhythm, ctx.bpb, sg.dur, sg.start - sg.bar * ctx.bpb)
        for off, ln, acc in hits:
            for q in stack:
                out.append(Note(pitch=q, start=sg.start + off, duration=ln, velocity=_vel(p.get("vel", 90), it, acc)))
    return out


def gen_guide(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    """A smooth counter-line through the chords' guide tones (3rds/7ths/5ths)."""
    lo, hi = _range(p, inst)
    out: list[Note] = []
    prev: Optional[int] = None
    for (s, d, ch) in ctx.chords:
        for (a, b) in _active_spans(ctx, p, s, s + d):
            if ctx.is_outro(ctx.bar_of(a)):
                continue
            tones = [pc for pc in ch.pcs if pc != ch.root] or [ch.root]
            target = prev if prev is not None else (lo + hi) / 2
            opts = sorted({_nearest(pc, target, lo, hi) for pc in tones}, key=lambda x: abs(x - target))
            mel = ctx.melody_pitch_at(a + 0.01)
            choice = opts[0]
            for o in opts:
                if mel is None or (o % 12 != mel % 12 and abs(o - mel) > 2):
                    choice = o
                    break
            prev = choice
            delay = p.get("delay", 0.0)
            if b - a > delay + 0.5:
                out.append(Note(pitch=choice, start=a + delay, duration=b - a - delay,
                                velocity=_vel(p.get("vel", 74), ctx.inten(a))))
    return out


def gen_timpani(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    out: list[Note] = []
    for sg in ctx.segs:
        it = ctx.intensity[sg.bar]
        if not _active(p, it) or not sg.first_in_chord and sg.start % ctx.bpb > 1e-6:
            continue
        pc = sg.chord.root
        pitch = _nearest(pc, 47, inst.low, inst.high)
        bar_start = sg.bar * ctx.bpb
        if ctx.is_outro(sg.bar):
            if sg.bar == ctx.body_bars and sg.start == bar_start:
                out.append(Note(pitch=pitch, start=sg.start, duration=2, velocity=_vel(100, it, 10)))
            continue
        if abs(sg.start - bar_start) < 1e-6:
            out.append(Note(pitch=pitch, start=sg.start, duration=1, velocity=_vel(p.get("vel", 88), it, 8)))
            if it >= 2.6 and ctx.bpb >= 4:
                out.append(Note(pitch=pitch, start=sg.start + 2, duration=1, velocity=_vel(p.get("vel", 88), it, 0)))
        # Roll leading into every 4-bar phrase and into the outro
        next_bar = sg.bar + 1
        if (next_bar % 4 == 0 or next_bar == ctx.body_bars) and abs(sg.start - bar_start) < 1e-6:
            roll_start = bar_start + ctx.bpb - 1
            for k in range(8):
                out.append(Note(pitch=pitch, start=roll_start + k * 0.125, duration=0.125,
                                velocity=_vel(60 + k * 6, it)))
    return out


def gen_taiko(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    out: list[Note] = []
    pattern = [(0, 41, 14), (0.75, 45, 0), (1.5, 45, 2), (2, 41, 10), (3, 45, 6), (3.5, 41, 8)]
    for bar in range(ctx.total_bars):
        it = ctx.intensity[bar]
        if not _active(p, it):
            continue
        s = bar * ctx.bpb
        if ctx.is_outro(bar):
            if bar == ctx.body_bars:
                out.append(Note(pitch=41, start=s, duration=2, velocity=_vel(110, it)))
            continue
        for off, pitch, acc in pattern:
            o = off * ctx.bpb / 4
            out.append(Note(pitch=pitch, start=s + o, duration=0.5, velocity=_vel(p.get("vel", 92), it, acc)))
    return out


# GM drum map
KICK, SNARE, RIM, HH, HHO, PED, CRASH, RIDE, TOM_HI, TOM_MID, TOM_LO, FLOOR = 36, 38, 37, 42, 46, 44, 49, 51, 50, 47, 45, 41


def gen_drums(ctx: Ctx, inst: I.Instrument, p: dict) -> list[Note]:
    style = p.get("pattern", "rock70")
    out: list[Note] = []
    bpb = ctx.bpb
    prev_it = None

    def hit(pitch: int, t: float, vel: int, dur: float = 0.25) -> None:
        out.append(Note(pitch=pitch, start=t, duration=dur, velocity=max(1, min(127, vel))))

    for bar in range(ctx.total_bars):
        it = ctx.intensity[bar]
        s = bar * bpb
        active = _active(p, it)
        if not active:
            prev_it = it
            continue
        if ctx.is_outro(bar):
            if bar == ctx.body_bars:
                hit(CRASH, s, 118, 4)
                hit(KICK, s, 120)
                if style != "cinematic":
                    hit(FLOOR, s, 100)
            prev_it = it
            continue
        level = 1 if it < 1.67 else 2 if it < 2.5 else 3
        section_start = prev_it is None or it > prev_it + 0.3 or bar % 8 == 0
        prev_it = it
        if style == "cinematic":
            if section_start and level >= 2:
                hit(CRASH, s, 70 + level * 15, 4)
            continue
        if section_start and level >= 2:
            hit(CRASH, s, 100 + level * 6, 2)
        fill_bar = level >= 2 and ((bar + 1) % 4 == 0 or bar + 1 == ctx.body_bars)
        beats = int(round(bpb))
        eighths = beats * 2
        for k in range(eighths):
            t = s + k * 0.5
            beat = k / 2
            if fill_bar and beat >= beats - 1:
                continue
            on_beat = k % 2 == 0
            # Cymbal layer
            if style == "march":
                if level >= 2:
                    hit(SNARE, t, 70 + (25 if on_beat else 0))
                    if k % 2 == 1:
                        hit(SNARE, t + 0.25, 55)
                continue
            if level == 1:
                if style == "alt90":
                    if on_beat:
                        hit(HH, t, 50)
                else:
                    hit(HH, t, 58 if on_beat else 42)
            elif level == 2:
                hit(HH, t, 80 if on_beat else 60)
            else:
                if style == "alt90":
                    hit(CRASH if k % 4 == 0 else RIDE, t, 92 if on_beat else 75)
                else:
                    hit(RIDE if style == "rock70" else HHO if on_beat and style == "ballad80" else HH, t, 95 if on_beat else 72)
            # Kick / snare
            if style == "ballad80":
                if beat == 0 or (level >= 2 and beat == 2.5 * bpb / 4):
                    hit(KICK, t, 105)
                if level >= 2 and abs(beat - (bpb / 2)) < 1e-6:
                    hit(SNARE, t, 118)
                elif level == 1 and abs(beat - bpb / 2) < 1e-6:
                    hit(RIM, t, 70)
            else:
                if bpb == 4:
                    kick_beats = {0, 2} if level <= 2 else {0, 1.5, 2, 2.5}
                    if style == "alt90" and level == 3:
                        kick_beats = {0, 0.5, 1.5, 2, 2.5, 3.5}
                    snare_beats = {1, 3}
                elif bpb == 3:
                    kick_beats, snare_beats = {0}, {1, 2}
                else:
                    kick_beats = {0}
                    snare_beats = {b for b in range(beats) if b % 2 == 1}
                if beat in kick_beats:
                    hit(KICK, t, 108 if beat == 0 else 96)
                if beat in snare_beats:
                    if level >= 2:
                        hit(SNARE, t, 112)
                    elif style != "alt90":
                        hit(RIM, t, 72)
        if fill_bar:
            fs = s + bpb - 1
            toms = [SNARE, SNARE, TOM_HI, TOM_HI, TOM_MID, TOM_MID, TOM_LO, FLOOR]
            for k, pitch in enumerate(toms):
                hit(pitch, fs + k * 0.125, 85 + k * 4)
    return out


GENERATORS: dict[str, Gen] = {
    "melody": gen_melody,
    "pad": gen_pad,
    "arp": gen_arp,
    "ostinato": gen_ostinato,
    "bass": gen_bass,
    "power": gen_power,
    "guide": gen_guide,
    "timpani": gen_timpani,
    "taiko": gen_taiko,
    "drums": gen_drums,
}

GEN_ROLE = {"melody": "melody", "pad": "pad", "arp": "arp", "ostinato": "ostinato", "bass": "bass",
            "power": "chords", "guide": "counter", "timpani": "perc", "taiko": "perc", "drums": "drums"}

# ----------------------------------------------------------------------------- styles


@dataclass
class Part:
    name: str
    instrument: str
    gen: str
    params: dict = field(default_factory=dict)
    volume: float = 0.75
    pan: float = 0.0


@dataclass
class Style:
    id: str
    name: str
    family: str  # cinematic | rock | hybrid
    description: str
    parts: list[Part]
    outro_bars: int = 2


STYLES: dict[str, Style] = {s.id: s for s in [
    Style("cinematic_epic", "Epic Cinematic", "cinematic",
          "Big film-trailer sound: strings carry the theme, horns join, driving cello ostinato, "
          "low brass, choir, timpani and taikos at the climax.",
          [
              Part("Piano", "piano", "arp", {"pattern": "up8", "max": 1.6, "lo": 40, "hi": 84, "vel": 60}, 0.6, 0.1),
              Part("Violins (theme)", "violins", "melody", {"vel": 90}, 0.85, -0.35),
              Part("Horns (theme)", "horns", "melody", {"min": 2.5, "vel": 92}, 0.75, 0.25),
              Part("Horns (counter-line)", "horns", "guide", {"min": 1.6, "max": 2.5, "lo": 53, "hi": 67}, 0.6, 0.25),
              Part("Violas & Cellos", "strings_pad", "pad", {"voices": 4, "lo": 45, "hi": 74, "vel": 70}, 0.7, 0.0),
              Part("Cello Ostinato", "cellos", "ostinato", {"pattern": "cine8", "min": 1.6, "lo": 38, "hi": 62}, 0.65, 0.3),
              Part("Contrabasses", "basses", "bass", {"rhythm": [[1, "whole"], [2.6, "half"]], "lo": 28, "hi": 50, "target": 36}, 0.75, 0.2),
              Part("Low Brass", "trombones", "pad", {"voices": 3, "min": 2.5, "lo": 40, "hi": 62, "rhythm": "sustain", "vel": 80}, 0.6, 0.1),
              Part("Choir", "choir", "pad", {"voices": 4, "min": 2.5, "lo": 52, "hi": 76, "vel": 72}, 0.55, -0.1),
              Part("Timpani", "timpani", "timpani", {"min": 1.6}, 0.7, 0.0),
              Part("Taiko Drums", "taiko", "taiko", {"min": 2.6}, 0.6, 0.0),
              Part("Cymbals", "drums", "drums", {"pattern": "cinematic"}, 0.5, 0.0),
          ]),
    Style("cinematic_emotional", "Emotional / Intimate", "cinematic",
          "Tender score: solo cello sings the theme over piano, strings bloom in, "
          "solo violin takes over, harp shimmers, horns warm the climax.",
          [
              Part("Piano", "piano", "arp", {"pattern": "ballad", "lo": 36, "hi": 79, "vel": 62}, 0.7, 0.1),
              Part("Solo Cello (theme)", "cello_solo", "melody", {"max": 2.2, "vel": 88}, 0.85, 0.2),
              Part("Solo Violin (theme)", "violin_solo", "melody", {"min": 2.2, "vel": 90}, 0.85, -0.25),
              Part("Strings", "strings_pad", "pad", {"voices": 4, "min": 1.6, "lo": 48, "hi": 76, "vel": 64}, 0.65, 0.0),
              Part("Harp", "harp", "arp", {"pattern": "up16", "min": 2.2, "lo": 48, "hi": 91, "vel": 58}, 0.5, -0.3),
              Part("Contrabasses", "basses", "bass", {"min": 1.6, "rhythm": "whole", "target": 36}, 0.6, 0.15),
              Part("Horns", "horns", "guide", {"min": 2.6, "lo": 53, "hi": 69, "delay": 1}, 0.55, 0.25),
          ], outro_bars=2),
    Style("cinematic_adventure", "Adventure / Heroic", "cinematic",
          "Heroic action-adventure: racing string ostinatos, horns then trumpets on the theme, "
          "brass stabs, snare march and timpani.",
          [
              Part("Horns (theme)", "horns", "melody", {"max": 2.4, "vel": 92}, 0.8, 0.25),
              Part("Trumpets (theme)", "trumpets", "melody", {"min": 2.4, "vel": 95}, 0.8, -0.15),
              Part("Flute (counter-line)", "flute", "guide", {"min": 2.0, "lo": 72, "hi": 91, "delay": 0.5}, 0.45, -0.4),
              Part("Violins Ostinato", "violins", "ostinato", {"pattern": "drive16", "lo": 62, "hi": 86}, 0.55, -0.35),
              Part("Low Strings", "cellos", "ostinato", {"pattern": "gallop", "lo": 36, "hi": 60, "min": 1.6}, 0.65, 0.3),
              Part("Brass Stabs", "brass_section", "pad", {"voices": 4, "rhythm": "stab", "min": 2.0, "lo": 48, "hi": 72}, 0.6, 0.05),
              Part("Contrabasses", "basses", "bass", {"rhythm": "half", "target": 36}, 0.7, 0.2),
              Part("Timpani", "timpani", "timpani", {"min": 1.0}, 0.7, 0.0),
              Part("Snare & Cymbals", "drums", "drums", {"pattern": "march", "min": 1.6}, 0.5, 0.0),
          ]),
    Style("rock_70s", "70s Arena Rock", "rock",
          "Classic 70s arena rock: overdriven lead guitar on the melody, crunchy rhythm guitar, "
          "pick bass, Hammond organ and a big ride-cymbal groove.",
          [
              Part("Lead Guitar", "guitar_lead", "melody", {"vel": 96}, 0.8, 0.25),
              Part("Clean Intro Guitar", "guitar_clean", "arp", {"pattern": "up8", "max": 1.6, "lo": 45, "hi": 76}, 0.6, -0.3),
              Part("Rhythm Guitar", "guitar_dist", "power", {"rhythm": "drive", "min": 1.6}, 0.6, -0.4),
              Part("Hammond Organ", "organ", "pad", {"voices": 4, "min": 2.3, "lo": 48, "hi": 72, "vel": 70}, 0.45, 0.35),
              Part("Bass", "bass_pick", "bass", {"rhythm": [[1, "whole"], [1.6, "rock"]], "target": 36}, 0.8, 0.0),
              Part("Drums", "drums", "drums", {"pattern": "rock70"}, 0.8, 0.0),
          ], outro_bars=1),
    Style("rock_80s_ballad", "80s Power Ballad", "rock",
          "Big 80s power ballad: piano and warm synth pad, chorus-y clean guitar, "
          "half-time drums with a huge snare, soaring lead guitar for the last chorus.",
          [
              Part("Piano (theme)", "piano", "melody", {"max": 2.3, "octave": 0, "vel": 86}, 0.75, 0.1),
              Part("Lead Guitar (theme)", "guitar_lead", "melody", {"min": 2.3, "vel": 98}, 0.8, 0.2),
              Part("Piano", "piano", "arp", {"pattern": "ballad", "lo": 36, "hi": 72, "vel": 58}, 0.55, 0.1),
              Part("Synth Pad", "synth_pad", "pad", {"voices": 4, "lo": 48, "hi": 76, "vel": 60}, 0.5, 0.0),
              Part("Clean Guitar", "guitar_clean", "arp", {"pattern": "updown8", "min": 1.6, "lo": 52, "hi": 79}, 0.45, -0.4),
              Part("Synth Strings", "synth_strings", "pad", {"voices": 4, "min": 2.3, "lo": 52, "hi": 79, "vel": 64}, 0.45, 0.3),
              Part("Bass", "bass_finger", "bass", {"rhythm": "ballad", "min": 1.6, "target": 36}, 0.75, 0.0),
              Part("Drums", "drums", "drums", {"pattern": "ballad80", "min": 1.6}, 0.8, 0.0),
          ], outro_bars=2),
    Style("rock_90s_alt", "90s Alt Rock", "rock",
          "Quiet-loud 90s alternative: clean arpeggiated verse, then a wall of distorted guitars, "
          "driving eighth-note bass and crashing drums.",
          [
              Part("Clean Guitar (theme)", "guitar_clean", "melody", {"max": 1.9, "vel": 86}, 0.75, 0.2),
              Part("Lead Guitar (theme)", "guitar_lead", "melody", {"min": 1.9, "vel": 96}, 0.8, 0.2),
              Part("Clean Guitar", "guitar_clean", "arp", {"pattern": "up8", "max": 1.9, "lo": 45, "hi": 76}, 0.55, -0.35),
              Part("Distorted Guitar L", "guitar_dist", "power", {"rhythm": "chug", "min": 1.9}, 0.55, -0.6),
              Part("Distorted Guitar R", "guitar_dist", "power", {"rhythm": "sustain", "min": 1.9, "vel": 84}, 0.5, 0.6),
              Part("Bass", "bass_pick", "bass", {"rhythm": [[1, "whole"], [1.9, "8ths"]], "target": 36}, 0.8, 0.0),
              Part("Drums", "drums", "drums", {"pattern": "alt90"}, 0.8, 0.0),
          ], outro_bars=1),
    Style("hybrid_rock_orchestra", "Rock + Orchestra", "hybrid",
          "Rock band meets symphony orchestra: strings and cello ostinato open, then the band kicks in "
          "with lead guitar on the theme, brass and choir for the finale.",
          [
              Part("Violins (theme)", "violins", "melody", {"max": 1.9, "vel": 88}, 0.8, -0.3),
              Part("Lead Guitar (theme)", "guitar_lead", "melody", {"min": 1.9, "vel": 98}, 0.8, 0.2),
              Part("Horns (theme)", "horns", "melody", {"min": 2.7, "vel": 90}, 0.6, 0.3),
              Part("Strings", "strings_pad", "pad", {"voices": 4, "lo": 48, "hi": 76, "vel": 68}, 0.65, 0.0),
              Part("Cello Ostinato", "cellos", "ostinato", {"pattern": "cine8", "lo": 38, "hi": 62}, 0.55, 0.3),
              Part("Rhythm Guitar", "guitar_dist", "power", {"rhythm": "chug", "min": 1.9}, 0.55, -0.45),
              Part("Brass", "brass_section", "pad", {"voices": 4, "min": 2.6, "lo": 48, "hi": 72, "rhythm": "half"}, 0.55, 0.15),
              Part("Choir", "choir", "pad", {"voices": 4, "min": 2.7, "lo": 52, "hi": 76}, 0.5, -0.1),
              Part("Bass", "bass_pick", "bass", {"rhythm": [[1, "whole"], [1.9, "rock"]], "target": 36}, 0.75, 0.0),
              Part("Drums", "drums", "drums", {"pattern": "rock70", "min": 1.9}, 0.8, 0.0),
              Part("Timpani", "timpani", "timpani", {"min": 2.4}, 0.6, 0.0),
          ]),
]}


def styles_json() -> list[dict]:
    return [{"id": s.id, "name": s.name, "family": s.family, "description": s.description,
             "instruments": sorted({p.instrument for p in s.parts})} for s in STYLES.values()]


# ----------------------------------------------------------------------------- main entry


def intensity_curve(bars_per_pass: int, passes: int, shape: str = "build") -> list[float]:
    total = bars_per_pass * passes
    if shape == "steady":
        return [2.0] * total
    if shape == "full":
        return [3.0] * total
    if passes >= 2:
        levels = [1.0 + 2.0 * k / (passes - 1) for k in range(passes)]
        return [lv for lv in levels for _ in range(bars_per_pass)]
    # single pass: build across thirds
    out = []
    for b in range(total):
        frac = b / max(1, total)
        out.append(1.0 if frac < 1 / 3 else 2.0 if frac < 2 / 3 else 3.0)
    return out


def arrange(score: Score, style_id: str, passes: int = 1, shape: str = "build",
            intensity: Optional[list[float]] = None, instrument_overrides: Optional[dict[str, str]] = None,
            muted_parts: Optional[list[str]] = None) -> Score:
    """Return a new Score containing the melody sketch plus a full arrangement."""
    style = STYLES.get(style_id) or STYLES["cinematic_epic"]
    melody_track = score.melody()
    melody = sorted(melody_track.notes, key=lambda n: n.start) if melody_track else []
    bpb = score.beats_per_bar
    key = score.key
    if not melody and not score.chords:
        raise ValueError("Add a melody or some chords first.")

    chord_events = list(score.chords)
    if not chord_events:
        chord_events = color_chords(harmonize(melody, key, bpb, style_id), key, style_id)

    end = max([n.start + n.duration for n in melody] + [c.start + c.duration for c in chord_events])
    bars_per_pass = max(1, math.ceil(end / bpb - 1e-6))
    pass_len = bars_per_pass * bpb
    passes = max(1, min(4, passes))

    full_melody: list[Note] = []
    full_chords: list[tuple[float, float, Chord]] = []
    for k in range(passes):
        off = k * pass_len
        full_melody += [Note(pitch=n.pitch, start=n.start + off, duration=n.duration, velocity=n.velocity) for n in melody]
        for c in chord_events:
            if c.start < pass_len:
                full_chords.append((c.start + off, min(c.duration, pass_len - c.start), parse_chord(c.symbol)))
    # Fill gaps with the previous chord so every beat has harmony
    full_chords.sort(key=lambda x: x[0])
    filled: list[tuple[float, float, Chord]] = []
    t = 0.0
    for (s, d, ch) in full_chords:
        if s > t + 1e-6:
            if filled:
                ps, pd, pch = filled[-1]
                filled[-1] = (ps, s - ps, pch)
            else:
                filled.append((t, s - t, ch))
        filled.append((s, d, ch))
        t = s + d
    body_bars = bars_per_pass * passes
    body_end = body_bars * bpb
    if filled and filled[-1][0] + filled[-1][1] < body_end - 1e-6:
        ps, pd, pch = filled[-1]
        filled[-1] = (ps, body_end - ps, pch)

    # Outro on the tonic
    tonic = Chord(key.tonic, "" if key.mode == "major" else "m")
    if style.family == "cinematic":
        tonic = Chord(key.tonic, "add9" if key.mode == "major" else "madd9")
    total_bars = body_bars + style.outro_bars
    filled.append((body_end, style.outro_bars * bpb, tonic))

    curve = list(intensity) if intensity else intensity_curve(bars_per_pass, passes, shape)
    curve = (curve + [curve[-1] if curve else 2.0] * total_bars)[:body_bars]
    curve = [max(1.0, min(3.0, float(x))) for x in curve]
    curve += [curve[-1]] * style.outro_bars

    ctx = Ctx(key=key, bpb=bpb, beats_per_beat_unit=1.0, melody=full_melody, chords=filled,
              intensity=curve, body_bars=body_bars, total_bars=total_bars)
    for (s, d, ch) in filled:
        t = s
        first = True
        while t < s + d - 1e-6:
            bar = int(t // bpb + 1e-9)
            e = min(s + d, (bar + 1) * bpb)
            ctx.segs.append(Seg(start=t, dur=e - t, chord=ch, bar=min(bar, total_bars - 1), first_in_chord=first))
            first = False
            t = e

    overrides = instrument_overrides or {}
    muted = set(muted_parts or [])
    tracks: list[Track] = []
    if melody_track:
        sketch = melody_track.model_copy(deep=True)
        sketch.id, sketch.name, sketch.role, sketch.muted = "melody", "Your melody (guide, muted)", "melody", True
        sketch.notes = full_melody
        tracks.append(sketch)
    for idx, part in enumerate(style.parts):
        inst_id = overrides.get(part.name, part.instrument)
        inst = I.get(inst_id)
        notes = GENERATORS[part.gen](ctx, inst, part.params)
        if not notes:
            continue
        notes.sort(key=lambda n: (n.start, n.pitch))
        tracks.append(Track(id=f"p{idx}", name=part.name, instrument=inst.id, role=GEN_ROLE[part.gen],
                            notes=notes, volume=part.volume, pan=part.pan, muted=part.name in muted))

    out_chords = []
    for (s, d, ch) in filled:
        sym = ch.symbol(key)
        if out_chords and out_chords[-1].symbol == sym and abs(out_chords[-1].start + out_chords[-1].duration - s) < 1e-6 and s < body_end - 1e-6:
            out_chords[-1].duration += d
        else:
            out_chords.append(ChordEvent(symbol=sym, start=s, duration=d))
    return Score(title=score.title, tempo=score.tempo, timeSignature=score.timeSignature, key=key,
                 tracks=tracks, chords=out_chords, style=style.id)
