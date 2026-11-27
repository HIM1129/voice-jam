import * as Tone from 'tone';
import { quantizeEvents, wrapBeat, type Drum, type LoopEv, type TrackType } from './events';
import { DrumKit, MelodicVoice, type Buses, type InstrumentName } from './instruments';

export interface Track {
  id: number;
  type: TrackType | null;
  instrument: InstrumentName;
  events: LoopEv[];
  history: LoopEv[][];
  muted: boolean;
}

export type RecState =
  | { phase: 'idle' }
  | { phase: 'waiting'; track: number; startLoop: number }
  | {
      phase: 'recording';
      track: number;
      startLoop: number;
      take: LoopEv[];
      open: { midi: number; beat: number } | null;
    };

/** One bar of count-in: loop beat 0 sits at transport beat 4. */
const ORIGIN_BEATS = 4;

export class Looper {
  tracks: Track[];
  bars = 2;
  quantize = true;
  /** How late the mic analysis hears things; subtracted from recorded times. */
  latencyMs = 40;
  rec: RecState = { phase: 'idle' };
  onChange: () => void = () => {};

  private parts = new Map<number, Tone.Part>();
  private voices = new Map<number, { inst: string; melodic?: MelodicVoice; kit?: DrumKit }>();

  constructor(
    private buses: Buses,
    count = 4,
  ) {
    this.tracks = Array.from({ length: count }, (_, id) => ({
      id,
      type: null,
      instrument: 'lead' as InstrumentName,
      events: [],
      history: [],
      muted: false,
    }));
  }

  get transport() {
    return Tone.getTransport();
  }

  get loopBeats() {
    return this.bars * 4;
  }

  get playing() {
    return this.transport.state === 'started';
  }

  private absBeat() {
    return this.transport.ticks / this.transport.PPQ - ORIGIN_BEATS;
  }

  /** Position inside the loop, in beats. Negative during the count-in. */
  currentBeat() {
    const b = this.absBeat();
    return b < 0 ? b : wrapBeat(b, this.loopBeats);
  }

  loopIndex() {
    return Math.floor(this.absBeat() / this.loopBeats);
  }

  isEmpty() {
    return this.tracks.every((t) => t.events.length === 0);
  }

  setBars(n: number) {
    if (!this.isEmpty()) return false;
    this.bars = n;
    return true;
  }

  play() {
    if (this.playing) return;
    // Skip the count-in when just playing back.
    this.transport.start(undefined, `${ORIGIN_BEATS * this.transport.PPQ}i`);
    this.onChange();
  }

  stop() {
    if (this.rec.phase === 'recording') this.finish();
    else this.rec = { phase: 'idle' };
    this.transport.stop();
    this.voices.forEach((v) => v.melodic?.releaseAll());
    this.onChange();
  }

  /** Arm a track. Recording starts at the next loop start (after a count-in if stopped). */
  arm(id: number, type: TrackType, instrument: InstrumentName) {
    if (this.rec.phase === 'recording') this.finish();
    const t = this.tracks[id];
    if (!t.events.length) {
      t.type = type;
      t.instrument = instrument;
    }
    if (!this.playing) {
      this.transport.start();
      this.rec = { phase: 'waiting', track: id, startLoop: 0 };
    } else {
      this.rec = { phase: 'waiting', track: id, startLoop: Math.max(0, this.loopIndex() + 1) };
    }
    this.onChange();
  }

  cancel() {
    this.rec = { phase: 'idle' };
    this.onChange();
  }

  /** Call once per animation frame, before feeding new input events. */
  tick() {
    const r = this.rec;
    if (r.phase === 'waiting' && this.loopIndex() >= r.startLoop) {
      this.rec = { phase: 'recording', track: r.track, startLoop: r.startLoop, take: [], open: null };
      this.onChange();
    } else if (r.phase === 'recording' && this.loopIndex() >= r.startLoop + 1) {
      this.finish();
    }
  }

  /** Beats into the current take, latency-compensated, not wrapped. */
  private takeBeat(startLoop: number) {
    const latencyBeats = (this.latencyMs / 1000) * (this.transport.bpm.value / 60);
    return this.absBeat() - latencyBeats - startLoop * this.loopBeats;
  }

  /** Recording status for the UI. */
  status(): { label: string; track: number } | null {
    const r = this.rec;
    if (r.phase === 'idle') return null;
    if (r.phase === 'waiting') {
      const beatsLeft = r.startLoop * this.loopBeats - this.absBeat();
      return { label: `Get ready… ${Math.max(1, Math.ceil(beatsLeft))}`, track: r.track };
    }
    const left = this.loopBeats - (this.absBeat() - r.startLoop * this.loopBeats);
    return { label: `Recording · ${Math.max(0, Math.ceil(left))} beats left`, track: r.track };
  }

