// The sync check's test signal and how it is found again in a recording of the browser's output.
// Media: a 20 ms chirp at every whole second, silence between. A chirp heard while the media clock
// reads 12.07 s therefore left the browser 70 ms after its picture.

const CHIRP_SECONDS = 0.02;

/** A Hann-windowed sweep from 500 Hz to 4 kHz: short, and still sharp under a matched filter after the effects. */
export function chirp(rate: number): Float32Array {
  const samples = new Float32Array(Math.round(CHIRP_SECONDS * rate));
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * (500 * t + 3500 * t * t / (2 * CHIRP_SECONDS));
    samples[i] = 0.5 * Math.sin(phase) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (samples.length - 1)));
  }
  return samples;
}

/** A mono 16-bit WAV of `seconds` with a chirp at the start of every second. */
export function chirpWav(rate: number, seconds: number): Buffer {
  const header = Buffer.alloc(44);
  const bytes = seconds * rate * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  const second = Buffer.alloc(rate * 2);
  for (const [i, sample] of chirp(rate).entries()) second.writeInt16LE(Math.round(sample * 32767), i * 2);
  return Buffer.concat([header, ...Array.from({ length: seconds }, () => second)]);
}

/**
 * Where chirps start in a recording, in samples (fractional). A burst after 100 ms of quiet is a candidate;
 * the matched filter places it and rejects what does not look like the chirp (a glitch, a truncated one).
 */
export function findChirps(recording: Int16Array, rate: number): number[] {
  const template = chirp(rate);
  const energy = Math.sqrt(template.reduce((sum, sample) => sum + sample * sample, 0));
  const quiet = rate / 10;
  const threshold = 0.01 * 32768;
  const found: number[] = [];
  let lastLoud = -quiet;
  for (let i = 0; i < recording.length; i++) {
    if (Math.abs(recording[i]) < threshold) continue;
    const candidate = i - lastLoud > quiet;
    lastLoud = i;
    if (!candidate) continue;
    // The first loud sample comes a little after the chirp's soft start.
    const from = Math.max(0, i - Math.round(0.012 * rate));
    const to = Math.min(recording.length - template.length - 1, i + Math.round(0.004 * rate));
    const score = (at: number) => {
      let dot = 0, power = 0;
      for (let k = 0; k < template.length; k++) {
        dot += recording[at + k] * template[k];
        power += recording[at + k] * recording[at + k];
      }
      return power === 0 ? 0 : dot / (Math.sqrt(power) * energy);
    };
    let best = from, bestScore = -1;
    for (let at = from; at <= to; at++) {
      const value = score(at);
      if (value > bestScore) { bestScore = value; best = at; }
    }
    if (bestScore < 0.5 || best <= 0) continue;
    const before = score(best - 1), after = score(best + 1);
    const curve = before - 2 * bestScore + after;
    found.push(best + (curve === 0 ? 0 : 0.5 * (before - after) / curve));
  }
  return found;
}

/** When a chunk of the recording arrived: samples received so far, and the wall clock in ms. */
export type CaptureMark = { samples: number; wall: number };

/**
 * Maps a sample position to wall time. A chunk never arrives before its last sample was played, so the clock is
 * the lower envelope of the arrivals: a line through the earliest arrival of each 5 s stretch, which also absorbs
 * a sink that runs slightly fast or slow against the system clock.
 */
export function captureClock(marks: readonly CaptureMark[], rate: number): (sample: number) => number {
  const lead = (mark: CaptureMark) => mark.wall - mark.samples / rate * 1000;
  const stretches = new Map<number, { earliest: CaptureMark; marks: number }>();
  for (const mark of marks) {
    const key = Math.floor(mark.samples / (5 * rate));
    const held = stretches.get(key);
    if (!held) stretches.set(key, { earliest: mark, marks: 1 });
    else {
      held.marks++;
      if (lead(mark) < lead(held.earliest)) held.earliest = mark;
    }
  }
  if (stretches.size === 0) throw new Error('the recording is empty');
  // A stretch the recording only touches (its last one) has too few arrivals to show its earliest.
  const usual = median([...stretches.values()].map(stretch => stretch.marks));
  const points = [...stretches.values()].filter(stretch => stretch.marks >= usual / 2).map(stretch => stretch.earliest);
  let slope = 0;
  if (points.length >= 3) {
    const meanX = points.reduce((sum, mark) => sum + mark.samples, 0) / points.length;
    const meanY = points.reduce((sum, mark) => sum + lead(mark), 0) / points.length;
    const spread = points.reduce((sum, mark) => sum + (mark.samples - meanX) ** 2, 0);
    slope = points.reduce((sum, mark) => sum + (mark.samples - meanX) * (lead(mark) - meanY), 0) / spread;
  }
  const offset = Math.min(...points.map(mark => lead(mark) - slope * mark.samples));
  return sample => sample / rate * 1000 + slope * sample + offset;
}

/** `[wall ms, media seconds]`: the media clock as the page read it. */
export type ClockSample = readonly [wall: number, media: number];

/**
 * The media clock at `wall`, from the readings within 300 ms. `currentTime` advances in steps (40 ms in Firefox)
 * and is never ahead, so the estimate is the upper envelope of the readings carried forward at 1x.
 */
export function mediaClockAt(samples: readonly ClockSample[], wall: number): number | undefined {
  const near: number[] = [];
  for (const [at, media] of samples) if (Math.abs(at - wall) <= 300) near.push(media + (wall - at) / 1000);
  if (near.length < 6) return undefined;
  near.sort((a, b) => a - b);
  return near[Math.floor(0.9 * (near.length - 1))];
}

/** One chirp: when it left the browser, and how many ms after its picture (positive: sound late). */
export type Heard = { wall: number; offset: number };

/** Offsets of the chirps at `walls` against the media clock. Chirps with no clock reading nearby (paused, seeking) are left out. */
export function chirpOffsets(walls: readonly number[], samples: readonly ClockSample[]): Heard[] {
  const heard: Heard[] = [];
  for (const wall of walls) {
    const media = mediaClockAt(samples, wall);
    if (media !== undefined) heard.push({ wall, offset: (media - Math.round(media)) * 1000 });
  }
  return heard;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
