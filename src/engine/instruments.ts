import * as Tone from 'tone';
import type { Drum } from './events';

export type InstrumentName = 'lead' | 'bass' | 'flute' | 'chip' | 'pad';

interface Preset {
  label: string;
  /** Semitones added to the sung note (most people hum low, bass goes lower). */
  transpose: number;
  voice: typeof Tone.Synth | typeof Tone.MonoSynth | typeof Tone.FMSynth;
  options: Record<string, unknown>;
  volume: number;
}

export const INSTRUMENTS: Record<InstrumentName, Preset> = {
  lead: {
    label: 'Saw lead',
    transpose: 12,
    voice: Tone.MonoSynth,
    options: {
      oscillator: { type: 'sawtooth' },
      filter: { Q: 2, type: 'lowpass', rolloff: -24 },
      envelope: { attack: 0.01, decay: 0.1, sustain: 0.8, release: 0.25 },
      filterEnvelope: { attack: 0.01, decay: 0.3, sustain: 0.5, release: 0.4, baseFrequency: 400, octaves: 3 },
    },
    volume: -14,
  },
  bass: {
    label: 'Bass',
    transpose: -12,
    voice: Tone.MonoSynth,
    options: {
      oscillator: { type: 'square' },
      filter: { Q: 3, type: 'lowpass', rolloff: -24 },
      envelope: { attack: 0.005, decay: 0.2, sustain: 0.7, release: 0.15 },
      filterEnvelope: { attack: 0.005, decay: 0.2, sustain: 0.3, release: 0.2, baseFrequency: 120, octaves: 2.5 },
    },
    volume: -10,
  },
  flute: {
    label: 'Flute',
    transpose: 12,
    voice: Tone.Synth,
    options: {
      oscillator: { type: 'sine' },
      envelope: { attack: 0.08, decay: 0.1, sustain: 0.9, release: 0.4 },
    },
    volume: -8,
  },
  chip: {
    label: '8-bit',
    transpose: 12,
    voice: Tone.Synth,
    options: {
      oscillator: { type: 'square' },
      envelope: { attack: 0.002, decay: 0.05, sustain: 0.6, release: 0.08 },
    },
    volume: -18,
  },
  pad: {
    label: 'Soft pad',
    transpose: 0,
    voice: Tone.FMSynth,
    options: {
      harmonicity: 2,
      modulationIndex: 3,
      envelope: { attack: 0.3, decay: 0.3, sustain: 0.8, release: 1.2 },
    },
    volume: -12,
  },
};

export interface Buses {
  melody: Tone.Gain;
  drums: Tone.Gain;
}

export function createBuses(): Buses {
  const limiter = new Tone.Limiter(-1).toDestination();
  const comp = new Tone.Compressor(-18, 3).connect(limiter);
  const reverb = new Tone.Reverb({ decay: 2.2, wet: 0.2 }).connect(comp);
  const delay = new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.2, wet: 0.12 }).connect(reverb);
  const melody = new Tone.Gain(0.9).connect(delay);
  const drums = new Tone.Gain(0.9).connect(comp);
  return { melody, drums };
}

const toFreq = (midi: number) => Tone.Frequency(midi, 'midi').toFrequency();

export class MelodicVoice {
  private synth: Tone.PolySynth;
  private transpose: number;

  constructor(
    public readonly name: InstrumentName,
    out: Tone.InputNode,
  ) {
    const p = INSTRUMENTS[name];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.synth = new Tone.PolySynth(p.voice as any, p.options as any);
    this.synth.maxPolyphony = 8;
    this.synth.volume.value = p.volume;
    this.synth.connect(out);
    this.transpose = p.transpose;
  }

  attack(midi: number, time: Tone.Unit.Time = Tone.immediate()) {
    this.synth.triggerAttack(toFreq(midi + this.transpose), time);
  }

  release(midi: number, time: Tone.Unit.Time = Tone.immediate()) {
    this.synth.triggerRelease(toFreq(midi + this.transpose), time);
  }

  playNote(midi: number, duration: Tone.Unit.Time, time: Tone.Unit.Time) {
    this.synth.triggerAttackRelease(toFreq(midi + this.transpose), duration, time);
  }

  releaseAll() {
    this.synth.releaseAll();
  }

  dispose() {
    this.synth.dispose();
  }
}

/** A tiny synthesized drum kit, so no samples need to be downloaded. */
export class DrumKit {
  private out = new Tone.Gain(1);
  private kick = new Tone.MembraneSynth({
    pitchDecay: 0.04,
    octaves: 6,
    envelope: { attack: 0.001, decay: 0.35, sustain: 0, release: 0.1 },
  });
  private snareNoise = new Tone.NoiseSynth({
    noise: { type: 'white' },
    envelope: { attack: 0.001, decay: 0.16, sustain: 0, release: 0.05 },
  });
  private snareBody = new Tone.MembraneSynth({
    pitchDecay: 0.01,
    octaves: 2,
    envelope: { attack: 0.001, decay: 0.1, sustain: 0, release: 0.05 },
  });
  private snareFilter = new Tone.Filter(1500, 'highpass');
  private hat = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.06, release: 0.02 },
    harmonicity: 5.1,
    modulationIndex: 32,
    resonance: 5000,
    octaves: 1.5,
  });

  constructor(dest: Tone.InputNode) {
    this.kick.volume.value = -2;
    this.snareNoise.volume.value = -8;
    this.snareBody.volume.value = -12;
    this.hat.volume.value = -18;
    this.kick.connect(this.out);
    this.snareNoise.chain(this.snareFilter, this.out);
    this.snareBody.connect(this.out);
    this.hat.connect(this.out);
    this.out.connect(dest);
  }

  trigger(drum: Drum, time: Tone.Unit.Time = Tone.immediate(), vel = 1) {
    switch (drum) {
      case 'kick':
        this.kick.triggerAttackRelease('C1', '8n', time, vel);
        break;
      case 'snare':
        this.snareNoise.triggerAttackRelease('16n', time, vel);
        this.snareBody.triggerAttackRelease('G2', '16n', time, vel * 0.8);
        break;
      case 'hat':
        this.hat.triggerAttackRelease(250, '32n', time, vel * 0.7);
        break;
    }
  }

  dispose() {
    [this.kick, this.snareNoise, this.snareBody, this.snareFilter, this.hat, this.out].forEach((n) => n.dispose());
  }
}
