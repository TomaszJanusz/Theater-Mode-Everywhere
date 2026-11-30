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
- **Firefox lands elsewhere after a short pause.** A routed element that was paused
  for less than about 8 s resumes 0 to 21 ms later than before; after a longer pause
  it returns within 5 ms. Suspending the context on pause is not the cause: the same
  happens with a context that never suspends, and an element that was never routed
  stays within 2 ms (TME-296). It does not accumulate.

## The sync check

The budget test cannot see the browser's side of the delay, or a delay that grows.
[`tools/audio-sync`](../tools/audio-sync) measures it end to end, nightly and on
dispatch ([`audio-sync.yml`](../.github/workflows/audio-sync.yml)); it is never a
required check, and on pull requests it runs only when the check itself changes.
GitHub schedules a workflow from the default branch only, so on `dev` it runs by
dispatch or pull request until `dev` reaches `main`.

Chromium and Firefox each play a generated WAV with a chirp at every whole second
through the production runtime, chain and worklet into a PulseAudio null sink of their
own. `parec` records the sink, a matched filter finds the chirps, and the page's
`currentTime` says what the picture showed when each one left the browser
([`signal.ts`](../tools/audio-sync/signal.ts)). The rules and their limits are in
[`verdict.ts`](../tools/audio-sync/verdict.ts):

- **Delay.** With every effect on, the element is later than one that was never routed
  by no more than `baseLatency + outputLatency` plus the chain's budget, plus a margin.
- **Drift.** Over five minutes with nothing changing, the offset ends where it began.
- **Recovery.** After a pause, a seek, a speed change, 100 effect changes and stalls of
  the audio worklet thread, the offset is back where it was.
- **Canary.** A last run ramps 40 ms of extra delay in behind the runtime. The check
  must measure it as 40 ms and its drift rule must flag it, or the check fails: it
  would no longer see what it guards.

Each limit is a measured value plus a stated margin, on a null sink; a real device adds
its own latency to the first rule's allowance and changes nothing else. The run takes
about eight minutes for both engines at once: five of steady playback, the length at
which a drift of about 1 ms a minute stands clear of what three clean runs moved by
themselves (0.7 ms in Chromium, 1.2 ms in Firefox), and three for the reference, the
actions and the canary.

Run it locally with a PulseAudio server and its `pactl` and `parec` (see
[browser-tests.md](browser-tests.md) for a throwaway null sink). The check creates its
own 48 kHz sinks; give the server `default-sample-rate = 48000` (`daemon.conf`), or
PulseAudio resamples Chromium's stream and the delay rule loosens by the 22 ms that adds:

```sh
pnpm audio:sync                      # both engines, about 8 minutes
pnpm audio:sync --engines=firefox --steady=60 --out=/tmp/audio-sync
```

It proves the extension's graph and the browser builds Playwright ships, not a real
output device: a null sink has no latency of its own that could change.
