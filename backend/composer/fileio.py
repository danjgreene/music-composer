"""Import/export: MIDI, MusicXML (+ ABC / MXL import via music21)."""

from __future__ import annotations

import io
import math
from collections import defaultdict

import mido

from . import instruments as I
from .model import KeySig, Note, Score, Track
from .theory import detect_key

PPQ = 480

# ----------------------------------------------------------------------------- MIDI


def to_midi(score: Score, include_muted: bool = False) -> bytes:
    mid = mido.MidiFile(ticks_per_beat=PPQ, type=1)
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("track_name", name=score.title, time=0))
    meta.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(score.tempo), time=0))
    num, den = score.timeSignature
    meta.append(mido.MetaMessage("time_signature", numerator=num, denominator=den, time=0))
    try:
        from .theory import pc_name

        kname = pc_name(score.key.tonic, score.key) + ("m" if score.key.mode == "minor" else "")
        meta.append(mido.MetaMessage("key_signature", key=kname, time=0))
    except Exception:
        pass
    for c in score.chords:  # chord symbols as markers - most DAWs display these
        meta.append(mido.MetaMessage("marker", text=c.symbol, time=int(round(c.start * PPQ))))
    _absolute_to_delta(meta)
    mid.tracks.append(meta)

    channel = 0
    for tr in score.tracks:
        if tr.muted and not include_muted:
            continue
        inst = I.get(tr.instrument)
        if inst.program < 0:
            ch = 9
        else:
            ch = channel
            channel += 1
            if channel == 9:
                channel += 1
            if channel > 15:
                channel = 10
        t = mido.MidiTrack()
        t.append(mido.MetaMessage("track_name", name=tr.name, time=0))
        if ch != 9:
            t.append(mido.Message("program_change", program=inst.program, channel=ch, time=0))
        t.append(mido.Message("control_change", control=7, value=int(tr.volume * 127), channel=ch, time=0))
        t.append(mido.Message("control_change", control=10, value=int((tr.pan + 1) * 63.5), channel=ch, time=0))
        events = []
        for n in tr.notes:
            on = int(round(n.start * PPQ))
            off = int(round((n.start + n.duration) * PPQ))
            events.append((off, 0, mido.Message("note_off", note=n.pitch, velocity=0, channel=ch)))
            events.append((on, 1, mido.Message("note_on", note=n.pitch, velocity=n.velocity, channel=ch)))
        events.sort(key=lambda e: (e[0], e[1]))
        last = 0
        for tick, _, msg in events:
            msg.time = tick - last
            last = tick
            t.append(msg)
        mid.tracks.append(t)
    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()


def _absolute_to_delta(track: mido.MidiTrack) -> None:
    msgs = sorted(track, key=lambda m: m.time)
    last = 0
    track.clear()
    for m in msgs:
        t = m.time
        track.append(m.copy(time=t - last))
        last = t


def from_midi(data: bytes) -> Score:
    mid = mido.MidiFile(file=io.BytesIO(data))
    tpb = mid.ticks_per_beat
    tempo, ts = 120.0, (4, 4)
    tracks: list[Track] = []
    for ti, tr in enumerate(mid.tracks):
        tick = 0
        name = f"Track {ti + 1}"
        on: dict[tuple[int, int], tuple[int, int]] = {}
        notes_by_ch: dict[int, list[Note]] = defaultdict(list)
        program: dict[int, int] = {}
        for msg in tr:
            tick += msg.time
            if msg.type == "set_tempo" and tempo == 120.0:
                tempo = round(mido.tempo2bpm(msg.tempo), 2)
            elif msg.type == "time_signature":
                ts = (msg.numerator, msg.denominator)
            elif msg.type == "track_name":
                name = msg.name or name
            elif msg.type == "program_change":
                program[msg.channel] = msg.program
            elif msg.type == "note_on" and msg.velocity > 0:
                on[(msg.channel, msg.note)] = (tick, msg.velocity)
            elif msg.type in ("note_off", "note_on"):
                k = (msg.channel, msg.note)
                if k in on:
                    st, vel = on.pop(k)
                    if tick > st:
                        notes_by_ch[msg.channel].append(Note(pitch=msg.note, start=st / tpb, duration=(tick - st) / tpb, velocity=vel))
        for ch, notes in notes_by_ch.items():
            inst = "drums" if ch == 9 else _instrument_for_program(program.get(ch, 0))
            tracks.append(Track(id=f"imp{len(tracks)}", name=name, instrument=inst, role="drums" if ch == 9 else "other",
                                notes=sorted(notes, key=lambda n: (n.start, n.pitch))))
    sc = Score(title="Imported MIDI", tempo=tempo, timeSignature=ts, tracks=tracks)
    _pick_melody(sc)
    return sc


