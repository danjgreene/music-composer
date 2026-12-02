import io
import json
import os
import stat
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from composer import ai, arranger, fileio, instruments, tabs, theory, transcribe  # noqa: E402
from composer.model import KeySig, Note, Score, Track  # noqa: E402

# "Scarborough-ish" D-minor tune, 4 bars of 4/4
MEL = [(62, 1), (64, 1), (65, 1), (67, 1), (69, 2), (67, 1), (65, 1), (64, 2), (62, 1), (64, 1), (65, 1), (64, 1), (62, 2)]


def melody_notes():
    t, out = 0.0, []
    for p, d in MEL:
        out.append(Note(pitch=p, start=t, duration=d))
        t += d
    return out


def sketch(**kw):
    return Score(tempo=84, key=KeySig(tonic=2, mode="minor"),
                 tracks=[Track(id="melody", name="Melody", instrument="piano", role="melody", notes=melody_notes())], **kw)


# ----------------------------------------------------------------------------- theory


def test_parse_chords():
    assert theory.parse_chord("Am").pcs == [9, 0, 4]
    assert theory.parse_chord("Bbmaj7").pcs == [10, 2, 5, 9]
    assert theory.parse_chord("F#m7b5").quality == "m7b5"
    c = theory.parse_chord("C/E")
    assert c.bass_pc == 4 and c.root == 0
    assert theory.parse_chord("D5").pcs == [2, 9]
    assert theory.parse_chord("Esus").quality == "sus4"
    with pytest.raises(ValueError):
        theory.parse_chord("H7")


def test_chord_chart():
    ev = theory.parse_chord_chart("| Am | F G | % | E7 |", 4)
    assert [e.symbol for e in ev] == ["Am", "F", "G", "F", "G", "E7"]
    assert ev[1].start == 4 and ev[1].duration == 2 and ev[-1].start == 12
    ev = theory.parse_chord_chart("C G Am F", 3)
    assert [e.start for e in ev] == [0, 3, 6, 9]


def test_detect_key():
    k = theory.detect_key(melody_notes())
    assert (k.tonic, k.mode) == (2, "minor")
    cmaj = [Note(pitch=p, start=i, duration=1) for i, p in enumerate([60, 62, 64, 65, 67, 65, 64, 62, 60, 67, 64, 60])]
    k = theory.detect_key(cmaj)
    assert (k.tonic, k.mode) == (0, "major")


def test_detect_chord():
    w = [0.0] * 12
    for pc in (9, 0, 4):
        w[pc] = 1
    assert theory.detect_chord(w).symbol() == "Am"
    w = [0.0] * 12
    w[7], w[2] = 1, 0.8
    assert theory.detect_chord(w).symbol() == "G5"


def test_harmonize_fits_melody():
    key = KeySig(tonic=2, mode="minor")
    for style in ("cinematic_epic", "rock_70s", None):
        chords = theory.harmonize(melody_notes(), key, 4, style)
        assert len(chords) == 4
        assert theory.parse_chord(chords[0].symbol).root == 2  # starts on tonic
        assert theory.parse_chord(chords[-1].symbol).root == 2  # ends on tonic
        # strong-beat melody notes are chord tones
        for c in chords:
            n = next(n for n in melody_notes() if abs(n.start - c.start) < 1e-6)
            assert n.pitch % 12 in theory.parse_chord(c.symbol).pcs, (style, c.symbol, n.pitch)


def test_harmonize_locked():
    chords = theory.harmonize(melody_notes(), KeySig(tonic=2, mode="minor"), 4, None, locked={1: "Gm"})
    assert chords[1].symbol == "Gm"


# ----------------------------------------------------------------------------- arranger


@pytest.mark.parametrize("style", list(arranger.STYLES))
@pytest.mark.parametrize("passes", [1, 3])
def test_arrange_all_styles_in_range(style, passes):
    out = arranger.arrange(sketch(), style, passes)
    assert out.style == style
    assert len(out.tracks) >= 4
    bars = out.num_bars()
    assert bars == 4 * passes + arranger.STYLES[style].outro_bars
    for tr in out.tracks:
        inst = instruments.get(tr.instrument)
        for n in tr.notes:
            assert inst.low <= n.pitch <= inst.high, (tr.name, n.pitch)
            assert 1 <= n.velocity <= 127
            assert n.duration > 0
    # melody parts reproduce the tune's pitch classes
    mel_parts = [t for t in out.tracks if t.role == "melody" and t.id != "melody"]
    assert mel_parts
    pcs = [n.pitch % 12 for n in sorted(mel_parts[0].notes, key=lambda n: n.start)][:5]
    assert pcs == [p % 12 for p, _ in MEL[: len(pcs)]]


