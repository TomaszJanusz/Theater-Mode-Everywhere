import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chromium, firefox, type Browser, type Page } from 'playwright';

import type { AudioSettings } from '../../../src/audio-settings';
import { nativeAudioLaunchOptions } from '../../../src/test-utils/audio-sink';
import { captureClock, chirpOffsets, findChirps, median, type CaptureMark, type ClockSample, type Heard } from '../signal';
import { ALL_EFFECTS, judge, type Engine, type Finding, type Run, type Stretch, type Verdict } from '../verdict';

import { servePage } from './page';

// Lane entry (docs/audio-routing.md): real Chromium and Firefox play chirp media through the production audio
// runtime into a PulseAudio null sink each; `parec` records what leaves the browser and the page's media clock
// says what the picture showed then. Needs a running PulseAudio server (`pactl`, `parec`), no audio hardware.
// Usage: tsx tools/audio-sync/test-utils/run.ts [--engines=chromium,firefox] [--steady=<seconds>] [--out=<dir>]
const options = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')));
const ENGINES = String(options.engines ?? 'chromium,firefox').split(',') as Engine[];
const STEADY_SECONDS = Number(options.steady ?? 300);
const OUT = options.out ? path.resolve(String(options.out)) : null;

const CAPTURE_RATE = 16_000;
const NEUTRAL: AudioSettings = { voice: 'off', leveling: 'off', bass: 'original', echo: 'off' };
const CHANGES: AudioSettings[] = [{ ...NEUTRAL, echo: 'strong' }, NEUTRAL, { ...NEUTRAL, voice: 'strong', echo: 'light' },
  { ...NEUTRAL, leveling: 'strong' }, { ...NEUTRAL, bass: 'moaaarr', echo: 'strong' }, NEUTRAL, ALL_EFFECTS, { ...NEUTRAL, voice: 'light' }];
/** The fault the canary run injects: this much extra delay, ramped in while all effects play. */
const CANARY = { seconds: 0.04, over: 12, edgeSeconds: 8, toleranceMs: 10 };

const wall = () => performance.timeOrigin + performance.now();
const pactl = (...args: string[]) => execFileSync('pactl', args, { encoding: 'utf8' }).trim();

type Sync = {
  setAudio(settings: AudioSettings): void;
  context(): { state: string; sampleRate: number; baseLatency: number; outputLatency: number } | null;
  rampDelay(seconds: number, over: number): void;
  stall(ms: number): Promise<void>;
};
declare global { interface Window { sync: Sync } }

function record(sink: string): { stop(): Promise<{ recording: Int16Array; marks: CaptureMark[] }> } {
  const child = spawn('parec', ['--device', `${sink}.monitor`, '--format=s16le', `--rate=${CAPTURE_RATE}`, '--channels=1', '--latency-msec=5', '--raw'],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks: Buffer[] = [];
  const marks: CaptureMark[] = [];
  let bytes = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    chunks.push(chunk);
    marks.push({ samples: bytes >> 1, wall: wall() });
  });
  const closed = new Promise<void>((resolve, reject) => { child.on('close', () => resolve()); child.on('error', reject); });
  return {
    async stop() {
      child.kill('SIGTERM');
      await closed;
      const data = Buffer.concat(chunks);
      return { recording: new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1))), marks };
    }
  };
}

