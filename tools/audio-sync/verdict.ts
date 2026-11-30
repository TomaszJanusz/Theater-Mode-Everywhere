import type { AudioSettings } from '../../src/audio-settings';
import { latencyBudgetFrames, type BudgetEngine } from '../../src/test-utils/audio-latency-budget';

import { median } from './signal';

// What the sync check asserts about one engine's run (docs/audio-routing.md). Offsets are ms between a tick being
// heard and the element's media clock passing it, positive when sound is late. Each limit is a measurement on a
// PulseAudio null sink plus a stated margin.

export const ALL_EFFECTS: AudioSettings = { voice: 'strong', leveling: 'strong', bass: 'moaaarr', echo: 'strong' };

/** A span of playback in which nothing changes, with the offset of each tick heard in it. */
export type Window = { name: string; seconds: number; offsets: readonly number[] };

export type Run = {
  engine: BudgetEngine;
  /** An element that is never routed, played alone before and after the routed one: the browser's own, compensated playback. */
  reference: readonly [Window, Window];
  /** All effects on and nothing else happening, in consecutive windows. */
  steady: readonly Window[];
  /** One window after each action (pause, seek, speed change, effect changes). */
  after: readonly Window[];
  /** The runtime's AudioContext while it played; latencies in seconds. */
  context: { sampleRate: number; baseLatency: number; outputLatency: number };
  /** The echo worklet compiled its DSP and answered, and the runtime did not report it unavailable. */
  echoStarted: boolean;
};

export const LIMITS = {
  /**
   * A window is measured when this share of its seconds gave a tick within `agreeMs` of the window's median.
   * Single ticks scatter by 1 ms in Chromium and 5 ms in Firefox, whose `currentTime` moves in 40 ms steps.
   */
  coverage: 0.8,
  agreeMs: 10,
  /**
   * Routing adds baseLatency + outputLatency + the chain's budget, give or take this. Seven runs measured 2.4 to
   * 4.4 ms less than that sum in Chromium. Firefox measured 0.6 to 9.9 ms more: its reported output latency
   * varied from 25 to 34 ms between runs on the same sink while what routing added did not.
   */
  delayMarginMs: { chromium: 12, firefox: 18 },
  /**
   * No 30 s steady window may leave the first by more than this. Six runs: at most 0.8 ms in Chromium; in Firefox
   * 2.2 ms here and one step of 3.7 ms on a GitHub runner.
   */
  driftMs: { chromium: 3, firefox: 8 },
  /** The reference may read this much differently after the run. Five runs: 1.2 to 1.8 ms later (Chromium), within 0.3 ms (Firefox). */
  referenceMs: { chromium: 4, firefox: 4 },
  /**
   * After an action the offset returns this close to the last steady window. Five runs: within 0.3 ms (Chromium)
   * and 2.3 ms (Firefox). After a pause shorter than about 8 s, Firefox 155 on this setup resumes a routed
   * element up to 21 ms later than before, whether or not the context was suspended (TME-296; 2 to 9 ms in
   * these runs), so a pause gets its own limit there.
   */
  recoveryMs: { chromium: 5, firefox: 12 },
  pauseRecoveryMs: { chromium: 5, firefox: 25 },
  /** A null sink reports about 30 ms of output latency; a value outside this is not a measurement. */
  maxOutputLatency: 0.1,
  /** The canary's injected delay must be measured this closely. Seven runs read 40 ms as 39.7 to 40.1 (Chromium) and 33.3 to 43.5 ms (Firefox). */
  canaryMs: 15
} as const;

export type Rule = 'measurement' | 'delay' | 'drift' | 'recovery' | 'canary';
export type Finding = { rule: Rule; detail: string };
export type Verdict = { rows: Array<{ name: string; ticks: string; offset: number; limit: string }>; findings: Finding[] };

const ms = (value: number) => `${value.toFixed(1)} ms`;

/** The window's median offset, a row for the report, and a finding when too few ticks back it. */
function measure(window: Window, verdict: Verdict, limit = ''): number {
  const middle = median(window.offsets);
  const agreeing = window.offsets.filter(offset => Math.abs(offset - middle) <= LIMITS.agreeMs).length;
  const needed = Math.floor(LIMITS.coverage * window.seconds);
  verdict.rows.push({ name: window.name, ticks: `${agreeing} of ${Math.round(window.seconds)}`, offset: middle, limit });
  if (agreeing < needed) {
    verdict.findings.push({ rule: 'measurement', detail: `${window.name}: ${agreeing} ticks agree on an offset, ${needed} needed for ${Math.round(window.seconds)} s` });
  }
  return middle;
}

