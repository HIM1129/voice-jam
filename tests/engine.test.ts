import { describe, expect, it } from 'vitest';
import { NoteStabilizer, freqToMidi, midiToName, snapToScale } from '../src/engine/theory';
import { quantizeEvents, wrapBeat, type LoopEv } from '../src/engine/events';
import { OnsetDetector, classifyHit, sensitivityToThreshold, type Calibration } from '../src/engine/beatbox';
import { parseCommand } from '../src/engine/commands';

describe('theory', () => {
  it('converts frequencies to MIDI and names', () => {
    expect(freqToMidi(440)).toBeCloseTo(69);
    expect(midiToName(60)).toBe('C4');
    expect(midiToName(61.4)).toBe('C#4');
  });

  it('snaps to the scale', () => {
    // C# is not in C major: snaps down to C or up to D.
    expect([60, 62]).toContain(snapToScale(61, 0, 'major'));
    expect(snapToScale(61.3, 0, 'major')).toBe(62);
    expect(snapToScale(64.2, 0, 'major')).toBe(64);
    expect(snapToScale(61.2, 0, 'chromatic')).toBe(61);
  });

  it('stabilises a noisy pitch stream', () => {
    const s = new NoteStabilizer(2, 3);
    expect(s.push(60)).toEqual({});
    expect(s.push(60)).toEqual({ on: 60 });
    expect(s.push(61)).toEqual({}); // single-frame wobble ignored
    expect(s.push(60)).toEqual({});
    expect(s.push(null)).toEqual({});
    expect(s.push(null)).toEqual({});
    expect(s.push(null)).toEqual({ off: true });
  });
});

describe('events', () => {
  it('wraps beats into the loop', () => {
    expect(wrapBeat(-0.25, 8)).toBe(7.75);
    expect(wrapBeat(8.5, 8)).toBe(0.5);
  });

  it('quantizes, wraps and dedupes', () => {
    const evs: LoopEv[] = [
      { kind: 'hit', drum: 'kick', beat: 0.1, vel: 1 },
      { kind: 'hit', drum: 'kick', beat: -0.05, vel: 1 },
      { kind: 'hit', drum: 'hat', beat: 7.9, vel: 1 },
      { kind: 'note', midi: 60, beat: 1.13, beats: 0.6 },
    ];
    const q = quantizeEvents(evs, 0.25, 8);
    expect(q).toHaveLength(3);
    expect(q[0]).toMatchObject({ drum: 'kick', beat: 0 });
    expect(q.find((e) => e.kind === 'hit' && e.drum === 'hat')!.beat).toBe(0);
    expect(q.find((e) => e.kind === 'note')).toMatchObject({ beat: 1.25, beats: 0.5 });
  });
});

describe('beatbox', () => {
  it('classifies with default rules', () => {
    expect(classifyHit({ centroid: 300, lowRatio: 0.6, zcr: 0.02 })).toBe('kick');
    expect(classifyHit({ centroid: 7000, lowRatio: 0.01, zcr: 0.45 })).toBe('hat');
    expect(classifyHit({ centroid: 2200, lowRatio: 0.1, zcr: 0.15 })).toBe('snare');
  });

  it('uses calibration when available', () => {
    const calib: Calibration = {
      kick: [{ centroid: 1500, lowRatio: 0.2, zcr: 0.05 }],
      snare: [{ centroid: 3000, lowRatio: 0.05, zcr: 0.2 }],
      hat: [{ centroid: 6000, lowRatio: 0.01, zcr: 0.4 }],
    };
    // Default rules would call this a snare; this user's kick is brighter.
    expect(classifyHit({ centroid: 1600, lowRatio: 0.18, zcr: 0.06 }, calib)).toBe('kick');
  });

  it('detects onsets with a refractory period', () => {
    const d = new OnsetDetector(0.05, 90);
    expect(d.push(0.01, 0)).toBe(false);
    expect(d.push(0.2, 16)).toBe(true);
    expect(d.push(0.3, 32)).toBe(false);
    expect(d.push(0.01, 150)).toBe(false);
    expect(d.push(0.2, 170)).toBe(true);
  });

  it('maps sensitivity to a sensible threshold range', () => {
    expect(sensitivityToThreshold(1)).toBeCloseTo(0.2);
    expect(sensitivityToThreshold(10)).toBeCloseTo(0.01);
  });
});

describe('voice commands', () => {
  it.each([
    ['record', { type: 'record' }],
    ['record track two', { type: 'record', track: 1 }],
    ['stop recording', { type: 'stop' }],
    ['play', { type: 'play' }],
    ['faster', { type: 'tempo', delta: 10 }],
    ['set tempo to 120', { type: 'tempo', value: 120 }],
    ['clear track 3', { type: 'clear', track: 2 }],
    ['start over', { type: 'clearAll' }],
    ['drums', { type: 'mode', mode: 'drums' }],
    ['switch to bass', { type: 'instrument', name: 'bass' }],
    ['mute track one', { type: 'mute', on: true, track: 0 }],
    ['metronome off', { type: 'metronome', on: false }],
    ['track four', { type: 'select', track: 3 }],
  ])('"%s"', (phrase, expected) => {
    expect(parseCommand(phrase)).toMatchObject(expected);
  });

  it('ignores chatter', () => {
    expect(parseCommand('hello there')).toBeNull();
    expect(parseCommand('')).toBeNull();
  });
});
