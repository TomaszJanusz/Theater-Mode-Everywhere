import type { AudioSettings } from '../audio-settings';
import { echoWasmUrl } from '../protocol/audio-assets';

import { createAudioCrossfade } from './audio-crossfade';
import type { EchoLevel } from './echo-reduction-presets';

export const ECHO_PROCESSOR = 'theater-echo-reduction';
// The DSP answers 896 samples late, and a connection takes effect up to a few render quanta after it is made.
const WARMUP_FRAMES = 896 + 3 * 128;

/**
 * MAIN to worklet: the WebAssembly bytes once (compiled there, under the page's CSP), then levels,
 * and `null` to stop the processor and drop its WASM memory. The worklet answers the bytes once
 * with a boolean: whether the DSP compiled.
 */
export type EchoCommand = ArrayBuffer | EchoLevel | null;

/** Adds the worklet module to a context and resolves with the DSP bytes; rejects where that cannot work. */
export type EchoLoader = (ctx: BaseAudioContext) => Promise<ArrayBuffer>;
/** How the stage loads its worklet, and whom it tells when it cannot run on this page. */
export type EchoSupport = { load: EchoLoader; onUnavailable(): void };

/**
 * Captures `fetch` and `addModule` at document_start, before page code could wrap them and read the
 * extension URLs, which in Firefox identify the profile. The bytes are fetched once per document.
 * Each fresh processor adds the module again; the worklet's module map evaluates it once per context.
 */
export function createEchoLoader(workletUrl: () => string | null): EchoLoader {
  const apply = Reflect.apply;
  const pageFetch = window.fetch;
  // AudioWorklet exists only in secure contexts.
  const addModule = window.AudioWorklet && AudioWorklet.prototype.addModule;
  let bytes: Promise<ArrayBuffer> | undefined;
  return async ctx => {
    const url = workletUrl();
    if (!url || !addModule) throw new Error('unavailable');
    bytes ??= (apply(pageFetch, window, [echoWasmUrl(url)]) as Promise<Response>).then(response => response.arrayBuffer());
    await apply(addModule, ctx.audioWorklet, [url]);
    // Each worklet compiles its own copy; the cached original stays intact.
    return (await bytes).slice(0);
  };
}

/**
 * The first stage of the chain. It stays dry until the worklet has compiled the DSP, so a level chosen
 * meanwhile starts with its fade-in once ready. A failure (a CSP without 'wasm-unsafe-eval', no
 * AudioWorklet, a revoked extension URL, a processor that throws) reports `onUnavailable` and leaves
 * the stage dry for good.
 * Off, or idle with no media left to play, the worklet is stopped and released, so neither browser
 * keeps calling it or keeps its WASM memory; coming back starts a fresh processor. A pause keeps it:
 * a suspended context does not call it, and the resume continues the sound it holds.
 */
export function echoStage(ctx: BaseAudioContext, support: EchoSupport | undefined) {
  const entry = ctx.createGain();
  const exit = ctx.createGain();
  let level: AudioSettings['echo'] = 'off';
  let idle = false;
  let node: AudioWorkletNode | undefined;
  // 0: idle, 1: loading/compiling, 2: ready, 3: disposed or failed (no further loads or reports).
  let state = 0;
  let epoch = 0;

  const release = () => {
    epoch++;
    if (state < 3) state = 0;
    const current = node;
    if (!current) return;
    node = undefined;
    const { port } = current;
    current.onprocessorerror = port.onmessage = null;
    port.postMessage(null satisfies EchoCommand);
    port.close();
    entry.disconnect();
    current.disconnect();
  };
  const fade = createAudioCrossfade(ctx, {
    input: entry,
    output: exit,
    latency: WARMUP_FRAMES / ctx.sampleRate,
    onDetach: release
  });
  const fail = (forEpoch: number) => {
    if (state === 3 || forEpoch !== epoch) return;
    state = 3;
    release();
    // A processor that dies while the effect is on leaves the wet path with nothing in it: back to dry.
    fade.setActive(false, true);
    if (support) support.onUnavailable();
  };
  const start = (load: EchoLoader) => {
    const run = ++epoch;
    state = 1;
    load(ctx).then(bytes => {
      if (state === 3 || run !== epoch) return;
      // Two channels in and out: like the voice stage, a 5.1 source is downmixed with its centre kept.
      const worklet = node = new AudioWorkletNode(ctx, ECHO_PROCESSOR, { outputChannelCount: [2], channelCountMode: 'explicit' });
      const { port } = worklet;
      worklet.onprocessorerror = () => fail(run);
      port.onmessage = (event: MessageEvent<boolean>) => {
        if (state !== 1 || run !== epoch) return;
        if (!event.data) return fail(run);
        state = 2;
        entry.connect(worklet).connect(exit);
        sync();
      };
      port.postMessage(bytes satisfies EchoCommand, [bytes]);
      // Send the current level right behind the bytes so the DSP is already configured on its first quantum.
      if (level !== 'off') port.postMessage(level satisfies EchoCommand);
    }).catch(() => fail(run));
  };
  const sync = () => {
    if (state === 3) return;
    if (idle || level === 'off') {
      fade.setActive(false);
      if (state === 1) release();
      return;
    }
    if (state === 2 && node) {
      node.port.postMessage(level satisfies EchoCommand);
      fade.setActive(true);
      return;
    }
    if (state === 0) {
      if (support) start(support.load);
      else fail(epoch);
    }
  };

  return {
    input: fade.input,
    output: fade.output,
    set(next: AudioSettings['echo']) {
      level = next;
      sync();
    },
    setIdle(next: boolean) {
      if (idle === next) return;
      idle = next;
      // Media that plays again before the fade-out from its end has finished gets a fresh processor: the old
      // one still holds that end, and Firefox, which feeds an ended source no channels, never flushes it.
      if (!next) fade.setActive(false, true);
      sync();
    },
    // Safe to repeat, and after a failure.
    dispose() {
      state = 3;
      release();
      fade.dispose();
      entry.disconnect();
      exit.disconnect();
    }
  };
}
