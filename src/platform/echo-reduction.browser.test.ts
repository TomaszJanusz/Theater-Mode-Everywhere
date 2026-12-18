import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import type { Page } from 'playwright';

import { AWAIT_ECHO_WORKLET, ECHO_CHAIN_BUNDLE, serveEchoWorklet } from '../test-utils/echo-worklet-server';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { testEngines } from '../test-utils/test-engines';

// The audio chain renders offline, so no audio device is involved.
// What a strict host sends: scripts from itself only, so WebAssembly may not compile.
const STRICT_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'";

const browsers = sharedEngineBrowsers();
const server = serveEchoWorklet((url): Record<string, string> => (url.searchParams.has('strict') ? { 'content-security-policy': STRICT_CSP } : {}));

async function open(test: TestContext, engine: 'chromium' | 'firefox', strict = false): Promise<Page> {
  const context = await browsers[engine].newContext(test);
  const page = await context.newPage();
  await page.goto(`${server.origin()}/${strict ? '?strict' : ''}`);
  await page.addScriptTag({ content: ECHO_CHAIN_BUNDLE });
  return page;
}

type Result = { unavailable: boolean; delay: number; tail: number; voice: number; renderMs: number; seconds: number };

/**
 * Renders reverberant speech-like bursts through the chain with only `echo` set. Rendering starts
 * once the worklet has answered (Firefox has no OfflineAudioContext.suspend), so the stage is
 * already fading in at the first frame, as it would in a context that keeps playing.
 */
const RENDER = `(async ({ echo, seconds, origin }) => {
  const rate = 48000, n = rate * seconds;
  const ctx = new OfflineAudioContext(2, n, rate);
  const buffer = ctx.createBuffer(2, n, rate);
  let seed = 1;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1;
  const dry = new Float32Array(n);
  // Noise in the speech bands, where the DSP acts: three low-pass poles at 1.5 kHz, two high-pass at 150 Hz.
  const low = [0, 0, 0], slow = [0, 0];
  for (let i = 0; i < n; i++) {
    const t = (i / rate) % 0.6;
    let value = random();
    for (let pole = 0; pole < 3; pole++) value = low[pole] += 0.2 * (value - low[pole]);
    for (let pole = 0; pole < 2; pole++) value -= slow[pole] += 0.02 * (value - slow[pole]);
    dry[i] = t < 0.25 ? 0.2 * value * Math.min(1, t / 0.005, (0.25 - t) / 0.005) : 0;
  }
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    data.set(dry);
    // An RT60 0.8 s tail, every 32nd tap, different per channel.
    for (let tap = 240; tap < 0.8 * rate; tap += 32) {
      const h = 0.12 * Math.sqrt(32) * random() * Math.exp(-3 * Math.LN10 * tap / rate / 0.8);
      for (let i = tap; i < n; i++) data[i] += h * dry[i - tap];
    }
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  ${AWAIT_ECHO_WORKLET}
  let unavailable = false;
  const chain = EchoChain.createAudioChain(ctx, {
    load: EchoChain.createEchoLoader(() => origin + '/echo-reduction.js'),
    onUnavailable: () => { unavailable = true; answered(); }
  });
  source.connect(chain.input);
  chain.output.connect(ctx.destination);
  chain.apply({ voice: 'off', leveling: 'off', bass: 'original', echo });
  source.start();
  if (echo !== 'off') await answer;
  const started = performance.now();
  const out = await ctx.startRendering();
  const renderMs = performance.now() - started;
  restoreWorkletNode();
  chain.dispose();
  // The worklet adds 896 samples and the limiter that guards any effect its look-ahead; align on the dry voice.
  const L = out.getChannelData(0), input = buffer.getChannelData(0);
  let delay = 0, best = -Infinity;
  for (let lag = 0; lag < 1600; lag++) {
    let sum = 0;
    for (let i = rate; i < Math.min(2 * rate, n - 1600); i += 2) sum += L[i + lag] * dry[i];
    if (sum > best) { best = sum; delay = lag; }
  }
  let tailOut = 0, tailIn = 0, cross = 0, own = 0, crossIn = 0;
  for (let i = rate; i + delay < n; i++) {
    const t = (i / rate) % 0.6;
    if (t > 0.33 && t < 0.58) { tailOut += L[i + delay] ** 2; tailIn += input[i] ** 2; }
    if (t > 0.05 && t < 0.22) { cross += L[i + delay] * dry[i]; crossIn += input[i] * dry[i]; own += dry[i] ** 2; }
  }
  return { unavailable, delay, tail: 10 * Math.log10(tailOut / tailIn), voice: 20 * Math.log10(cross / crossIn), renderMs, seconds };
})`;