def test_pads_stay_below_melody():
    out = arranger.arrange(sketch(), "cinematic_emotional", 1, shape="full")
    strings = next(t for t in out.tracks if t.name == "Strings")
    for n in strings.notes:
        mel_lo = min((m.pitch for m in melody_notes() if m.start < n.start + n.duration and m.start + m.duration > n.start), default=127)
        assert n.pitch < mel_lo or n.start >= 16


def test_arrange_with_given_chords_and_intensity():
    sc = sketch(chords=theory.parse_chord_chart("Dm | Bb | C | Dm", 4))
    out = arranger.arrange(sc, "rock_80s_ballad", 2, intensity=[1, 1, 1, 1, 3, 3, 3, 3])
    assert [c.symbol for c in out.chords][:4] == ["Dm", "Bb", "C", "Dm"]
    drums = next(t for t in out.tracks if t.instrument == "drums")
    assert all(n.start >= 16 for n in drums.notes)  # drums only in the loud pass


def test_voice_leading_smooth():
    prev = None
    moves = []
    for sym in ["C", "Am", "F", "G", "C"]:
        v = arranger.voice_chord(theory.parse_chord(sym), 4, 48, 72, prev)
        if prev:
            moves.append(sum(abs(a - b) for a, b in zip(sorted(prev), v)))
        prev = v
    assert max(moves) <= 10


# ----------------------------------------------------------------------------- tabs

TAB = """
e|-------0-------|---------------|
B|-----1---1-----|-----0---0-----|
G|---0-------0---|---0-------0---|
D|---------------|---------------|
A|-3-------------|---------------|
E|---------------|-3-------------|
"""


def test_tab_parse():
    res = tabs.parse_tab(TAB, 4)
    assert res.strings == 6
    assert res.tuning == [64, 59, 55, 50, 45, 40]
    first = min(res.notes, key=lambda n: (n.start, n.pitch))
    assert first.pitch == 48 and first.start == 0  # C on A string fret 3
    starts = sorted({n.start for n in res.notes})
    assert starts[:4] == [0, 0.5, 1.0, 1.5]
    assert any(n.start >= 4 and n.pitch == 43 for n in res.notes)  # G in bar 2
    chords = theory.chords_from_notes(res.notes, 4)
    assert [c.symbol for c in chords] == ["C", "G"]


def test_tab_single_line_no_bars():
    res = tabs.parse_tab("e|--0--2--3--5--|", 4)
    assert [n.pitch for n in res.notes] == [64, 66, 67, 69]


# ----------------------------------------------------------------------------- transcription


def _synth(seq, tempo, sr=22050, gap=0.03):
    beat = 60 / tempo
    out = []
    for p, d in seq:
        f = 440 * 2 ** ((p - 69) / 12) * 2 ** (30 / 1200)  # 30 cents sharp, like a real hum
        n = int(d * beat * sr)
        t = np.arange(n) / sr
        tone = 0.5 * np.sin(2 * np.pi * f * t) + 0.2 * np.sin(4 * np.pi * f * t)
        env = np.minimum(1, np.minimum(t / 0.02, (n / sr - t) / 0.03))
        g = int(gap * sr)
        tone[-g:] = 0
        out.append(tone * env)
    return np.concatenate(out).astype("float32")


def test_transcribe_hum():
    y = _synth(MEL, 90)
    buf = io.BytesIO()
    sf.write(buf, y, 22050, format="WAV")
    loaded = transcribe.load_audio(buf.getvalue())
    notes, info = transcribe.transcribe_melody(loaded, 90)
    assert [n.pitch for n in notes] == [p for p, _ in MEL]
    assert abs(info["tuning_cents"] - 30) < 10
    starts = [n.start for n in notes]
    expected = np.cumsum([0] + [d for _, d in MEL[:-1]]).tolist()
    assert all(abs(a - b) <= 0.25 for a, b in zip(starts, expected))


