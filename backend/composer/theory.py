"""Music theory: pitch spelling, chord symbols, key detection, chord detection
and a style-aware melody harmonizer."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Iterable, Optional

from .model import ChordEvent, KeySig, Note

SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
NAME_TO_PC = {n: i for i, n in enumerate(SHARP_NAMES)} | {n: i for i, n in enumerate(FLAT_NAMES)}
NAME_TO_PC |= {"Cb": 11, "Fb": 4, "E#": 5, "B#": 0}

MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10]  # natural minor

# Keys whose signature uses flats (by tonic pc) - used to spell notes nicely.
FLAT_MAJOR_TONICS = {5, 10, 3, 8, 1, 6}  # F Bb Eb Ab Db Gb
FLAT_MINOR_TONICS = {2, 7, 0, 5, 10, 3}  # Dm Gm Cm Fm Bbm Ebm


def uses_flats(key: KeySig) -> bool:
    return key.tonic in (FLAT_MAJOR_TONICS if key.mode == "major" else FLAT_MINOR_TONICS)


def pc_name(pc: int, key: Optional[KeySig] = None) -> str:
    names = FLAT_NAMES if key is not None and uses_flats(key) else SHARP_NAMES
    return names[pc % 12]


def note_name(pitch: int, key: Optional[KeySig] = None) -> str:
    return f"{pc_name(pitch, key)}{pitch // 12 - 1}"


def parse_note_name(name: str) -> int:
    m = re.fullmatch(r"\s*([A-Ga-g])([#b]?)(-?\d+)\s*", name)
    if not m:
        raise ValueError(f"Bad note name: {name}")
    pc = NAME_TO_PC[m.group(1).upper() + m.group(2)]
    return pc + (int(m.group(3)) + 1) * 12


def key_name(key: KeySig) -> str:
    return f"{pc_name(key.tonic, key)} {key.mode}"


def scale_pcs(key: KeySig) -> list[int]:
    base = MAJOR_SCALE if key.mode == "major" else MINOR_SCALE
    return [(key.tonic + s) % 12 for s in base]


# --------------------------------------------------------------------------- chords

QUALITY_INTERVALS: dict[str, tuple[int, ...]] = {
    "": (0, 4, 7),
    "m": (0, 3, 7),
    "dim": (0, 3, 6),
    "aug": (0, 4, 8),
    "5": (0, 7),
    "sus2": (0, 2, 7),
    "sus4": (0, 5, 7),
    "6": (0, 4, 7, 9),
    "m6": (0, 3, 7, 9),
    "7": (0, 4, 7, 10),
    "maj7": (0, 4, 7, 11),
    "m7": (0, 3, 7, 10),
    "m7b5": (0, 3, 6, 10),
    "dim7": (0, 3, 6, 9),
    "add9": (0, 4, 7, 14),
    "madd9": (0, 3, 7, 14),
    "9": (0, 4, 7, 10, 14),
    "maj9": (0, 4, 7, 11, 14),
    "m9": (0, 3, 7, 10, 14),
    "7sus4": (0, 5, 7, 10),
}

QUALITY_ALIASES = {
    "maj": "", "M": "", "major": "", "min": "m", "-": "m", "minor": "m", "mi": "m",
    "°": "dim", "o": "dim", "+": "aug", "sus": "sus4", "M7": "maj7", "Δ": "maj7",
    "Δ7": "maj7", "ma7": "maj7", "min7": "m7", "-7": "m7", "ø": "m7b5", "ø7": "m7b5",
    "o7": "dim7", "°7": "dim7", "2": "sus2", "4": "sus4", "add2": "add9", "madd2": "madd9",
    "min9": "m9", "M9": "maj9", "(add9)": "add9",
}


@dataclass(frozen=True)
class Chord:
    root: int  # pitch class
    quality: str = ""
    bass: Optional[int] = None  # slash-chord bass pitch class

    @property
    def intervals(self) -> tuple[int, ...]:
        return QUALITY_INTERVALS.get(self.quality, (0, 4, 7))

    @property
    def pcs(self) -> list[int]:
        return [(self.root + i) % 12 for i in self.intervals]

    @property
    def triad_pcs(self) -> list[int]:
        """Core chord tones (no extensions) - used for scoring."""
        return [(self.root + i) % 12 for i in self.intervals if i < 12]

    @property
    def bass_pc(self) -> int:
        return self.root if self.bass is None else self.bass

    @property
    def third(self) -> Optional[int]:
        for i in self.intervals:
            if i in (3, 4):
                return (self.root + i) % 12
        return None

    def symbol(self, key: Optional[KeySig] = None) -> str:
        s = pc_name(self.root, key) + self.quality
        if self.bass is not None and self.bass != self.root:
            s += "/" + pc_name(self.bass, key)
        return s


def parse_chord(symbol: str) -> Chord:
    s = symbol.strip()
    m = re.fullmatch(r"([A-Ga-g])([#b♯♭]?)([^/]*)(?:/([A-Ga-g])([#b♯♭]?))?", s)
    if not m:
        raise ValueError(f"Can't read chord symbol '{symbol}'")
    acc = m.group(2).replace("♯", "#").replace("♭", "b")
    root = NAME_TO_PC[m.group(1).upper() + acc]
    q = m.group(3).strip()
    q = QUALITY_ALIASES.get(q, q)
    if q not in QUALITY_INTERVALS:
        # Try progressively shorter prefixes, e.g. "m7(b9)" -> "m7"
        for cut in range(len(q) - 1, -1, -1):
            cand = QUALITY_ALIASES.get(q[:cut], q[:cut])
            if cand in QUALITY_INTERVALS:
                q = cand
                break
        else:
            q = ""
    bass = None
    if m.group(4):
        bacc = (m.group(5) or "").replace("♯", "#").replace("♭", "b")
        bass = NAME_TO_PC[m.group(4).upper() + bacc]
    return Chord(root, q, bass)


def parse_chord_chart(text: str, beats_per_bar: float) -> list[ChordEvent]:
    """Parse a chord chart such as "| Am | F G | C | E7 |" or "Am F C G".

    Bars are separated by '|'. Several chords inside one bar split it evenly.
    Without bar lines, each chord takes one bar. '%' or '-' repeats the previous bar.
    """
    text = text.replace("\n", " | ")
    if "|" in text:
        bars = [b.strip() for b in text.split("|")]
        bars = [b for b in bars if b != ""]
    else:
        bars = [t for t in text.split() if t]
    events: list[ChordEvent] = []
    prev: list[str] = []
    for i, bar in enumerate(bars):
        toks = bar.split()
        if toks in (["%"], ["-"], ["/"]):
            toks = prev
        if not toks:
            continue
        dur = beats_per_bar / len(toks)
        for j, tok in enumerate(toks):
            if tok in ("/", "%", "-") and events:
                events[-1].duration += dur
                continue
            parse_chord(tok)  # validate
            events.append(ChordEvent(symbol=tok, start=i * beats_per_bar + j * dur, duration=dur))
        prev = toks
    return events


def roman(chord: Chord, key: KeySig) -> str:
    """Roman numeral label relative to the key's tonic, e.g. 'bVII', 'iv'."""
    labels = ["I", "bII", "II", "bIII", "III", "IV", "#IV", "V", "bVI", "VI", "bVII", "VII"]
    lab = labels[(chord.root - key.tonic) % 12]
    minorish = chord.quality.startswith("m") and not chord.quality.startswith("maj") or chord.quality.startswith("dim")
    if minorish:
        lab = lab.lower()
    if chord.quality.startswith("dim"):
        lab += "°"
    if chord.quality == "5":
        lab += "5"
    return lab