const render = (page: Page, echo: 'off' | 'light' | 'strong', seconds = 4) =>
  page.evaluate(`${RENDER}(${JSON.stringify({ echo, seconds, origin: server.origin() })})`) as Promise<Result>;

type Entry = { unavailable: boolean; created: number; on: number; lowest: number; step: number };

/**
 * A steady level through the echo stage alone. At 0.2 s, on a suspended context, the stage is turned off
 * or goes idle, which releases its worklet; at 0.5 s, still suspended, it is turned on again or leaves
 * idle, and the context resumes only once the fresh worklet has answered: the order of a resume in real
 * Chromium, where the worklet answers in about a millisecond and the context still reads 'suspended'.
 * Reports the lowest output and the largest step between two samples in the 60 ms after 0.5 s. Without
 * an echo to remove, the DSP passes the level for longer than that.
 */
const ENTER = `(async ({ origin, mode }) => {
  const rate = 48000, n = rate;
  const ctx = new OfflineAudioContext(2, n, rate);
  const buffer = ctx.createBuffer(2, n, rate);
  for (let ch = 0; ch < 2; ch++) buffer.getChannelData(ch).fill(0.4);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  // Resolves one task after each worklet's answer, once the stage's own handler has connected it.
  const answers = [0, 1].map(() => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; });
  let created = 0;
  const NativeWorkletNode = AudioWorkletNode;
  window.AudioWorkletNode = class extends NativeWorkletNode {
    constructor(...args) {
      super(...args);
      const answer = answers[created++];
      this.port.addEventListener('message', () => {
        const next = new MessageChannel();
        next.port1.onmessage = () => answer?.resolve();
        next.port2.postMessage(0);
      });
    }
  };
  let unavailable = false;
  const stage = EchoChain.echoStage(ctx, {
    load: EchoChain.createEchoLoader(() => origin + '/echo-reduction.js'),
    onUnavailable: () => { unavailable = true; answers.forEach(answer => answer.resolve()); }
  });
  source.connect(stage.input);
  stage.output.connect(ctx.destination);
  stage.set('strong');
  source.start();
  await answers[0].promise;
  void ctx.suspend(0.2).then(() => {
    if (mode === 'idle') stage.setIdle(true);
    else stage.set('off');
    void ctx.resume();
  });
  let on = 0;
  void ctx.suspend(0.5).then(async () => {
    on = Math.round(ctx.currentTime * rate);
    if (mode === 'idle') stage.setIdle(false);
    else stage.set('strong');
    await answers[1].promise;
    void ctx.resume();
  });
  const out = (await ctx.startRendering()).getChannelData(0);
  window.AudioWorkletNode = NativeWorkletNode;
  stage.dispose();
  let lowest = Infinity, step = 0;
  for (let i = on; i < on + 0.06 * rate; i++) {
    lowest = Math.min(lowest, out[i]);
    step = Math.max(step, Math.abs(out[i + 1] - out[i]));
  }
  return { unavailable, created, on, lowest, step };
})`;

type ProbeStat = { id: number; processCalls: number; returnedFalse: number; stopped: boolean; hasDsp: boolean };
type StopResult = { unavailable: boolean; stats: ProbeStat[]; maxDiff: number };

/**
 * Compiles the echo stage, then turns it off or marks it idle before rendering 1 s (375 quanta).
 * Proves that both engines retire the processor (at most one `process()` returning `false`, WASM
 * dropped) and pass the dry signal through untouched.
 */
