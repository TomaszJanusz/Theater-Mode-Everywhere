import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { chromium, firefox, type Browser, type Page } from 'playwright';

import type { AudioSettings } from '../../../src/audio-settings';
import { nativeAudioLaunchOptions } from '../../../src/test-utils/audio-sink';
import { captureClock, findTicks, median, tickOffsets, type CaptureMark } from '../signal';
import { ALL_EFFECTS, judge, judgeCanary, type Finding, type Run, type Verdict, type Window } from '../verdict';

import { servePage } from './page';

// Lane entry (docs/audio-routing.md): real Chromium and Firefox play ticks through the production audio runtime,
// and through an element that is never routed, into a PulseAudio null sink each; `parec` records what leaves the browser.
// Needs a running PulseAudio server (`pactl`, `parec`), no audio hardware.
// Usage: tsx tools/audio-sync/test-utils/run.ts [--engines=chromium,firefox] [--steady=<seconds>]
const options = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const ENGINES = String(options.engines ?? 'chromium,firefox').split(',') as Array<Run['engine']>;
const STEADY_SECONDS = Number(options.steady ?? 300);

const CAPTURE_RATE = 16_000;
/** Steady playback is judged in windows of this length; the reference and the canary play one of 10 s each side. */
const STEADY_WINDOW = 30;
const WINDOW_SECONDS = 10;
const NEUTRAL: AudioSettings = { voice: 'off', leveling: 'off', bass: 'original', echo: 'off' };
const CHANGES: AudioSettings[] = [{ ...NEUTRAL, echo: 'strong' }, NEUTRAL, { ...NEUTRAL, voice: 'strong', echo: 'light' },
  { ...NEUTRAL, leveling: 'strong' }, { ...NEUTRAL, bass: 'moaaarr', echo: 'strong' }, NEUTRAL, ALL_EFFECTS, { ...NEUTRAL, voice: 'light' }];
/** The fault the canary run injects: this much extra delay, ramped in over these seconds while all effects play. */
const CANARY = { ms: 40, over: 10 };

type State = { context: (Run['context'] & { state: string }) | null; echoStarted: boolean };
type Sync = { clock: number[]; load(): Promise<void>; setAudio(settings: AudioSettings): void; state(): State; rampDelay(seconds: number, over: number): void };
declare global { interface Window { sync: Sync } }
type Element = 'routed' | 'reference';

// The page stamps its clock readings the same way. What the two processes' clocks disagree by is in the reference
// and in the routed element alike, and the rules compare those two.
const wall = () => performance.timeOrigin + performance.now();
const pactl = (...args: string[]) => execFileSync('pactl', args, { encoding: 'utf8' }).trim();

/** Records the sink until stopped. A recorder that does not start, or ends by itself, is a failed capture. */
function record(sink: string): { started: Promise<void>; stop(): Promise<{ recording: Int16Array; marks: CaptureMark[] }> } {
  const child = spawn('parec', ['--device', `${sink}.monitor`, '--format=s16le', `--rate=${CAPTURE_RATE}`, '--channels=1', '--latency-msec=5', '--raw'],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks: Buffer[] = [];
  const marks: CaptureMark[] = [];
  let bytes = 0;
  let ended: string | undefined;
  const closed = new Promise<void>((resolve) => {
    child.on('error', (error) => { ended ??= error.message; resolve(); });
    child.on('close', (code, signal) => { ended ??= `exit ${code ?? signal}`; resolve(); });
  });
  const failure = () => new Error(`environment: parec stopped by itself (${ended}); the recording is not usable. This is not a sync failure.`);
  const started = new Promise<void>((resolve, reject) => {
    child.stdout.once('data', () => resolve());
    void closed.then(() => reject(failure()));
  });
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    chunks.push(chunk);
    marks.push({ samples: bytes >> 1, wall: wall() });
  });
  return {
    started,
    async stop() {
      const early = ended !== undefined;
      child.kill('SIGTERM');
      await closed;
      if (early) throw failure();
      const data = Buffer.concat(chunks);
      return { recording: new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1))), marks };
    }
  };
}

