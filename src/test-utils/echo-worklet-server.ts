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

/** The real worklet module and the shipped DSP, by the paths a page loads them from; null for any other path. */
export function echoWorkletAsset(pathname: string): { type: string; body: string | Buffer } | null {
  if (pathname === '/echo-reduction.js') return { type: 'text/javascript', body: bundleModules(["import './platform/echo-reduction-worklet';"], 'EchoWorklet') };
  if (pathname === '/echo-reduction.wasm') return { type: 'application/wasm', body: readFileSync(new URL('../../assembly/echo-reduction.wasm', import.meta.url)) };
  return null;
}

/**
 * Serves those from 127.0.0.1 for the calling test file (a secure context, which AudioWorklet needs; Chromium
 * does not route worklet requests through Playwright). Any other path is an empty page, with the headers
 * `pageHeaders` returns for it. Call at module top level.
 */
export function serveEchoWorklet(pageHeaders: (url: URL) => Record<string, string> = () => ({})): { origin(): string } {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const asset = echoWorkletAsset(url.pathname);
    if (asset) response.writeHead(200, { 'content-type': asset.type }).end(asset.body);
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