def _instrument_for_program(prog: int) -> str:
    best = "piano"
    for inst in I.CATALOG.values():
        if inst.program == prog:
            return inst.id
    return best


def _pick_melody(sc: Score) -> None:
    """Mark the most melody-like track (high, mostly monophonic) as the melody."""
    best, best_score = None, -1e9
    for t in sc.tracks:
        if t.role == "drums" or not t.notes:
            continue
        mean = sum(n.pitch for n in t.notes) / len(t.notes)
        starts = defaultdict(int)
        for n in t.notes:
            starts[n.start] += 1
        mono = sum(1 for v in starts.values() if v == 1) / len(starts)
        s = mean * 0.1 + mono * 5 + min(len(t.notes), 64) * 0.02
        if s > best_score:
            best, best_score = t, s
    if best:
        best.role = "melody"
    if sc.tracks:
        allnotes = [n for t in sc.tracks if t.role != "drums" for n in t.notes]
        sc.key = detect_key(best.notes if best else allnotes)


# ----------------------------------------------------------------------------- MusicXML


def _fix_overlaps(notes: list[Note]) -> list[list[Note]]:
    """Group notes into chords (same start) and trim overlaps so the line is notatable."""
    groups: dict[float, list[Note]] = defaultdict(list)
    for n in notes:
        groups[round(n.start * 16) / 16].append(n)
    starts = sorted(groups)
    out = []
    for i, s in enumerate(starts):
        g = groups[s]
        dur = max(n.duration for n in g)
        if i + 1 < len(starts):
            dur = min(dur, starts[i + 1] - s)
        dur = max(0.0625, round(dur * 16) / 16)
        out.append([Note(pitch=n.pitch, start=s, duration=dur, velocity=n.velocity) for n in g])
    return out


DRUM_DISPLAY = {35: ("F", 4), 36: ("F", 4), 38: ("C", 5), 40: ("C", 5), 37: ("C", 5), 42: ("G", 5), 44: ("D", 4),
                46: ("G", 5), 49: ("A", 5), 57: ("A", 5), 51: ("F", 5), 41: ("A", 4), 43: ("A", 4), 45: ("D", 5),
                47: ("D", 5), 48: ("E", 5), 50: ("E", 5)}


def to_musicxml(score: Score, include_muted: bool = False) -> str:
    from music21 import chord as m21chord
    from music21 import clef, harmony, key, meter, metadata, note, stream, tempo
    from music21 import instrument as m21inst

    s = stream.Score()
    s.insert(0, metadata.Metadata())
    s.metadata.title = score.title
    num, den = score.timeSignature
    bpb = score.beats_per_bar
    total = max(score.end_beat(), bpb)
    total = math.ceil(total / bpb) * bpb
    sharps = _key_sharps(score.key)
    first = True
    for tr in score.tracks:
        if tr.muted and not include_muted:
            continue
        if not tr.notes:
            continue
        inst = I.get(tr.instrument)
        p = stream.Part()
        p.id = tr.id
        mi = m21inst.Instrument()
        mi.partName = tr.name
        mi.partAbbreviation = tr.name[:6]
        if inst.program >= 0:
            mi.midiProgram = inst.program
        p.insert(0, mi)
        is_drums = inst.program < 0
        if is_drums:
            p.insert(0, clef.PercussionClef())
        elif inst.clef == "bass":
            p.insert(0, clef.BassClef())
        elif inst.clef == "alto":
            p.insert(0, clef.AltoClef())
        elif inst.id in I.OCTAVE_TRANSPOSING:
            p.insert(0, clef.Treble8vbClef())
        else:
            # choose clef by register
            mean = sum(n.pitch for n in tr.notes) / len(tr.notes)
            p.insert(0, clef.BassClef() if mean < 57 else clef.TrebleClef())
        if not is_drums:
            p.insert(0, key.KeySignature(sharps))
        p.insert(0, meter.TimeSignature(f"{num}/{den}"))
        if first:
            p.insert(0, tempo.MetronomeMark(number=score.tempo))
            for c in score.chords:
                try:
                    cs = harmony.ChordSymbol(c.symbol.replace("b", "-") if len(c.symbol) > 1 and c.symbol[1] == "b" else c.symbol)
                    cs.writeAsChord = False
                    p.insert(c.start, cs)
                except Exception:
                    pass
        for g in _fix_overlaps(tr.notes):
            off = g[0].start
            d = g[0].duration
            if is_drums:
                pcs = sorted({DRUM_DISPLAY.get(n.pitch, ("C", 5)) for n in g})
                els = []
                for step, octv in pcs:
                    u = note.Unpitched(displayName=f"{step}{octv}")
                    if step in ("G", "A") and octv == 5:
                        u.notehead = "x"
                    els.append(u)
                from music21 import percussion

                el = els[0] if len(els) == 1 else percussion.PercussionChord(els)
            elif len(g) == 1:
                el = note.Note(_m21_pitch(g[0].pitch, score.key))
            else:
                el = m21chord.Chord([_m21_pitch(q, score.key) for q in sorted({n.pitch for n in g})])
            el.quarterLength = d
            p.insert(off, el)
        first = False
        p.makeRests(fillGaps=True, inPlace=True, refStreamOrTimeRange=(0, total))
        s.insert(0, p)
    if not s.parts:
        raise ValueError("Nothing to export yet.")
    s = s.makeNotation()
    from music21.musicxml.m21ToXml import GeneralObjectExporter

    return GeneralObjectExporter(s).parse().decode("utf-8")


