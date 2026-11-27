// Pure music-theory helpers: no audio dependencies, easy to unit test.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export type ScaleName = 'chromatic' | 'major' | 'minor' | 'pentatonic' | 'blues';

export const SCALES: Record<ScaleName, { label: string; steps: number[] }> = {
  chromatic: { label: 'Chromatic (no snap)', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  major: { label: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  pentatonic: { label: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  blues: { label: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
};

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function midiToName(midi: number): string {
  const r = Math.round(midi);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
}

/** Snap a (fractional) MIDI pitch to the nearest note in the given key and scale. */
export function snapToScale(midi: number, root: number, scale: ScaleName): number {
  const steps = SCALES[scale].steps;
  const base = Math.round(midi);
  let best = base;
  let bestDist = Infinity;
  for (let c = base - 6; c <= base + 6; c++) {
    const pc = (((c - root) % 12) + 12) % 12;
    if (!steps.includes(pc)) continue;
    const d = Math.abs(c - midi);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/**
 * Turns a noisy per-frame pitch stream into clean note on / off events.
 * A new note must be seen for `framesToConfirm` consecutive frames before it sounds,
 * and silence must last `framesToRelease` frames before the note stops.
 */
export class NoteStabilizer {
  current: number | null = null;
  private candidate: number | null = null;
  private count = 0;
  private silent = 0;

  constructor(
    private framesToConfirm = 3,
    private framesToRelease = 5,
  ) {}

  push(note: number | null): { on?: number; off?: boolean } {
    if (note === null) {
      this.candidate = null;
      this.count = 0;
      this.silent++;
      if (this.current !== null && this.silent >= this.framesToRelease) {
        this.current = null;
        return { off: true };
      }
      return {};
    }
    this.silent = 0;
    if (note === this.current) {
      this.candidate = null;
      this.count = 0;
      return {};
    }
    if (note === this.candidate) this.count++;
    else {
      this.candidate = note;
      this.count = 1;
    }
    if (this.count >= this.framesToConfirm) {
      this.current = note;
      this.candidate = null;
      this.count = 0;
      return { on: note };
    }
    return {};
  }

  reset() {
    this.current = null;
    this.candidate = null;
    this.count = 0;
    this.silent = 0;
  }
}
