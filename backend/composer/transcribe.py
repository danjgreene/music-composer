"""Audio -> notes.

* Melody mode (humming, singing, whistling, single-note guitar): pYIN pitch
  tracking, note segmentation, tuning correction and rhythmic quantization.
* Chord mode (strummed guitar, piano chords): beat-synchronous chroma matched
  against chord templates.
"""

from __future__ import annotations

import io
import math
import os
import shutil
import subprocess
import tempfile

import numpy as np

from .model import ChordEvent, Note
from .theory import detect_chord

SR = 22050
HOP = 256


def load_audio(data: bytes) -> np.ndarray:
    """Decode audio bytes (wav/flac/ogg natively; mp3/m4a/webm via ffmpeg)."""
    import soundfile as sf

    try:
        y, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        y = y.mean(axis=1)
    except Exception:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise ValueError("Couldn't read this audio format. Use WAV, or install ffmpeg for MP3/M4A.")
        # delete=False so ffmpeg can open the file on Windows too
        f = tempfile.NamedTemporaryFile(suffix=".bin", delete=False)
        try:
            f.write(data)
            f.close()
            out = subprocess.run([ffmpeg, "-v", "quiet", "-i", f.name, "-ac", "1", "-ar", str(SR), "-f", "wav", "-"],
                                 capture_output=True, check=True).stdout
        finally:
            os.unlink(f.name)
        y, sr = sf.read(io.BytesIO(out), dtype="float32")
    if sr != SR:
        import librosa

        y = librosa.resample(y, orig_sr=sr, target_sr=SR)
    peak = float(np.max(np.abs(y))) if len(y) else 0.0
    if peak > 0:
        y = y / peak * 0.9
    return y


def _energy_jump(rms: np.ndarray, i: int, back: int = 3, ratio: float = 1.15) -> bool:
    """True if loudness rises around frame i (a real attack, not a decay artefact)."""
    before = float(np.min(rms[max(0, i - back): i + 1])) if i > 0 else 0.0
    after = float(np.max(rms[i: i + 5])) if i < len(rms) else 0.0
    return after > before * ratio + 1e-6


# Per-source tuning of the detector.
#  voice:  smooth, sustained pitch; notes mostly separated by pitch changes or breaths.
#  guitar: plucked notes with a sharp attack and a long decay that rings into the next
#          note; every pick attack starts a new note, even on the same pitch.
SOURCES = {
    "voice": {"fmin": "C2", "fmax": "C6", "gate": 0.12, "prob": 0.25, "reattack_sec": 0.18,
              "onset_delta": 0.12, "pitch_window_sec": 10.0, "change": 0.75, "stable_sec": 0.08,
              "min_note_sec": 0.12},
    "guitar": {"fmin": "D2", "fmax": "A6", "gate": 0.04, "prob": 0.0, "reattack_sec": 0.05,
               "onset_delta": 0.05, "pitch_window_sec": 0.25, "change": 0.7, "stable_sec": 0.035,
               "min_note_sec": 0.06},
}


