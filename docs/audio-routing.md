# Audio routing: what the graph costs in sync

Audio effects and volume boost above 100 % route the media element through Web Audio
([`media-audio-runtime.ts`](../src/platform/media-audio-runtime.ts),
[`audio-graph.ts`](../src/platform/audio-graph.ts)). Two properties of that routing are
contracts for anything that changes the audio path.

## A routed element stays routed

A media element can be captured by one `MediaElementAudioSourceNode` only, and neither
Chromium nor Firefox hands it back to normal playback afterwards. The runtime therefore
creates the graph on the first non-neutral setting and keeps it for the life of the
element: turning every effect off, leaving theater mode or an in-page navigation that
reuses the element leaves it routed. Only a reload, or the player replacing the
element, ends it. Keep neutral settings from creating a graph, and do not add a path
that routes an element the viewer has not asked to process.

## A routed element is not compensated for delay

For ordinary playback the browser shows each frame when its sound is heard: it
subtracts the output device's latency from the media clock. Once the element is routed,
neither engine does. Chromium asks the element for audio with a delay of zero
([`web_audio_source_provider_impl.cc`](https://github.com/chromium/chromium/blob/6c546e034c4cbf755031dc567fe63a43ca48c568/third_party/blink/renderer/platform/media/web_audio_source_provider_impl.cc#L225)),
and Firefox clocks a captured element by the frames its graph has consumed
([`DecodedStream.cpp`](https://github.com/mozilla-firefox/firefox/blob/46b47ff24af5662c33b8651a14f683c6eb03b1f6/dom/media/mediasink/DecodedStream.cpp#L1189)).
The sound then follows the picture by

    AudioContext.baseLatency + AudioContext.outputLatency + latency of the chain

Measured on a null sink this is 34 to 38 ms before any effect adds its own, and it
grows one to one with the output device's latency (TME-293). An extension cannot delay
the picture of a native `<video>`, so the delay cannot be removed, only kept small:

- **The chain has a latency budget.** `latencyBudgetFrames`
  ([`audio-latency-budget.ts`](../src/test-utils/audio-latency-budget.ts)) is the most
  each combination of settings may add: 896 frames for echo reduction, 6 ms for each
  compressor (voice, leveling and the limiter that guards every non-neutral setting)
  and 128 frames for the oversampled ceiling of the top bass level, about 39 ms with
  everything on. [`audio-latency.browser.test.ts`](../src/platform/audio-latency.browser.test.ts)
  renders every combination offline in both engines and fails when one exceeds its
  budget. A stage that needs look-ahead has to raise the budget on purpose.
- **Dry and wet paths are not time-aligned.** Turning a stage on or off moves the
  sound by that stage's latency across the crossfade. Nothing accumulates.
