import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { echoStage, type EchoCommand, type EchoLoader } from './echo-reduction';

class Param {
  // A gain node passes its input until told otherwise.
  value = 1;
  cancelScheduledValues() {}
  setValueAtTime(value: number) { this.value = value; }
  linearRampToValueAtTime(value: number) { this.value = value; }
}
class Node {
  outputs = new Set<Node>();
  gain = new Param();
  connect(node: Node) { this.outputs.add(node); return node; }
  disconnect(node?: Node) { if (node) this.outputs.delete(node); else this.outputs.clear(); }
}
class FakeWorkletNode extends Node {
  static created: FakeWorkletNode[] = [];
  sent: EchoCommand[] = [];
  closed = false;
  onprocessorerror: (() => void) | null = null;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: (message: EchoCommand) => { this.sent.push(message); },
    close: () => { this.closed = true; }
  };
  constructor(readonly ctx: unknown, readonly name: string) {
    super();
    FakeWorkletNode.created.push(this);
  }
  reply(ok: boolean) { this.port.onmessage?.({ data: ok }); }
}

/** A context whose state the test controls; defaults to suspended so fades settle synchronously. */
function context(state: AudioContextState = 'suspended') {
  return Object.assign(new EventTarget(), { currentTime: 0, sampleRate: 48000, state, createGain: () => new Node() });
}