/** A stretch of wall time (ms, this process's clock) in which `element` played. */
type Span = { name: string; element: Element; from: number; to: number };
type Drive = {
  /** Waits until `element` has played `seconds` more. */
  advance(seconds: number, element?: Element): Promise<void>;
  /** The span from now until `element` has played `seconds` more. */
  span(name: string, seconds: number, element?: Element): Promise<Span>;
  /** Lets an action settle, then spans the playback after it. */
  after(name: string): Promise<Span>;
  media(element: Element, script: string): Promise<unknown>;
  setAudio(settings: AudioSettings): Promise<void>;
};
type Played = { spans: Span[]; clock: number[]; states: State[] };

/** One page, driven by `script`: the spans it marked, the page's media clocks and the runtime's state at the end of each span. */
async function play(browser: Browser, url: string, script: (page: Page, drive: Drive) => Promise<Span[]>): Promise<Played> {
  const page = await browser.newPage();
  const states: State[] = [];
  await page.goto(url);
  await page.evaluate(() => window.sync.load());
  const drive: Drive = {
    media: (element, body) => page.evaluate(`(() => { const media = document.getElementById('${element}'); ${body} })()`),
    async advance(seconds, element = 'routed') {
      const target = Number(await drive.media(element, 'return media.currentTime')) + seconds;
      await page.waitForFunction(([id, until]) => (document.getElementById(id) as HTMLMediaElement).currentTime >= until, [element, target] as const, { timeout: seconds * 1000 + 30_000 });
    },
    async span(name, seconds, element = 'routed') {
      const from = wall();
      await drive.advance(seconds, element);
      states.push(await page.evaluate(() => window.sync.state()));
      return { name, element, from, to: wall() };
    },
    async after(name) {
      await drive.advance(1.5);
      return drive.span(name, 8);
    },
    setAudio: settings => page.evaluate(next => window.sync.setAudio(next), settings)
  };
  const spans = await script(page, drive);
  const clock = await page.evaluate(() => window.sync.clock);
  await page.close();
  return { spans, clock, states };
}

type EngineResult = { engine: Run['engine']; verdict: Verdict; canary: number; findings: Finding[]; context: Run['context'] };

async function runEngine(engine: Run['engine'], origin: string): Promise<EngineResult> {
  const sink = `te_sync_${engine}_${process.pid}`;
  const module = pactl('load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=48000');
  const capture = record(sink);
  let browser: Browser | undefined;
  let played: [Played, Played] | undefined;
  let failure: unknown;
  try {
    await capture.started;
    // Playwright mutes headless Chromium; the sink must hear the real output.
    const launched = browser = await (engine === 'chromium' ? chromium : firefox).launch({
      ...nativeAudioLaunchOptions(engine), env: { ...process.env, PULSE_SINK: sink }, ...(engine === 'chromium' ? { ignoreDefaultArgs: ['--mute-audio'] } : {})
    });
    const start = async (drive: Drive) => {
      await drive.media('routed', 'return media.play()');
      await drive.advance(3);
      await drive.setAudio(ALL_EFFECTS);
      await drive.advance(2.5);
    };
    const reference = async (drive: Drive, name: string) => {
      await drive.media('reference', 'return media.play()');
      await drive.advance(3, 'reference');
      const span = await drive.span(name, WINDOW_SECONDS, 'reference');
      await drive.media('reference', 'media.pause()');
      return span;
    };
    // The reference alone, the routed element with every effect on (steady windows, then each action and the
    // window after it), and the reference again.
    const main = await play(launched, origin, async (page, drive) => {
      const spans = [await reference(drive, 'reference, before')];
      await start(drive);
      for (let played = 0; played < STEADY_SECONDS; played += STEADY_WINDOW) spans.push(await drive.span(`steady, from ${played} s`, STEADY_WINDOW));

      await drive.media('routed', 'media.pause()');
      await page.waitForFunction(() => window.sync.state().context?.state === 'suspended');
      await drive.media('routed', 'return media.play()');
      spans.push(await drive.after('after pause'));

      await drive.media('routed', 'media.currentTime += 30');
      await page.waitForFunction(() => !document.querySelector('video')?.seeking);
      spans.push(await drive.after('after seek'));

      await drive.media('routed', 'media.playbackRate = 1.5');
      await drive.advance(6);
      await drive.media('routed', 'media.playbackRate = 1');
      spans.push(await drive.after('after 1.5x and back to 1x'));

      for (let change = 0; change < 100; change++) {
        await drive.setAudio(CHANGES[change % CHANGES.length]);
        await drive.advance(0.05);
      }
      await drive.setAudio(ALL_EFFECTS);
      spans.push(await drive.after('after 100 effect changes'));
      await drive.media('routed', 'media.pause()');
      spans.push(await reference(drive, 'reference, after'));
      return spans;
    });
    // The canary: the same playback with a delay ramped in behind the runtime between two windows.
    const canary = await play(launched, `${origin}/?canary`, async (page, drive) => {
      await start(drive);
      const before = await drive.span('canary, before', WINDOW_SECONDS);
      await page.evaluate(fault => window.sync.rampDelay(fault.ms / 1000, fault.over), CANARY);
      await drive.advance(CANARY.over + 1);
      return [before, await drive.span('canary, after', WINDOW_SECONDS)];
    });
    played = [main, canary];
  } catch (error) {
    failure = error;
  }
  // The browser, the recorder and the sink are torn down each on its own, whatever the others did.
  await browser?.close().catch(() => undefined);
  const captured = await capture.stop().catch((error: unknown) => { failure ??= error; return undefined; });
  try { pactl('unload-module', module); } catch { /* the server is gone, and the sink with it */ }
  if (!played || !captured) throw failure;

  const wallOf = captureClock(captured.marks, CAPTURE_RATE);
  const ticks = findTicks(captured.recording, CAPTURE_RATE);
  const windows = ({ spans, clock }: Played): Window[] => {
    const heard = { routed: tickOffsets(ticks, wallOf, clock, 1), reference: tickOffsets(ticks, wallOf, clock, 2) };
    return spans.map(span => ({
      name: span.name, seconds: (span.to - span.from) / 1000,
      offsets: heard[span.element].filter(tick => tick.wall >= span.from && tick.wall < span.to).map(tick => tick.offset)
    }));
  };
  const [main, canary] = played;
  const contexts = main.states.flatMap(state => (state.context ? [state.context] : []));
  if (contexts.length === 0) throw new Error(`${engine}: the runtime created no audio context`);
  const context = {
    sampleRate: contexts[0].sampleRate,
    baseLatency: median(contexts.map(state => state.baseLatency)),
    outputLatency: median(contexts.map(state => state.outputLatency))
  };
  const [before, ...rest] = windows(main);
  const steady = rest.filter(window => window.name.startsWith('steady'));
  const verdict = judge({
    engine, reference: [before, rest[rest.length - 1]], steady, after: rest.slice(steady.length, -1), context,
    echoStarted: main.states[main.states.length - 1].echoStarted
  });
  const flagged = judgeCanary(engine, windows(canary), CANARY.ms);
  return { engine, verdict, canary: flagged.seen, findings: [...verdict.findings, ...flagged.findings], context };
}