/** Measures consecutive windows and returns the first median and the one that left it furthest. */
function spread(windows: readonly Window[], verdict: Verdict, limit: string): { first: number; last: number; furthest: number } {
  if (windows.length < 2) {
    verdict.findings.push({ rule: 'measurement', detail: 'fewer than two steady windows were played' });
    return { first: Number.NaN, last: Number.NaN, furthest: Number.NaN };
  }
  const medians = windows.map((window, index) => measure(window, verdict, index ? limit : ''));
  const furthest = medians.reduce((worst, value) => (Math.abs(value - medians[0]) > Math.abs(worst - medians[0]) ? value : worst));
  return { first: medians[0], last: medians[medians.length - 1], furthest };
}

export function judge(run: Run): Verdict {
  const verdict: Verdict = { rows: [], findings: [] };
  const { sampleRate, baseLatency, outputLatency } = run.context;
  if (!(baseLatency >= 0 && baseLatency < LIMITS.maxOutputLatency && outputLatency > 0 && outputLatency < LIMITS.maxOutputLatency)) {
    verdict.findings.push({ rule: 'measurement', detail: `the context reports ${ms(baseLatency * 1000)} base and ${ms(outputLatency * 1000)} output latency, which a null sink does not have` });
  }
  if (!run.echoStarted) verdict.findings.push({ rule: 'measurement', detail: 'echo reduction did not start, so the chain under test is not the one requested' });

  // The reference has to read the same before and after: a recorder that fell behind, or a browser whose own
  // playback moved, would otherwise pass for drift in the routed element, or hide it.
  const driftLimit = LIMITS.driftMs[run.engine];
  const reference = measure(run.reference[0], verdict);
  const steady = spread(run.steady, verdict, `within ${ms(driftLimit)} of the first`);
  if (Math.abs(steady.furthest - steady.first) > driftLimit) {
    verdict.findings.push({ rule: 'drift', detail: `with nothing changing the offset moved ${ms(steady.furthest - steady.first)} from its first window (limit ${ms(driftLimit)})` });
  }
  const expected = (baseLatency + outputLatency + latencyBudgetFrames(ALL_EFFECTS, sampleRate, run.engine) / sampleRate) * 1000;
  const margin = LIMITS.delayMarginMs[run.engine];
  if (verdict.rows.length > 1) verdict.rows[1].limit = `${ms(expected)} over the reference, give or take ${ms(margin)}`;
  if (Math.abs(steady.first - reference - expected) > margin) {
    verdict.findings.push({ rule: 'delay', detail: `routing adds ${ms(steady.first - reference)}; base, output and chain latency explain ${ms(expected)} (margin ${ms(margin)})` });
  }
  for (const window of run.after) {
    const limit = (window.name === 'after pause' ? LIMITS.pauseRecoveryMs : LIMITS.recoveryMs)[run.engine];
    const offset = measure(window, verdict, `within ${ms(limit)} of the last steady window`);
    if (Math.abs(offset - steady.last) > limit) verdict.findings.push({ rule: 'recovery', detail: `${window.name} the offset is ${ms(offset - steady.last)} from before (limit ${ms(limit)})` });
  }
  const held = LIMITS.referenceMs[run.engine];
  const moved = measure(run.reference[1], verdict, `within ${ms(held)} of the first reference`) - reference;
  if (Math.abs(moved) > held) {
    verdict.findings.push({ rule: 'measurement', detail: `the never-routed reference moved ${ms(moved)} across the run, so the recording's clock did not hold (limit ${ms(held)})` });
  }
  return verdict;
}

/**
 * The canary run ramps `injectedMs` of delay in behind the runtime between its first and last window. It must be
 * measured as that, within `LIMITS.canaryMs`, and break the drift rule; a canary that was not measured proves nothing.
 */
export function judgeCanary(engine: BudgetEngine, windows: readonly Window[], injectedMs: number): { seen: number; findings: Finding[] } {
  const verdict: Verdict = { rows: [], findings: [] };
  const { first, last } = spread(windows, verdict, '');
  const seen = last - first;
  if (verdict.findings.length === 0) {
    if (Math.abs(seen - injectedMs) > LIMITS.canaryMs) verdict.findings.push({ rule: 'canary', detail: `${injectedMs} ms of injected delay was measured as ${ms(seen)}` });
    if (Math.abs(seen) <= LIMITS.driftMs[engine]) verdict.findings.push({ rule: 'canary', detail: `${injectedMs} ms of injected delay did not break the drift rule` });
  }
  return { seen, findings: verdict.findings.map(finding => ({ rule: 'canary', detail: `canary: ${finding.detail}` })) };
}