# --------------------------------------------------------------------------- key detection

KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]


def _pearson(a: list[float], b: list[float]) -> float:
    ma, mb = sum(a) / len(a), sum(b) / len(b)
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    den = math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))
    return num / den if den else 0.0


def detect_key(notes: Iterable[Note], chords: Iterable[ChordEvent] = ()) -> KeySig:
    notes = list(notes)
    hist = [0.0] * 12
    for n in notes:
        hist[n.pitch % 12] += n.duration
    for c in chords:
        try:
            ch = parse_chord(c.symbol)
        except ValueError:
            continue
        for pc in ch.triad_pcs:
            hist[pc] += c.duration * 0.5
        hist[ch.root] += c.duration * 0.3
    if not any(hist):
        return KeySig()
    first = min(notes, key=lambda n: n.start).pitch % 12 if notes else None
    last = max(notes, key=lambda n: n.start + n.duration).pitch % 12 if notes else None
    best, best_score = KeySig(), -2.0
    for tonic in range(12):
        for mode, prof in (("major", KS_MAJOR), ("minor", KS_MINOR)):
            rotated = [prof[(i - tonic) % 12] for i in range(12)]
            score = _pearson(hist, rotated)
            if last == tonic:
                score += 0.06
            if first == tonic:
                score += 0.03
            if score > best_score:
                best, best_score = KeySig(tonic=tonic, mode=mode), score
    return best


