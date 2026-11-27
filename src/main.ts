import * as Tone from 'tone';
import { PitchDetector } from 'pitchy';
import './style.css';
import { NOTE_NAMES, NoteStabilizer, SCALES, freqToMidi, midiToName, snapToScale, type ScaleName } from './engine/theory';
import {
  OnsetDetector,
  classifyHit,
  computeRms,
  extractFeatures,
  isCalibrated,
  sensitivityToThreshold,
  type Calibration,
} from './engine/beatbox';
import { DRUMS, type Drum, type TrackType } from './engine/events';
import { DrumKit, INSTRUMENTS, MelodicVoice, createBuses, type InstrumentName } from './engine/instruments';
import { Looper } from './engine/looper';
import { parseCommand, type Command } from './engine/commands';
import { VoiceCommander } from './engine/speech';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => Array.from(document.querySelectorAll(sel)) as T[];

const WAVE_SIZE = 2048;
const CALIB_SAMPLES = 4;
const CALIB_KEY = 'voicejam.calibration';

// ---------- state ----------
let mode: TrackType = 'melody';
let selected = 0;
let instrument: InstrumentName = 'lead';
let keyRoot = 0;
let scale: ScaleName = 'major';
let octave = 0;
let commandHeld = false;
let gateUntil = 0;
let calibTarget: { drum: Drum; left: number } | null = null;
let calibration: Calibration = loadCalibration();

let buses: ReturnType<typeof createBuses>;
let looper: Looper;
let liveVoice: MelodicVoice;
let liveKit: DrumKit;
let liveNote: number | null = null;
let waveAnalyser: Tone.Analyser | null = null;
let fftAnalyser: Tone.Analyser | null = null;
let sampleRate = 44100;
const detector = PitchDetector.forFloat32Array(WAVE_SIZE);
const stabilizer = new NoteStabilizer();
const onset = new OnsetDetector();
const pitchTrail: (number | null)[] = [];

