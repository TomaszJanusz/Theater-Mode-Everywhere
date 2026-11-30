import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Heard } from './signal';
import { judge, type Engine, type Run } from './verdict';

// A run as the lane assembles it: 15 s never routed, 300 s steady, then 8 s after each action.
// `offset(seconds)` is what the routed element measures at that time; the noise is deterministic.
function run(engine: Engine, offset: (seconds: number, stretch: string) => number): Run {
  const heard = (from: number, to: number, value: (seconds: number) => number): Heard[] => {
    const list: Heard[] = [];
    for (let second = from; second < to; second++) list.push({ wall: second * 1000 + 500, offset: value(second) + ((second * 7) % 5 - 2) * 0.4 });
    return list;
  };
  const steady = { name: 'steady', from: 20_000, to: 320_000 };
  const after = ['pause', 'seek', 'speed change'].map((name, index) => ({ name, from: (330 + index * 10) * 1000, to: (338 + index * 10) * 1000 }));
  return {
    engine,
    native: heard(0, 15, () => -4),
    routed: [...heard(20, 320, seconds => offset(seconds, 'steady')), ...after.flatMap(stretch => heard(stretch.from / 1000, stretch.to / 1000, seconds => offset(seconds, stretch.name)))],
    steady, after,
    // 10.7 + 32 ms of base and output latency and 39.3 ms of chain: routing explains 82 ms.
    context: { sampleRate: 48_000, baseLatency: 512 / 48_000, outputLatency: 0.032 }
  };
}
const rules = (candidate: Run) => judge(candidate).findings.map(finding => finding.rule);

describe('sync verdict', () => {
  it('passes a run whose offset is explained and holds', () => {
    const verdict = judge(run('chromium', () => 72));
    assert.deepEqual(verdict.findings, []);
    assert.deepEqual(verdict.rows.map(row => row.name), ['never routed', 'all effects, start', 'all effects, end', 'added by routing', 'after pause', 'after seek', 'after speed change']);
    assert.ok(Math.abs(verdict.added - 76) < 1, 'routing adds what separates the two elements');
    assert.equal(verdict.rows[3].offset, verdict.added);
  });

  it('flags delay that base, output and chain latency do not explain', () => {
    assert.deepEqual(rules(run('chromium', () => 72 + 14)), [], 'inside the margin');
    assert.deepEqual(rules(run('chromium', () => 72 + 25)), ['delay']);
  });

  it('flags an offset that grows while nothing changes', () => {
    // 0.5 ms a minute is noise at this length; 1.5 ms a minute reaches 125 ms within 90 minutes.
    assert.deepEqual(rules(run('chromium', seconds => 72 + 0.5 * seconds / 60)), []);
    assert.deepEqual(rules(run('chromium', seconds => 72 + 1.5 * Math.min(seconds, 320) / 60)), ['drift']);
    assert.deepEqual(rules(run('firefox', seconds => 60 - 1.5 * Math.min(seconds, 320) / 60)), ['drift'], 'in either direction');
  });

  it('flags an action that leaves the offset elsewhere, allowing Firefox its restart after a pause', () => {
    const moved = (by: number, action: string) => (_seconds: number, stretch: string) => 72 + (stretch === action ? by : 0);
    assert.deepEqual(rules(run('chromium', moved(8, 'seek'))), ['recovery']);
    assert.deepEqual(rules(run('chromium', moved(19, 'pause'))), ['recovery']);
    assert.deepEqual(rules(run('firefox', moved(19, 'pause'))), []);
    assert.deepEqual(rules(run('firefox', moved(19, 'speed change'))), ['recovery']);
  });

  it('reports a stretch it could not measure instead of passing it', () => {
    const silent = run('chromium', () => 72);
    const findings = judge({ ...silent, routed: silent.routed.filter(chirp => chirp.wall < 330_000 || chirp.wall >= 340_000) }).findings;
    assert.deepEqual(findings.map(finding => finding.rule), ['measurement']);
    assert.match(findings[0].detail, /after pause: 0 chirps/);
  });
});