def test_transcribe_chords():
    sr, tempo = 22050, 120
    sec = 4 * 60 / tempo
    t = np.arange(int(sec * sr)) / sr
    def chord(pitches):
        return sum(np.sin(2 * np.pi * 440 * 2 ** ((p - 69) / 12) * t) for p in pitches) / len(pitches)
    y = np.concatenate([chord([57, 60, 64, 69]), chord([53, 57, 60, 65]), chord([48, 52, 55, 60]), chord([55, 59, 62, 67])]).astype("float32")
    ev = transcribe.transcribe_chords(y, tempo, 4)
    assert [e.symbol for e in ev] == ["Am", "F", "C", "G"]


# ----------------------------------------------------------------------------- file io


def test_midi_roundtrip():
    out = arranger.arrange(sketch(), "rock_70s", 1)
    data = fileio.to_midi(out)
    back = fileio.from_midi(data)
    assert back.tempo == pytest.approx(84, abs=0.1)
    names = {t.name for t in back.tracks}
    assert "Lead Guitar" in names and "Drums" in names
    lead = next(t for t in back.tracks if t.name == "Lead Guitar")
    orig = next(t for t in out.tracks if t.name == "Lead Guitar")
    assert [n.pitch for n in lead.notes] == [n.pitch for n in orig.notes]


def test_musicxml_export_and_import():
    out = arranger.arrange(sketch(), "cinematic_epic", 1)
    xml = fileio.to_musicxml(out)
    assert "<score-partwise" in xml and "Violins (theme)" in xml
    back = fileio.from_notation(xml.encode(), "x.musicxml")
    assert len(back.tracks) >= 5


def test_abc_import():
    sc = fileio.from_abc_text("X:1\nT:Tune\nM:4/4\nL:1/4\nK:D\nD E F A | d2 A2 |")
    mel = sc.melody()
    assert [n.pitch for n in mel.notes][:5] == [62, 64, 66, 69, 74]


# ----------------------------------------------------------------------------- Claude