function report(results: EngineResult[]): string {
  const lines: string[] = [];
  for (const { engine, verdict, canary, findings, context } of results) {
    lines.push(`### ${engine}: ${findings.length ? 'FAILED' : 'in sync'}`, '', '| Window | Ticks | Offset, ms | Limit |', '| --- | --- | --- | --- |');
    for (const row of verdict.rows) lines.push(`| ${row.name} | ${row.ticks} | ${row.offset.toFixed(1)} | ${row.limit} |`);
    lines.push('', ...findings.map(finding => `- **${finding.rule}**: ${finding.detail}`), '',
      `Canary: ${CANARY.ms} ms of injected delay measured as ${canary.toFixed(1)} ms. `
      + `Context: ${context.sampleRate} Hz, base ${(context.baseLatency * 1000).toFixed(1)} ms, output ${(context.outputLatency * 1000).toFixed(1)} ms.`, '');
  }
  // What a pass does not cover belongs beside it.
  lines.push('This compares sound with the media clock of builds Playwright ships, on a null sink. It sees no video frame and no real '
    + 'output device: a device (Bluetooth, HDMI) adds its own latency to what routing costs, uncompensated, and can change it while playing.');
  return lines.join('\n');
}

async function main(): Promise<void> {
  try { pactl('info'); } catch { throw new Error('environment: no PulseAudio server answers `pactl info`. Start one (docs/audio-routing.md); this is not a sync failure.'); }
  // Steady playback, about 60 s of actions and the 30 s the seek skips.
  const { origin, server } = await servePage(STEADY_SECONDS + 120);
  let results: EngineResult[];
  try {
    results = await Promise.all(ENGINES.map(engine => runEngine(engine, origin)));
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const text = report(results);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Audio sync\n\n${text}\n`);
  if (results.some(result => result.findings.length)) process.exitCode = 1;
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.stack ?? error.message : String(error)); process.exitCode = 1; });
