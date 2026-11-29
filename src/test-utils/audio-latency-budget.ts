import { isNeutralAudio, type AudioSettings } from '../audio-settings';

/** The echo stage's STFT answers one 1024-frame window minus one render quantum late (assembly/echo-reduction.ts). */
const ECHO_FRAMES = 896;
/** Look-ahead of every DynamicsCompressorNode in Chromium and Firefox. */
const COMPRESSOR_SECONDS = 0.006;
/** The oversampled soft ceiling: 128 frames in Chromium, 8 in Firefox. */
const CEILING_FRAMES = 128;

/**
 * The most frames the audio chain may delay sound at these settings: the sum of its active stages
 * (docs/audio-routing.md). A routed element is never compensated for this delay, so a stage that adds
 * to it must raise the budget deliberately.
 */
export function latencyBudgetFrames(settings: AudioSettings, sampleRate: number): number {
  const compressor = Math.floor(COMPRESSOR_SECONDS * sampleRate);
  return (settings.echo === 'off' ? 0 : ECHO_FRAMES)
    + (settings.voice === 'off' ? 0 : compressor)
    + (settings.leveling === 'off' ? 0 : compressor)
    // The limiter guards every non-neutral setting.
    + (isNeutralAudio(settings) ? 0 : compressor)
    + (settings.bass === 'moaaarr' ? CEILING_FRAMES : 0);
}

/** How far below its budget a combination may measure: the ceiling stage is the only one whose cost differs by engine. */
export const LATENCY_SLACK_FRAMES = CEILING_FRAMES;