/** A page playing the chirp media, with its media clock sampled onto this process's wall clock. */
async function play(browser: Browser, url: string) {
  const page: Page = await browser.newPage();
  await page.goto(url);
  // The page's clock against ours: the round trip with the least transit decides.
  let transit = Infinity, ahead = 0;
  for (let probe = 0; probe < 15; probe++) {
    const before = wall();
    const inside = await page.evaluate(() => performance.timeOrigin + performance.now());
    const after = wall();
    if (after - before < transit) { transit = after - before; ahead = inside - (before + after) / 2; }
  }
  const clock: ClockSample[] = [];
  // Each reading is taken in the page on the frame after `currentTime` moved; this ends when the page closes.
  const sampling = (async () => {
    let last = -1;
    for (;;) {
      const handle = await page.waitForFunction((previous) => {
        const video = document.querySelector('video');
        if (!video || (video.currentTime < previous + 0.03 && video.currentTime >= previous)) return false;
        return [performance.timeOrigin + performance.now(), video.currentTime];
      }, last, { polling: 'raf', timeout: 0 });
      const [at, media] = await handle.jsonValue() as [number, number];
      clock.push([at - ahead, media]);
      last = media;
    }
  })().catch(() => undefined);
  const video = (script: string) => page.evaluate(`(() => { const video = document.querySelector('video'); ${script} })()`);
  await video('return video.play()');
  return {
    page, clock, video,
    /** Waits until the media has played `seconds` more. */
    async advance(seconds: number) {
      const target = Number(await video('return video.currentTime')) + seconds;
      await page.waitForFunction(until => (document.querySelector('video')?.currentTime ?? 0) >= until, target, { timeout: seconds * 1000 + 30_000 });
    },
    setAudio: (settings: AudioSettings) => page.evaluate(next => window.sync.setAudio(next), settings),
    async close() { await page.close(); await sampling; }
  };
}

/** `canary`: the ms of injected delay the canary run measured. */
type EngineResult = { engine: Engine; verdict: Verdict; canary: number; findings: Finding[]; context: Run['context']; heard: Heard[] };

async function runEngine(engine: Engine, origin: string): Promise<EngineResult> {
  const sink = `te_sync_${engine}_${process.pid}`;
  const module = pactl('load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=48000');
  const capture = record(sink);
  let browser: Browser | undefined;
  const clock: ClockSample[] = [];
  let native: Stretch, steady: Stretch, canary: Stretch;
  let captured: Awaited<ReturnType<ReturnType<typeof record>['stop']>>;
  const after: Stretch[] = [];
  const latencies: Array<NonNullable<ReturnType<Sync['context']>>> = [];
  try {
    // Playwright mutes headless Chromium; the sink must hear the real output.
    browser = await (engine === 'chromium' ? chromium : firefox).launch({
      ...nativeAudioLaunchOptions(engine), env: { ...process.env, PULSE_SINK: sink }, ...(engine === 'chromium' ? { ignoreDefaultArgs: ['--mute-audio'] } : {})
    });
    // 1. Never routed.
    let session = await play(browser, origin);
    await session.advance(3);
    native = { name: 'never routed', from: wall(), to: 0 };
    await session.advance(15);
    native.to = wall();
    await session.close();
    clock.push(...session.clock);

    // 2. Routed with every effect on: a long steady stretch, then each action and the stretch after it.
    session = await play(browser, origin);
    const { page, video } = session;
    const context = async () => { const state = await page.evaluate(() => window.sync.context()); if (state) latencies.push(state); };
    const settle = async (name: string) => {
      await session.advance(1.5);
      const from = wall();
      await session.advance(8);
      after.push({ name, from, to: wall() });
    };
    await session.advance(3);
    await session.setAudio(ALL_EFFECTS);
    await session.advance(2.5);
    steady = { name: 'steady', from: wall(), to: 0 };
    for (let played = 0; played < STEADY_SECONDS; played += 10) {
      await session.advance(Math.min(10, STEADY_SECONDS - played));
      await context();
    }
    steady.to = wall();

    await video('video.pause()');
    await page.waitForFunction(() => window.sync.context()?.state === 'suspended');
    await video('return video.play()');
    await settle('pause');

    await video('video.currentTime += 30');
    await page.waitForFunction(() => !document.querySelector('video')?.seeking);
    await settle('seek');

    await video('video.playbackRate = 1.5');
    await session.advance(6);
    await video('video.playbackRate = 1');
    await settle('speed change');

    for (let change = 0; change < 100; change++) {
      await session.setAudio(CHANGES[change % CHANGES.length]);
      await session.advance(0.05);
    }
    await session.setAudio(ALL_EFFECTS);
    await settle('100 effect changes');

    for (let stall = 0; stall < 3; stall++) {
      await page.evaluate(() => window.sync.stall(40));
      await session.advance(1);
    }
    await settle('worklet stalls');
    await session.close();
    clock.push(...session.clock);

    // 3. The canary: the same playback with a delay ramped in behind the runtime. The rules must flag it.
    session = await play(browser, `${origin}/?canary`);
    await session.advance(3);
    await session.setAudio(ALL_EFFECTS);
    await session.advance(2.5);
    canary = { name: 'canary', from: wall(), to: 0 };
    await session.advance(CANARY.edgeSeconds);
    await session.page.evaluate(fault => window.sync.rampDelay(fault.seconds, fault.over), CANARY);
    await session.advance(CANARY.over + CANARY.edgeSeconds + 1);
    canary.to = wall();
    await session.close();
    clock.push(...session.clock);
  } finally {
    await browser?.close();
    captured = await capture.stop();
    pactl('unload-module', module);
  }

  const toWall = captureClock(captured.marks, CAPTURE_RATE);
  const heard = chirpOffsets(findChirps(captured.recording, CAPTURE_RATE).map(toWall), clock);
  const inside = (stretch: Stretch) => heard.filter(chirp => chirp.wall >= stretch.from && chirp.wall < stretch.to);
  if (latencies.length === 0) throw new Error(`${engine}: the runtime created no audio context`);
  const runContext = {
    sampleRate: latencies[0].sampleRate,
    baseLatency: median(latencies.map(state => state.baseLatency)),
    outputLatency: median(latencies.map(state => state.outputLatency))
  };
  const verdict = judge({ engine, native: inside(native), routed: heard, steady, after, context: runContext });
  // The canary must be measured as what was injected, and the drift rule must flag it.
  const faulty = judge({ engine, native: inside(native), routed: heard, steady: canary, after: [], context: runContext }, CANARY);
  const seen = faulty.added - verdict.added;
  const findings = [...verdict.findings];
  const injected = CANARY.seconds * 1000;
  if (!(Math.abs(seen - injected) <= CANARY.toleranceMs)) {
    findings.push({ rule: 'canary', detail: `${injected} ms of delay ramped in behind the runtime was measured as ${seen.toFixed(1)} ms: the check does not measure what it guards` });
  }
  if (!faulty.findings.some(finding => finding.rule === 'drift')) {
    findings.push({ rule: 'canary', detail: `${injected} ms of delay ramped in over ${CANARY.over} s did not break the drift rule` });
  }
  return { engine, verdict, canary: seen, findings, context: runContext, heard };
}