def test_ai_direct_with_fake_claude(tmp_path, monkeypatch):
    plan = {"explanation": "Darker.", "style": "cinematic_epic", "passes": 2,
            "chords": [{"bar": 1, "beat": 1, "symbol": "Dm"}, {"bar": 2, "beat": 1, "symbol": "Bb"},
                       {"bar": 3, "beat": 1, "symbol": "Gm"}, {"bar": 4, "beat": 1, "symbol": "Dm"}]}
    fake = tmp_path / "claude"
    (tmp_path / "out.json").write_text(json.dumps({"type": "result", "is_error": False, "result": "", "structured_output": plan}))
    fake.write_text(f"#!/bin/sh\ncat > /dev/null\ncat {tmp_path / 'out.json'}\n")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("CLAUDE_BIN", str(fake))
    from fastapi.testclient import TestClient
    import app as webapp

    client = TestClient(webapp.app)
    assert client.get("/api/health").json()["claude"] is True
    r = client.post("/api/ai/direct", json={"score": sketch().model_dump(), "request": "make it darker"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["plan"]["explanation"] == "Darker."
    assert [c["symbol"] for c in body["score"]["chords"]][:4] == ["Dm", "Bb", "Gm", "Dm"]


def test_ai_text_result_parsing(tmp_path, monkeypatch):
    fake = tmp_path / "claude"
    inner = json.dumps({"explanation": "x", "style": "rock_70s", "passes": 9})
    (tmp_path / "out.json").write_text(json.dumps({"result": "```json\n" + inner + "\n```"}))
    fake.write_text(f"#!/bin/sh\ncat > /dev/null\ncat {tmp_path / 'out.json'}\n")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("CLAUDE_BIN", str(fake))
    plan = ai.direct(sketch(), "rock it", None, 1)
    assert plan["style"] == "rock_70s" and plan["passes"] == 4


# ----------------------------------------------------------------------------- API


def test_api_endpoints():
    from fastapi.testclient import TestClient
    import app as webapp

    c = TestClient(webapp.app)
    assert len(c.get("/api/styles").json()) == len(arranger.STYLES)
    sc = sketch().model_dump()
    r = c.post("/api/harmonize", json={"score": sc, "style": "cinematic_epic"})
    assert r.status_code == 200 and len(r.json()["chords"]) == 4
    r = c.post("/api/arrange", json={"score": sc, "style": "hybrid_rock_orchestra", "passes": 2})
    assert r.status_code == 200
    arranged = r.json()
    r = c.post("/api/export/midi", json={"score": arranged})
    assert r.content[:4] == b"MThd"
    r = c.post("/api/export/musicxml", json={"score": arranged})
    assert b"score-partwise" in r.content
    r = c.post("/api/import/tab", json={"text": TAB})
    assert [x["symbol"] for x in r.json()["chords"]] == ["C", "G"]
    r = c.post("/api/import/file", files={"file": ("a.mid", fileio.to_midi(Score.model_validate(arranged)), "audio/midi")})
    assert r.status_code == 200
    r = c.post("/api/chords/parse", json={"text": "| Am | Xq |"})
    assert r.status_code == 400
    y = _synth(MEL[:4], 100)
    buf = io.BytesIO()
    sf.write(buf, y, 22050, format="WAV")
    r = c.post("/api/transcribe", files={"file": ("hum.wav", buf.getvalue(), "audio/wav")}, data={"tempo": "100"})
    assert [n["pitch"] for n in r.json()["notes"]] == [62, 64, 65, 67]


def _pluck(seq, tempo, sr=22050, ring=1.6):
    """Karplus-Strong plucked string: sharp attack, natural decay, previous notes keep ringing."""
    rng = np.random.default_rng(7)
    beat = 60 / tempo
    total = int((sum(d for _, d in seq) * beat + ring + 0.5) * sr)
    out = np.zeros(total, dtype="float64")
    t = int(0.3 * sr)
    for p, d in seq:
        f = 440 * 2 ** ((p - 69) / 12)
        period = int(round(sr / f))
        n = int(ring * sr)
        buf = rng.uniform(-1, 1, period)
        y = np.empty(n)
        for i in range(n):
            y[i] = buf[i % period]
            buf[i % period] = 0.996 * 0.5 * (buf[i % period] + buf[(i + 1) % period])
        # the next note on the same string mutes this one; different strings ring on (here: half level)
        cut = int(d * beat * sr)
        fade = min(n - cut, int(0.03 * sr))
        if fade > 0:
            y[cut:cut + fade] *= np.linspace(1, 0.25, fade)
            y[cut + fade:] *= 0.25
        out[t:t + n] += y[: total - t]
        t += int(d * beat * sr)
    return (out / np.max(np.abs(out)) * 0.8).astype("float32")


GUITAR_LINE = [(64, 0.5), (67, 0.5), (69, 1), (69, 0.5), (67, 0.5), (64, 1), (62, 0.5), (64, 0.5), (59, 1), (57, 2)]


def test_transcribe_guitar_melody():
    y = _pluck(GUITAR_LINE, 100)
    notes, _ = transcribe.transcribe_melody(y, 100, source="guitar", align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in GUITAR_LINE]  # incl. the repeated A
    expected = np.cumsum([0] + [d for _, d in GUITAR_LINE[:-1]]).tolist()
    assert all(abs(n.start - e) <= 0.25 for n, e in zip(notes, expected))


@pytest.mark.parametrize("line,tempo", [
    ([(64, .25), (66, .25), (67, .25), (69, .25), (71, .5), (69, .5), (67, .25), (66, .25), (64, 1)], 110),  # fast run
    ([(69, .25)] * 4 + [(67, .5), (67, .5), (64, 1)], 100),  # repeated picking
    ([(76, .5), (79, .5), (81, .5), (84, .5), (88, 1)], 100),  # high up the neck
])
def test_guitar_passages(line, tempo):
    notes, _ = transcribe.transcribe_melody(_pluck(line, tempo), tempo, source="guitar", align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in line]


def test_guitar_low_notes():
    line = [(40, 1), (43, 1), (45, 1), (47, 1)]  # low E string area
    notes, _ = transcribe.transcribe_melody(_pluck(line, 90), 90, source="guitar", align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in line]


def _hum(seq, tempo, sr=22050, detune=None, seed=3):
    """A realistic hum: vibrato, a scoop up into each note, breathy noise, some notes sung off-pitch."""
    rng = np.random.default_rng(seed)
    beat = 60 / tempo
    detune = detune or {}
    out = [np.zeros(int(0.2 * sr))]
    for k, (p, d) in enumerate(seq):
        n = int(d * beat * sr)
        t = np.arange(n) / sr
        cents = detune.get(k, 0) + 35 * np.sin(2 * np.pi * 5.5 * t) - 90 * np.exp(-t / 0.035)  # vibrato + scoop
        f = 440 * 2 ** ((p - 69 + cents / 100) / 12)
        phase = 2 * np.pi * np.cumsum(f) / sr
        tone = 0.5 * np.sin(phase) + 0.25 * np.sin(2 * phase) + 0.1 * np.sin(3 * phase)
        env = np.minimum(1, np.minimum(t / 0.03, (n / sr - t) / 0.05)).clip(0)
        g = int(0.04 * sr)
        tone[-g:] = 0
        out.append(tone * env + rng.normal(0, 0.01, n))
    return np.concatenate(out).astype("float32")


def test_realistic_hum_not_fragmented_and_autotuned():
    seq = [(67, 1), (69, 0.5), (71, 0.5), (72, 1), (71, 1), (69, 2), (67, 1), (64, 1), (67, 2)]  # G major-ish
    # sung ~60 cents off on three notes: without auto-tune these round to the wrong semitone
    y = _hum(seq, 90, detune={1: -62, 3: 60, 6: 58})
    notes, info = transcribe.transcribe_melody(y, 90, align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in seq]
    assert info["snapped"] >= 1


def test_guitar_never_autotuned():
    line = [(64, 1), (66, 1), (68, 1), (69, 1)]  # E F# G# A: in tune, frets don't need auto-tune
    notes, _ = transcribe.transcribe_melody(_pluck(line, 90), 90, source="guitar", align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in line]


def test_without_autotune_offpitch_notes_are_wrong():
    seq = [(67, 1), (69, 0.5), (71, 0.5), (72, 1), (71, 1), (69, 2), (67, 1), (64, 1), (67, 2)]
    y = _hum(seq, 90, detune={1: -62, 3: 60, 6: 58})
    notes, _ = transcribe.transcribe_melody(y, 90, align_to_start=True, snap_to_key=False)
    assert [n.pitch for n in notes] != [p for p, _ in seq]


# ----------------------------------------------------------------------------- rhythm detail


def test_quantize_onsets_dotted_vs_straight():
    subdivs, pen = transcribe.rhythm_options(0)
    # dotted 8th + 16th, sung a little loose
    assert transcribe.quantize_onsets([0.02, 0.71, 1.04, 1.77], subdivs, pen) == [0, 0.75, 1, 1.75]
    # straight 8ths, also loose: must stay 8ths, not turn into 16ths
    assert transcribe.quantize_onsets([0.03, 0.56, 0.97, 1.45], subdivs, pen) == [0, 0.5, 1, 1.5]
    # a fast 16th run
    assert transcribe.quantize_onsets([0, 0.27, 0.49, 0.74], subdivs, pen) == [0, 0.25, 0.5, 0.75]
    # simple mode keeps everything on 8ths
    s2, p2 = transcribe.rhythm_options(0.5)
    assert transcribe.quantize_onsets([0, 0.71], s2, p2) == [0, 0.5]
    # swing mode finds the triplet
    s3, p3 = transcribe.rhythm_options(1 / 3)
    out = transcribe.quantize_onsets([0, 0.68, 1.0, 1.66], s3, p3)
    assert abs(out[1] - 2 / 3) < 1e-6 and abs(out[3] - 5 / 3) < 1e-6


def test_hummed_dotted_rhythm():
    seq = [(67, 0.75), (69, 0.25), (71, 0.75), (72, 0.25), (74, 0.75), (72, 0.25), (71, 2)]
    notes, _ = transcribe.transcribe_melody(_hum(seq, 80), 80, grid=0, align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in seq]
    assert [n.duration for n in notes[:-1]] == [d for _, d in seq[:-1]]


def test_hummed_straight_eighths_stay_even():
    seq = [(67, 0.5), (69, 0.5), (71, 0.5), (72, 0.5), (74, 0.5), (72, 0.5), (71, 2)]
    notes, _ = transcribe.transcribe_melody(_hum(seq, 90), 90, grid=0, align_to_start=True)
    assert [n.pitch for n in notes] == [p for p, _ in seq]
    assert [n.duration for n in notes[:-1]] == [d for _, d in seq[:-1]]