def transcribe_melody(y: np.ndarray, tempo: float, offset_sec: float = 0.0, grid: float = 0.25,
                      source: str = "voice", align_to_start: bool = False,
                      snap_to_key: bool = True) -> tuple[list[Note], dict]:
    """Return quantized melody notes (beats) and some diagnostics.

    snap_to_key ("auto-tune"): notes that land between scale notes are pulled to the
    nearest note of the detected key, so slightly off-pitch singing still reads right.

    `source` is "voice" (humming/singing/whistling) or "guitar" (single-note lines).
    """
    import librosa

    cfg = SOURCES.get(source, SOURCES["voice"])
    fmin, fmax = cfg["fmin"], cfg["fmax"]

    if offset_sec > 0:
        y = y[int(offset_sec * SR):]
    if len(y) < SR * 0.2:
        return [], {"reason": "recording too short"}
    f0, voiced, prob = librosa.pyin(y, fmin=librosa.note_to_hz(fmin), fmax=librosa.note_to_hz(fmax),
                                    sr=SR, frame_length=2048, hop_length=HOP)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
    n = min(len(f0), len(rms))
    f0, voiced, prob, rms = f0[:n], voiced[:n], prob[:n], rms[:n]
    gate = max(0.01, float(np.percentile(rms, 95)) * cfg["gate"])
    midi = np.full(n, np.nan)
    ok = voiced & (prob > cfg["prob"]) & (rms > gate) & ~np.isnan(f0)
    midi[ok] = librosa.hz_to_midi(f0[ok])

    # Global tuning offset (people rarely hum at A=440)
    vals = midi[~np.isnan(midi)]
    if len(vals) == 0:
        return [], {"reason": "no pitched sound detected"}
    frac = vals - np.round(vals)
    tuning = float(np.angle(np.mean(np.exp(2j * np.pi * frac))) / (2 * np.pi))
    midi = midi - tuning

    # Smooth pitch track with a median filter
    sm = midi.copy()
    half = 4 if source == "voice" else 2
    for i in range(n):
        w = midi[max(0, i - half): i + half + 1]
        w = w[~np.isnan(w)]
        sm[i] = np.median(w) if len(w) and not np.isnan(midi[i]) else np.nan

    # Segment: new note when unvoiced gap or stable pitch change, or a re-attack (energy jump)
    frame_t = HOP / SR
    onset_env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)[:n]
    onset_frames = set(librosa.onset.onset_detect(onset_envelope=onset_env, sr=SR, hop_length=HOP,
                                                  backtrack=source == "guitar", delta=cfg["onset_delta"]).tolist())
    if source == "guitar":
        # backtracking can land a frame early; accept an onset within +-2 frames
        onset_frames |= {f + d for f in list(onset_frames) for d in (1, 2)}
    segments: list[tuple[int, int]] = []
    attacked: set[int] = set()  # segment starts caused by a new attack
    start = None
    cur = None
    for i in range(n):
        p = sm[i]
        if np.isnan(p):
            if start is not None:
                segments.append((start, i))
                start = None
            continue
        if start is None:
            start, cur = i, p
            # a note that starts right after a pick attack (pYIN is often unvoiced during the attack noise)
            if any(f in onset_frames for f in range(i - 8, i + 3)) and _energy_jump(rms, i, back=10):
                attacked.add(i)
            continue
        seg_med = np.nanmedian(sm[start:i])
        stable = max(3, int(cfg["stable_sec"] / frame_t))
        changed = abs(p - seg_med) > cfg["change"] and i + stable - 1 < n and all(
            not np.isnan(sm[j]) and abs(sm[j] - seg_med) > cfg["change"] and abs(sm[j] - p) < 0.6
            for j in range(i, min(n, i + stable)))
        reattack = (i in onset_frames and i - start > int(cfg["reattack_sec"] / frame_t)
                    and _energy_jump(rms, i, ratio=1.15 if source == "guitar" else 1.5))
        if changed or reattack:
            segments.append((start, i))
            start = i
            if reattack:
                attacked.add(i)
    if start is not None:
        segments.append((start, n))

    beat_sec = 60.0 / tempo
    raw: list[tuple[float, float, int, float]] = []
    min_frames = max(2, int(0.06 / frame_t))
    for a, b in segments:
        if b - a < min_frames:
            continue
        # Judge pitch near the attack: a decaying string drifts and picks up sympathetic ringing
        wa = a + (2 if b - a > 6 else 0)
        wb = min(b, a + max(3, int(cfg["pitch_window_sec"] / frame_t)))
        win = sm[wa:wb]
        win = win[~np.isnan(win)]
        fpitch = float(np.median(win)) if len(win) else float(np.nanmedian(sm[a:b]))
        loud = float(np.max(rms[a:b]))
        raw.append((a * frame_t, b * frame_t, fpitch, loud, a in attacked))
    if not raw:
        return [], {"reason": "no stable notes found"}

    # Voice: absorb very short blips (scoops into a note, vibrato glitches) into a neighbour
    if source == "voice":
        raw = _absorb_blips(raw, cfg["min_note_sec"])
    raw = [(s, e, int(round(fp)), l, hit, fp) for s, e, fp, l, hit in raw]

    # Merge adjacent fragments of the same pitch separated by tiny gaps
    merged: list[list] = []
    for s, e, p, l, hit, fp in raw:
        # same pitch with no new attack = the same note (for guitar, its ringing tail)
        max_gap = 0.5 if source == "guitar" else 0.06
        if merged and merged[-1][2] == p and s - merged[-1][1] < max_gap and not hit:
            merged[-1][1] = e
        elif source == "guitar" and merged and not hit and l < 0.3 * merged[-1][3]:
            continue  # faint pitch wobble in a decaying string, not a new note (hammer-ons stay loud)
        else:
            merged.append([s, e, p, l, fp])

    snapped = 0
    if snap_to_key and source == "voice" and len(merged) >= 3:
        merged, snapped = _snap_to_key(merged)

    shift = merged[0][0] if align_to_start else 0.0
    max_loud = max(m[3] for m in merged) or 1.0
    subdivs, _pen = rhythm_options(grid)
    starts = quantize_onsets([(m[0] - shift) / beat_sec for m in merged], subdivs, _pen)
    cells = sorted({1 / d for d in subdivs})
    notes: list[Note] = []
    for (s, e, p, l, _fp), sb in zip(merged, starts):
        end_raw = (e - shift) / beat_sec
        # end on whichever allowed grid point is nearest (8ths/16ths, or triplets when allowed)
        eb = min((round((end_raw - sb) / c) * c + sb for c in cells), key=lambda x: abs(x - end_raw))
        if eb <= sb + 1e-6:
            eb = sb + cells[0]
        if notes and sb < notes[-1].start + notes[-1].duration:
            if sb <= notes[-1].start + 1e-6:
                continue
            notes[-1].duration = sb - notes[-1].start
        vel = int(60 + 50 * (l / max_loud))
        notes.append(Note(pitch=max(0, min(127, p)), start=max(0.0, sb), duration=eb - sb, velocity=vel))
    # Close short gaps (legato): people breathe or let go a little early; that isn't a written rest
    for a, b in zip(notes, notes[1:]):
        gap = b.start - (a.start + a.duration)
        if 0 < gap <= max(grid, 0.5) + 1e-6:
            a.duration += gap
    # Voice: after quantizing, fold any leftover 1-grid blips into the previous note of the same pitch region
    return notes, {"tuning_cents": round(tuning * 100), "segments": len(segments), "snapped": snapped}


