"""Music Composer - local web server.

Run:  .venv/bin/uvicorn app:app --port 8000   (from the backend/ folder)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from composer import ai, arranger, fileio, instruments, tabs, theory, transcribe
from composer.model import ChordEvent, KeySig, Note, Score

app = FastAPI(title="Music Composer")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(ValueError)
async def value_error_handler(_, exc: ValueError):
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(ai.ClaudeError)
async def claude_error_handler(_, exc: ai.ClaudeError):
    return JSONResponse(status_code=502, content={"detail": str(exc)})


# ----------------------------------------------------------------------------- info


def _version() -> str:
    import subprocess

    vfile = Path(__file__).resolve().parent / "VERSION"  # written by the deployment
    if vfile.exists():
        return vfile.read_text().strip()
    try:
        out = subprocess.run(["git", "log", "-1", "--format=%h %cd", "--date=format:%b %d %H:%M"],
                             capture_output=True, text=True, timeout=5, cwd=Path(__file__).resolve().parent)
        return out.stdout.strip() or "dev"
    except Exception:
        return "dev"


VERSION = _version()


@app.get("/api/health")
def health():
    return {"ok": True, "claude": ai.available(), "version": VERSION}


@app.get("/api/styles")
def styles():
    return arranger.styles_json()


@app.get("/api/instruments")
def get_instruments():
    return instruments.catalog_json()


# ----------------------------------------------------------------------------- theory


class ScoreReq(BaseModel):
    score: Score


@app.post("/api/analyze")
def analyze(req: ScoreReq):
    mel = req.score.melody()
    key = theory.detect_key(mel.notes if mel else [], req.score.chords)
    return {"key": key, "keyName": theory.key_name(key)}


class HarmonizeReq(BaseModel):
    score: Score
    style: Optional[str] = None
    chordsPerBar: int = 1
    colorful: bool = True
    locked: dict[int, str] = {}


@app.post("/api/harmonize")
def harmonize(req: HarmonizeReq):
    sc = req.score
    mel = sc.melody()
    if not mel or not mel.notes:
        raise ValueError("Add a melody first, then I can suggest chords.")
    chords = theory.harmonize(mel.notes, sc.key, sc.beats_per_bar, req.style, req.chordsPerBar, locked=req.locked)
    if req.colorful:
        chords = theory.color_chords(chords, sc.key, req.style)
    romans = [theory.roman(theory.parse_chord(c.symbol), sc.key) for c in chords]
    return {"chords": chords, "romans": romans}


class ChordChartReq(BaseModel):
    text: str
    beatsPerBar: float = 4.0


@app.post("/api/chords/parse")
def parse_chords(req: ChordChartReq):
    return {"chords": theory.parse_chord_chart(req.text, req.beatsPerBar)}


# ----------------------------------------------------------------------------- arrange


class ArrangeReq(BaseModel):
    score: Score
    style: str = "cinematic_epic"
    passes: int = 1
    shape: Literal["build", "steady", "full"] = "build"
    intensity: Optional[list[float]] = None
    overrides: dict[str, str] = {}
    muted: list[str] = []


@app.post("/api/arrange")
def arrange(req: ArrangeReq):
    return arranger.arrange(req.score, req.style, req.passes, req.shape, req.intensity, req.overrides, req.muted)


class DirectReq(BaseModel):
    score: Score
    request: str
    style: Optional[str] = None
    passes: int = 1


@app.post("/api/ai/direct")
def ai_direct(req: DirectReq):
    sc = req.score.model_copy(deep=True)
    plan = ai.direct(sc, req.request, req.style, req.passes)
    bpb = sc.beats_per_bar
    if plan.get("tempo"):
        sc.tempo = float(plan["tempo"])
    if plan.get("melody"):
        mel = sc.melody()
        notes = [Note(pitch=int(n["pitch"]), start=float(n["start"]), duration=float(n["duration"]))
                 for n in plan["melody"] if n.get("duration", 0) > 0]
        if mel and notes:
            mel.notes = notes
    if plan.get("chords"):
        evs = sorted(plan["chords"], key=lambda c: ((c["bar"] - 1) * bpb + (c["beat"] - 1)))
        chords = []
        for i, c in enumerate(evs):
            start = (c["bar"] - 1) * bpb + (c["beat"] - 1)
            end = ((evs[i + 1]["bar"] - 1) * bpb + (evs[i + 1]["beat"] - 1)) if i + 1 < len(evs) else None
            try:
                theory.parse_chord(c["symbol"])
            except ValueError:
                continue
            chords.append(ChordEvent(symbol=c["symbol"], start=start, duration=(end - start) if end else bpb))
        if chords:
            mel = sc.melody()
            mel_end = max((n.start + n.duration for n in mel.notes), default=0) if mel else 0
            last = chords[-1]
            import math
            pass_end = max(math.ceil(mel_end / bpb - 1e-6) * bpb, last.start + bpb)
            last.duration = max(bpb if last.duration <= 0 else last.duration, pass_end - last.start)
            sc.chords = chords
    arranged = arranger.arrange(sc, plan["style"], plan["passes"], "build", plan.get("intensity"),
                                plan.get("instrument_overrides") or {}, plan.get("muted_parts") or [])
    return {"plan": plan, "score": arranged, "sketch": sc}


# ----------------------------------------------------------------------------- inputs


@app.post("/api/transcribe")
async def transcribe_audio(file: UploadFile = File(...), tempo: float = Form(90), mode: str = Form("melody"),
                           offset: float = Form(0.0), grid: float = Form(0.25), beatsPerBar: float = Form(4),
                           alignToStart: bool = Form(False), autotune: bool = Form(True)):
    data = await file.read()
    y = transcribe.load_audio(data)
    if mode == "chords":
        chords = transcribe.transcribe_chords(y, tempo, beatsPerBar, offset)
        return {"chords": chords, "notes": []}
    source = "guitar" if mode == "guitar" else "voice"
    notes, info = transcribe.transcribe_melody(y, tempo, offset, grid, source=source, align_to_start=alignToStart,
                                               snap_to_key=autotune)
    key = theory.detect_key(notes) if notes else KeySig()
    return {"notes": notes, "key": key, "keyName": theory.key_name(key), "info": info}


class TabReq(BaseModel):
    text: str
    beatsPerBar: float = 4.0


@app.post("/api/import/tab")
def import_tab(req: TabReq):
    res = tabs.parse_tab(req.text, req.beatsPerBar)
    melody = tabs.top_line([n.model_copy() for n in res.notes])
    key = theory.detect_key(res.notes) if res.notes else KeySig()
    chords = theory.chords_from_notes(res.notes, req.beatsPerBar, 1, key) if res.notes else []
    poly = len({n.start for n in res.notes}) < len(res.notes)
    return {"notes": res.notes, "melody": melody, "chords": chords, "key": key, "keyName": theory.key_name(key),
            "polyphonic": poly, "warnings": res.warnings}


@app.post("/api/import/file")
async def import_file(file: UploadFile = File(...)):
    data = await file.read()
    name = (file.filename or "").lower()
    if name.endswith((".mid", ".midi")):
        sc = fileio.from_midi(data)
    elif name.endswith((".xml", ".musicxml", ".mxl", ".abc")):
        sc = fileio.from_notation(data, name)
    elif name.endswith(".json"):
        sc = Score.model_validate(json.loads(data))
    else:
        raise ValueError("Supported files: MIDI (.mid), MusicXML (.musicxml/.xml/.mxl), ABC (.abc), project (.json)")
    mel = sc.melody()
    others = [n for t in sc.tracks if t is not mel and t.role != "drums" for n in t.notes]
    chords = theory.chords_from_notes(others, sc.beats_per_bar, 1, sc.key) if others else []
    return {"score": sc, "chords": chords, "keyName": theory.key_name(sc.key)}


class AbcReq(BaseModel):
    text: str


@app.post("/api/import/abc")
def import_abc(req: AbcReq):
    sc = fileio.from_abc_text(req.text)
    return {"score": sc, "keyName": theory.key_name(sc.key)}


# ----------------------------------------------------------------------------- exports


class ExportReq(BaseModel):
    score: Score
    includeMuted: bool = False


@app.post("/api/export/midi")
def export_midi(req: ExportReq):
    return Response(fileio.to_midi(req.score, req.includeMuted), media_type="audio/midi",
                    headers={"Content-Disposition": f'attachment; filename="{_safe(req.score.title)}.mid"'})


@app.post("/api/export/musicxml")
def export_musicxml(req: ExportReq):
    return Response(fileio.to_musicxml(req.score, req.includeMuted), media_type="application/vnd.recordare.musicxml+xml",
                    headers={"Content-Disposition": f'attachment; filename="{_safe(req.score.title)}.musicxml"'})


def _safe(name: str) -> str:
    return "".join(c for c in name if c.isalnum() or c in " -_").strip() or "score"


# ----------------------------------------------------------------------------- frontend

DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = DIST / path
        if path and f.is_file():
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