# --------------------------------------------------------------------------- chord detection

DETECT_QUALITIES = ["", "m", "5", "7", "m7", "maj7", "sus4", "sus2", "dim"]


def detect_chord(weights: list[float]) -> Optional[Chord]:
    """Pick the chord whose tones best explain a 12-bin pitch-class weight vector."""
    total = sum(weights)
    if total <= 0:
        return None
    w = [x / total for x in weights]
    best, best_score = None, -1e9
    for root in range(12):
        for q in DETECT_QUALITIES:
            ivs = QUALITY_INTERVALS[q]
            pcs = {(root + i) % 12 for i in ivs}
            inside = sum(w[p] for p in pcs)
            outside = 1 - inside
            score = inside - 1.3 * outside + 0.15 * w[root]
            # Prefer simple triads unless the extra tone is clearly present
            score -= {"": 0, "m": 0, "5": 0.08, "7": 0.06, "m7": 0.06, "maj7": 0.07,
                      "sus4": 0.07, "sus2": 0.07, "dim": 0.1}[q]
            if q not in ("", "m", "5", "sus4", "sus2", "dim"):
                ext = (root + ivs[-1]) % 12
                if w[ext] < 0.08:
                    score -= 0.2
            if q in ("sus2", "sus4") and w[(root + ivs[1]) % 12] < 0.03:
                score -= 0.3
            if q in ("", "m") and w[(root + ivs[1]) % 12] < 0.03:
                score -= 0.25  # no third present -> it's a power chord
            if q == "5" and (w[(root + 3) % 12] > 0.03 or w[(root + 4) % 12] > 0.03):
                score -= 0.3
            if score > best_score:
                best, best_score = Chord(root, q), score
    return best


def chords_from_notes(notes: list[Note], beats_per_bar: float, per_bar: int = 1,
                      key: Optional[KeySig] = None) -> list[ChordEvent]:
    """Detect a chord progression from polyphonic notes (tabs, MIDI, piano parts)."""
    if not notes:
        return []
    end = max(n.start + n.duration for n in notes)
    seg = beats_per_bar / per_bar
    nseg = max(1, math.ceil(end / seg - 1e-6))
    events: list[ChordEvent] = []
    for i in range(nseg):
        s, e = i * seg, (i + 1) * seg
        w = [0.0] * 12
        low_pitch, low_pc = 999, None
        for n in notes:
            ov = min(e, n.start + n.duration) - max(s, n.start)
            if ov > 0:
                w[n.pitch % 12] += ov
                if n.pitch < low_pitch:
                    low_pitch, low_pc = n.pitch, n.pitch % 12
        if low_pc is not None:
            w[low_pc] += seg * 0.25  # bass note is a strong root hint
        ch = detect_chord(w)
        if ch is None:
            continue
        sym = ch.symbol(key)
        if events and events[-1].symbol == sym and abs(events[-1].start + events[-1].duration - s) < 1e-6:
            events[-1].duration += seg
        else:
            events.append(ChordEvent(symbol=sym, start=s, duration=seg))
    return events


# --------------------------------------------------------------------------- harmonizer

# Candidate chords for each mode: (semitones above tonic, quality, base prior)
CANDIDATES = {
    "major": [
        (0, "", 1.0), (2, "m", 0.6), (4, "m", 0.4), (5, "", 0.9), (7, "", 0.9), (9, "m", 0.8),
        (11, "dim", 0.05), (10, "", 0.3), (8, "", 0.25), (3, "", 0.15), (5, "m", 0.2), (2, "", 0.15),
    ],
    "minor": [
        (0, "m", 1.0), (3, "", 0.7), (5, "m", 0.7), (7, "m", 0.35), (7, "", 0.6), (8, "", 0.85),
        (10, "", 0.8), (2, "dim", 0.05), (5, "", 0.2), (1, "", 0.1), (0, "", 0.05),
    ],
}

