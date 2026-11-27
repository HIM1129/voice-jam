// Loop events are stored in beats (quarter notes), so tempo changes keep the music intact.

export type Drum = 'kick' | 'snare' | 'hat';
export const DRUMS: Drum[] = ['kick', 'snare', 'hat'];

export type TrackType = 'melody' | 'drums';

export interface NoteEv {
  kind: 'note';
  beat: number;
  midi: number;
  beats: number;
}

export interface HitEv {
  kind: 'hit';
  beat: number;
  drum: Drum;
  vel: number;
}

export type LoopEv = NoteEv | HitEv;

export function wrapBeat(beat: number, loopBeats: number): number {
  return ((beat % loopBeats) + loopBeats) % loopBeats;
}

/** Snap events to a grid (in beats), wrap them into the loop and drop duplicates. */
export function quantizeEvents(evs: LoopEv[], grid: number, loopBeats: number): LoopEv[] {
  const seen = new Set<string>();
  const out: LoopEv[] = [];
  for (const e of evs) {
    const beat = wrapBeat(Math.round(e.beat / grid) * grid, loopBeats);
    const key = e.kind === 'hit' ? `${e.drum}@${beat.toFixed(4)}` : `n${e.midi}@${beat.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.kind === 'hit') out.push({ ...e, beat });
    else out.push({ ...e, beat, beats: Math.max(grid, Math.round(e.beats / grid) * grid) });
  }
  return out.sort((a, b) => a.beat - b.beat);
}
