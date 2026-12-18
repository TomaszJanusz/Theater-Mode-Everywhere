import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';

import { chromium, firefox, type Page } from 'playwright';

import { AUDIO_RUNTIME_BUNDLE, fixtureDataUrl, installRuntime, openWatchPage } from '../test-utils/audio-runtime-harness';
import { nativeAudioLaunchOptions, requireAudioSink } from '../test-utils/audio-sink';
import { ECHO_CHAIN_BUNDLE, serveEchoWorklet } from '../test-utils/echo-worklet-server';
import { sharedTestBrowser } from '../test-utils/test-browser';
import { testEngines } from '../test-utils/test-engines';

import type { EchoLoader } from './echo-reduction';

// The native lane: real Web Audio, real playback and a real output device. Keep it
// small. The suspend/resume/retire rules run in node (media-audio-lifecycle.test.ts)
// and the DOM wiring against a controlled context in
// media-audio-runtime-wiring.browser.test.ts; this file proves that the real browsers
// honour them, that the effects are audible in the spectrum and that echo reduction
// leaves no gap across a real pause or a replay.
const VOD = fixtureDataUrl('vod.webm');
const TONE = fixtureDataUrl('tone.webm');
const echoServer = serveEchoWorklet();

type NativeProbe = {
  contexts: AudioContext[]; sources: string[]; sourceNodes: AudioNode[]; gains: GainNode[]; outputs: AudioNode[]; ready: number;
  analysers?: AnalyserNode[];
};
declare global {
  interface Window { nativeAudioProbe: NativeProbe }
}

const engines = { chromium, firefox };

/** Records the runtime's contexts, sources, gains and the nodes it connects to the destination. */
async function observeAudio(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = window.nativeAudioProbe = { contexts: [], sources: [], sourceNodes: [], gains: [], outputs: [], ready: 0 } as NativeProbe;
    const NativeAudioContext = window.AudioContext;
    window.AudioContext = class extends NativeAudioContext {
      constructor() {
        super();
        probe.contexts.push(this);
      }
      override createMediaElementSource(media: HTMLMediaElement): MediaElementAudioSourceNode {
        probe.sources.push(media.id);
        const source = super.createMediaElementSource(media);
        probe.sourceNodes.push(source);
        return source;
      }
      override createGain(): GainNode {
        const gain = super.createGain();
        probe.gains.push(gain);
        return gain;
      }
    };
    const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
    AudioNode.prototype.connect = function(this: AudioNode, ...args: unknown[]) {
      if (args[0] instanceof AudioDestinationNode) probe.outputs.push(this);
      return connect.apply(this, args);
    } as typeof AudioNode.prototype.connect;
    window.addEventListener('theater-everywhere-boost-ready', () => probe.ready++);
  });
}

async function boot(context: Awaited<ReturnType<ReturnType<typeof sharedTestBrowser>['newContext']>>, media: string): Promise<Page> {
  await requireAudioSink(context);
  const page = await context.newPage();
  await openWatchPage(page);
  await observeAudio(page);
  await installRuntime(page, media);
  return page;
}

const BANDS = [80, 440, 880] as const;
type Band = typeof BANDS[number];
/** Band power in dB per channel, comparable between readings of the same run. */
type Spectrum = Record<'left' | 'right', Record<Band, number>>;

/** Puts one analyser per channel after the runtime's last node, i.e. behind gain and effects. */
async function tapOutput(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = window.nativeAudioProbe;
    const output = probe.outputs[0];
    const context = output.context as AudioContext;
    const split = context.createChannelSplitter(2);
    probe.analysers = [0, 1].map(channel => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      split.connect(analyser, channel);
      return analyser;
    });
    output.connect(split);
  });
}

const SETTLE_STEP_SECONDS = 0.3;
const SETTLE_TOLERANCE_DB = 0.4;
/** Bands this far below the loudest one are leakage and codec noise, not signal. */
const AUDIBLE_FLOOR_DB = -45;

