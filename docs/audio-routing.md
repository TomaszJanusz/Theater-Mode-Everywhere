# Audio routing: what the graph costs in sync

Audio effects and volume boost above 100 % route the media element through Web Audio
([`media-audio-runtime.ts`](../src/platform/media-audio-runtime.ts),
[`audio-graph.ts`](../src/platform/audio-graph.ts)). Two properties of that routing are
contracts for anything that changes the audio path.

## A routed element stays routed

The runtime creates one graph per element, on the first non-neutral setting, and keeps
it for the life of the element: turning every effect off, leaving theater mode or an
in-page navigation that reuses the element leaves it routed. Only a reload, or the
player replacing the element, ends it. That is the extension's policy, and what the
browsers enforce differs:

- Chromium 153 rejects a second `MediaElementAudioSourceNode` for an element, in the
  same context, in another one, and after the first context was closed. Firefox 155
  accepts one in all three cases.
- In both of those builds on Linux, an element whose context was closed did not go
  back to normal playback: it played on in silence.

So the runtime never closes the context of an element that is still in the document,
and does not route a retired element again. Keep neutral settings from creating a
graph, and do not add a path that routes an element the viewer has not asked to
process.

## A routed element is not compensated for delay

For ordinary playback the browser shows each frame when its sound is heard: it
subtracts the output device's latency from the media clock. Once the element is routed,
neither engine does. Chromium asks the element for audio with a delay of zero
([`web_audio_source_provider_impl.cc`](https://github.com/chromium/chromium/blob/6c546e034c4cbf755031dc567fe63a43ca48c568/third_party/blink/renderer/platform/media/web_audio_source_provider_impl.cc#L225)),
and Firefox clocks a captured element by the frames its graph has consumed
([`DecodedStream.cpp`](https://github.com/mozilla-firefox/firefox/blob/46b47ff24af5662c33b8651a14f683c6eb03b1f6/dom/media/mediasink/DecodedStream.cpp#L1189)).
The sound then follows the picture by

    AudioContext.baseLatency + AudioContext.outputLatency + latency of the chain

Measured for TME-293 in Chromium 153 and Firefox 155 on Linux, as the time a marked
sound left the browser into a PulseAudio null sink against the element's media clock
(no video frame and no real output device was involved): a routed element with every
effect off trailed one that was never routed by 34 to 38 ms, on a sink for which the
browsers reported about 30 ms of output latency. With a stream buffer of 115 to 130 ms
it trailed by that much more, while the element that was never routed stayed within
5 ms. An extension cannot delay the picture of a native `<video>`, so the delay cannot
be removed, only kept small and told to the viewer:

- **The viewer is told when it is noticeable.** While an element is routed, the MAIN
  world writes what its context reports to `data-theater-audio-output`:
  `baseLatency + outputLatency` in seconds, a space and the sample rate. It does so on
  every settings event, gesture and playback change. The settings menu sends a settings
  event when it opens, and once more 2 s after a change. The controls add the chain's
  budget to it ([`audio-latency.ts`](../src/audio-latency.ts)) and, from
  `AUDIO_DELAY_NOTICE_MS`, show a note under the audio rows with the delay and how to
  remove it. Chromium 153 reports an `outputLatency` of 0 until it has measured the
  device: 0.8 to 1.7 s after a context starts and 10 to 80 ms after it resumes, on a
  PulseAudio null sink. Firefox 155 keeps the last value through a suspend. A report of
  0 leaves only the base latency and the chain, which stay below the threshold, so it
  shows nothing.
- **The chain has a latency budget.** `chainLatencyFrames`
  ([`audio-latency.ts`](../src/audio-latency.ts)) is what
  each combination of settings adds: 896 frames for echo reduction, 6 ms for each
  compressor (voice, leveling and the limiter that guards every non-neutral setting)
  and, for the oversampled ceiling of the top bass level, 128 frames in Chromium and 8
  in Firefox; about 39 and 37 ms with everything on.
  [`audio-latency.browser.test.ts`](../src/platform/audio-latency.browser.test.ts)
  renders every combination offline at 48 kHz in both engines, and neutral and
  everything-on at 44.1 kHz, and fails when one is more than two frames from its
  budget. Other rates are not measured. A stage that needs look-ahead has to raise
  the budget on purpose.
- **Dry and wet paths are not time-aligned.** Turning a stage on or off moves the
  sound by that stage's latency across the crossfade. In the same measurement, 115
  changes of settings in a row left the delay where a fresh start has it. Echo
  reduction lets its processor go when the media ends or empties and starts a fresh one
  for a replay or the next media, so those cross over the same way. That includes media
  that plays again before the fade-out from the end has finished: the old processor still
  holds that end, and Firefox, which feeds an ended source no channels, never flushes it.
  A pause keeps the processor and resumes without a crossfade. A stage that comes on
  while its context is suspended keeps its hold and ramp in audio time, so they play out
  after the resume.
- **Firefox lands elsewhere after a short pause.** In Firefox 155 on Linux with a
  PulseAudio null sink, a routed element that was paused for less than about 8 s
  resumed 0 to 21 ms later than before; after a longer pause it returned within 5 ms.
  Suspending the context on pause is not the cause: the same happened with a context
  that never suspends, and an element that was never routed stayed within 2 ms
  (TME-296). Twelve pauses in a row did not add up. Other platforms were not measured.
