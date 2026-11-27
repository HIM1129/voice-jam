# Voice Jam

Make music with nothing but your voice, right in the browser.

- **Hum → Melody**: hum or sing and it plays back as a synth in real time, snapped to a key and scale.
- **Beatbox → Drums**: "boom", "ka" and "tss" trigger kick, snare and hi-hat. It can learn *your* beatbox sounds.
- **Looper**: 4 tracks, 1/2/4-bar loops, count-in, overdub, undo, mute, snap to grid.
- **Voice commands**: hold Space (or the button) and say "record", "stop", "faster", "bass", "clear track 2"…

Everything runs client-side. No server, no samples to download (the instruments and drum kit are synthesized).

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests for the pure logic
npm run build    # type-check + production build into dist/
```

Use **headphones**: otherwise the loops play back into the mic and re-trigger.
Voice commands use the Web Speech API (Chrome, Edge, Safari; not Firefox).

## Controls

| Key | Action |
| --- | --- |
| `R` | Record on the selected track (press again to stop/cancel) |
| `P` | Play / stop |
| `1`–`4` | Select track |
| `M` | Switch melody / drums input |
| hold `Space` | Speak a command |

Spoken commands: `record [track N]`, `stop`, `play`, `faster`, `slower`, `tempo 120`,
`drums`, `melody`, `lead` / `bass` / `flute` / `8-bit` / `pad`, `mute [track N]`, `unmute`,
`undo`, `clear [track N]`, `start over`, `metronome off`, `track N`.

## How it works

```
mic ─► Tone.UserMedia ─┬─► waveform analyser ─► pitchy (McLeod pitch) ─► NoteStabilizer ─► live synth
                       │                                                     └─► Looper.noteOn/Off
                       └─► FFT analyser ─► OnsetDetector + features ─► classifyHit ─► live drum kit
                                                                          └─► Looper.hit
Looper: events stored in beats ─► Tone.Part per track (looping) ─► per-track synth / kit ─► FX buses
```

| File | What it does |
| --- | --- |
| `src/engine/theory.ts` | Frequency ↔ MIDI, scale snapping, `NoteStabilizer` (debounces jittery pitch into note on/off) |
| `src/engine/beatbox.ts` | RMS onset detection, spectral features (centroid, low-band ratio, zero-crossing rate), kick/snare/hat classifier with optional per-user calibration (1-nearest-neighbour) |
| `src/engine/events.ts` | Loop event types, quantize / wrap / dedupe |
| `src/engine/looper.ts` | Transport-synced looper: count-in, arm → record one loop → auto-stop, overdub, undo, mute |
| `src/engine/instruments.ts` | Synth presets, synthesized drum kit, FX buses (delay, reverb, compressor, limiter) |
| `src/engine/commands.ts` | Spoken phrase → command parser |
| `src/engine/speech.ts` | Push-to-talk Web Speech API wrapper |
| `src/main.ts` | UI wiring, animation-frame loop, canvases |

Loops record **note events, not audio**, so they are tiny, perfectly in time, can be quantized after the
fact, survive tempo changes, and a melody track can be switched to a different instrument at any time.

## Known limitations

- Detection runs on `requestAnimationFrame` (about 60 Hz), so there's roughly 20 to 50 ms of input latency.
  Recorded timing is compensated (`Looper.latencyMs`); live monitoring is not.
- The default beatbox classifier is a simple rule of thumb. Use "Teach it your beatbox" for better accuracy.
- Melody input is monophonic (one note at a time), which is how voices work anyway.

## Ideas / roadmap

- Move analysis into an `AudioWorklet` for lower latency.
- "Make it sing": send a recorded vocal to a small GPU service running RVC / Seed-VC with an original voice model.
- Export the jam as WAV or MIDI; share a loop by URL.
- More drum sounds (open hat, clap) via a small trained classifier (e.g. TensorFlow.js).
- AI backing: generate drums to fit your melody (like Magenta DrumBot) or a backing track with ACE-Step.

## Prior art worth reading

Google Magenta Tone Transfer (DDSP), Magenta DrumBot, Beatbot (alexcrist/beatbot),
Loop Supreme (ericyd/loop-supreme), Soundcycle, Loom (IJOL/Loom).

## License

MIT