const STOP_WHEN_INACTIVE = `(async ({ origin, mode }) => {
  const rate = 48000, n = rate;
  const ctx = new OfflineAudioContext(2, n, rate);
  const buffer = ctx.createBuffer(2, n, rate);
  for (let ch = 0; ch < 2; ch++) buffer.getChannelData(ch).fill(0.3);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  ${AWAIT_ECHO_WORKLET}
  let unavailable = false;
  const stage = EchoChain.echoStage(ctx, {
    load: EchoChain.createEchoLoader(() => origin + '/probe/echo-reduction.js'),
    onUnavailable: () => { unavailable = true; answered(); }
  });
  source.connect(stage.input);
  stage.output.connect(ctx.destination);
  stage.set('strong');
  source.start();
  await answer;
  restoreWorkletNode();
  const inspector = new AudioWorkletNode(ctx, '__echoProbe');
  if (mode === 'off') stage.set('off');
  else stage.setIdle(true);
  // Wait one round-trip on the worklet thread so the stop message posted before this has been handled.
  await new Promise(resolve => {
    inspector.port.onmessage = () => resolve();
    inspector.port.postMessage('dump');
  });
  const out = (await ctx.startRendering()).getChannelData(0);
  const stats = await new Promise(resolve => {
    inspector.port.onmessage = event => resolve(event.data);
    inspector.port.postMessage('dump');
  });
  inspector.port.close();
  stage.dispose();
  let maxDiff = 0;
  for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - 0.3));
  return { unavailable, stats, maxDiff };
})`;

describe('echo reduction in the audio chain', () => {
  for (const engine of testEngines()) {
    it(`${engine}: compiles the shipped DSP in the worklet and shortens the room tail`, async (test) => {
      const page = await open(test, engine);
      const off = await render(page, 'off');
      assert.equal(off.unavailable, false);
      assert.ok(Math.abs(off.tail) < 0.05 && Math.abs(off.voice) < 0.05, `off is a bypass (${off.tail.toFixed(2)} dB)`);
      const light = await render(page, 'light');
      const strong = await render(page, 'strong');
      assert.equal(light.unavailable || strong.unavailable, false, 'the DSP loads on a page without a CSP');
      assert.ok(light.tail < -4, `Light lowers the tail (${light.tail.toFixed(1)} dB)`);
      assert.ok(strong.tail < light.tail - 2, `Strong lowers it further (${strong.tail.toFixed(1)} dB)`);
      assert.ok(light.voice > -2.5 && strong.voice > -4.5, `the voice stays (${light.voice.toFixed(1)}, ${strong.voice.toFixed(1)} dB)`);
    });

    it(`${engine}: retires the worklet and drops its WASM when turned off or idle`, async (test) => {
      const page = await open(test, engine);
      for (const mode of ['off', 'idle'] as const) {
        const result = await page.evaluate(`${STOP_WHEN_INACTIVE}(${JSON.stringify({ origin: server.origin(), mode })})`) as StopResult;
        assert.equal(result.unavailable, false);
        assert.equal(result.stats.length, 1);
        const [stat] = result.stats;
        assert.equal(stat.stopped, true, `${mode}: processor marked stopped`);
        assert.equal(stat.hasDsp, false, `${mode}: WASM instance dropped`);
        assert.ok(stat.processCalls <= 1, `${mode}: stopped processor does not keep polling (${stat.processCalls} calls in 1 s)`);
        assert.equal(stat.returnedFalse, stat.processCalls, `${mode}: any final process() call returns false`);
        assert.ok(result.maxDiff < 1e-5, `${mode}: dry signal passes untouched (diff ${result.maxDiff})`);
      }
    });

    // Firefox has no OfflineAudioContext.suspend, so nothing can change while it renders offline.
    if (engine === 'chromium') it(`${engine}: comes on, and back after idle, during sound without a dip or a jump`, async (test) => {
      const page = await open(test, engine);
      for (const mode of ['off', 'idle'] as const) {
        const entry = await page.evaluate(`${ENTER}(${JSON.stringify({ origin: server.origin(), mode })})`) as Entry;
        assert.equal(entry.unavailable, false);
        assert.equal(entry.created, 2, `${mode}: the stage let its first worklet go and started a fresh one`);
        // Settling the fade on the suspended context started the fresh worklet at once: its 896 samples of
        // start-up silence took the level to 0. Fading before they had passed took it to 0.15 and let it jump back.
        assert.ok(entry.lowest > 0.39, `${mode}: the level holds while the stage fades in (lowest ${entry.lowest.toFixed(3)} of 0.4)`);
        assert.ok(entry.step < 0.01, `${mode}: and nothing jumps (largest step ${entry.step.toFixed(4)})`);
      }
    });

    it(`${engine}: reports echo reduction unavailable where the page CSP forbids WebAssembly`, async (test) => {
      const page = await open(test, engine, true);
      const strong = await render(page, 'strong', 2);
      assert.equal(strong.unavailable, true, 'the stage reports the failed compile');
      assert.ok(Math.abs(strong.tail) < 0.05 && Math.abs(strong.voice) < 0.05, `and stays a bypass (${strong.tail.toFixed(2)} dB)`);
    });
  }
});
