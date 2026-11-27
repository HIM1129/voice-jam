// Beatbox onset detection and kick / snare / hi-hat classification. Pure functions only.
import { DRUMS, type Drum } from './events';

export interface HitFeatures {
  /** Spectral centroid in Hz: low for "boom", high for "tss". */
  centroid: number;
  /** Share of energy below 200 Hz. */
  lowRatio: number;
  /** Zero-crossing rate per sample: high for noisy sounds. */
  zcr: number;
}

export function computeRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

export function zeroCrossingRate(buf: Float32Array): number {
  let c = 0;
  for (let i = 1; i < buf.length; i++) if (buf[i - 1] >= 0 !== buf[i] >= 0) c++;
  return c / buf.length;
}

/** fftDb: magnitude spectrum in dB, bins spread evenly from 0 Hz to Nyquist. */
export function extractFeatures(fftDb: Float32Array, wave: Float32Array, sampleRate: number): HitFeatures {
  const nyquist = sampleRate / 2;
  const n = fftDb.length;
  let num = 0;
  let den = 0;
  let low = 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const db = fftDb[i];
    if (!Number.isFinite(db)) continue;
    const f = (i * nyquist) / n;
    const m = 10 ** (db / 20);
    num += f * m;
    den += m;
    const p = m * m;
    total += p;
    if (f < 200) low += p;
  }
  return {
    centroid: den > 0 ? num / den : 0,
    lowRatio: total > 0 ? low / total : 0,
    zcr: zeroCrossingRate(wave),
  };
}

export type Calibration = Partial<Record<Drum, HitFeatures[]>>;

export function isCalibrated(c: Calibration): boolean {
  return DRUMS.every((d) => (c[d]?.length ?? 0) > 0);
}

function vec(f: HitFeatures): number[] {
  return [(Math.log2(Math.max(f.centroid, 50)) / 14) * 3, f.lowRatio * 2, f.zcr * 4];
}

function dist(a: number[], b: number[]): number {
  return Math.hypot(...a.map((v, i) => v - b[i]));
}

export function classifyHit(f: HitFeatures, calib?: Calibration): Drum {
  if (calib && isCalibrated(calib)) {
    // 1-nearest-neighbour over the user's own example sounds.
    const v = vec(f);
    let best: Drum = 'snare';
    let bestD = Infinity;
    for (const d of DRUMS) {
      for (const s of calib[d]!) {
        const dd = dist(v, vec(s));
        if (dd < bestD) {
          bestD = dd;
          best = d;
        }
      }
    }
    return best;
  }
  // Default rules of thumb, good enough until the user calibrates.
  if (f.lowRatio > 0.35 || f.centroid < 900) return 'kick';
  if (f.centroid > 4000 || f.zcr > 0.3) return 'hat';
  return 'snare';
}

/** Detects the start of a percussive sound from a stream of RMS levels. */
export class OnsetDetector {
  private prev = 0;
  private lastOnset = -Infinity;
  private armed = true;

  constructor(
    public threshold = 0.05,
    public refractoryMs = 90,
  ) {}

  push(rms: number, nowMs: number): boolean {
    const rising = rms > this.threshold && rms > this.prev * 1.5;
    const freshAttack = rms > this.prev * 2.5;
    let onset = false;
    if (rising && (this.armed || freshAttack) && nowMs - this.lastOnset > this.refractoryMs) {
      onset = true;
      this.lastOnset = nowMs;
      this.armed = false;
    }
    if (rms < this.threshold * 0.6) this.armed = true;
    this.prev = rms;
    return onset;
  }
}

/** Slider 1..10 to RMS threshold, on a log scale (10 = most sensitive). */
export function sensitivityToThreshold(sens: number): number {
  return 0.2 * Math.pow(0.01 / 0.2, (sens - 1) / 9);
}
