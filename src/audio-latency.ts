import { echoUnavailable, isNeutralAudio, readAudioDataset, type AudioSettings } from './audio-settings';

export type AudioEngine = 'chromium' | 'firefox';

/** The echo stage's STFT answers one 1024-frame window minus one render quantum late (assembly/echo-reduction.ts). */
const ECHO_FRAMES = 896;
/** Look-ahead of every DynamicsCompressorNode in both engines. */
const COMPRESSOR_SECONDS = 0.006;
/** The oversampled soft ceiling, as each engine's resampler delays it. */
const CEILING_FRAMES: Record<AudioEngine, number> = { chromium: 128, firefox: 8 };

/**
 * The frames the audio chain delays sound at these settings in this engine: the sum of its active stages
 * (docs/audio-routing.md). Measured in Chromium 153 and Firefox 155 at 48 kHz for every combination of
 * levels, and at 44.1 kHz with everything off and everything on; other rates are computed, not measured.
 * A routed element is never compensated for this delay, so a stage that adds to it must raise the budget
 * deliberately.
 */
export function chainLatencyFrames(settings: AudioSettings, sampleRate: number, engine: AudioEngine): number {
  const compressor = Math.floor(COMPRESSOR_SECONDS * sampleRate);
  return (settings.echo === 'off' ? 0 : ECHO_FRAMES)
    + (settings.voice === 'off' ? 0 : compressor)
    + (settings.leveling === 'off' ? 0 : compressor)
    // The limiter guards every non-neutral setting.
    + (isNeutralAudio(settings) ? 0 : compressor)
    + (settings.bass === 'moaaarr' ? CEILING_FRAMES[engine] : 0);
}

/**
 * From this much delay on, the audio settings tell the viewer. Most viewers do not notice sound that lags the
 * picture by up to about 80 ms (Steinmetz 1996), and ITU-R BT.1359-1 puts the detectability of lag at about
 * 125 ms. A note that is wrong costs more than one that is missed, so every effect at once on an ordinary output
 * stays well below it: TME-293 measured 71 to 77 ms there, and a jump in Chromium's report once made that 98 ms.
 * The slow outputs TME-293 measured (112 to 128 ms reported) are above it with no effect at all.
 */
export const AUDIO_DELAY_NOTICE_MS = 110;

/**
 * How late the sound of a media element that plays through Web Audio reaches the viewer, in ms, or null
 * when that is unknown. The MAIN world publishes what the element's context reports about its output
 * (`data-theater-audio-output`: `baseLatency + outputLatency` in seconds, then the sample rate); the
 * settings the chain applies travel in the same dataset. Only `data-theater-boost-ready` says the graph
 * still exists. Chromium reports an output latency of 0 until it has measured the device, up to about 2 s
 * after a context starts: the result then holds the base latency and the chain alone, which stay below
 * `AUDIO_DELAY_NOTICE_MS`.
 */
export function routedAudioDelay(media: Pick<HTMLElement, 'dataset'>): number | null {
  const { dataset } = media;
  if (dataset.theaterBoostReady !== 'true') return null;
  const [latency, sampleRate] = (dataset.theaterAudioOutput ?? '').split(' ').map(Number);
  // Also false for NaN; a report of 10 s or more is not an audio device.
  if (!(latency > 0 && latency < 10 && sampleRate > 0)) return null;
  const settings = readAudioDataset(dataset);
  // An echo stage that could not load stays dry; the limiter still guards the setting.
  const dryEcho = settings.echo !== 'off' && echoUnavailable(media) ? ECHO_FRAMES : 0;
  // The controls do not tell the engines apart; Chromium's ceiling is the larger by 120 frames (2.5 ms at 48 kHz).
  return (latency + (chainLatencyFrames(settings, sampleRate, 'chromium') - dryEcho) / sampleRate) * 1000;
}

/** The delay to tell the viewer about, rounded to 10 ms, or null below the threshold or when unknown. */
export function noticeableAudioDelay(media: Pick<HTMLElement, 'dataset'>): number | null {
  const delay = routedAudioDelay(media);
  return delay !== null && delay >= AUDIO_DELAY_NOTICE_MS ? Math.round(delay / 10) * 10 : null;
}
