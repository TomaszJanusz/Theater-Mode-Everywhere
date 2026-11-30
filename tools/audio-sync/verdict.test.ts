import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { judge, judgeCanary, type Run, type Window } from './verdict';

/** A window of `seconds` with one tick a second at `offset`, give or take a deterministic 0.8 ms. */
const window = (name: string, offset: number, seconds = 10, ticks = seconds): Window => (
  { name, seconds, offsets: Array.from({ length: ticks }, (_, tick) => offset + ((tick * 7) % 5 - 2) * 0.4) });

/**
 * A run as the lane assembles it: the reference at -5 ms before and after, 300 s steady and a window after each
 * action. Base and output latency of 10.7 + 32 ms and 39.3 ms of chain explain 82 ms over the reference: 77.
 */
function run(changes: Partial<Run> = {}, steady: (window: number) => number = () => 77): Run {
  return {
    engine: 'chromium',
    reference: [window('reference, before', -5), window('reference, after', -5)],
    steady: Array.from({ length: 10 }, (_, index) => window(`steady, from ${index * 30} s`, steady(index), 30)),
    after: [window('after pause', 77, 8), window('after seek', 77, 8)],
    context: { sampleRate: 48_000, baseLatency: 512 / 48_000, outputLatency: 0.032 },
    echoStarted: true,
    ...changes
  };
}
const rules = (candidate: Run) => judge(candidate).findings.map(finding => finding.rule);

describe('sync verdict', () => {
  it('passes a run whose offset is explained, holds and returns', () => {
    const verdict = judge(run());
    assert.deepEqual(verdict.findings, []);
    assert.equal(verdict.rows.length, 14);
    assert.match(verdict.rows[1].limit, /^82\.0 ms over the reference/);
  });

  it('flags delay that base, output and chain latency do not explain, in either direction', () => {
    assert.deepEqual(rules(run({ after: [] }, () => 77 + 10)), [], 'inside the margin');
    assert.deepEqual(rules(run({ after: [] }, () => 77 + 20)), ['delay']);
    // A whole second late is a second late, not on time.
    assert.deepEqual(rules(run({ after: [] }, () => 77 + 1000)), ['delay']);
    // Echo reduction that did not start leaves the chain 18.7 ms short, reported or not.
    assert.deepEqual(rules(run({ after: [] }, () => 77 - 18.7)), ['delay']);
    assert.deepEqual(rules(run({ echoStarted: false })), ['measurement']);
    // Firefox reports its output latency less steadily and gets a wider margin; a worklet that did not answer still fails.
    assert.deepEqual(rules(run({ engine: 'firefox', after: [] }, () => 74.6 + 15)), []);
    assert.deepEqual(rules(run({ engine: 'firefox', after: [] }, () => 74.6 + 25)), ['delay']);
  });

  it('does not take latency the context cannot have for an explanation', () => {
    const slow = { sampleRate: 48_000, baseLatency: 512 / 48_000, outputLatency: 0.232 };
    assert.deepEqual(rules(run({ context: slow, after: [] }, () => 77 + 200)), ['measurement']);
    assert.deepEqual(rules(run({ context: { ...slow, outputLatency: Number.NaN } })), ['measurement']);
  });

  it('flags an offset that leaves its first window, also when it comes back', () => {
    // 0.5 ms a minute is noise at this length; 1.5 ms a minute reaches 125 ms within 90 minutes.
    assert.deepEqual(rules(run({}, index => 77 + 0.5 * index / 2)), []);
    assert.deepEqual(rules(run({ after: [] }, index => 77 + 1.5 * index / 2)), ['drift']);
    assert.deepEqual(rules(run({ after: [] }, index => 77 - 1.5 * index / 2)), ['drift']);
    assert.deepEqual(rules(run({}, index => (index >= 3 && index < 7 ? 177 : 77))), ['drift'], '100 ms for two minutes in the middle');
    // Ten seconds of it inside one window do not move that window's median, but leave it short of agreeing ticks.
    const brief = run();
    const excursion = { ...brief.steady[4], offsets: brief.steady[4].offsets.map((offset, tick) => offset + (tick < 10 ? 100 : 0)) };
    assert.deepEqual(rules({ ...brief, steady: brief.steady.map((steady, index) => (index === 4 ? excursion : steady)) }), ['measurement']);
  });

  it('reports what it could not measure instead of passing it', () => {
    // 290 of 300 ticks missing: only the first window is heard.
    const mostlySilent = run();
    const silent = judge({ ...mostlySilent, steady: mostlySilent.steady.map((steady, index) => (index ? { ...steady, offsets: [] } : steady)) });
    assert.equal(silent.findings.filter(finding => finding.rule === 'measurement').length, 9);
    // A window with nothing in it does not borrow its neighbours' ticks.
    const empty = judge(run({ after: [window('after pause', 77, 8, 0), window('after seek', 77, 8)] }));
    assert.deepEqual(empty.findings.map(finding => finding.detail), ['after pause: 0 ticks agree on an offset, 6 needed for 8 s']);
    // Ticks that disagree with each other are not a measurement either.
    const scattered = { name: 'after seek', seconds: 8, offsets: [77, 120, 30, 250, 77, -40, 400, 78] };
    assert.deepEqual(rules(run({ after: [scattered] })), ['measurement']);
  });

  it('fails the run when the never-routed reference moved, as a recorder falling behind would make it', () => {
    const moved = judge(run({ reference: [window('reference, before', -5), window('reference, after', 1)] }));
    assert.deepEqual(moved.findings.map(finding => finding.rule), ['measurement']);
    assert.match(moved.findings[0].detail, /reference moved 6\.0 ms/);
  });

  it('flags an action that leaves the offset elsewhere, allowing Firefox its landing after a pause', () => {
    const after = (pause: number, seek: number) => [window('after pause', 77 + pause, 8), window('after seek', 77 + seek, 8)];
    assert.deepEqual(rules(run({ after: after(0, 8) })), ['recovery']);
    assert.deepEqual(rules(run({ after: after(19, 0) })), ['recovery']);
    assert.deepEqual(rules(run({ engine: 'firefox', after: after(19, 0) }, () => 74.6)).filter(rule => rule === 'recovery'), []);
    assert.deepEqual(rules(run({ engine: 'firefox', after: after(0, 19) }, () => 74.6)).filter(rule => rule === 'recovery'), ['recovery']);
  });

  it('accepts a canary only when the injected delay was measured and broke the drift rule', () => {
    const canary = (before: Window, after: Window) => judgeCanary('chromium', [before, after], 40);
    assert.deepEqual(canary(window('canary, before', 77), window('canary, after', 117)), { seen: 40, findings: [] });
    assert.deepEqual(canary(window('canary, before', 77), window('canary, after', 77)).findings.map(finding => finding.rule), ['canary', 'canary']);
    assert.deepEqual(canary(window('canary, before', 77), window('canary, after', 77 + 60)).findings.map(finding => finding.detail), ['canary: 40 ms of injected delay was measured as 60.0 ms']);
    // Three opening and two closing ticks are not a canary.
    const thin = canary(window('canary, before', 77, 10, 3), window('canary, after', 117, 10, 2));
    assert.deepEqual(thin.findings.map(finding => finding.detail), [
      'canary: canary, before: 3 ticks agree on an offset, 8 needed for 10 s', 'canary: canary, after: 2 ticks agree on an offset, 8 needed for 10 s']);
  });
});