def _m21_pitch(midi: int, k: KeySig):
    """Key-aware spelling (B-flat in F major, A-sharp in E major) with no explicit naturals."""
    from music21 import pitch

    from .theory import pc_name

    name = pc_name(midi % 12, k).replace("b", "-")
    return pitch.Pitch(f"{name}{midi // 12 - 1}")


def _key_sharps(k: KeySig) -> int:
    major_tonic = k.tonic if k.mode == "major" else (k.tonic + 3) % 12
    table = {0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1}
    return table[major_tonic]


def from_notation(data: bytes, filename: str) -> Score:
    """MusicXML / MXL / ABC / any music21-readable notation file."""
    from music21 import converter, tempo

    fmt = None
    low = filename.lower()
    if low.endswith(".abc"):
        fmt = "abc"
    elif low.endswith(".mxl"):
        fmt = "musicxml"
    try:
        if fmt == "abc" or (fmt is None and not low.endswith((".xml", ".musicxml", ".mxl"))):
            parsed = converter.parse(data.decode("utf-8", errors="replace"), format=fmt or "abc")
        else:
            parsed = converter.parse(data, format="musicxml")
    except Exception as e:  # pragma: no cover - depends on music21 parsing
        raise ValueError(f"Couldn't read notation file: {e}")
    return _score_from_m21(parsed)


def from_abc_text(text: str) -> Score:
    from music21 import converter

    if "X:" not in text:
        text = "X:1\nT:Untitled\nM:4/4\nL:1/8\nK:C\n" + text
    return _score_from_m21(converter.parse(text, format="abc"))


def _score_from_m21(parsed) -> Score:
    from music21 import meter, tempo

    bpm = 100.0
    mm = list(parsed.recurse().getElementsByClass(tempo.MetronomeMark))
    if mm and mm[0].number:
        bpm = float(mm[0].getQuarterBPM() or mm[0].number)
    ts = (4, 4)
    tss = list(parsed.recurse().getElementsByClass(meter.TimeSignature))
    if tss:
        ts = (tss[0].numerator, tss[0].denominator)
    parts = list(parsed.parts) if hasattr(parsed, "parts") and parsed.parts else [parsed]
    tracks = []
    for i, part in enumerate(parts):
        notes = []
        for el in part.stripTies().flatten().notes:
            off = float(el.offset)
            ql = float(el.quarterLength) or 0.25
            if type(el).__name__ in ("Unpitched", "PercussionChord"):
                continue
            if el.isChord:
                for p in el.pitches:
                    notes.append(Note(pitch=p.midi, start=off, duration=ql, velocity=90))
            else:
                notes.append(Note(pitch=el.pitch.midi, start=off, duration=ql, velocity=90))
        merged = sorted(notes, key=lambda n: (n.start, n.pitch))
        name = getattr(part, "partName", None) or f"Part {i + 1}"
        if merged:
            tracks.append(Track(id=f"imp{i}", name=str(name), instrument="piano", notes=merged))
    sc = Score(title=str(parsed.metadata.title) if getattr(parsed, "metadata", None) and parsed.metadata.title else "Imported score",
               tempo=bpm, timeSignature=ts, tracks=tracks)
    _pick_melody(sc)
    return sc