  noteOn(midi: number) {
    const r = this.rec;
    if (r.phase !== 'recording') return;
    if (r.open) this.noteOff();
    r.open = { midi, beat: this.takeBeat(r.startLoop) };
  }

  noteOff() {
    const r = this.rec;
    if (r.phase !== 'recording' || !r.open) return;
    this.closeNote(r, this.takeBeat(r.startLoop));
  }

  private closeNote(r: Extract<RecState, { phase: 'recording' }>, endBeat: number) {
    if (!r.open) return;
    const beats = Math.max(0.05, endBeat - r.open.beat);
    r.take.push({ kind: 'note', midi: r.open.midi, beat: wrapBeat(r.open.beat, this.loopBeats), beats });
    r.open = null;
  }

  hit(drum: Drum, vel: number) {
    const r = this.rec;
    if (r.phase !== 'recording') return;
    r.take.push({ kind: 'hit', drum, vel, beat: wrapBeat(this.takeBeat(r.startLoop), this.loopBeats) });
  }

  finish() {
    const r = this.rec;
    this.rec = { phase: 'idle' };
    if (r.phase !== 'recording') return this.onChange();
    if (r.open) this.closeNote(r, this.loopBeats);
    const t = this.tracks[r.track];
    if (r.take.length) {
      t.history.push(t.events);
      t.events = [...t.events, ...r.take];
      this.rebuild(t);
    }
    this.onChange();
  }

  setInstrument(id: number, inst: InstrumentName) {
    const t = this.tracks[id];
    t.instrument = inst;
    this.rebuild(t);
    this.onChange();
  }

  setMuted(id: number, muted: boolean) {
    const t = this.tracks[id];
    t.muted = muted;
    const p = this.parts.get(id);
    if (p) p.mute = muted;
    this.onChange();
  }

  clear(id: number) {
    const t = this.tracks[id];
    if (!t.events.length) return;
    t.history.push(t.events);
    t.events = [];
    this.rebuild(t);
    this.onChange();
  }

  clearAll() {
    if (this.rec.phase !== 'idle') this.cancel();
    this.tracks.forEach((t) => {
      t.events = [];
      t.history = [];
      t.type = null;
      t.muted = false;
      this.rebuild(t);
    });
    this.onChange();
  }

  undo(id: number) {
    const t = this.tracks[id];
    const prev = t.history.pop();
    if (prev === undefined) return false;
    t.events = prev;
    this.rebuild(t);
    this.onChange();
    return true;
  }

  /** Re-render every track's playback, e.g. after toggling quantize. */
  rebuildAll() {
    this.tracks.forEach((t) => this.rebuild(t));
  }

  /** Events as they will actually play (quantized and de-duplicated). */
  playbackEvents(t: Track): LoopEv[] {
    const grid = this.quantize ? 0.25 : 1 / this.transport.PPQ;
    return quantizeEvents(t.events, grid, this.loopBeats);
  }

  private voiceFor(t: Track) {
    const key = t.type === 'drums' ? 'drums' : t.instrument;
    let v = this.voices.get(t.id);
    if (v && v.inst === key) return v;
    v?.melodic?.dispose();
    v?.kit?.dispose();
    v =
      t.type === 'drums'
        ? { inst: key, kit: new DrumKit(this.buses.drums) }
        : { inst: key, melodic: new MelodicVoice(t.instrument, this.buses.melody) };
    this.voices.set(t.id, v);
    return v;
  }

  private rebuild(t: Track) {
    this.parts.get(t.id)?.dispose();
    this.parts.delete(t.id);
    if (!t.events.length || !t.type) return;
    const ppq = this.transport.PPQ;
    const v = this.voiceFor(t);
    const part = new Tone.Part<LoopEv & { time: string }>(
      (time, ev) => {
        if (ev.kind === 'note') v.melodic?.playNote(ev.midi, `${Math.max(1, Math.round(ev.beats * ppq))}i`, time);
        else v.kit?.trigger(ev.drum, time, ev.vel);
      },
      this.playbackEvents(t).map((e) => ({ ...e, time: `${Math.round(e.beat * ppq)}i` })),
    );
    part.loop = true;
    part.loopEnd = `${this.loopBeats * ppq}i`;
    part.mute = t.muted;
    part.start(`${ORIGIN_BEATS * ppq}i`);
    this.parts.set(t.id, part);
  }
}