# Style flavours adjust chord priors and favourite moves (by roman numeral).
STYLE_FLAVOURS = {
    "cinematic": {
        "prior": {"bVI": 0.5, "bVII": 0.4, "iv": 0.4, "II": 0.3, "bIII": 0.3, "VI": 0.1, "III": 0.2},
        "moves": {("i", "bVI"): 0.6, ("bVI", "bIII"): 0.5, ("bIII", "bVII"): 0.5, ("bVII", "i"): 0.4,
                  ("i", "iv"): 0.4, ("iv", "i"): 0.3, ("bVI", "bVII"): 0.6, ("bVII", "I"): 0.4,
                  ("I", "bVI"): 0.4, ("I", "II"): 0.3, ("II", "IV"): 0.3, ("IV", "iv"): 0.4, ("iv", "I"): 0.4,
                  ("vi", "IV"): 0.4, ("IV", "I"): 0.3, ("I", "V"): 0.3, ("V", "vi"): 0.4, ("i", "VI"): 0.5,
                  ("VI", "III"): 0.5, ("III", "VII"): 0.5, ("VII", "i"): 0.4, ("bVI", "V"): 0.5, ("V", "i"): 0.5},
    },
    "rock": {
        "prior": {"bVII": 0.6, "IV": 0.3, "bIII": 0.3, "bVI": 0.3, "V": 0.1},
        "moves": {("I", "bVII"): 0.6, ("bVII", "IV"): 0.6, ("IV", "I"): 0.6, ("I", "IV"): 0.5,
                  ("I", "V"): 0.4, ("V", "IV"): 0.4, ("vi", "IV"): 0.4, ("IV", "V"): 0.4, ("V", "I"): 0.4,
                  ("i", "bVII"): 0.6, ("bVII", "bVI"): 0.5, ("bVI", "bVII"): 0.5, ("bVII", "i"): 0.5,
                  ("i", "bVI"): 0.4, ("bIII", "bVII"): 0.4, ("i", "iv"): 0.3, ("I", "bIII"): 0.3},
    },
    "classical": {
        "prior": {},
        "moves": {("I", "IV"): 0.4, ("IV", "V"): 0.5, ("V", "I"): 0.6, ("ii", "V"): 0.6, ("vi", "ii"): 0.4,
                  ("I", "vi"): 0.3, ("iii", "vi"): 0.3, ("i", "iv"): 0.4, ("iv", "V"): 0.5, ("V", "i"): 0.6,
                  ("bVI", "V"): 0.4, ("I", "V"): 0.3},
    },
}


def style_family(style: Optional[str]) -> str:
    if not style:
        return "cinematic"
    if style.startswith("rock") or style.startswith("hybrid"):
        return "rock"
    if style.startswith("classical"):
        return "classical"
    return "cinematic"


def _metric_weight(beat_in_bar: float, beats_per_bar: float) -> float:
    if abs(beat_in_bar) < 1e-6:
        return 1.6
    if beats_per_bar == 4 and abs(beat_in_bar - 2) < 1e-6:
        return 1.25
    if abs(beat_in_bar - round(beat_in_bar)) < 1e-6:
        return 1.0
    return 0.65


