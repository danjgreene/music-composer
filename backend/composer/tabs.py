"""ASCII guitar/bass tablature -> notes.

Handles the common format found online:

    e|-----0-----|--------------|
    B|---1---1---|---3-----1----|
    G|-0-------0-|-0-----0------|
    D|-----------|--------------|
    A|-3---------|--------------|
    E|-----------|--------------|

Rhythm isn't written in plain tabs, so we infer it from horizontal spacing:
when bar lines are present each bar is spread evenly over the time signature,
otherwise each character column is a fixed fraction of a beat.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

from .model import Note
from .theory import NAME_TO_PC

STANDARD_GUITAR = [64, 59, 55, 50, 45, 40]  # e B G D A E (high to low)
STANDARD_BASS = [43, 38, 33, 28]  # G D A E
STANDARD_NAMES_GUITAR = ["e", "B", "G", "D", "A", "E"]

LINE_RE = re.compile(r"^\s*([A-Ga-g][#b]?)?\s*[|:]?\s*([-0-9|xhpbr/\\~().<>^sSvtT=*]+)\s*$")


@dataclass
class TabResult:
    notes: list[Note]
    strings: int
    tuning: list[int]
    warnings: list[str]


def _is_tab_line(line: str) -> bool:
    s = line.strip()
    if len(s) < 4 or s.count("-") < 3:
        return False
    return bool(LINE_RE.match(s))


def _systems(text: str) -> list[list[str]]:
    systems, cur = [], []
    for line in text.splitlines():
        if _is_tab_line(line):
            cur.append(line.rstrip())
        else:
            if cur:
                systems.append(cur)
            cur = []
    if cur:
        systems.append(cur)
    # Split over-long groups (e.g. no blank line between systems) into 6- or 4-line chunks
    out = []
    for sysl in systems:
        size = 6 if len(sysl) % 6 == 0 else 4 if len(sysl) % 4 == 0 else len(sysl)
        for i in range(0, len(sysl), size):
            out.append(sysl[i:i + size])
    return out


def _guess_tuning(labels: list[str | None], nstrings: int, octave_offsets: list[int]) -> list[int]:
    default = STANDARD_GUITAR if nstrings >= 6 else STANDARD_BASS if nstrings == 4 else STANDARD_GUITAR[:nstrings]
    if nstrings > 6:
        default = STANDARD_GUITAR + [35] * (nstrings - 6)
    tuning = []
    for i, lab in enumerate(labels):
        base = default[i] if i < len(default) else 40
        if lab:
            pc = NAME_TO_PC.get(lab[0].upper() + lab[1:])
            if pc is not None:
                # pick octave closest to the default for this string position
                cand = min((pc + 12 * o for o in range(1, 8)), key=lambda p: abs(p - base))
                base = cand
        tuning.append(base)
    return tuning


def parse_tab(text: str, beats_per_bar: float = 4.0, cols_per_beat: float = 4.0) -> TabResult:
    warnings: list[str] = []
    notes: list[Note] = []
    systems = _systems(text)
    if not systems:
        return TabResult([], 0, [], ["No tab lines found. Lines should look like  e|--0--3--|"])
    time_offset = 0.0
    tuning: list[int] = []
    nstr = 0
    for sysl in systems:
        labels, bodies = [], []
        for line in sysl:
            m = re.match(r"^\s*([A-Ga-g][#b]?)?\s*[|:]?(.*)$", line.strip())
            labels.append(m.group(1) if m else None)
            bodies.append(m.group(2) if m else line)
        nstr = len(bodies)
        tuning = _guess_tuning(labels, nstr, [])
        width = max(len(b) for b in bodies)
        bodies = [b.ljust(width, "-") for b in bodies]

        # Column events: col -> list of (string_idx, fret)
        events: dict[int, list[tuple[int, int]]] = {}
        for si, body in enumerate(bodies):
            for m in re.finditer(r"\d{1,2}", body):
                fret = int(m.group())
                if fret > 24 and len(m.group()) == 2:  # e.g. "35" = fret 3 then 5
                    events.setdefault(m.start(), []).append((si, int(m.group()[0])))
                    events.setdefault(m.start() + 1, []).append((si, int(m.group()[1])))
                else:
                    events.setdefault(m.start(), []).append((si, fret))

        # Bar lines that appear in (nearly) every string line
        bar_cols = sorted({i for i, ch in enumerate(bodies[0]) if ch == "|" and
                           sum(1 for b in bodies if i < len(b) and b[i] == "|") >= max(2, nstr - 1)})
        edges = [-1] + bar_cols + ([width] if not bar_cols or bar_cols[-1] < width - 1 else [])
        bars = [(a + 1, b) for a, b in zip(edges, edges[1:]) if b - a > 2]
        cols = sorted(events)
        if not cols:
            continue
        if len(bars) >= 1 and bar_cols:
            for bi, (a, b) in enumerate(bars):
                in_bar = [c for c in cols if a <= c < b]
                if not in_bar:
                    continue
                gaps = [y - x for x, y in zip(in_bar, in_bar[1:]) if y > x]
                unit = min(gaps) if gaps else max(1, (b - a) // 2)
                lead = in_bar[0] - a if in_bar[0] - a <= unit else 0
                slots = max(1.0, (b - a - lead) / unit)
                # snap the bar to quarter / eighth / sixteenth / triplet-eighth subdivisions
                options = [beats_per_bar, beats_per_bar * 2, beats_per_bar * 4, beats_per_bar * 3]
                subdiv = min(options, key=lambda o: abs(math.log(slots / o)))
                step = beats_per_bar / subdiv
                for k, c in enumerate(in_bar):
                    pos = min(beats_per_bar - step, round((c - a - lead) / unit) * step)
                    nxt = (round((in_bar[k + 1] - a - lead) / unit) * step) if k + 1 < len(in_bar) else beats_per_bar
                    dur = max(step, min(nxt, beats_per_bar) - pos)
                    for si, fret in events[c]:
                        notes.append(Note(pitch=tuning[si] + fret, start=time_offset + bi * beats_per_bar + pos,
                                          duration=dur, velocity=90))
            time_offset += len(bars) * beats_per_bar
        else:
            step = 1.0 / cols_per_beat
            first = cols[0]
            for k, c in enumerate(cols):
                pos = round((c - first) * step * 4) / 4
                nxt = round((cols[k + 1] - first) * step * 4) / 4 if k + 1 < len(cols) else pos + 1
                for si, fret in events[c]:
                    notes.append(Note(pitch=tuning[si] + fret, start=time_offset + pos, duration=max(0.25, nxt - pos), velocity=90))
            last = max(n.start + n.duration for n in notes)
            time_offset = -(-last // beats_per_bar) * beats_per_bar
    if not notes:
        warnings.append("Found tab lines but no fret numbers.")
    return TabResult(notes, nstr, tuning, warnings)


def top_line(notes: list[Note]) -> list[Note]:
    """Keep the highest note at each onset - turns a chordal tab into a melody."""
    by_start: dict[float, Note] = {}
    for n in notes:
        if n.start not in by_start or n.pitch > by_start[n.start].pitch:
            by_start[n.start] = n
    out = sorted(by_start.values(), key=lambda n: n.start)
    for a, b in zip(out, out[1:]):
        a.duration = min(a.duration, b.start - a.start) if b.start > a.start else a.duration
    return out
