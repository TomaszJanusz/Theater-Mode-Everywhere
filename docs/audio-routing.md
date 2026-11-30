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
- In both, an element whose context was closed does not go back to normal playback: it
  plays on in silence (measured with all effects on, Linux, PulseAudio null sink).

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

Measured on a null sink this is 34 to 38 ms before any effect adds its own, and it
grows one to one with the output device's latency (TME-293). An extension cannot delay
the picture of a native `<video>`, so the delay cannot be removed, only kept small:

- **The chain has a latency budget.** `latencyBudgetFrames`
  ([`audio-latency-budget.ts`](../src/test-utils/audio-latency-budget.ts)) is what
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
  sound by that stage's latency across the crossfade. Nothing accumulates.
- **Firefox lands elsewhere after a short pause.** In Firefox 155 on Linux with a
  PulseAudio null sink, a routed element that was paused for less than about 8 s
  resumed 0 to 21 ms later than before; after a longer pause it returned within 5 ms.
  Suspending the context on pause is not the cause: the same happened with a context
  that never suspends, and an element that was never routed stayed within 2 ms
  (TME-296). It does not accumulate. Other platforms were not measured.

## The sync check

The budget test cannot see the browser's side of the delay, or a delay that grows.
[`tools/audio-sync`](../tools/audio-sync) measures both in real Chromium and Firefox
([`audio-sync.yml`](../.github/workflows/audio-sync.yml)). It is never a required check.
GitHub runs a schedule, and offers a manual dispatch, only for a workflow file on the
default branch: until `dev` reaches `main` the lane runs on pull requests alone, and
there only when `tools/audio-sync/**` or its workflow change. A pull request that
changes the audio runtime does not start it.

Each browser plays a generated WAV of ticks into a PulseAudio null sink of its own: a
chirp at every whole second and a second chirp whose distance names that second, so a
tick that is a whole second late is not taken for the next one. `parec` records the
sink, a matched filter finds the ticks, and the page's `currentTime` says where the
media clock stood when each was heard ([`signal.ts`](../tools/audio-sync/signal.ts)).
An element that is never routed plays alone before and after the routed one, as the
reference. The rules and their limits are in
[`verdict.ts`](../tools/audio-sync/verdict.ts):

- **Measurement.** Every window needs ticks for 80 % of its seconds that agree with
  each other; the echo worklet must have answered; the context's latencies must be
  ones a null sink can have; and the reference must read the same after the run as
  before, or the recording's clock did not hold. Anything else fails as not measured.
- **Delay.** With every effect on, the routed element trails the reference by
  `baseLatency + outputLatency` plus the chain's budget, give or take a margin.
- **Drift.** Over five minutes with nothing changing, none of the ten 30 s windows
  leaves the first.
- **Recovery.** After a pause, a seek, 1.5x and back to 1x, and 100 effect changes, the
  offset is back where it was. Speed is measured only after it returned to 1x.
- **Canary.** A last run ramps 40 ms of extra delay in behind the runtime. The check
  must measure it as 40 ms and its drift rule must flag it, or the check fails: it
  would no longer see what it guards.

Each limit is a measured value plus a stated margin. The run takes about eight minutes
for both engines at once: five of steady playback, the length at which a drift of
about 1 ms a minute stands clear of what clean runs moved by themselves, and three for
the reference, the actions and the canary.

What it does not show: it compares sound with the media clock, not with video frames,
on a sink that has no latency of its own, in the builds Playwright ships. A real output
device adds its latency to the delay rule's allowance, uncompensated, and can change it
while playing.

Run it locally with a PulseAudio server and its `pactl` and `parec` (see
[browser-tests.md](browser-tests.md) for a throwaway null sink). The check creates its
own 48 kHz sinks; give the server `default-sample-rate = 48000` (`daemon.conf`), or
PulseAudio resamples Chromium's stream and the reference runs 22 ms late:

```sh
pnpm audio:sync                      # both engines, about 8 minutes
pnpm audio:sync --engines=firefox --steady=60
```
