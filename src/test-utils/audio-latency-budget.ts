import { isNeutralAudio, type AudioSettings } from '../audio-settings';

export type BudgetEngine = 'chromium' | 'firefox';

/** The echo stage's STFT answers one 1024-frame window minus one render quantum late (assembly/echo-reduction.ts). */
const ECHO_FRAMES = 896;
/** Look-ahead of every DynamicsCompressorNode in both engines. */
const COMPRESSOR_SECONDS = 0.006;
/** The oversampled soft ceiling, as each engine's resampler delays it. */
const CEILING_FRAMES: Record<BudgetEngine, number> = { chromium: 128, firefox: 8 };

/**
 * The frames the audio chain delays sound at these settings in this engine: the sum of its active stages
 * (docs/audio-routing.md). Measured in Chromium 153 and Firefox 155 at 48 kHz for every combination of
 * levels, and at 44.1 kHz with everything off and everything on; other rates are computed, not measured.
 * A routed element is never compensated for this delay, so a stage that adds to it must raise the budget
 * deliberately.
 */
export function latencyBudgetFrames(settings: AudioSettings, sampleRate: number, engine: BudgetEngine): number {
  const compressor = Math.floor(COMPRESSOR_SECONDS * sampleRate);
  return (settings.echo === 'off' ? 0 : ECHO_FRAMES)
    + (settings.voice === 'off' ? 0 : compressor)
    + (settings.leveling === 'off' ? 0 : compressor)
    // The limiter guards every non-neutral setting.
    + (isNeutralAudio(settings) ? 0 : compressor)
    + (settings.bass === 'moaaarr' ? CEILING_FRAMES[engine] : 0);
}

/** How far a measurement may be from its budget: the correlation peak is found to the frame. */
export const LATENCY_TOLERANCE_FRAMES = 2;
