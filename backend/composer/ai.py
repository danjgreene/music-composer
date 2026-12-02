"""Claude as your orchestrator / music director.

Runs through your local Claude Code login (the `claude` command), so it uses
your existing Anthropic account - no API key needed. Claude never writes raw
notes for the ensemble; it makes musical *decisions* (style, harmony,
dynamic arc, instrumentation, optional melody edits) as a structured plan, and
the rule-based arranger turns that plan into playable, in-range parts.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from typing import Any, Optional

from . import instruments as I
from .arranger import STYLES
from .model import Score
from .theory import key_name, note_name

PLAN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "explanation": {"type": "string", "description": "2-5 sentences to the composer about what you changed and why"},
        "style": {"type": "string", "enum": list(STYLES)},
        "passes": {"type": "integer", "minimum": 1, "maximum": 4},
        "tempo": {"type": "number"},
        "intensity": {"type": "array", "items": {"type": "number", "minimum": 1, "maximum": 3},
                      "description": "One value per bar for the whole arrangement (passes x bars per pass), 1=intimate 2=full 3=epic"},
        "chords": {"type": "array", "description": "Chord progression for ONE pass of the melody",
                   "items": {"type": "object", "properties": {
                       "bar": {"type": "integer", "minimum": 1}, "beat": {"type": "number", "minimum": 1},
                       "symbol": {"type": "string"}}, "required": ["bar", "beat", "symbol"]}},
        "instrument_overrides": {"type": "object", "additionalProperties": {"type": "string"},
                                 "description": "part name -> instrument id"},
        "muted_parts": {"type": "array", "items": {"type": "string"}},
        "melody": {"type": "array", "description": "ONLY if the composer asked to change/extend the melody: the complete new melody",
                   "items": {"type": "object", "properties": {
                       "pitch": {"type": "integer"}, "start": {"type": "number"}, "duration": {"type": "number"}},
                       "required": ["pitch", "start", "duration"]}},
    },
    "required": ["explanation", "style", "passes"],
}

SYSTEM_PROMPT = """You are a world-class film composer and orchestrator who also grew up playing 70s/80s/90s classic rock. \
You help a composer turn melodies they hum or play into beautifully orchestrated music.

You direct an arrangement engine. You do not write individual instrument notes; you decide:
- style: the ensemble/arranging template
- passes: how many times the melody is played (the engine builds intensity across passes; 3 passes = intro/build/climax)
- intensity: optional per-bar dynamic arc (1 intimate, 2 full, 3 epic) for the WHOLE arrangement
- chords: the harmony for one pass (chord symbols like Am, Fmaj7, Dsus4, C/E, Bb5, Gm(add9) is written Gmadd9)
- instrument_overrides / muted_parts: change or silence parts by their exact part names
- tempo: optional
- melody: only if explicitly asked to alter/extend the melody (MIDI pitches, beats = quarter notes from 0)

