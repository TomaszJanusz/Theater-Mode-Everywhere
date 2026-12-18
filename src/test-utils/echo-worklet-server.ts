import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before } from 'node:test';

import { bundleModules } from './player-boot';

/** The audio chain and the echo stage's loader as the page global `EchoChain`. */
export const ECHO_CHAIN_BUNDLE = bundleModules(["export { createAudioChain } from './platform/audio-graph';", "export { createEchoLoader, echoStage } from './platform/echo-reduction';"], 'EchoChain');

/**
 * Page code that resolves `answer` one task after the echo worklet has answered the stage, so an offline render
 * can start with the stage already on (Firefox has no OfflineAudioContext.suspend). Declares `answer`, `answered`
 * and `restoreWorkletNode`; `onUnavailable` must call `answered()` too.
 */
export const AWAIT_ECHO_WORKLET = `
  let answered;
  const answer = new Promise(resolve => { answered = resolve; });
  const NativeWorkletNode = AudioWorkletNode;
  const restoreWorkletNode = () => { window.AudioWorkletNode = NativeWorkletNode; };
  window.AudioWorkletNode = class extends NativeWorkletNode {
    constructor(...args) {
      super(...args);
      // One task later, after the stage's own handler in this same dispatch has connected the node.
      this.port.addEventListener('message', () => {
        const next = new MessageChannel();
        next.port1.onmessage = () => answered();
        next.port2.postMessage(0);
      });
    }
  };
`;

/**
 * Wraps the real worklet module with a lightweight AudioWorkletGlobalScope observer so browser tests
 * can assert processor teardown (`process()` returning `false`, WASM dropped) even after the stage
 * has closed the processor's own `MessagePort`.
 */
function probeWorkletSource(worklet: string): string {
  return `
    const __echoStats = [];
    const __origRegister = globalThis.registerProcessor;
    globalThis.registerProcessor = function(name, Processor) {
      class Probed extends Processor {
        constructor(...args) {
          super(...args);
          this.__stat = { id: __echoStats.length + 1, processCalls: 0, returnedFalse: 0, outputMaxFirst6: [], ref: this };
          __echoStats.push(this.__stat);
        }
        process(inputs, outputs, parameters) {
          this.__stat.processCalls++;
          const keep = super.process(inputs, outputs, parameters);
          if (!keep) this.__stat.returnedFalse++;
          if (this.__stat.outputMaxFirst6.length < 6 && outputs[0]?.[0]) {
            let peak = 0;
            for (let i = 0; i < outputs[0][0].length; i++) peak = Math.max(peak, Math.abs(outputs[0][0][i]));
            this.__stat.outputMaxFirst6.push(peak);
          }
          return keep;
        }
      }
      return __origRegister.call(this, name, Probed);
    };
    class EchoProbe extends AudioWorkletProcessor {
      constructor() {
        super();
        this.port.onmessage = () => {
          this.port.postMessage(__echoStats.map(({ ref, ...rest }) => ({
            ...rest,
            stopped: Boolean(ref.stopped),
            hasDsp: ref.dsp !== null && ref.dsp !== undefined
          })));
        };
      }
      process() { return true; }
    }
    __origRegister('__echoProbe', EchoProbe);
    ${worklet}
  `;
}

/**
 * Serves the real worklet module and the shipped DSP from 127.0.0.1 for the calling test file (a secure context,
 * which AudioWorklet needs; Chromium does not route worklet requests through Playwright). Any other path is an
 * empty page, with the headers `pageHeaders` returns for it. Call at module top level.
 */
export function serveEchoWorklet(pageHeaders: (url: URL) => Record<string, string> = () => ({})): { origin(): string } {
  const worklet = bundleModules(["import './platform/echo-reduction-worklet';"], 'EchoWorklet');
  const probed = probeWorkletSource(worklet);
  const wasm = readFileSync(new URL('../../assembly/echo-reduction.wasm', import.meta.url));
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/echo-reduction.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(worklet);
    else if (url.pathname === '/probe/echo-reduction.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(probed);
    else if (url.pathname.endsWith('/echo-reduction.wasm')) response.writeHead(200, { 'content-type': 'application/wasm' }).end(wasm);
    else response.writeHead(200, { 'content-type': 'text/html', ...pageHeaders(url) }).end('<!doctype html><title>echo</title>');
  });
  let origin = '';
  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    origin = `http://127.0.0.1:${address.port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); });
  return { origin: () => origin };
}