def harmonize(melody: list[Note], key: KeySig, beats_per_bar: float, style: Optional[str] = None,
              chords_per_bar: int = 1, num_bars: Optional[int] = None,
              locked: Optional[dict[int, str]] = None) -> list[ChordEvent]:
    """Choose a chord for each segment (bar or half-bar) with a Viterbi search
    balancing melody fit, style-typical progressions and a tonic ending.

    `locked` maps segment index -> chord symbol the user wants to keep.
    """
    seg = beats_per_bar / chords_per_bar
    end = max((n.start + n.duration for n in melody), default=beats_per_bar)
    nseg = num_bars * chords_per_bar if num_bars else max(1, math.ceil(end / seg - 1e-6))
    flavour = STYLE_FLAVOURS[style_family(style)]
    locked = locked or {}

    cands: list[Chord] = []
    priors: list[float] = []
    for off, q, prior in CANDIDATES[key.mode]:
        ch = Chord((key.tonic + off) % 12, q)
        cands.append(ch)
        priors.append(prior + flavour["prior"].get(roman(ch, key), 0.0))
    romans = [roman(c, key) for c in cands]
    scale = set(scale_pcs(key))
    tonic_idx = 0

    # Emission scores
    emis: list[list[float]] = []
    for i in range(nseg):
        s, e = i * seg, (i + 1) * seg
        row = []
        for ci, ch in enumerate(cands):
            pcs = set(ch.triad_pcs)
            score = math.log(priors[ci] + 0.05) * 0.8
            for n in melody:
                ov = min(e, n.start + n.duration) - max(s, n.start)
                if ov <= 0:
                    continue
                if n.start >= s - 1e-6:
                    w = ov * _metric_weight(n.start % beats_per_bar, beats_per_bar)
                else:  # note tied over from the previous segment
                    w = ov * 0.8
                pc = n.pitch % 12
                if pc == ch.root:
                    score += 1.1 * w
                elif pc in pcs:
                    score += 1.0 * w
                elif pc in scale:
                    score -= (0.35 if w < 1 else 0.8) * w
                else:
                    score -= 1.2 * w
            if i in locked:
                score = 0.0 if parse_chord(locked[i]) == ch else -1e6
            row.append(score)
        emis.append(row)

    def trans(a: int, b: int) -> float:
        bonus = flavour["moves"].get((romans[a], romans[b]), 0.0)
        if a == b:
            bonus -= 0.35  # gentle push for harmonic motion
        # root motion by 4th/5th is strong; by step fine; tritone weak
        motion = (cands[b].root - cands[a].root) % 12
        bonus += {5: 0.25, 7: 0.15, 2: 0.05, 10: 0.1, 3: 0.05, 9: 0.05, 6: -0.4}.get(motion, 0.0)
        return bonus

    n_c = len(cands)
    score = [emis[0][c] + (1.4 if c == tonic_idx else 0.0) for c in range(n_c)]
    back: list[list[int]] = []
    for i in range(1, nseg):
        new, bp = [], []
        for b in range(n_c):
            best_a = max(range(n_c), key=lambda a: score[a] + trans(a, b))
            new.append(score[best_a] + trans(best_a, b) + emis[i][b])
            bp.append(best_a)
        score = new
        back.append(bp)
    # End on tonic (or a strong substitute) for a satisfying cadence
    for c in range(n_c):
        if c == tonic_idx:
            score[c] += 1.2
        elif romans[c] in ("bVI", "IV", "VI"):
            score[c] += 0.2
    path = [max(range(n_c), key=lambda c: score[c])]
    for bp in reversed(back):
        path.append(bp[path[-1]])
    path.reverse()

    events: list[ChordEvent] = []
    for i, ci in enumerate(path):
        sym = cands[ci].symbol(key)
        if events and events[-1].symbol == sym and chords_per_bar > 1 and i % chords_per_bar != 0:
            events[-1].duration += seg
        else:
            events.append(ChordEvent(symbol=sym, start=i * seg, duration=seg))
    return events


def color_chords(events: list[ChordEvent], key: KeySig, style: Optional[str]) -> list[ChordEvent]:
    """Add style-appropriate colour: add9/sus for cinematic, power chords stay plain for rock."""
    fam = style_family(style)
    out = []
    for ev in events:
        ch = parse_chord(ev.symbol)
        q = ch.quality
        if fam == "cinematic" and q == "":
            q = "add9" if roman(ch, key) in ("bVI", "IV", "bIII") else q
        elif fam == "cinematic" and q == "m" and roman(ch, key) == "i":
            q = "madd9"
        out.append(ChordEvent(symbol=Chord(ch.root, q, ch.bass).symbol(key), start=ev.start, duration=ev.duration))
    return out


def chord_at(chords: list[ChordEvent], beat: float) -> Optional[ChordEvent]:
    for c in chords:
        if c.start - 1e-6 <= beat < c.start + c.duration - 1e-6:
            return c
    return None