function deferred() {
  const pending: Array<{ resolve(bytes: ArrayBuffer): void; reject(error: Error): void }> = [];
  const loader: EchoLoader & { calls: number } = Object.assign(
    () => {
      loader.calls++;
      return new Promise<ArrayBuffer>((resolve, reject) => { pending.push({ resolve, reject }); });
    },
    { calls: 0 }
  );
  return {
    loader,
    resolve: (bytes = new ArrayBuffer(8)) => pending.shift()?.resolve(bytes),
    reject: (error: Error) => pending.shift()?.reject(error),
    resolveAt: (index: number, bytes = new ArrayBuffer(8)) => pending[index]?.resolve(bytes)
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(loader?: EchoLoader, state: AudioContextState = 'suspended') {
  const ctx = context(state);
  let unavailable = 0;
  const stage = echoStage(ctx as unknown as BaseAudioContext, loader && { load: loader, onUnavailable: () => { unavailable++; } });
  const reaches = (node: Node) => {
    const seen = new Set<Node>();
    const visit = (next: Node) => { if (seen.has(next)) return; seen.add(next); next.outputs.forEach(visit); };
    visit(stage.input as unknown as Node);
    return seen.has(node);
  };
  /** Whether sound entering the stage can come out: a path to its output on which no gain is zero. */
  const audible = () => {
    const seen = new Set<Node>();
    const visit = (next: Node) => {
      if (seen.has(next) || next.gain.value === 0) return;
      seen.add(next);
      next.outputs.forEach(visit);
    };
    visit(stage.input as unknown as Node);
    return seen.has(stage.output as unknown as Node);
  };
  return { stage, ctx, reaches, audible, unavailable: () => unavailable };
}

describe('echo reduction stage', () => {
  const original = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode;
  beforeEach(() => {
    FakeWorkletNode.created = [];
    (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = FakeWorkletNode;
  });
  afterEach(() => { (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = original; });

  it('loads nothing while off, releases the worklet when turned off, and creates a fresh one on reentry', async () => {
    const { loader, resolve } = deferred();
    const { stage, reaches } = setup(loader);
    stage.set('off');
    assert.equal(loader.calls, 0, 'off never loads the worklet');
    stage.set('light');
    stage.set('strong');
    assert.equal(loader.calls, 1, 'one load while compiling');
    resolve(new ArrayBuffer(8));
    await flush();
    const [first] = FakeWorkletNode.created;
    assert.ok(first.sent[0] instanceof ArrayBuffer, 'the bytes go first');
    assert.equal(reaches(first), false, 'still dry while the worklet compiles');
    first.reply(true);
    assert.equal(reaches(first), true);
    assert.deepEqual(first.sent.at(-1), 'strong', 'the level chosen meanwhile applies');

    stage.set('off');
    assert.equal(reaches(first), false, 'off disconnects the worklet');
    assert.equal(first.sent.at(-1), null, 'off tells the processor to stop');
    assert.equal(first.closed, true, 'and closes its port');

    stage.set('light');
    assert.equal(loader.calls, 2, 'turning back on creates a fresh processor');
    resolve(new ArrayBuffer(8));
    await flush();
    const [, second] = FakeWorkletNode.created;
    second.reply(true);
    assert.deepEqual(second.sent.at(-1), 'light');
    assert.equal(reaches(second), true);

    stage.dispose();
    assert.equal(second.sent.at(-1), null);
    assert.equal(second.closed, true);
  });

  it('keeps the worklet during fade-out on a running context and releases it once detached', async () => {
    const { loader, resolve } = deferred();
    const { stage, ctx, reaches } = setup(loader, 'running');
    stage.set('strong');
    resolve();
    await flush();
    const [node] = FakeWorkletNode.created;
    node.reply(true);
    assert.equal(reaches(node), true);

    // Turning off starts a fade; reenabling before detach reuses the warm processor.
    stage.set('off');
    assert.equal(node.closed, false, 'the processor stays alive while fading out');
    stage.set('light');
    assert.equal(loader.calls, 1);
    assert.equal(node.sent.at(-1), 'light');

    // Once the fade settles (here via suspend), the processor is stopped and released.
    stage.set('off');
    ctx.state = 'suspended';
    ctx.dispatchEvent(new Event('statechange'));
    assert.equal(node.sent.at(-1), null);
    assert.equal(node.closed, true);
    assert.equal(reaches(node), false);
    stage.dispose();
  });

  it('cancels an in-flight load or compile when turned off before ready', async () => {
    const first = deferred();
    const early = setup(first.loader);
    early.stage.set('light');
    early.stage.set('off');
    early.stage.set('strong');
    first.resolveAt(0);
    await flush();
    assert.equal(FakeWorkletNode.created.length, 0, 'the superseded load creates no node');
    first.resolveAt(1);
    await flush();
    const [active] = FakeWorkletNode.created;
    active.reply(true);
    assert.equal(active.sent.at(-1), 'strong');
    early.stage.dispose();

    const second = deferred();
    const compiling = setup(second.loader);
    compiling.stage.set('light');
    second.resolve();
    await flush();
    const [, unready] = FakeWorkletNode.created;
    compiling.stage.set('off');
    assert.equal(unready.sent.at(-1), null, 'stopping mid-compile notifies the processor');
    assert.equal(unready.closed, true);
    unready.reply(true);
    assert.equal(compiling.reaches(unready), false, 'a late compile reply never connects');
    compiling.stage.dispose();
  });

  it('lets the worklet go once the media is idle and starts a fresh one when it plays again', async () => {
    const { loader, resolve } = deferred();
    const { stage, ctx, reaches, audible } = setup(loader, 'running');
    stage.setIdle(true);
    stage.set('light');
    assert.equal(loader.calls, 0, 'idle media loads no worklet');

    stage.setIdle(false);
    assert.equal(loader.calls, 1);
    resolve();
    await flush();
    const [first] = FakeWorkletNode.created;
    first.reply(true);
    assert.equal(reaches(first), true);

    // The end of the media fades out like turning off; the suspend that follows settles it and lets it go.
    stage.setIdle(true);
    assert.equal(first.closed, false, 'still fading out');
    ctx.state = 'suspended';
    ctx.dispatchEvent(new Event('statechange'));
    assert.equal(first.sent.at(-1), null);
    assert.equal(first.closed, true);
    assert.equal(reaches(first), false);
    assert.equal(audible(), true, 'the dry path stays open');

    // A replay or the next media loads a fresh processor with the chosen level, even on the suspended context.
    stage.setIdle(false);
    assert.equal(loader.calls, 2);
    resolve();
    await flush();
    const [, second] = FakeWorkletNode.created;
    second.reply(true);
    assert.equal(second.sent.at(-1), 'light');
    assert.equal(reaches(second), true);

    // Going idle while a load is in flight cancels it.
    stage.setIdle(true);
    assert.equal(second.closed, true, 'settled at once on the suspended context');
    stage.setIdle(false);
    stage.setIdle(true);
    resolve();
    await flush();
    assert.equal(FakeWorkletNode.created.length, 2, 'stale resume load is discarded');
    stage.dispose();
  });

  it('starts a fresh worklet for media that plays again before the fade-out from its end has finished', async () => {
    const { loader, resolve } = deferred();
    const { stage, reaches, audible } = setup(loader, 'running');
    stage.set('strong');
    resolve();
    await flush();
    const [first] = FakeWorkletNode.created;
    first.reply(true);

    // The next media starts before the suspend that would settle the fade-out has landed.
    stage.setIdle(true);
    assert.equal(first.closed, false, 'still fading out');
    stage.setIdle(false);
    // The old processor holds the end of the last media; reused, it would play that into the next one.
    assert.equal(first.sent.at(-1), null);
    assert.equal(first.closed, true);
    assert.equal(reaches(first), false);
    assert.equal(audible(), true, 'the dry path carries the next media meanwhile');
    assert.equal(loader.calls, 2);
    resolve();
    await flush();
    const [, second] = FakeWorkletNode.created;
    second.reply(true);
    assert.equal(second.sent.at(-1), 'strong');
    assert.equal(reaches(second), true);
    stage.dispose();
  });

  it('reports a failed compile once and stays dry for good', async () => {
    const { loader, resolve } = deferred();
    const { stage, reaches, unavailable } = setup(loader);
    stage.set('strong');
    resolve(new ArrayBuffer(8));
    await flush();
    const [node] = FakeWorkletNode.created;
    node.reply(false);
    assert.equal(unavailable(), 1);
    assert.equal(node.closed, true);
    stage.set('light');
    node.reply(true);
    assert.equal(loader.calls, 1, 'no retry on the same page');
    assert.equal(reaches(node), false);
    assert.equal(unavailable(), 1);
  });

  it('goes back to the dry path immediately when the processor fails while the effect is on', async () => {
    const { loader, resolve } = deferred();
    const { stage, reaches, audible, unavailable } = setup(loader, 'running');
    stage.set('strong');
    resolve(new ArrayBuffer(8));
    await flush();
    const [node] = FakeWorkletNode.created;
    node.reply(true);
    assert.equal(reaches(node), true);
    assert.equal(audible(), true, 'the effect is in the path');
    node.onprocessorerror?.();
    assert.equal(unavailable(), 1);
    assert.equal(reaches(node), false, 'the dead node is out of the graph');
    assert.equal(audible(), true, 'and the sound still gets through, dry');
    stage.set('light');
    assert.equal(audible(), true, 'whatever level is chosen afterwards');
    assert.equal(unavailable(), 1);
    stage.dispose();
  });

  it('reports a page that cannot load the worklet', async () => {
    const { loader, reject } = deferred();
    const { stage, unavailable } = setup(loader);
    stage.set('light');
    reject(new Error('no AudioWorklet'));
    await flush();
    assert.equal(unavailable(), 1);
    assert.equal(FakeWorkletNode.created.length, 0);
    const withoutLoader = setup(undefined);
    withoutLoader.stage.set('light');
    assert.equal(FakeWorkletNode.created.length, 0, 'a chain without a loader stays dry');
  });

  it('ignores a load or a reply that arrives after the stage was disposed', async () => {
    const first = deferred();
    const early = setup(first.loader);
    early.stage.set('light');
    early.stage.dispose();
    early.stage.dispose();
    first.resolve(new ArrayBuffer(8));
    await flush();
    assert.equal(FakeWorkletNode.created.length, 0, 'no node for a retired chain');

    const second = deferred();
    const late = setup(second.loader);
    late.stage.set('light');
    second.resolve(new ArrayBuffer(8));
    await flush();
    const [node] = FakeWorkletNode.created;
    late.stage.dispose();
    node.reply(false);
    node.reply(true);
    assert.equal(late.unavailable(), 0, 'a disposed stage reports nothing');
    assert.equal(late.reaches(node), false);
  });
});
