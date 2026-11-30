import type { AudioSettings } from '../../src/audio-settings';
import { latencyBudgetFrames } from '../../src/test-utils/audio-latency-budget';

import { median, type Heard } from './signal';

// What the sync check asserts about one engine's run (docs/audio-routing.md). Offsets are ms, positive when
// sound follows the picture. Every limit below is a measurement on a PulseAudio null sink plus a stated margin.

export type Engine = 'chromium' | 'firefox';
export const ALL_EFFECTS: AudioSettings = { voice: 'strong', leveling: 'strong', bass: 'moaaarr', echo: 'strong' };

/** A span of wall time (ms) in which nothing changes, so its chirps share one offset. */
export type Stretch = { name: string; from: number; to: number };

export type Run = {
  engine: Engine;
  /** Chirps of an element that was never routed: the browser's own, compensated playback. */
  native: readonly Heard[];
  /** Chirps of the routed element, from the moment every effect is on. */
  routed: readonly Heard[];
  /** All effects on and nothing else happening. */
  steady: Stretch;
  /** The stretch after each action (pause, seek, speed, toggling, stalls). */
  after: readonly Stretch[];
  /** The runtime's AudioContext while it played; latencies in seconds. */
  context: { sampleRate: number; baseLatency: number; outputLatency: number };
};

export const LIMITS = {
  /**
   * offset(all effects) - offset(never routed) may exceed baseLatency + outputLatency + chain budget by this.
   * Three runs of this check measured 3 to 6 ms less than that sum in both engines; with a video track and
   * two output latencies the difference ranged from -6 to +6 ms (TME-293). The rule is an upper bound: where
   * PulseAudio resamples a stream (a server default of 44.1 kHz into the 48 kHz sink) the never-routed
   * reference itself runs 22 ms late in Chromium and the bound loosens by as much, so the lane sets 48 kHz.
   */
  delayMarginMs: 15,
  /** Seconds at each end of the steady stretch whose medians are compared. */
  edgeSeconds: 30,
  /**
   * The steady stretch may end this far from where it began. Three runs moved at most 0.7 ms (Chromium) and
   * 1.2 ms (Firefox); over 25 minutes no 30 s median left the first by more than 0.6 and 1.7 ms.
   */
  driftMs: { chromium: 3, firefox: 5 },
  /**
   * After an action the offset returns this close to the steady one. Three runs: within 1.1 ms (Chromium) and
   * 4.9 ms (Firefox). After a pause shorter than about 8 s Firefox resumes a routed element up to 21 ms later
   * than before, whether or not the context was suspended (TME-296), so a pause gets its own limit there.
   */
  recoveryMs: { chromium: 5, firefox: 12 },
  pauseRecoveryMs: { chromium: 5, firefox: 25 },
  /** A stretch with fewer chirps than this was not measured. */
  minChirps: 5
} as const;

export type Rule = 'measurement' | 'delay' | 'drift' | 'recovery' | 'canary';
export type Finding = { rule: Rule; detail: string };
export type Verdict = {
  rows: Array<{ name: string; chirps?: number; offset: number; limit?: string }>;
  findings: Finding[];
  /** What routing adds at the end of the steady stretch, against the element that was never routed. */
  added: number;
};

const within = (heard: readonly Heard[], stretch: Stretch) => heard.filter(chirp => chirp.wall >= stretch.from && chirp.wall < stretch.to).map(chirp => chirp.offset);
const ms = (value: number) => `${value.toFixed(1)} ms`;

export function judge(run: Run, limits: { edgeSeconds: number } = LIMITS): Verdict {
  const rows: Verdict['rows'] = [];
  const findings: Finding[] = [];
  const measure = (name: string, offsets: readonly number[], limit?: string) => {
    rows.push({ name, chirps: offsets.length, offset: median(offsets), ...(limit === undefined ? {} : { limit }) });
    if (offsets.length < LIMITS.minChirps) findings.push({ rule: 'measurement', detail: `${name}: ${offsets.length} chirps heard, at least ${LIMITS.minChirps} needed` });
    return median(offsets);
  };

  const native = measure('never routed', run.native.map(chirp => chirp.offset));
  const edge = limits.edgeSeconds * 1000;
  const first = measure('all effects, start', within(run.routed, { ...run.steady, to: run.steady.from + edge }));
  const driftLimit = LIMITS.driftMs[run.engine];
  const last = measure('all effects, end', within(run.routed, { ...run.steady, from: run.steady.to - edge }), `within ${ms(driftLimit)} of the start`);
  if (Math.abs(last - first) > driftLimit) {
    findings.push({ rule: 'drift', detail: `the offset moved ${ms(last - first)} over ${Math.round((run.steady.to - run.steady.from) / 1000)} s with nothing changing (limit ${ms(driftLimit)})` });
  }

  const { sampleRate, baseLatency, outputLatency } = run.context;
  const expected = (baseLatency + outputLatency + latencyBudgetFrames(ALL_EFFECTS, sampleRate) / sampleRate) * 1000;
  rows.push({ name: 'added by routing', offset: last - native, limit: `at most ${ms(expected + LIMITS.delayMarginMs)}` });
  if (last - native > expected + LIMITS.delayMarginMs) {
    findings.push({ rule: 'delay', detail: `routing adds ${ms(last - native)}; base, output and chain latency explain ${ms(expected)} (margin ${ms(LIMITS.delayMarginMs)})` });
  }

  for (const stretch of run.after) {
    const limit = (stretch.name === 'pause' ? LIMITS.pauseRecoveryMs : LIMITS.recoveryMs)[run.engine];
    const offset = measure(`after ${stretch.name}`, within(run.routed, stretch), `within ${ms(limit)} of the end`);
    if (Math.abs(offset - last) > limit) findings.push({ rule: 'recovery', detail: `after ${stretch.name} the offset is ${ms(offset - last)} from before (limit ${ms(limit)})` });
  }
  return { rows, findings, added: last - native };
}
