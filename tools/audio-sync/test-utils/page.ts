import { createServer, type Server } from 'node:http';

import { AUDIO_RUNTIME_BUNDLE } from '../../../src/test-utils/audio-runtime-harness';
import { echoWorkletAsset } from '../../../src/test-utils/echo-worklet-server';
import { chirpWav } from '../signal';

export const MEDIA_RATE = 48_000;

/**
 * The page under measurement: one theater `<video>` playing the chirp WAV, the production media audio runtime,
 * and `window.sync` to drive it the way the player UI does (levels in the dataset, then the settings event).
 * With `?canary` the runtime's output passes through a delay that `rampDelay` can raise: the fault the check must catch.
 */
const PAGE = `<!doctype html>
<html class="theater-everywhere-html-active">
<title>audio sync</title>
<video id="v" class="theater-everywhere-video-active" src="/chirps.wav" preload="auto"></video>
<script>${AUDIO_RUNTIME_BUNDLE}</script>
<script>
(() => {
  const video = document.getElementById('v');
  const contexts = [];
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
    setAudio(settings) {
      for (const [name, key] of Object.entries(KEYS)) video.dataset[key] = settings[name];
      video.dispatchEvent(new CustomEvent('theater-everywhere-audio', { bubbles: true, composed: true }));
    },
    context() {
      const [ctx] = contexts;
      return ctx ? { state: ctx.state, sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency } : null;
    },
    rampDelay(seconds, over) {
      const [ctx] = contexts;
      ctx.fault.delayTime.setValueAtTime(0, ctx.currentTime);
      ctx.fault.delayTime.linearRampToValueAtTime(seconds, ctx.currentTime + over);
    },
    /** Blocks the context's audio worklet thread, as a GC pause or a preempted thread would. */
    async stall(ms) {
      const [ctx] = contexts;
      if (!ctx.staller) {
        await ctx.audioWorklet.addModule('/staller.js');
        ctx.staller = new AudioWorkletNode(ctx, 'staller', { numberOfInputs: 0, outputChannelCount: [1] });
        ctx.staller.connect(ctx.destination);
      }
      ctx.staller.port.postMessage(ms);
    }
  };
  window.AudioRuntime.installMediaAudioRuntime(async ctx => {
    await ctx.audioWorklet.addModule('/echo-reduction.js');
    return (await fetch('/echo-reduction.wasm')).arrayBuffer();
  });
})();
</script>`;

const STALLER = `class Staller extends AudioWorkletProcessor {
  constructor() { super(); this.stall = 0; this.port.onmessage = event => { this.stall = event.data; }; }
  process() {
    const until = Date.now() + this.stall;
    this.stall = 0;
    while (Date.now() < until);
    return true;
  }
}
registerProcessor('staller', Staller);`;

/** Serves the page, the worklet assets and `seconds` of chirp media (with byte ranges, so the page can seek). */
export async function servePage(seconds: number): Promise<{ origin: string; server: Server }> {
  const wav = chirpWav(MEDIA_RATE, seconds);
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    const asset = echoWorkletAsset(pathname);
    if (asset) { response.writeHead(200, { 'content-type': asset.type }).end(asset.body); return; }
    if (pathname === '/staller.js') { response.writeHead(200, { 'content-type': 'text/javascript' }).end(STALLER); return; }
    if (pathname !== '/chirps.wav') { response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE); return; }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(wav.length - 1, Number(range[2])) : wav.length - 1;
    response.writeHead(range ? 206 : 200, {
      'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      ...(range ? { 'content-range': `bytes ${start}-${end}/${wav.length}` } : {})
    }).end(wav.subarray(start, end + 1));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  return { origin: `http://127.0.0.1:${address.port}`, server };
}