function report(results: EngineResult[]): string {
  const lines: string[] = [];
  for (const { engine, verdict, canary, findings, context } of results) {
    lines.push(`### ${engine}: ${findings.length ? 'FAILED' : 'in sync'}`, '', '| Stretch | Chirps | Offset, ms | Limit |', '| --- | --- | --- | --- |');
    for (const row of verdict.rows) lines.push(`| ${row.name} | ${row.chirps ?? ''} | ${row.offset.toFixed(1)} | ${row.limit ?? ''} |`);
    lines.push('', ...findings.map(finding => `- **${finding.rule}**: ${finding.detail}`), '',
      `Canary: ${CANARY.seconds * 1000} ms of injected delay measured as ${canary.toFixed(1)} ms. `
      + `Context: ${context.sampleRate} Hz, base ${(context.baseLatency * 1000).toFixed(1)} ms, output ${(context.outputLatency * 1000).toFixed(1)} ms.`, '');
  }
  // What a pass does not cover belongs beside it.
  lines.push('A null sink has no latency of its own, constant or changing. This proves the extension\'s graph and these browser builds; '
    + 'a real output device (Bluetooth, HDMI) adds its latency to what routing costs, uncompensated, and can change it while playing.');
  return lines.join('\n');
}

async function main(): Promise<void> {
  try { pactl('info'); } catch { throw new Error('environment: no PulseAudio server answers `pactl info`. Start one (docs/audio-routing.md); this is not a sync failure.'); }
  // The routed page plays the steady stretch and about 100 s of actions, 30 of them skipped by the seek.
  const { origin, server } = await servePage(STEADY_SECONDS + 150);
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
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  }
  if (results.some(result => result.findings.length)) process.exitCode = 1;
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.stack ?? error.message : String(error)); process.exitCode = 1; });
