"""Instrument knowledge base: ranges, families, General MIDI programs and the
browser sample set used for playback."""

from __future__ import annotations

from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class Instrument:
    id: str
    name: str
    family: str  # strings, brass, woodwinds, percussion, keys, choir, guitar, bass, synth, drums
    low: int  # lowest playable MIDI pitch
    high: int  # highest playable MIDI pitch
    sweet_low: int  # comfortable/most expressive register
    sweet_high: int
    program: int  # General MIDI program (0-based); -1 = drum kit
    sample: str  # browser sample name (MusyngKite soundfont) or "drums"
    clef: str = "treble"  # treble, bass, alto, percussion
    sustain: bool = True  # can hold long notes


_I = Instrument

CATALOG: dict[str, Instrument] = {
    i.id: i
    for i in [
        # --- Orchestral strings
        _I("violins", "Violins", "strings", 55, 103, 62, 93, 48, "string_ensemble_1"),
        _I("violin_solo", "Solo Violin", "strings", 55, 103, 62, 93, 40, "violin"),
        _I("violas", "Violas", "strings", 48, 88, 55, 79, 48, "string_ensemble_1", "alto"),
        _I("cellos", "Cellos", "strings", 36, 76, 43, 69, 48, "string_ensemble_1", "bass"),
        _I("cello_solo", "Solo Cello", "strings", 36, 76, 43, 69, 42, "cello", "bass"),
        _I("basses", "Contrabasses", "strings", 28, 60, 31, 52, 43, "contrabass", "bass"),
        _I("strings_pad", "String Ensemble", "strings", 36, 96, 48, 84, 48, "string_ensemble_1"),
        _I("strings_pizz", "Pizzicato Strings", "strings", 36, 96, 43, 84, 45, "pizzicato_strings", sustain=False),
        _I("strings_trem", "Tremolo Strings", "strings", 36, 96, 48, 84, 44, "tremolo_strings"),
        _I("harp", "Harp", "strings", 24, 103, 36, 91, 46, "orchestral_harp", sustain=False),
        # --- Brass
        _I("horns", "French Horns", "brass", 34, 77, 41, 72, 60, "french_horn"),
        _I("trumpets", "Trumpets", "brass", 54, 84, 58, 79, 56, "trumpet"),
        _I("trombones", "Trombones", "brass", 40, 72, 43, 67, 57, "trombone", "bass"),
        _I("tuba", "Tuba", "brass", 26, 58, 29, 53, 58, "tuba", "bass"),
        _I("brass_section", "Brass Section", "brass", 40, 84, 48, 77, 61, "brass_section"),
        # --- Woodwinds
        _I("flute", "Flute", "woodwinds", 60, 96, 67, 93, 73, "flute"),
        _I("oboe", "Oboe", "woodwinds", 58, 91, 62, 84, 68, "oboe"),
        _I("clarinet", "Clarinet", "woodwinds", 50, 91, 55, 84, 71, "clarinet"),
        _I("bassoon", "Bassoon", "woodwinds", 34, 75, 38, 67, 70, "bassoon", "bass"),
        # --- Choir & keys
        _I("choir", "Choir", "choir", 40, 81, 48, 76, 52, "choir_aahs"),
        _I("piano", "Piano", "keys", 21, 108, 36, 96, 0, "acoustic_grand_piano"),
        _I("celesta", "Celesta", "keys", 60, 108, 72, 103, 8, "celesta", sustain=False),
        _I("organ", "Hammond Organ", "keys", 36, 96, 43, 84, 16, "drawbar_organ"),
        _I("synth_pad", "Warm Synth Pad", "synth", 36, 96, 48, 84, 89, "pad_2_warm"),
        _I("synth_strings", "Synth Strings", "synth", 36, 96, 48, 84, 50, "synth_strings_1"),
        _I("synth_lead", "Synth Lead", "synth", 48, 96, 60, 88, 81, "lead_2_sawtooth"),
        # --- Percussion
        _I("timpani", "Timpani", "percussion", 40, 57, 40, 57, 47, "timpani", "bass", sustain=False),
        _I("taiko", "Taiko Drums", "percussion", 36, 60, 36, 60, 116, "taiko_drum", "bass", sustain=False),
        _I("drums", "Drum Kit", "drums", 35, 81, 35, 81, -1, "drums", "percussion", sustain=False),
        # --- Rock band
        _I("guitar_lead", "Lead Guitar (Overdrive)", "guitar", 52, 88, 55, 86, 29, "overdriven_guitar"),
        _I("guitar_dist", "Rhythm Guitar (Distortion)", "guitar", 40, 76, 40, 64, 30, "distortion_guitar"),
        _I("guitar_clean", "Clean Electric Guitar", "guitar", 40, 84, 45, 76, 27, "electric_guitar_clean", sustain=False),
        _I("guitar_acoustic", "Acoustic Guitar", "guitar", 40, 84, 45, 76, 25, "acoustic_guitar_steel", sustain=False),
        _I("bass_finger", "Electric Bass (Finger)", "bass", 28, 60, 28, 52, 33, "electric_bass_finger", "bass"),
        _I("bass_pick", "Electric Bass (Pick)", "bass", 28, 60, 28, 52, 34, "electric_bass_pick", "bass"),
    ]
}

# Notation sounds an octave lower than written for these (we keep concert pitch
# in the model; this is only used by notation export).
OCTAVE_TRANSPOSING = {"basses", "guitar_lead", "guitar_dist", "guitar_clean", "guitar_acoustic", "bass_finger", "bass_pick"}


def get(instrument_id: str) -> Instrument:
    return CATALOG.get(instrument_id) or CATALOG["piano"]


def catalog_json() -> list[dict]:
    return [asdict(i) for i in CATALOG.values()]


def fit_octave(pitches: list[int], inst: Instrument) -> int:
    """Return the octave shift (in semitones, multiple of 12) that best places
    `pitches` inside the instrument's sweet spot."""
    if not pitches:
        return 0
    best_shift, best_cost = 0, float("inf")
    for octs in range(-4, 5):
        shift = octs * 12
        cost = 0.0
        for p in pitches:
            q = p + shift
            if q < inst.low or q > inst.high:
                cost += 10
            elif q < inst.sweet_low:
                cost += (inst.sweet_low - q) * 0.2
            elif q > inst.sweet_high:
                cost += (q - inst.sweet_high) * 0.2
        cost += abs(octs) * 0.01  # prefer smaller shifts on ties
        if cost < best_cost:
            best_shift, best_cost = shift, cost
    return best_shift


def clamp_to_range(pitch: int, inst: Instrument) -> int:
    while pitch < inst.low:
        pitch += 12
    while pitch > inst.high:
        pitch -= 12
    return pitch
