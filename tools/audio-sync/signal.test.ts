import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { captureClock, findTicks, median, tickOffsets, tickWav, type CaptureMark, type Tick } from './signal';

const RATE = 16_000;

/** A deterministic stand-in for Math.random. */
function noise(seed: number): () => number {
  let state = seed;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1;
}

/** `seconds` of ticks as a recorder at RATE would hold them, `shift` samples late and at `gain`. */
function recorded(seconds: number, shift = 0, gain = 1): Int16Array {
  const wav = tickWav(RATE, seconds);
  const recording = new Int16Array(seconds * RATE + shift);
  for (let i = 0; i < seconds * RATE; i++) recording[i + shift] = Math.round(gain * wav.readInt16LE(44 + i * 2));
  return recording;
}

describe('sync signal', () => {
  it('writes a WAV whose every second starts with a chirp and names itself by a second one', () => {
    const wav = tickWav(48_000, 52);
    assert.equal(wav.length, 44 + 52 * 48_000 * 2);
    assert.equal(wav.readUInt32LE(24), 48_000);
    const loud = (sample: number) => Math.abs(wav.readInt16LE(44 + sample * 2)) + Math.abs(wav.readInt16LE(44 + (sample + 1) * 2)) > 1000;
    // 10 ms into each chirp: at the second, and 200 ms + 4 ms per second (modulo 50) later.
    for (const [second, mark] of [[0, 0.2], [3, 0.212], [51, 0.204]]) {
      assert.ok(loud(second * 48_000 + 480), `second ${second} starts with a chirp`);
      assert.ok(loud(second * 48_000 + Math.round(mark * 48_000) + 480), `and is named ${mark} s later`);
      assert.ok(!loud(second * 48_000 + 24_000), 'the rest is silent');
    }
  });

  it('finds every tick at any level and names its second, wherever in the recording it lies', () => {
    const expected = Array.from({ length: 12 }, (_, second): Tick => ({ sample: second * RATE, second }));
    assert.deepEqual(findTicks(recorded(12), RATE), expected);
    assert.deepEqual(findTicks(recorded(12, 0, 0.05), RATE), expected, 'a compressor may leave it quiet');
    // A whole second late: the same seconds, one second on. Nothing here can be taken for its neighbour.
    assert.deepEqual(findTicks(recorded(12, RATE), RATE), expected.map(tick => ({ ...tick, sample: tick.sample + RATE })));
  });

  it('leaves out a tick that lost its partner, and a glitch', () => {
    const recording = recorded(8);
    // Second 4 loses the chirp that names it; a loud burst of noise sits in second 6.
    recording.fill(0, 4 * RATE + 0.15 * RATE, 4 * RATE + 0.5 * RATE);
    const random = noise(3);
    for (let i = 6.6 * RATE; i < 6.63 * RATE; i++) recording[i] = Math.round(8000 * random());
    assert.deepEqual(findTicks(recording, RATE).map(tick => tick.second), [0, 1, 2, 3, 5, 6, 7]);
  });

  it('maps recorded samples to wall time by their earliest arrivals, on a sink that runs fast', () => {
    const random = noise(11);
    const marks: CaptureMark[] = [];
    // The sink plays 100 ppm fast; a chunk of 80 samples arrives 2 to 12 ms after its last sample.
    const played = (samples: number) => 5_000_000 + samples / RATE * 1000 * (1 - 100e-6);
    for (let samples = 80; samples <= 120 * RATE; samples += 80) marks.push({ samples, wall: played(samples) + 7 + 5 * random() });
    const clock = captureClock(marks, RATE);
    for (const sample of [0, 60 * RATE, 120 * RATE]) {
      assert.ok(Math.abs(clock(sample) - (played(sample) + 2)) < 0.5, `sample ${sample}: ${clock(sample) - played(sample)} ms after it played`);
    }
  });

  it('reads how far a tick trails a media clock that advances in steps, by more than a second if it does', () => {
    // The page reads the clocks every 13 ms. The routed one moves in 40 ms steps and stands still from 9 s to
    // 12 s of wall time (paused).
    const clock: number[] = [];
    for (let wall = 0; wall < 20_000; wall += 13) {
      const media = wall < 9000 ? wall : Math.max(9000, wall - 3000);
      clock.push(1000 + wall, Math.floor(media / 40) * 0.04, 0);
    }
    // A tick naming second s is heard `late` ms after the media clock passed it; wall = sample here.
    const heardAt = (second: number, late: number): Tick => ({ sample: 1000 + (second < 9 ? second : second + 3) * 1000 + late, second });
    const offsets = (late: number) => tickOffsets([2, 3, 4, 5, 6, 7, 11, 12, 13].map(second => heardAt(second, late)), sample => sample, clock, 1).map(tick => tick.offset);
    assert.equal(offsets(70).length, 9);
    assert.ok(Math.abs(median(offsets(70)) - 70) < 6, `70 ms late reads ${median(offsets(70))}`);
    assert.ok(Math.abs(median(offsets(1070)) - 1070) < 6, `1070 ms late reads ${median(offsets(1070))}, not 70`);
    assert.deepEqual(tickOffsets([{ sample: 60_000, second: 4 }], sample => sample, clock, 1), [], 'a tick with no clock reading around it is left out');
  });
});
