"""Shared score model.

Every input (humming, keyboard, staff, tabs, files) is converted into this
model, and every feature (harmonizing, arranging, export) works on it.

Time is measured in *beats* = quarter notes, starting at 0.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

Role = Literal["melody", "counter", "pad", "arp", "ostinato", "bass", "chords", "drums", "perc", "other"]


class Note(BaseModel):
    pitch: int = Field(ge=0, le=127)  # MIDI note number
    start: float = Field(ge=0)  # beats
    duration: float = Field(gt=0)  # beats
    velocity: int = Field(default=90, ge=1, le=127)


class Track(BaseModel):
    id: str
    name: str
    instrument: str  # key into instruments.CATALOG
    role: Role = "other"
    notes: list[Note] = Field(default_factory=list)
    volume: float = 0.8  # 0..1
    pan: float = 0.0  # -1..1
    muted: bool = False


class ChordEvent(BaseModel):
    symbol: str  # e.g. "Am", "Fmaj7", "D5", "C/E"
    start: float  # beats
    duration: float  # beats


class KeySig(BaseModel):
    tonic: int = Field(default=0, ge=0, le=11)  # pitch class, 0 = C
    mode: Literal["major", "minor"] = "major"


class Score(BaseModel):
    title: str = "Untitled"
    tempo: float = 90.0  # quarter notes per minute
    timeSignature: tuple[int, int] = (4, 4)
    key: KeySig = Field(default_factory=KeySig)
    tracks: list[Track] = Field(default_factory=list)
    chords: list[ChordEvent] = Field(default_factory=list)
    style: Optional[str] = None

    @property
    def beats_per_bar(self) -> float:
        num, den = self.timeSignature
        return num * 4.0 / den

    def melody(self) -> Optional[Track]:
        for t in self.tracks:
            if t.role == "melody":
                return t
        return self.tracks[0] if self.tracks else None

    def end_beat(self) -> float:
        ends = [n.start + n.duration for t in self.tracks for n in t.notes]
        ends += [c.start + c.duration for c in self.chords]
        return max(ends, default=0.0)

    def num_bars(self) -> int:
        import math

        return max(1, math.ceil(self.end_beat() / self.beats_per_bar - 1e-6))