function loadCalibration(): Calibration {
  try {
    return JSON.parse(localStorage.getItem(CALIB_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveCalibration() {
  try {
    localStorage.setItem(CALIB_KEY, JSON.stringify(calibration));
  } catch {
    /* storage unavailable */
  }
}

// ---------- startup ----------
$('#start-btn').addEventListener('click', start);

async function start() {
  await Tone.start();
  Tone.getContext().lookAhead = 0.05;
  sampleRate = Tone.getContext().sampleRate;
  buses = createBuses();
  looper = new Looper(buses);
  looper.onChange = renderTracks;
  liveVoice = new MelodicVoice(instrument, buses.melody);
  liveKit = new DrumKit(buses.drums);
  setupMetronome();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (import.meta.env.DEV) (window as any).voiceJam = { looper, Tone };

  try {
    const mic = new Tone.UserMedia();
    await mic.open();
    waveAnalyser = new Tone.Analyser('waveform', WAVE_SIZE);
    fftAnalyser = new Tone.Analyser({ type: 'fft', size: 1024, smoothing: 0 });
    mic.connect(waveAnalyser);
    mic.connect(fftAnalyser);
  } catch (err) {
    const el = $('#mic-error');
    el.hidden = false;
    el.textContent = `Couldn't open the microphone (${(err as Error).message}). You can still tap the pads and play loops.`;
  }

  $('#start-screen').hidden = true;
  $('#studio').hidden = false;
  buildUi();
  requestAnimationFrame(frame);
}

// ---------- metronome ----------
let metronomeOn = true;
function setupMetronome() {
  const click = new Tone.Synth({
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 },
    volume: -16,
  }).toDestination();
  const t = Tone.getTransport();
  t.scheduleRepeat((time) => {
    if (!metronomeOn) return;
    const beat = Math.round(t.getTicksAtTime(time) / t.PPQ);
    const countIn = beat < 4;
    const loopStart = !countIn && (beat - 4) % looper.loopBeats === 0;
    click.triggerAttackRelease(countIn || loopStart ? 'C6' : 'G5', '32n', time);
  }, '4n', 0);
}

// ---------- main loop ----------
function frame() {
  looper.tick();
  const now = performance.now();
  const gated = commandHeld || now < gateUntil;

  if (waveAnalyser) {
    const wave = waveAnalyser.getValue() as Float32Array;
    const rms = computeRms(wave);
    $('#level').style.width = `${Math.min(100, rms * 400)}%`;
    if (mode === 'melody') handleMelody(wave, rms, gated);
    else handleDrums(wave, rms, gated, now);
  } else if (mode === 'melody') {
    pushTrail(null);
  }

  updatePlayheads();
  updateStatus();
  requestAnimationFrame(frame);
}

function handleMelody(wave: Float32Array, rms: number, gated: boolean) {
  let note: number | null = null;
  if (!gated && rms > 0.01) {
    const [freq, clarity] = detector.findPitch(wave, sampleRate);
    if (clarity > 0.9 && freq > 60 && freq < 1500) {
      note = snapToScale(freqToMidi(freq), keyRoot, scale) + octave;
    }
  }
  const ev = stabilizer.push(note);
  if (ev.on !== undefined) {
    if (liveNote !== null) liveVoice.release(liveNote);
    liveVoice.attack(ev.on);
    looper.noteOn(ev.on);
    liveNote = ev.on;
    $('#note-name').textContent = midiToName(ev.on);
  } else if (ev.off) {
    stopLiveNote();
  }
  pushTrail(stabilizer.current);
}

function stopLiveNote() {
  if (liveNote !== null) liveVoice.release(liveNote);
  looper.noteOff();
  liveNote = null;
  stabilizer.reset();
  $('#note-name').textContent = '–';
}

function handleDrums(wave: Float32Array, rms: number, gated: boolean, now: number) {
  onset.threshold = sensitivityToThreshold(Number($<HTMLInputElement>('#sensitivity').value));
  if (!onset.push(rms, now) || gated || !fftAnalyser) return;
  const features = extractFeatures(fftAnalyser.getValue() as Float32Array, wave, sampleRate);

  if (calibTarget) {
    (calibration[calibTarget.drum] ??= []).push(features);
    playDrum(calibTarget.drum, 1, false);
    calibTarget.left--;
    if (calibTarget.left <= 0) {
      calibTarget = null;
      saveCalibration();
    }
    renderCalibration();
    return;
  }

  const drum = classifyHit(features, calibration);
  const vel = Math.max(0.4, Math.min(1, rms / (onset.threshold * 6)));
  playDrum(drum, vel, true);
}

function playDrum(drum: Drum, vel: number, record: boolean) {
  liveKit.trigger(drum, Tone.immediate(), vel);
  if (record) looper.hit(drum, vel);
  const pad = $(`.pad[data-drum="${drum}"]`);
  pad.classList.add('flash');
  setTimeout(() => pad.classList.remove('flash'), 110);
}

// ---------- pitch trail ----------
function pushTrail(n: number | null) {
  pitchTrail.push(n);
  if (pitchTrail.length > 240) pitchTrail.shift();
  if (mode === 'melody') drawTrail();
}

function drawTrail() {
  const c = $<HTMLCanvasElement>('#pitch-canvas');
  const ctx = fitCanvas(c);
  const { width: w, height: h } = c;
  ctx.clearRect(0, 0, w, h);
  const notes = pitchTrail.filter((n): n is number => n !== null);
  const centre = notes.length ? notes.reduce((a, b) => a + b, 0) / notes.length : 60;
  const lo = centre - 12;
  const span = 24;
  ctx.strokeStyle = '#2a2f4a';
  ctx.lineWidth = 1;
  for (let m = Math.ceil(lo); m <= lo + span; m++) {
    if (((m % 12) + 12) % 12 !== keyRoot) continue;
    const y = h - ((m - lo) / span) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  const step = w / 240;
  ctx.fillStyle = '#20d6c7';
  pitchTrail.forEach((n, i) => {
    if (n === null) return;
    const y = h - ((n - lo) / span) * h;
    ctx.fillRect(i * step, y - 3, Math.max(2, step), 6);
  });
}

function fitCanvas(c: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(c.clientWidth * dpr);
  const h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c.getContext('2d')!;
}

// ---------- UI ----------
function buildUi() {
  const instSel = $<HTMLSelectElement>('#instrument');
  instSel.innerHTML = instrumentOptions(instrument);
  instSel.addEventListener('change', () => setInstrument(instSel.value as InstrumentName));

  const keySel = $<HTMLSelectElement>('#key-root');
  keySel.innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  keySel.addEventListener('change', () => (keyRoot = Number(keySel.value)));

  const scaleSel = $<HTMLSelectElement>('#scale');
  scaleSel.innerHTML = (Object.keys(SCALES) as ScaleName[])
    .map((s) => `<option value="${s}" ${s === scale ? 'selected' : ''}>${SCALES[s].label}</option>`)
    .join('');
  scaleSel.addEventListener('change', () => (scale = scaleSel.value as ScaleName));

  const octSel = $<HTMLSelectElement>('#octave');
  octSel.addEventListener('change', () => (octave = Number(octSel.value)));

  $$('#mode-seg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as TrackType)));

  $$('.pad').forEach((p) =>
    p.addEventListener('pointerdown', () => playDrum(p.dataset.drum as Drum, 0.9, true)),
  );

  $$('[data-calib]').forEach((b) =>
    b.addEventListener('click', () => {
      const drum = b.dataset.calib as Drum;
      calibration[drum] = [];
      calibTarget = { drum, left: CALIB_SAMPLES };
      renderCalibration();
    }),
  );
  $('#calib-reset').addEventListener('click', () => {
    calibration = {};
    calibTarget = null;
    saveCalibration();
    renderCalibration();
  });
  renderCalibration();

  $('#play-btn').addEventListener('click', togglePlay);

  const bpm = $<HTMLInputElement>('#bpm');
  Tone.getTransport().bpm.value = Number(bpm.value);
  bpm.addEventListener('change', () => setTempo(Number(bpm.value)));

  const bars = $<HTMLSelectElement>('#bars');
  bars.addEventListener('change', () => {
    if (!looper.setBars(Number(bars.value))) {
      bars.value = String(looper.bars);
      flashHeard('Clear all tracks before changing the loop length.');
    }
    renderTracks();
  });

  $<HTMLInputElement>('#metronome').addEventListener('change', (e) => {
    metronomeOn = (e.target as HTMLInputElement).checked;
  });
  $<HTMLInputElement>('#quantize').addEventListener('change', (e) => {
    looper.quantize = (e.target as HTMLInputElement).checked;
    looper.rebuildAll();
    renderTracks();
  });

  setupVoice();
  setupKeys();
  renderTracks();
}

function instrumentOptions(current: InstrumentName) {
  return (Object.keys(INSTRUMENTS) as InstrumentName[])
    .map((k) => `<option value="${k}" ${k === current ? 'selected' : ''}>${INSTRUMENTS[k].label}</option>`)
    .join('');
}

function setMode(m: TrackType) {
  if (m === mode) return;
  mode = m;
  stopLiveNote();
  $$('#mode-seg button').forEach((b) => {
    const on = b.dataset.mode === m;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  });
  $('#melody-panel').hidden = m !== 'melody';
  $('#drums-panel').hidden = m !== 'drums';
}

function setInstrument(name: InstrumentName) {
  stopLiveNote();
  instrument = name;
  liveVoice.dispose();
  liveVoice = new MelodicVoice(name, buses.melody);
  $<HTMLSelectElement>('#instrument').value = name;
  // Re-voice the selected melody track too, so you can audition sounds on a loop.
  const t = looper.tracks[selected];
  if (t.type === 'melody' && t.events.length) looper.setInstrument(selected, name);
}

function setTempo(bpm: number) {
  const v = Math.max(50, Math.min(200, Math.round(bpm)));
  Tone.getTransport().bpm.rampTo(v, 0.2);
  $<HTMLInputElement>('#bpm').value = String(v);
}

function togglePlay() {
  if (looper.playing) {
    stopLiveNote();
    looper.stop();
  } else looper.play();
  renderTracks();
}

function record(id = selected) {
  selectTrack(id);
  const t = looper.tracks[id];
  if (looper.rec.phase !== 'idle' && looper.rec.track === id) {
    // Pressing record again on the armed track stops / cancels it.
    if (looper.rec.phase === 'recording') looper.finish();
    else looper.cancel();
    return;
  }
  if (t.type && t.events.length) setMode(t.type);
  looper.arm(id, mode, instrument);
}

function selectTrack(id: number) {
  selected = id;
  const t = looper.tracks[id];
  if (t.type === 'melody' && t.events.length && t.instrument !== instrument) {
    instrument = t.instrument;
    liveVoice.dispose();
    liveVoice = new MelodicVoice(instrument, buses.melody);
    $<HTMLSelectElement>('#instrument').value = instrument;
  }
  renderTracks();
}

// ---------- tracks ----------
function renderTracks() {
  const root = $('#tracks');
  if (!root.children.length) {
    root.innerHTML = looper.tracks
      .map(
        (t) => `
      <div class="track" data-id="${t.id}">
        <button class="num" title="Select track">${t.id + 1}</button>
        <div class="meta"><span class="kind"></span><select class="inst">${instrumentOptions(t.instrument)}</select></div>
        <div class="lane"><canvas></canvas><div class="ph"></div></div>
        <div class="btns">
          <button class="rec" title="Record (R)">● Rec</button>
          <button class="mute" title="Mute">Mute</button>
          <button class="undo" title="Undo last take">↶</button>
          <button class="clear" title="Clear track">✕</button>
        </div>
      </div>`,
      )
      .join('');
    $$('.track').forEach((row) => {
      const id = Number(row.dataset.id);
      row.querySelector('.num')!.addEventListener('click', () => selectTrack(id));
      row.querySelector('.lane')!.addEventListener('click', () => selectTrack(id));
      row.querySelector('.rec')!.addEventListener('click', () => record(id));
      row.querySelector('.mute')!.addEventListener('click', () => looper.setMuted(id, !looper.tracks[id].muted));
      row.querySelector('.undo')!.addEventListener('click', () => looper.undo(id));
      row.querySelector('.clear')!.addEventListener('click', () => looper.clear(id));
      row.querySelector<HTMLSelectElement>('.inst')!.addEventListener('change', (e) => {
        looper.setInstrument(id, (e.target as HTMLSelectElement).value as InstrumentName);
      });
    });
  }

  const r = looper.rec;
  looper.tracks.forEach((t) => {
    const row = root.querySelector<HTMLElement>(`.track[data-id="${t.id}"]`)!;
    row.classList.toggle('selected', t.id === selected);
    const armed = r.phase !== 'idle' && r.track === t.id;
    row.querySelector('.rec')!.classList.toggle('armed', armed);
    row.querySelector('.mute')!.classList.toggle('on', t.muted);
    const kind = !t.events.length ? 'Empty' : t.type === 'drums' ? '🥁 Drums' : '🎵 Melody';
    row.querySelector('.kind')!.textContent = `${kind}${t.events.length ? ` · ${t.events.length}` : ''}`;
    const inst = row.querySelector<HTMLSelectElement>('.inst')!;
    inst.hidden = t.type !== 'melody' || !t.events.length;
    inst.value = t.instrument;
    drawLane(row.querySelector('canvas')!, t.id);
  });

  $('#play-btn').textContent = looper.playing ? '■ Stop' : '▶ Play';
}

const DRUM_COLOURS: Record<Drum, string> = { kick: '#ff9f43', snare: '#20d6c7', hat: '#ffd93d' };

function drawLane(c: HTMLCanvasElement, id: number) {
  const ctx = fitCanvas(c);
  const { width: w, height: h } = c;
  ctx.clearRect(0, 0, w, h);
  const beats = looper.loopBeats;
  for (let b = 0; b < beats; b++) {
    ctx.fillStyle = b % 4 === 0 ? '#3a4066' : '#23283f';
    ctx.fillRect((b / beats) * w, 0, 1, h);
  }
  const t = looper.tracks[id];
  const evs = looper.playbackEvents(t);
  const notes = evs.filter((e) => e.kind === 'note').map((e) => (e.kind === 'note' ? e.midi : 0));
  const lo = notes.length ? Math.min(...notes) - 1 : 0;
  const hi = notes.length ? Math.max(...notes) + 1 : 1;
  for (const e of evs) {
    const x = (e.beat / beats) * w;
    if (e.kind === 'hit') {
      const row = DRUMS.indexOf(e.drum);
      ctx.fillStyle = DRUM_COLOURS[e.drum];
      ctx.globalAlpha = t.muted ? 0.3 : 0.4 + e.vel * 0.6;
      ctx.beginPath();
      ctx.arc(x + 3, ((row + 0.5) / 3) * h, Math.max(3, h / 10), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#7c5cff';
      ctx.globalAlpha = t.muted ? 0.3 : 1;
      const y = h - ((e.midi - lo) / (hi - lo)) * h;
      ctx.fillRect(x, y - 3, Math.max(3, (e.beats / beats) * w), 6);
    }
  }
  ctx.globalAlpha = 1;
}

function updatePlayheads() {
  const beat = looper.playing ? looper.currentBeat() : 0;
  const pct = beat < 0 ? 0 : (beat / looper.loopBeats) * 100;
  $$('.lane .ph').forEach((ph) => {
    ph.style.left = `${pct}%`;
    ph.style.opacity = looper.playing && beat >= 0 ? '0.75' : '0';
  });
}

let lastStatus = '';
function updateStatus() {
  const s = looper.status();
  const text = s ? `Track ${s.track + 1}: ${s.label}` : '';
  if (text !== lastStatus) {
    $('#rec-status').textContent = text;
    lastStatus = text;
  }
  if (!s && looper.rec.phase === 'idle' && document.querySelector('.rec.armed')) renderTracks();
}

function renderCalibration() {
  const status = $('#calib-status');
  if (calibTarget) {
    status.textContent = `Make your ${calibTarget.drum} sound… ${calibTarget.left} more`;
  } else {
    const done = DRUMS.filter((d) => calibration[d]?.length).join(', ');
    status.textContent = done ? `Learned: ${done}` : 'Using default detection.';
  }
  $('#calib-badge').textContent = isCalibrated(calibration) ? '✓ personalised' : '';
}

// ---------- voice commands ----------
let heardTimer = 0;
function flashHeard(msg: string) {
  const el = $('#heard');
  el.textContent = msg;
  clearTimeout(heardTimer);
  heardTimer = window.setTimeout(() => {
    el.textContent = 'Try "record", "stop", "faster", "drums", "bass", "clear track 2"';
  }, 4000);
}

let commander: VoiceCommander;
function setupVoice() {
  commander = new VoiceCommander(
    (alts) => {
      const cmd = alts.map(parseCommand).find((c): c is Command => c !== null);
      if (cmd) {
        runCommand(cmd);
        flashHeard(`Heard "${alts[0]}" ✓`);
      } else flashHeard(`Heard "${alts[0]}" but didn't understand`);
    },
    (err) => flashHeard(`Voice error: ${err}`),
  );
  const btn = $('#talk-btn');
  if (!commander.supported) {
    btn.setAttribute('disabled', '');
    btn.textContent = 'Voice commands need Chrome, Edge or Safari';
    return;
  }
  btn.addEventListener('pointerdown', beginCommand);
  btn.addEventListener('pointerup', endCommand);
  btn.addEventListener('pointerleave', () => commandHeld && endCommand());
}

function beginCommand() {
  if (commandHeld) return;
  commandHeld = true;
  stopLiveNote();
  $('#talk-btn').classList.add('listening');
  commander.start();
}

function endCommand() {
  if (!commandHeld) return;
  commandHeld = false;
  gateUntil = performance.now() + 400; // ignore the tail of the spoken word
  $('#talk-btn').classList.remove('listening');
  commander.stop();
}

function runCommand(cmd: Command) {
  switch (cmd.type) {
    case 'record':
      return record(cmd.track ?? selected);
    case 'stop':
      if (looper.playing) togglePlay();
      return;
    case 'play':
      if (!looper.playing) togglePlay();
      return;
    case 'clear':
      return looper.clear(cmd.track ?? selected);
    case 'clearAll':
      return looper.clearAll();
    case 'undo':
      return void looper.undo(cmd.track ?? selected);
    case 'tempo':
      return setTempo(cmd.value ?? Tone.getTransport().bpm.value + (cmd.delta ?? 0));
    case 'mode':
      return setMode(cmd.mode);
    case 'instrument':
      setMode('melody');
      return setInstrument(cmd.name);
    case 'mute':
      return looper.setMuted(cmd.track ?? selected, cmd.on);
    case 'metronome':
      metronomeOn = cmd.on;
      $<HTMLInputElement>('#metronome').checked = cmd.on;
      return;
    case 'select':
      return selectTrack(cmd.track);
  }
}

// ---------- keyboard ----------
function setupKeys() {
  const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
  window.addEventListener('keydown', (e) => {
    if (typing(e)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat && commander.supported) beginCommand();
      return;
    }
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'r') record();
    else if (k === 'p') togglePlay();
    else if (k === 'm') setMode(mode === 'melody' ? 'drums' : 'melody');
    else if (['1', '2', '3', '4'].includes(k)) selectTrack(Number(k) - 1);
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && commandHeld) {
      e.preventDefault();
      endCommand();
    }
  });
}