async function spectrumNow(page: Page): Promise<Spectrum> {
  return page.evaluate(bands => {
    const [left, right] = window.nativeAudioProbe.analysers!.map(analyser => {
      const data = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(data);
      const rate = analyser.context.sampleRate;
      return Object.fromEntries(bands.map(hz => {
        const center = Math.round(hz * analyser.fftSize / rate);
        let power = 0;
        for (let bin = center - 3; bin <= center + 3; bin++) power += 10 ** (data[bin] / 10);
        return [hz, 10 * Math.log10(power)];
      })) as Record<number, number>;
    });
    return { left, right } as Spectrum;
  }, BANDS);
}

const audibleBands = (spectrum: Spectrum) => [...Object.values(spectrum.left), ...Object.values(spectrum.right)];

/**
 * Reads the spectrum once fades, glides and compressors have settled: successive
 * readings, one step of audio time apart, agree on every audible band.
 */
async function settledSpectrum(page: Page): Promise<Spectrum> {
  let previous: Spectrum | undefined;
  for (let reads = 0; reads < 20; reads++) {
    const until = await page.evaluate(step => window.nativeAudioProbe.contexts[0].currentTime + step, SETTLE_STEP_SECONDS);
    await page.waitForFunction(until => window.nativeAudioProbe.contexts[0].currentTime >= until, until);
    const current = await spectrumNow(page);
    if (previous) {
      const before = audibleBands(previous);
      const now = audibleBands(current);
      const floor = Math.max(...now) + AUDIBLE_FLOOR_DB;
      if (now.every((level, index) => level < floor || Math.abs(level - before[index]) <= SETTLE_TOLERANCE_DB)) return current;
    }
    previous = current;
  }
  throw new Error(`The spectrum did not settle: ${JSON.stringify(previous)}`);
}

async function applyAudio(page: Page, settings: Record<string, string>): Promise<void> {
  await page.evaluate(settings => {
    const video = document.querySelector<HTMLVideoElement>('#first')!;
    Object.assign(video.dataset, settings);
    video.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
  }, settings);
}

