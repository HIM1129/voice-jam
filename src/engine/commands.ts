// Turns a spoken phrase into an app command. Pure function, no browser APIs.
import type { InstrumentName } from './instruments';

export type Command =
  | { type: 'record'; track?: number }
  | { type: 'stop' }
  | { type: 'play' }
  | { type: 'clear'; track?: number }
  | { type: 'clearAll' }
  | { type: 'undo'; track?: number }
  | { type: 'tempo'; delta?: number; value?: number }
  | { type: 'mode'; mode: 'melody' | 'drums' }
  | { type: 'instrument'; name: InstrumentName }
  | { type: 'mute'; on: boolean; track?: number }
  | { type: 'metronome'; on: boolean }
  | { type: 'select'; track: number };

const NUM_WORDS: Record<string, number> = {
  one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, tree: 3, four: 4, for: 4, fore: 4,
};

const INSTRUMENT_WORDS: [InstrumentName, string[]][] = [
  ['bass', ['bass', 'base']],
  ['lead', ['lead', 'saw', 'sawtooth']],
  ['flute', ['flute', 'whistle']],
  ['chip', ['chip', 'chiptune', 'retro', '8 bit', 'eight bit', 'game']],
  ['pad', ['pad', 'soft', 'warm']],
];

function toNum(w: string): number | undefined {
  if (/^\d+$/.test(w)) return parseInt(w, 10);
  return NUM_WORDS[w];
}

function findTrack(text: string): number | undefined {
  const m = text.match(/\b(?:track|number|channel|loop)\s+(\w+)/);
  if (!m) return undefined;
  const n = toNum(m[1]);
  return n !== undefined && n >= 1 && n <= 4 ? n - 1 : undefined;
}

export function parseCommand(raw: string): Command | null {
  const text = raw.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const has = (...words: string[]) => words.some((w) => new RegExp(`\\b${w}\\b`).test(text));
  const track = findTrack(text);

  if (has('metronome', 'click')) return { type: 'metronome', on: !has('off', 'stop', 'disable', 'no') };
  if (has('unmute')) return { type: 'mute', on: false, track };
  if (has('mute', 'silence')) return { type: 'mute', on: true, track };

  const tempo = text.match(/\b(?:tempo|bpm|speed)\s+(?:to\s+)?(\d{2,3})\b/) ?? text.match(/\b(\d{2,3})\s*bpm\b/);
  if (tempo) return { type: 'tempo', value: parseInt(tempo[1], 10) };
  if (has('faster', 'speed up', 'quicker')) return { type: 'tempo', delta: 10 };
  if (has('slower', 'slow down')) return { type: 'tempo', delta: -10 };

  if (has('clear all', 'clear everything', 'start over', 'reset', 'delete everything')) return { type: 'clearAll' };
  if (has('clear', 'delete', 'erase', 'remove')) return { type: 'clear', track };
  if (has('undo', 'oops')) return { type: 'undo', track };
  if (has('stop', 'pause', 'halt')) return { type: 'stop' };
  if (has('record', 'rec', 'recording')) return { type: 'record', track };
  if (has('play', 'start', 'go', 'resume')) return { type: 'play' };

  for (const [name, words] of INSTRUMENT_WORDS) if (has(...words)) return { type: 'instrument', name };

  if (has('drums', 'drum', 'beatbox', 'beat', 'beats', 'percussion')) return { type: 'mode', mode: 'drums' };
  if (has('melody', 'hum', 'synth', 'sing', 'notes', 'tune')) return { type: 'mode', mode: 'melody' };

  if (track !== undefined) return { type: 'select', track };
  return null;
}
