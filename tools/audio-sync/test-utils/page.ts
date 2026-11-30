import { createServer, type Server } from 'node:http';

import { AUDIO_RUNTIME_BUNDLE } from '../../../src/test-utils/audio-runtime-harness';
import { echoWorkletAsset } from '../../../src/test-utils/echo-worklet-server';
import { tickWav } from '../signal';

const MEDIA_RATE = 48_000;

/**
 * The page under measurement: the theater `<video>` the production runtime routes, an `<audio>` it never touches
 * (the lane plays one at a time), and `window.sync` to drive the runtime the way the player UI does (levels in the
 * dataset, then the settings event). Both media clocks are read every 13 ms. The media is fetched whole before it
 * plays, so no load stalls it. With `?canary` the runtime's output passes through a delay that `rampDelay` can
 * raise: the fault the check must see.
 */
const PAGE = `<!doctype html>
<html class="theater-everywhere-html-active">
<title>audio sync</title>
<video id="routed" class="theater-everywhere-video-active"></video>
<audio id="reference"></audio>
<script>${AUDIO_RUNTIME_BUNDLE}</script>
<script>
(() => {
  const routed = document.getElementById('routed'), reference = document.getElementById('reference');
  const contexts = [];
  const clock = [];
  setInterval(() => clock.push(performance.timeOrigin + performance.now(), routed.currentTime, reference.currentTime), 13);
  // The worklet answers true once it has compiled the DSP; the echo stage connects it in that same dispatch.
  let echoStarted = false;
  const NativeWorklet = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends NativeWorklet {
    constructor(...args) { super(...args); this.port.addEventListener('message', event => { echoStarted ||= event.data === true; }); }
  };
  const Native = window.AudioContext;
  const canary = new URLSearchParams(location.search).has('canary');
  window.AudioContext = class extends Native {
    constructor(...args) { super(...args); contexts.push(this); }
    get destination() {
      if (!canary) return super.destination;
      if (!this.fault) { this.fault = this.createDelay(1); this.fault.connect(super.destination); }
      return this.fault;
    }
  };
  const KEYS = { voice: 'theaterVoice', leveling: 'theaterLeveling', bass: 'theaterBass', echo: 'theaterEcho' };
  window.sync = {
    clock,
    async load() {
      routed.src = reference.src = URL.createObjectURL(await (await fetch('/ticks.wav')).blob());
    },
    setAudio(settings) {
      for (const [name, key] of Object.entries(KEYS)) routed.dataset[key] = settings[name];
      routed.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
    },
    state() {
      const [ctx] = contexts;
      return {
        context: ctx ? { state: ctx.state, sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency } : null,
        echoStarted: echoStarted && routed.dataset.theaterEchoUnavailable !== 'true'
      };
    },
    rampDelay(seconds, over) {
      const [ctx] = contexts;
      ctx.fault.delayTime.setValueAtTime(0, ctx.currentTime);
      ctx.fault.delayTime.linearRampToValueAtTime(seconds, ctx.currentTime + over);
    }
  };
  window.AudioRuntime.installMediaAudioRuntime(async ctx => {
    await ctx.audioWorklet.addModule('/echo-reduction.js');
    return (await fetch('/echo-reduction.wasm')).arrayBuffer();
  });
})();
</script>`;

/** Serves the page, the worklet assets and `seconds` of ticks. */
export async function servePage(seconds: number): Promise<{ origin: string; server: Server }> {
  const wav = tickWav(MEDIA_RATE, seconds);
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    const asset = echoWorkletAsset(pathname);
    if (asset) response.writeHead(200, { 'content-type': asset.type }).end(asset.body);
    else if (pathname === '/ticks.wav') response.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
    else response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  return { origin: `http://127.0.0.1:${address.port}`, server };
}
