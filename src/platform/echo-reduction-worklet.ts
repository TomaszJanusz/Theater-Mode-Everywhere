/**
 * The AudioWorklet module behind echo reduction, built to `audio/echo-reduction.js` (a
 * web-accessible resource) and loaded by `createEchoLoader`. It is bundled self-contained and owns the
 * Light and Strong parameters, so the shared bundles only pass a level. The DSP arrives as bytes and is compiled here, because Chromium does not accept a
 * compiled `WebAssembly.Module` through a worklet port. A page CSP without 'wasm-unsafe-eval'
 * rejects the compile, and the reply tells MAIN to show the effect as unavailable.
 */
import { ECHO_PROCESSOR, type EchoCommand } from './echo-reduction';
import { ECHO_PRESETS, type EchoLevel } from './echo-reduction-presets';

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

type Dsp = {
  memory: WebAssembly.Memory;
  configure(rt60: number, overSubtraction: number, floorDb: number, gap: number, rate: number): void;
  reset(): void;
  process(): void;
  inputBuffer(channel: number): number;
  outputBuffer(channel: number): number;
};

const QUANTUM = 128;

class EchoReductionProcessor extends AudioWorkletProcessor {
  private dsp: Dsp | null = null;
  private buffers: Float32Array[] = [];
  private level: EchoLevel | null = null;
  private idle = true;
  private stopped = false;
  // The frame the next quantum starts at while this node renders without a break.
  private next = -1;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<EchoCommand>) => this.receive(event.data);
  }

  private configure(): void {
    if (!this.dsp || !this.level) return;
    const preset = ECHO_PRESETS[this.level];
    this.dsp.configure(preset.rt60, preset.overSubtraction, preset.floorDb, preset.gap, sampleRate);
  }

  private receive(command: EchoCommand): void {
    if (this.stopped) return;
    if (command === null) {
      // Drop the WASM instance and its views immediately, even while the context is suspended,
      // and let the next process() return false so the audio thread stops calling it.
      this.stopped = true;
      this.level = null;
      this.dsp = null;
      this.buffers = [];
      this.port.onmessage = null;
      this.port.close();
      return;
    }
    if (typeof command === 'string') {
      this.level = command;
      this.configure();
      return;
    }
    WebAssembly.instantiate(command, {}).then(({ instance }) => {
      if (this.stopped) return;
      const dsp = instance.exports as unknown as Dsp;
      // The stub runtime never grows memory, so these views stay valid.
      this.buffers = [dsp.inputBuffer(0), dsp.inputBuffer(1), dsp.outputBuffer(0), dsp.outputBuffer(1)]
        .map(pointer => new Float32Array(dsp.memory.buffer, pointer, QUANTUM));
      this.dsp = dsp;
      this.configure();
      this.reply(true);
    }, () => { if (!this.stopped) this.reply(false); });
  }

  private reply(message: boolean): void {
    this.port.postMessage(message);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return false;
    const input = inputs[0];
    const output = outputs[0];
    // A disconnected node is not always called with an empty input: Chromium stops calling it at all.
    // A gap in the frame count is the same pause.
    if (currentFrame !== this.next) this.idle = true;
    this.next = currentFrame + QUANTUM;
    // No input means the stage is off and disconnected; outputs stay silent.
    if (!input?.length || !output?.length) {
      this.idle = true;
      return true;
    }
    const dsp = this.dsp;
    if (!dsp || !this.level || input[0].length !== QUANTUM) return true;
    // Coming back on must not replay the tail of audio from before it was turned off.
    if (this.idle) dsp.reset();
    this.idle = false;
    const [inL, inR, outL, outR] = this.buffers;
    inL.set(input[0]);
    inR.set(input[1] ?? input[0]);
    dsp.process();
    output[0].set(outL);
    output[1]?.set(outR);
    return true;
  }
}

registerProcessor(ECHO_PROCESSOR, EchoReductionProcessor);