Good chords must support the melody: strong-beat melody notes should usually be chord tones. Use rich, idiomatic \
harmony for the chosen style (cinematic: modal mixture, bVI-bVII-i, i-VI-III-VII, sus/add9 colours, pedal points; \
classic rock: I-bVII-IV, power chords, mixolydian/aeolian moves, IV-I plagal). Keep the explanation short, warm and \
concrete (mention bars and instruments). Respond with JSON matching the schema only."""


def claude_path() -> Optional[str]:
    return os.environ.get("CLAUDE_BIN") or shutil.which("claude")


def available() -> bool:
    return claude_path() is not None


def describe(score: Score, style: Optional[str], passes: int) -> str:
    mel = score.melody()
    bpb = score.beats_per_bar
    lines = [f"Title: {score.title}", f"Key: {key_name(score.key)}", f"Tempo: {score.tempo} bpm",
             f"Time signature: {score.timeSignature[0]}/{score.timeSignature[1]}",
             f"Current style: {style or 'none'}; passes: {passes}"]
    if mel and mel.notes:
        notes = sorted(mel.notes, key=lambda n: n.start)
        bars: dict[int, list[str]] = {}
        for n in notes:
            b = int(n.start // bpb)
            beat = n.start - b * bpb + 1
            bars.setdefault(b, []).append(f"{note_name(n.pitch, score.key)}(midi {n.pitch}) @{beat:g} len {n.duration:g}")
        lines.append("Melody (one pass), by bar:")
        for b in sorted(bars):
            lines.append(f"  bar {b + 1}: " + ", ".join(bars[b]))
    else:
        lines.append("Melody: (none yet)")
    if score.chords:
        lines.append("Current chords: " + ", ".join(
            f"bar {int(c.start // bpb) + 1} beat {c.start % bpb + 1:g}: {c.symbol}" for c in score.chords))
    lines.append("\nAvailable styles and their part names:")
    for s in STYLES.values():
        lines.append(f"- {s.id} ({s.name}): {s.description} Parts: " + "; ".join(f"'{p.name}'" for p in s.parts))
    lines.append("\nInstrument ids: " + ", ".join(f"{i.id} ({i.name})" for i in I.CATALOG.values()))
    return "\n".join(lines)


class ClaudeError(RuntimeError):
    pass


def _extract_json(text: str) -> dict:
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if m:
        text = m.group(1)
    else:
        a, b = text.find("{"), text.rfind("}")
        if a >= 0 and b > a:
            text = text[a:b + 1]
    return json.loads(text)


def run_claude(prompt: str, system: str = SYSTEM_PROMPT, schema: Optional[dict] = None, timeout: int = 240) -> dict:
    exe = claude_path()
    if not exe:
        raise ClaudeError("Claude Code isn't installed. Install it (npm install -g @anthropic-ai/claude-code), "
                          "run `claude` once to log in with your Anthropic account, then restart the app.")
    if exe.lower().endswith((".cmd", ".bat")):
        # Windows npm shim: cmd.exe mangles quotes/newlines in arguments, so send
        # the instructions and schema through stdin and keep the arguments simple.
        cmd = [exe, "-p", "--output-format", "json", "--no-session-persistence"]
        prompt = (f"{system}\n\nAnswer ONLY with a single JSON object" +
                  (f" matching this JSON Schema:\n{json.dumps(schema)}" if schema else "") + f"\n\n{prompt}")
    else:
        cmd = [exe, "-p", "--output-format", "json", "--tools", "", "--system-prompt", system, "--no-session-persistence"]
        if schema:
            cmd += ["--json-schema", json.dumps(schema)]
    model = os.environ.get("CLAUDE_MODEL")
    if model:
        cmd += ["--model", model]
    try:
        proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ClaudeError("Claude took too long to answer - try again.")
    if proc.returncode != 0 and not proc.stdout.strip():
        raise ClaudeError((proc.stderr or "Claude failed").strip()[:500])
    try:
        envelope = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return _extract_json(proc.stdout)
    if isinstance(envelope, list):  # some versions emit a list of messages
        envelope = next((e for e in reversed(envelope) if isinstance(e, dict) and e.get("type") == "result"), {})
    if envelope.get("is_error"):
        raise ClaudeError(str(envelope.get("result") or "Claude returned an error")[:500])
    if isinstance(envelope.get("structured_output"), dict):
        return envelope["structured_output"]
    result = envelope.get("result", "")
    if isinstance(result, dict):
        return result
    try:
        return _extract_json(result)
    except Exception:
        raise ClaudeError("Claude's answer wasn't valid JSON: " + str(result)[:300])


def direct(score: Score, request: str, style: Optional[str], passes: int) -> dict:
    prompt = (describe(score, style, passes) +
              f"\n\nThe composer says: \"{request}\"\n\nReturn your arrangement plan as JSON.")
    plan = run_claude(prompt, schema=PLAN_SCHEMA)
    if plan.get("style") not in STYLES:
        plan["style"] = style if style in STYLES else "cinematic_epic"
    plan["passes"] = int(max(1, min(4, plan.get("passes") or passes or 1)))
    return plan
