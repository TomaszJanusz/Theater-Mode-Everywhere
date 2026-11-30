// The sync check's test signal and how it is read back from a recording of the browser's output.
// The media is a train of ticks: a 20 ms chirp at every whole second and a second chirp whose distance names that
// second, so a tick heard a whole second late is not taken for the next one. Each tick is compared with the
// element's media clock at the moment it is heard, which a stall or an underrun does not disturb.

const CHIRP_SECONDS = 0.02;
/** A tick names its second modulo this many. */
export const IDENTITIES = 50;
const MARK_SECONDS = 0.2;
const MARK_STEP = 0.004;

/** A Hann-windowed sweep from 500 Hz to 4 kHz: short, and still sharp under a matched filter after the effects. */
function chirp(rate: number): Float32Array {
  const samples = new Float32Array(Math.round(CHIRP_SECONDS * rate));
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * (500 * t + 3500 * t * t / (2 * CHIRP_SECONDS));
    samples[i] = 0.5 * Math.sin(phase) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (samples.length - 1)));
  }
  return samples;
}

/** A mono 16-bit WAV of `seconds` of ticks. */
export function tickWav(rate: number, seconds: number): Buffer {
  const data = Buffer.alloc(seconds * rate * 2);
  const shape = chirp(rate);
  const write = (at: number) => shape.forEach((sample, i) => data.writeInt16LE(Math.round(sample * 32767), (at + i) * 2));
  for (let second = 0; second < seconds; second++) {
    write(second * rate);
    write(second * rate + Math.round((MARK_SECONDS + MARK_STEP * (second % IDENTITIES)) * rate));
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** A tick found in a recording: the sample its first chirp starts at, and the second it names (modulo IDENTITIES). */
export type Tick = { sample: number; second: number };

/** Where chirps start: the matched filter's highest point within each chirp length, wherever the recording is loud. */
function findChirps(recording: Int16Array, shape: Float32Array): number[] {
  const energy = shape.reduce((sum, sample) => sum + sample * sample, 0) * 32768;
  const peaks: Array<{ sample: number; level: number }> = [];
  let best = { sample: -shape.length, level: 0 };
  let scanned = -1;
  for (let i = 0; i + shape.length < recording.length; i++) {
    if (Math.abs(recording[i]) < 160) continue;
    for (let at = Math.max(scanned + 1, i - shape.length + 1, 0); at <= i; at++) {
      let dot = 0;
      for (let k = 0; k < shape.length; k++) dot += recording[at + k] * shape[k];
      if (at > best.sample + shape.length) {
        peaks.push(best);
        best = { sample: at, level: 0 };
      }
      if (dot / energy > best.level) best = { sample: at, level: dot / energy };
    }
    scanned = i;
  }
  peaks.push(best);
  // A chirp's own side lobes and a glitch stay 20 dB under the chirps; the effects change their level by less.
  const levels = peaks.map(peak => peak.level).sort((a, b) => a - b);
  const floor = Math.max(0.005, 0.1 * (levels[Math.floor(0.9 * levels.length)] ?? 0));
  return peaks.filter(peak => peak.level >= floor).map(peak => peak.sample);
}

/** The ticks in a recording. A chirp without its partner (a glitch, a truncated tick) names nothing and is left out. */
export function findTicks(recording: Int16Array, rate: number): Tick[] {
  const chirps = findChirps(recording, chirp(rate));
  const ticks: Tick[] = [];
  for (let i = 0; i + 1 < chirps.length; i++) {
    const identity = ((chirps[i + 1] - chirps[i]) / rate - MARK_SECONDS) / MARK_STEP;
    const second = Math.round(identity);
    if (second < 0 || second >= IDENTITIES || Math.abs(identity - second) > 0.2) continue;
    ticks.push({ sample: chirps[i], second });
    i++;
  }
  return ticks;
}

/** When a chunk of the recording arrived: samples received so far, and the wall clock in ms. */
export type CaptureMark = { samples: number; wall: number };

/**
 * Maps a sample position to wall time. A chunk never arrives before its last sample was played, so the clock is
 * the lower envelope of the arrivals: a line through the earliest arrival of each full 5 s stretch, which absorbs
 * a sink that runs fast or slow against the system clock. A recorder that falls behind in a straight line looks
 * the same as a slow sink; the reference played before and after the routed element exposes that (verdict.ts).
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
  const usual = median([...stretches.values()].map(stretch => stretch.marks));
  const points = [...stretches.values()].filter(stretch => stretch.marks >= usual / 2).map(stretch => stretch.earliest);
  if (points.length < 3) throw new Error('environment: the recording is shorter than 15 s');
  const meanX = points.reduce((sum, mark) => sum + mark.samples, 0) / points.length;
  const meanY = points.reduce((sum, mark) => sum + lead(mark), 0) / points.length;
  const slope = points.reduce((sum, mark) => sum + (mark.samples - meanX) * (lead(mark) - meanY), 0) / points.reduce((sum, mark) => sum + (mark.samples - meanX) ** 2, 0);
  const offset = Math.min(...points.map(mark => lead(mark) - slope * mark.samples));
  return sample => sample / rate * 1000 + slope * sample + offset;
}

/** `[wall ms, currentTime of the routed element, currentTime of the reference element]`, flattened. */
export type Clock = readonly number[];
/** One tick as heard: when, and how many ms after its picture (positive: sound late). */
export type Heard = { wall: number; offset: number };

/**
 * The offset of each tick against one element's media clock (`column` 1: routed, 2: reference). `currentTime`
 * advances in steps (40 ms in Firefox) and is never ahead, so the media clock at the moment a tick is heard is the
 * upper envelope of the readings within 300 ms, carried forward at 1x. A tick with no readings around it is left out.
 */
export function tickOffsets(ticks: readonly Tick[], wallOf: (sample: number) => number, clock: Clock, column: 1 | 2): Heard[] {
  const heard: Heard[] = [];
  let from = 0;
  for (const tick of ticks) {
    const wall = wallOf(tick.sample);
    while (from < clock.length && clock[from] < wall - 300) from += 3;
    const near: number[] = [];
    for (let i = from; i < clock.length && clock[i] <= wall + 300; i += 3) near.push(clock[i + column] + (wall - clock[i]) / 1000);
    if (near.length < 6) continue;
    near.sort((a, b) => a - b);
    const late = near[Math.floor(0.9 * (near.length - 1))] - tick.second;
    heard.push({ wall, offset: (late - IDENTITIES * Math.round(late / IDENTITIES)) * 1000 });
  }
  return heard;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
