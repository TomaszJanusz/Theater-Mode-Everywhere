import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import type { Page } from 'playwright';

import { AUDIO_SETTING_NAMES, DEFAULT_AUDIO_SETTINGS, audioLevels, type AudioSettings } from '../audio-settings';
import { LATENCY_SLACK_FRAMES, latencyBudgetFrames } from '../test-utils/audio-latency-budget';
import { AWAIT_ECHO_WORKLET, ECHO_CHAIN_BUNDLE, serveEchoWorklet } from '../test-utils/echo-worklet-server';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { testEngines, type TestEngine } from '../test-utils/test-engines';

// Sound that passes through the chain reaches the listener late by the chain's latency, and nothing
// compensates for it once an element is routed (docs/audio-routing.md). Rendered offline: no audio device.
const browsers = sharedEngineBrowsers();
const server = serveEchoWorklet();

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
const MEASURE = `(async ({ cases, rate, extraFrames, origin }) => {
  const span = 4096, lags = 2400;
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

async function measure(test: TestContext, engine: TestEngine, cases: AudioSettings[], rate = 48_000, extraFrames = 0): Promise<number[]> {
  const context = await browsers[engine].newContext(test);
  const page: Page = await context.newPage();
  await page.goto(server.origin());
  await page.addScriptTag({ content: ECHO_CHAIN_BUNDLE });
  return page.evaluate(`${MEASURE}(${JSON.stringify({ cases, rate, extraFrames, origin: server.origin() })})`) as Promise<number[]>;
}

const label = (settings: AudioSettings) => AUDIO_SETTING_NAMES.map(name => `${name} ${settings[name]}`).join(', ');
const ALL: AudioSettings = { voice: 'strong', leveling: 'strong', bass: 'moaaarr', echo: 'strong' };

describe('latency of the audio chain', () => {
  for (const engine of testEngines()) {
    it(`${engine}: every effect combination stays within its latency budget`, async (test) => {
      const cases = combinations();
      const delays = await measure(test, engine, cases);
      const over: string[] = [];
      const under: string[] = [];
      for (const [index, settings] of cases.entries()) {
        const budget = latencyBudgetFrames(settings, 48_000);
        const row = `${label(settings)}: ${delays[index]} frames, budget ${budget}`;
        if (delays[index] > budget) over.push(row);
        // A stage that no longer delays, or a measurement that found nothing, leaves the budget meaningless.
        if (delays[index] < budget - LATENCY_SLACK_FRAMES) under.push(row);
      }
      assert.deepEqual(over, [], 'no combination delays sound beyond its budget');
      assert.deepEqual(under, [], 'and each budget is the delay its stages really add');
    });

    it(`${engine}: the budget follows the sample rate, and a delay behind the chain is measured`, async (test) => {
      const [neutral, all] = await measure(test, engine, [DEFAULT_AUDIO_SETTINGS, ALL], 44_100);
      assert.equal(neutral, 0, 'untouched audio is not delayed');
      const budget = latencyBudgetFrames(ALL, 44_100);
      assert.ok(all <= budget && all >= budget - LATENCY_SLACK_FRAMES, `all effects at 44.1 kHz: ${all} frames, budget ${budget}`);
      // What the first case must catch: 100 more frames anywhere in the path are 100 more frames measured.
      const [delayed, delayedAll] = await measure(test, engine, [DEFAULT_AUDIO_SETTINGS, ALL], 44_100, 100);
      assert.equal(delayed, 100);
      assert.equal(delayedAll, all + 100);
    });
  }
});
