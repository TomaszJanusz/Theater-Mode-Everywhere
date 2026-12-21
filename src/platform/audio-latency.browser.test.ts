import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import type { Page } from 'playwright';

import { chainLatencyFrames } from '../audio-latency';
import { AUDIO_SETTING_NAMES, DEFAULT_AUDIO_SETTINGS, audioLevels, type AudioSettings } from '../audio-settings';
import { AWAIT_ECHO_WORKLET, ECHO_CHAIN_BUNDLE, serveEchoWorklet } from '../test-utils/echo-worklet-server';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { testEngines, type TestEngine } from '../test-utils/test-engines';

// Sound that passes through the chain reaches the listener late by the chain's latency, and nothing
// compensates for it once an element is routed (docs/audio-routing.md). Rendered offline: no audio device.
const browsers = sharedEngineBrowsers();
const server = serveEchoWorklet();
/** How far a measurement may be from its budget: the correlation peak is found to the frame. */
const LATENCY_TOLERANCE_FRAMES = 2;

/** Every combination of the levels the settings offer. */
function combinations(): AudioSettings[] {
  let all: AudioSettings[] = [DEFAULT_AUDIO_SETTINGS];
  for (const name of AUDIO_SETTING_NAMES) {
    all = all.flatMap(settings => audioLevels(name).map(level => ({ ...settings, [name]: level })));
  }
  return all;
}

/**
 * Renders white noise through the chain at each of `cases` and returns, per case, the lag in frames at which
 * the output correlates best with the input. `extraFrames` puts a plain delay behind the chain.
 */
const MEASURE = `(async ({ cases, rate, extraFrames, lags, origin }) => {
  const span = 4096;
  const noise = (n) => {
    const data = new Float32Array(n);
    let seed = 7;
    for (let i = 0; i < n; i++) data[i] = 0.05 * ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1);
    return data;
  };
  const delays = [];
  for (const settings of cases) {
    // The worklet takes its level from a message with no reply, so the echo stage may come on a little into
    // the render: those cases render two seconds and are measured from where the output starts.
    const n = Math.round(rate * (settings.echo === 'off' ? 0.3 : 2));
    const dry = noise(n);
    const ctx = new OfflineAudioContext(2, n, rate);
    const buffer = ctx.createBuffer(2, n, rate);
    buffer.getChannelData(0).set(dry);
    buffer.getChannelData(1).set(dry);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    ${AWAIT_ECHO_WORKLET}
    let unavailable = false;
    const chain = EchoChain.createAudioChain(ctx, {
      load: EchoChain.createEchoLoader(() => origin + '/echo-reduction.js'),
      onUnavailable: () => { unavailable = true; answered(); }
    });
    const tail = ctx.createDelay(1);
    tail.delayTime.value = extraFrames / rate;
    source.connect(chain.input);
    chain.output.connect(tail).connect(ctx.destination);
    chain.apply(settings);
    source.start();
    if (settings.echo !== 'off') await answer;
    const out = (await ctx.startRendering()).getChannelData(0);
    restoreWorkletNode();
    chain.dispose();
    if (unavailable) throw new Error('echo reduction did not load');
    const from = out.findIndex(sample => sample !== 0) + lags;
    if (from < lags || from + span + lags > n) throw new Error('the chain stayed silent for the render');
    let delay = -1, best = 0;
    for (let lag = 0; lag < lags; lag++) {
      let sum = 0;
      for (let i = from; i < from + span; i++) sum += out[i + lag] * dry[i];
      if (sum > best) { best = sum; delay = lag; }
    }
    delays.push(delay);
  }
  return delays;
})`;

/** `lags`: how many frames of delay the search covers; it has to reach past the largest budget. */
async function measure(test: TestContext, engine: TestEngine, cases: AudioSettings[], rate = 48_000, extraFrames = 0): Promise<number[]> {
  const context = await browsers[engine].newContext(test);
  const page: Page = await context.newPage();
  await page.goto(server.origin());
  await page.addScriptTag({ content: ECHO_CHAIN_BUNDLE });
  const lags = chainLatencyFrames(ALL, rate, engine) + extraFrames + 256;
  return page.evaluate(`${MEASURE}(${JSON.stringify({ cases, rate, extraFrames, lags, origin: server.origin() })})`) as Promise<number[]>;
}

const ALL: AudioSettings = { voice: 'strong', leveling: 'strong', bass: 'moaaarr', echo: 'strong' };
const label = (settings: AudioSettings) => AUDIO_SETTING_NAMES.map(name => `${name} ${settings[name]}`).join(', ');
describe('latency of the audio chain', () => {
  for (const engine of testEngines()) {
    it(`${engine}: every effect combination delays sound by its budget at 48 kHz`, async (test) => {
      const cases = combinations();
      const delays = await measure(test, engine, cases);
      const off: string[] = [];
      for (const [index, settings] of cases.entries()) {
        const budget = chainLatencyFrames(settings, 48_000, engine);
        // More is a regression in sync; less means a stage no longer runs, or the budget is stale.
        if (Math.abs(delays[index] - budget) > LATENCY_TOLERANCE_FRAMES) off.push(`${label(settings)}: ${delays[index]} frames, budget ${budget}`);
      }
      assert.deepEqual(off, []);
    });

    it(`${engine}: the budget follows the sample rate, and a delay behind the chain is measured`, async (test) => {
      const [neutral, all] = await measure(test, engine, [DEFAULT_AUDIO_SETTINGS, ALL], 44_100);
      assert.equal(neutral, 0, 'untouched audio is not delayed');
      const budget = chainLatencyFrames(ALL, 44_100, engine);
      assert.ok(Math.abs(all - budget) <= LATENCY_TOLERANCE_FRAMES, `all effects at 44.1 kHz: ${all} frames, budget ${budget}`);
      // What the first case must catch: 100 more frames anywhere in the path are 100 more frames measured.
      const [delayed, delayedAll] = await measure(test, engine, [DEFAULT_AUDIO_SETTINGS, ALL], 44_100, 100);
      assert.equal(delayed, 100);
      assert.equal(delayedAll, all + 100);
    });
  }
});