def rhythm_options(grid: float) -> tuple[tuple[int, ...], dict[int, float]]:
    """Which beat subdivisions the rhythm detector may use, and how much it prefers simpler ones.

    grid 0.5   -> "simple": quarters and 8ths only
    grid 1/3   -> "swing / triplets": also 8th triplets
    grid <=1/8 -> "very detailed": also 32nds
    otherwise  -> "automatic": quarters, 8ths and 16ths (so dotted-8th + 16th comes out right)
    """
    if grid >= 0.5 - 1e-6:
        return (1, 2), {1: 0.0, 2: 0.04}
    if abs(grid - 1 / 3) < 0.02:
        return (1, 2, 3, 4), {1: 0.0, 2: 0.04, 3: 0.05, 4: 0.09}
    if 0 < grid <= 0.125 + 1e-6:
        return (1, 2, 4, 8), {1: 0.0, 2: 0.04, 4: 0.09, 8: 0.16}
    return (1, 2, 4), {1: 0.0, 2: 0.04, 4: 0.09}


def quantize_onsets(onsets: list[float], subdivs: tuple[int, ...], penalty: dict[int, float]) -> list[float]:
    """Snap note starts (in beats) beat by beat.

    For every beat, try each allowed subdivision (whole beat, 8ths, 16ths, triplets…) and keep
    the one that fits the played timing best, with a small penalty for busier rhythms. A late
    second note (e.g. at 0.72 of the beat) becomes a 16th after a dotted 8th instead of being
    forced onto the nearest 8th.
    """
    out = list(onsets)
    groups: dict[int, list[int]] = {}
    for i, t in enumerate(onsets):
        groups.setdefault(int(math.floor(t + 0.12)), []).append(i)
    for k, idx in groups.items():
        best: tuple[float, list[float]] | None = None
        for d in subdivs:
            snapped = [k + round((onsets[i] - k) * d) / d for i in idx]
            cost = sum(abs(onsets[i] - s) for i, s in zip(idx, snapped)) + penalty[d]
            cost += 1.0 * (len(snapped) - len({round(s, 6) for s in snapped}))  # two notes on one spot
            if best is None or cost < best[0] - 1e-9:
                best = (cost, snapped)
        assert best is not None
        for i, s in zip(idx, best[1]):
            out[i] = max(0.0, s)
    # never go backwards; a note landing on the previous one's spot is dropped by the caller
    for i in range(1, len(out)):
        out[i] = max(out[i], out[i - 1])
    return out