for (const engine of testEngines()) {
  describe(`media audio runtime in ${engine}`, () => {
    const shared = sharedTestBrowser(engines[engine], nativeAudioLaunchOptions(engine));
    const installed = existsSync(engines[engine].executablePath());
    const open = async (t: TestContext, media = VOD) => boot(await shared.newContext(t), media);

    it('creates one graph on activation and reuses it for gain, effects and reentry', { timeout: 60_000, skip: !installed && `${engine} is not installed` }, async t => {
      const page = await open(t);
      await page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        video.dataset.theaterVoice = 'light';
        video.dataset.theaterBoost = '1.8';
        video.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
        window.dispatchEvent(new CustomEvent('theater-everywhere-boost-event'));
      });
      assert.equal(await page.evaluate(() => window.nativeAudioProbe.contexts.length), 0, 'synthetic settings do not start a context');
      await page.click('#gesture');
      assert.equal(await page.locator('#first').getAttribute('data-theater-boost-ready'), 'true');
      assert.equal(await page.evaluate(() => window.nativeAudioProbe.gains.at(-1)?.gain.value), Math.fround(1.8));
      const releasedGain = await page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        for (const voice of ['strong', 'off', 'light']) {
          video.dataset.theaterVoice = voice;
          video.dataset.theaterBass = 'more';
          video.dataset.theaterLeveling = 'strong';
          video.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
        }
        video.classList.remove('theater-everywhere-video-active');
        document.documentElement.classList.remove('theater-everywhere-html-active');
        Object.assign(video.dataset, { theaterVoice: 'off', theaterBass: 'original', theaterLeveling: 'off', theaterBoost: '1' });
        video.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
        const released = window.nativeAudioProbe.gains.at(-1)!.gain.value;
        video.classList.add('theater-everywhere-video-active');
        document.documentElement.classList.add('theater-everywhere-html-active');
        video.dataset.theaterBoost = '2';
        window.dispatchEvent(new CustomEvent('theater-everywhere-boost-event'));
        return released;
      });
      assert.equal(releasedGain, 1, 'neutral reset restores native gain before reentry');
      await page.click('#gesture');
      assert.deepEqual(await page.evaluate(() => ({
        contexts: window.nativeAudioProbe.contexts.length,
        sources: window.nativeAudioProbe.sources,
        ready: window.nativeAudioProbe.ready
      })), { contexts: 1, sources: ['first'], ready: 1 });
      assert.equal(await page.evaluate(() => window.nativeAudioProbe.gains.at(-1)?.gain.value), 2);
    });

    it('suspends paused media, resumes playback, and retires only detached players', { timeout: 60_000, skip: !installed && `${engine} is not installed` }, async t => {
      const page = await open(t);
      const contextState = () => page.evaluate(() => window.nativeAudioProbe.contexts[0].state);
      const untilState = (state: AudioContextState, index = 0) => page.waitForFunction(
        ([state, index]) => window.nativeAudioProbe.contexts[index as number].state === state, [state, index] as const);
      await page.evaluate(() => { document.querySelector<HTMLVideoElement>('#first')!.dataset.theaterBoost = '2'; });
      await page.click('#gesture');
      await untilState('suspended');
      await page.click('#gesture');
      await untilState('suspended');
      assert.equal(await page.locator('#first').evaluate(video => (video as HTMLVideoElement).paused), true, 'gestures do not restart paused media');
      await page.evaluate(async () => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        video.loop = true;
        await video.play();
      });
      await untilState('running');
      await page.evaluate(() => document.querySelector<HTMLVideoElement>('#first')!.load());
      await untilState('suspended');
      await page.evaluate(async () => { await document.querySelector<HTMLVideoElement>('#first')!.play(); });
      await untilState('running');
      await page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        video.pause();
        // Resume immediately to exercise asynchronous suspend/resume reconciliation.
        void video.play();
      });
      await page.waitForFunction(() => !document.querySelector<HTMLVideoElement>('#first')!.paused && window.nativeAudioProbe.contexts[0].state === 'running');
      await page.evaluate(() => document.querySelector<HTMLVideoElement>('#first')!.pause());
      await untilState('suspended');
      await page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        const host = document.createElement('div');
        document.body.append(host);
        host.attachShadow({ mode: 'open' }).append(video);
      });
      await page.evaluate(() => Promise.resolve());
      assert.equal(await contextState(), 'suspended', 'moving a player preserves its source');
      await page.evaluate(async () => {
        const video = document.querySelector('div')!.shadowRoot!.querySelector<HTMLVideoElement>('video')!;
        await video.play();
      });
      await untilState('running');
      await page.evaluate(() => {
        const video = document.querySelector('div')!.shadowRoot!.querySelector<HTMLVideoElement>('video')!;
        video.remove(); // Removal inside the shadow tree must be observed too.
        const second = document.querySelector<HTMLVideoElement>('#second')!;
        second.classList.add('theater-everywhere-video-active');
        second.dataset.theaterBoost = '1.5';
      });
      await untilState('closed');
      await page.click('#gesture');
      assert.deepEqual(await page.evaluate(() => window.nativeAudioProbe.sources), ['first', 'second']);
      await page.evaluate(async () => { await document.querySelector<HTMLVideoElement>('#second')!.play(); });
      await untilState('running', 1);
    });

    it('plays the stereo tone fixture through gain, bass and voice, audible in the spectrum', { timeout: 60_000, skip: !installed && `${engine} is not installed` }, async t => {
      const page = await open(t, TONE);
      await page.evaluate(() => { document.querySelector<HTMLVideoElement>('#first')!.dataset.theaterBoost = '1.5'; });
      await page.click('#gesture');
      await page.evaluate(async () => {
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        video.loop = true;
        await video.play();
      });
      await page.waitForFunction(() => window.nativeAudioProbe.contexts[0]?.state === 'running');
      await tapOutput(page);

      // Fixture: left 440 Hz and right 880 Hz at 0.3, both channels 80 Hz at 0.15 (6 dB lower).
      // Levels are compared inside one run; absolute dB depends on the engine's FFT scaling.
      const plain = await settledSpectrum(page);
      assert.ok(Math.abs(plain.left[440] - plain.left[80] - 6) < 1.5 && Math.abs(plain.right[880] - plain.right[80] - 6) < 1.5,
        'the fixture decodes with its designed levels');
      assert.ok(plain.left[440] - plain.right[440] > 40 && plain.right[880] - plain.left[880] > 40, 'the channels stay separate through the neutral graph');

      await applyAudio(page, { theaterBoost: '3' });
      const boosted = await settledSpectrum(page);
      for (const [channel, hz] of [['left', 80], ['left', 440], ['right', 80], ['right', 880]] as const) {
        const lift = boosted[channel][hz] - plain[channel][hz];
        assert.ok(Math.abs(lift - 6.02) < 1, `doubling the boost lifts ${channel} ${hz} Hz by 6 dB, not ${lift.toFixed(2)}`);
      }

      await applyAudio(page, { theaterBoost: '1.5', theaterBass: 'more' });
      const bass = await settledSpectrum(page);
      for (const channel of ['left', 'right'] as const) {
        const lift = bass[channel][80] - plain[channel][80];
        assert.ok(lift > 4 && lift < 7, `bass +6 dB lifts ${channel} 80 Hz by about 5.5 dB, not ${lift.toFixed(2)}`);
      }
      assert.ok(Math.abs(bass.left[440] - plain.left[440]) < 1 && Math.abs(bass.right[880] - plain.right[880]) < 1, 'bass leaves the tones above the shelf alone');

      await applyAudio(page, { theaterBass: 'original', theaterVoice: 'strong' });
      const voice = await settledSpectrum(page);
      // Voice narrows the stereo image: part of each channel's tone moves into the other one (about -5 dB and -3 dB).
      const leak = [voice.right[440] - voice.left[440], voice.left[880] - voice.right[880]];
      assert.ok(leak.every(difference => difference > -9 && difference < -2), `voice narrows the stereo image, leaking ${leak.map(difference => difference.toFixed(1))} dB`);
      // and lifts the dialogue band relative to the centred bass (about +3 dB).
      const dialogue = (voice.right[880] - voice.right[80]) - (plain.right[880] - plain.right[80]);
      assert.ok(dialogue > 1.5 && dialogue < 5, `voice lifts 880 Hz over 80 Hz by about 3 dB, not ${dialogue.toFixed(2)}`);

      await applyAudio(page, { theaterVoice: 'off' });
      const reset = await settledSpectrum(page);
      for (const [channel, hz] of [['left', 80], ['left', 440], ['right', 80], ['right', 880]] as const) {
        assert.ok(Math.abs(reset[channel][hz] - plain[channel][hz]) < 1, `neutral settings restore ${channel} ${hz} Hz`);
      }
      assert.ok(reset.left[440] - reset.right[440] > 40, 'neutral settings restore the channel separation');
    });

    it('keeps echo reduction sounding through a pause and brings it back without a gap after a replay', { timeout: 60_000, skip: !installed && `${engine} is not installed` }, async t => {
      const context = await shared.newContext(t);
      await requireAudioSink(context);
      const page = await context.newPage();
      // tsx names functions with a helper that only exists in node; the functions below run in the page.
      await page.addInitScript('window.__name = target => target;');
      await page.goto(`${echoServer.origin()}/`);
      await page.evaluate(media => {
        document.documentElement.classList.add('theater-everywhere-html-active');
        document.body.innerHTML = '<video id="first" class="theater-everywhere-video-active"></video>';
        const video = document.querySelector<HTMLVideoElement>('#first')!;
        video.src = media;
        video.loop = true;
      }, TONE);
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('#first')!.readyState >= 1);
      await observeAudio(page);
      await page.addScriptTag({ content: ECHO_CHAIN_BUNDLE });
      await page.addScriptTag({ content: AUDIO_RUNTIME_BUNDLE });
      await page.evaluate(origin => {
        const { EchoChain } = window as unknown as { EchoChain: { createEchoLoader(url: () => string): EchoLoader } };
        window.AudioRuntime.installMediaAudioRuntime(EchoChain.createEchoLoader(() => `${origin}/probe/echo-reduction.js`));
      }, echoServer.origin());
      await page.evaluate(async () => { await document.querySelector<HTMLVideoElement>('#first')!.play(); });
      await applyAudio(page, { theaterEcho: 'strong' });

      type EchoStat = { id: number; processCalls: number; returnedFalse: number; stopped: boolean; hasDsp: boolean };
      type Page_ = { __echo: { inspector: AudioWorkletNode; recorders: Record<'source' | 'output', AudioWorkletNode> } };
      /** Asks the probe again on each answer, one question at a time so no answer is stale, until `predicate` holds. */
      const untilEcho = (predicate: string) => page.evaluate(`new Promise(resolve => {
        const { port } = window.__echo.inspector;
        port.onmessage = event => { if ((${predicate})(event.data)) resolve(event.data); else port.postMessage('dump'); };
        port.postMessage('dump');
      })`) as Promise<EchoStat[]>;
      const untilAudioTime = async (seconds: number) => {
        const until = await page.evaluate(seconds => window.nativeAudioProbe.contexts[0].currentTime + seconds, seconds);
        await page.waitForFunction(until => window.nativeAudioProbe.contexts[0].currentTime >= until, until);
      };
      const untilState = (state: AudioContextState) => page.waitForFunction(state => window.nativeAudioProbe.contexts[0].state === state, state);
      const video = (action: 'play' | 'pause' | 'end' | 'replay') => page.evaluate(async action => {
        const element = document.querySelector<HTMLVideoElement>('#first')!;
        if (action === 'pause') return element.pause();
        if (action === 'end') {
          element.loop = false;
          element.currentTime = Math.max(0, element.duration - 0.2);
        }
        if (action === 'replay') element.currentTime = 0;
        await element.play();
      }, action);

      await untilState('running');
      // Taps the element's own sound and the runtime's last node with recorders, in the module the stage loaded.
      await page.evaluate(async origin => {
        const probe = window.nativeAudioProbe;
        const ctx = probe.contexts[0];
        await ctx.audioWorklet.addModule(`${origin}/probe/echo-reduction.js`);
        const tap = (node: AudioNode) => {
          const recorder = new AudioWorkletNode(ctx, '__echoRecorder', { channelCountMode: 'explicit', channelCount: 1 });
          const mute = ctx.createGain();
          mute.gain.value = 0;
          node.connect(recorder).connect(mute).connect(ctx.destination);
          return recorder;
        };
        (window as unknown as Page_).__echo = {
          inspector: new AudioWorkletNode(ctx, '__echoProbe'),
          recorders: { source: tap(probe.sourceNodes[0]), output: tap(probe.outputs[0]) }
        };
      }, echoServer.origin());
      await untilEcho('stats => stats.length === 1 && stats[0].hasDsp && stats[0].processCalls > 10');
      await untilAudioTime(0.3);
      type Quantum = [frame: number, peak: number, step: number];
      const drain = (name: 'source' | 'output') => page.evaluate(name => new Promise<Quantum[]>(resolve => {
        const recorder = (window as unknown as Page_).__echo.recorders[name];
        recorder.port.onmessage = event => resolve(event.data as Quantum[]);
        recorder.port.postMessage('drain');
      }), name);
      // Judge from here: turning effects on crossfades paths that are not time-aligned (docs/audio-routing.md).
      await drain('source');
      await drain('output');

      // Two real pauses: the context suspends with the processor, which keeps its DSP and is not called meanwhile.
      const resumes: number[] = [];
      for (let pause = 0; pause < 2; pause++) {
        await video('pause');
        await untilState('suspended');
        // The stage has handled the pause by the time the context reports 'suspended'.
        const paused = await untilEcho('stats => true');
        assert.deepEqual(paused.map(({ stopped, hasDsp }) => ({ stopped, hasDsp })), [{ stopped: false, hasDsp: true }], 'a pause keeps the processor');
        assert.equal((await untilEcho('stats => true'))[0].processCalls, paused[0].processCalls, 'a suspended context does not call it');
        resumes.push(await page.evaluate(() => Math.round(window.nativeAudioProbe.contexts[0].currentTime * window.nativeAudioProbe.contexts[0].sampleRate)));
        await video('play');
        await untilState('running');
        await untilAudioTime(0.4);
        const playing = await untilEcho('stats => true');
        assert.equal(playing.length, 1, 'a resume starts no fresh processor');
        assert.ok(playing[0].processCalls > paused[0].processCalls, 'the same processor carries on after the resume');
      }

      // The end lets it go; a replay starts a fresh one, which answers while the context still resumes.
      const ending = await page.evaluate(() => Math.round(window.nativeAudioProbe.contexts[0].currentTime * window.nativeAudioProbe.contexts[0].sampleRate));
      await video('end');
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('#first')!.ended);
      await untilState('suspended');
      await untilEcho('stats => stats.length === 1 && stats[0].stopped && !stats[0].hasDsp');
      const replay = await page.evaluate(() => Math.round(window.nativeAudioProbe.contexts[0].currentTime * window.nativeAudioProbe.contexts[0].sampleRate));
      await video('replay');
      await untilState('running');
      await untilEcho('stats => stats.length === 2 && stats[1].hasDsp && stats[1].processCalls > 10');
      await untilAudioTime(0.4);

      const source = new Map((await drain('source')).map(quantum => [quantum[0], quantum]));
      const output = await drain('output');
      // The tone fixture's left channel peaks near 0.45 and moves at most about 0.02 between samples. A gap
      // reads 0; Strong's -10 dB floor alone keeps the output above 0.12.
      const SOUND = 0.1;
      const SMOOTH = 0.05;
      const GAP = 0.05;
      const steady = (from: number, to: number) => {
        for (let frame = from; frame <= to; frame += 128) {
          const quantum = source.get(frame);
          if (!quantum || quantum[1] < SOUND || quantum[2] > SMOOTH) return false;
        }
        return true;
      };
      const onset = [...source.values()].find(([frame, peak]) => frame >= replay && peak >= SOUND)?.[0];
      assert.ok(onset !== undefined, 'the replay sounds');
      const gaps: string[] = [];
      let checked = 0;
      for (const [frame, peak, step] of output) {
        // Through the processor kept over a pause, the output follows the element by its 896 frames and the
        // limiter's look-ahead: wherever the element played steadily for the 2048 frames before, the output sounds.
        // After the replay, the stage holds the dry path while the fresh processor warms up: the output sounds
        // from 512 frames after the element does. The end itself, where the sound stops, is not judged.
        const expected = frame < ending
          ? steady(frame - 2048, frame - 128)
          : frame >= onset + 512 && steady(onset + 128, frame);
        if (!expected) continue;
        checked++;
        if (peak < GAP || step > 2 * SMOOTH) gaps.push(`frame ${frame}: peak ${peak.toFixed(3)}, step ${step.toFixed(3)}`);
      }
      assert.deepEqual(gaps, [], `the output has no gap or jump where the element played steadily (resumes at ${resumes.join(', ')}, replay at ${replay})`);
      assert.ok(checked > 300, `enough of the recording was steady to judge (${checked} quanta)`);

      await page.evaluate(() => {
        const echo = (window as unknown as Page_).__echo;
        echo.inspector.port.close();
        for (const recorder of Object.values(echo.recorders)) recorder.port.close();
        document.querySelector<HTMLVideoElement>('#first')!.remove();
      });
      await untilState('closed');
    });
  });
}
