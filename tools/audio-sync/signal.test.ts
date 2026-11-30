import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { captureClock, chirp, chirpOffsets, chirpWav, findChirps, median, type CaptureMark, type ClockSample } from './signal';

const RATE = 16_000;

/** A deterministic stand-in for Math.random. */
function noise(seed: number): () => number {
  let state = seed;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1;
}

/** A recording with a chirp starting at each of `starts` (fractional samples), at `gain`. */
function recordingWith(starts: readonly number[], seconds: number, gain = 0.6): Int16Array {
  const recording = new Float64Array(seconds * RATE);
  const dense = chirp(RATE * 16);
  for (const start of starts) {
    // Sixteen times oversampled, so a chirp can start between two samples.
    for (let i = Math.ceil(start); i < start + dense.length / 16; i++) recording[i] += gain * dense[Math.round((i - start) * 16)];
  }
  return Int16Array.from(recording, sample => Math.round(sample * 32767));
}

describe('sync signal', () => {
  it('writes a WAV with a chirp at every whole second', () => {
    const wav = chirpWav(48_000, 3);
    assert.equal(wav.length, 44 + 3 * 48_000 * 2);
    assert.equal(wav.readUInt32LE(24), 48_000);
    assert.equal(wav.readUInt32LE(40), 3 * 48_000 * 2);
    const sample = (index: number) => wav.readInt16LE(44 + index * 2);
    for (const second of [0, 1, 2]) {
      const start = second * 48_000;
      assert.ok(Math.abs(sample(start + 480)) + Math.abs(sample(start + 481)) > 1000, 'the chirp is sounding 10 ms into the second');
      assert.equal(sample(start + 24_000), 0, 'and the rest of the second is silent');
    }
  });

  it('finds chirps to a fraction of a sample at any level, and nothing else', () => {
    const starts = [1600.25, 17_600.5, 33_600.75, 49_600];
    const loud = findChirps(recordingWith(starts, 4), RATE);
    assert.equal(loud.length, starts.length);
    for (const [index, start] of starts.entries()) assert.ok(Math.abs(loud[index] - start) < 0.2, `chirp at ${start} found at ${loud[index]}`);
    const quiet = findChirps(recordingWith(starts, 4, 0.05), RATE);
    assert.equal(quiet.length, starts.length, 'a compressor may leave it quiet');

    // A glitch is loud but is not the chirp.
    const glitch = recordingWith([1600], 2);
    const random = noise(3);
    for (let i = 20_000; i < 20_300; i++) glitch[i] = Math.round(8000 * random());
    assert.deepEqual(findChirps(glitch, RATE).map(Math.round), [1600]);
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

  it('reads how far sound trails a media clock that advances in steps', () => {
    // The page reads currentTime every 33 ms; it moves in 40 ms steps (Firefox) and stands still while paused.
    const clock: ClockSample[] = [];
    for (let wall = 0; wall < 20_000; wall += 33) {
      const playing = wall < 9000 || wall >= 12_000;
      const media = (playing ? (wall < 9000 ? wall : wall - 3000) : 9000) / 1000;
      clock.push([1000 + wall, Math.floor(media / 0.04) * 0.04]);
    }
    // Chirps leave the browser 70 ms after their second on the wall; one more is heard during the pause.
    const walls = [2, 3, 4, 5, 6, 7, 8, 13, 14, 15].map(second => 1000 + second * 1000 + 70);
    const heard = chirpOffsets([...walls, 1000 + 10_500], clock);
    const playing = heard.filter(chirp => chirp.wall !== 1000 + 10_500);
    assert.equal(playing.length, 10);
    assert.ok(Math.abs(median(playing.slice(0, 7).map(chirp => chirp.offset)) - 70) < 8, `offset ${median(playing.map(chirp => chirp.offset))}`);
    // After the pause the clock is three seconds behind the wall, and the chirps are still 70 ms late.
    assert.ok(Math.abs(median(playing.slice(7).map(chirp => chirp.offset)) - 70) < 8);
  });
});