def _absorb_blips(raw: list, min_sec: float) -> list:
    """Merge segments shorter than min_sec into the adjacent segment closest in pitch."""
    items = [list(r) for r in raw]
    changed = True
    while changed and len(items) > 1:
        changed = False
        for i, (s, e, fp, l, hit) in enumerate(items):
            if e - s >= min_sec:
                continue
            cands = []
            if i > 0 and s - items[i - 1][1] < 0.08:
                cands.append((abs(items[i - 1][2] - fp), i - 1))
            if i + 1 < len(items) and items[i + 1][0] - e < 0.08:
                cands.append((abs(items[i + 1][2] - fp), i + 1))
            if not cands:
                if e - s < min_sec * 0.6:
                    items.pop(i)
                    changed = True
                    break
                continue
            _, j = min(cands)
            a, b = (j, i) if j < i else (i, j)
            keep = items[j]
            items[a] = [items[a][0], items[b][1], keep[2], max(items[a][3], items[b][3]), items[a][4]]
            items.pop(b)
            changed = True
            break
    return [tuple(x) for x in items]


def _snap_to_key(merged: list) -> tuple[list, int]:
    """Auto-tune: pull out-of-key notes to the nearest note of the detected key."""
    from .theory import detect_key, scale_pcs

    key = detect_key([Note(pitch=m[2], start=m[0], duration=max(0.01, m[1] - m[0])) for m in merged])
    allowed = set(scale_pcs(key))
    if key.mode == "minor":
        allowed.add((key.tonic + 11) % 12)  # raised 7th (harmonic minor) is common in tunes
    out, count = [], 0
    for s, e, p, l, fp in merged:
        # only move notes that were sung noticeably off-pitch; a clean chromatic note stays
        if p % 12 not in allowed and abs(fp - p) > 0.25:
            below = next(q for q in range(p, p - 3, -1) if q % 12 in allowed)
            above = next(q for q in range(p, p + 3) if q % 12 in allowed)
            p = below if abs(fp - below) <= abs(fp - above) else above
            count += 1
        out.append([s, e, p, l, fp])
    return out, count


def transcribe_chords(y: np.ndarray, tempo: float, beats_per_bar: float, offset_sec: float = 0.0,
                      chords_per_bar: int = 1) -> list[ChordEvent]:
    import librosa

    if offset_sec > 0:
        y = y[int(offset_sec * SR):]
    if len(y) < SR * 0.5:
        return []
    chroma = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=512)
    frame_t = 512 / SR
    seg_beats = beats_per_bar / chords_per_bar
    seg_sec = seg_beats * 60.0 / tempo
    nseg = int(math.ceil(len(y) / SR / seg_sec - 0.25))
    events: list[ChordEvent] = []
    for i in range(nseg):
        a, b = int(i * seg_sec / frame_t), int((i + 1) * seg_sec / frame_t)
        block = chroma[:, a:b]
        if block.size == 0:
            continue
        w = block.mean(axis=1)
        if float(w.max()) < 0.05:
            continue
        w = np.maximum(w - np.median(w), 0)
        ch = detect_chord(w.tolist())
        if ch is None:
            continue
        sym = ch.symbol()
        if events and events[-1].symbol == sym:
            events[-1].duration += seg_beats
        else:
            events.append(ChordEvent(symbol=sym, start=i * seg_beats, duration=seg_beats))
    return events
