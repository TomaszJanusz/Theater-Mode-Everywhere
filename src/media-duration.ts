/**
 * No recording lasts this long (about 32 years); a media duration at or above it stands for a stream without an end.
 * Players that count time in 64-bit microseconds mark a live stream with their maximum, 9223372036854.775 s (Twitch
 * does): Chromium reports that as `Infinity`, Firefox as written. Live and VOD checks on `media.duration` go through
 * these two predicates, so both browsers' readings mean the same.
 */
const UNBOUNDED_SECONDS = 1e9;

/** A live stream's duration: `Infinity`, or a stand-in for it. `NaN` (nothing loaded yet) is not. */
export const isUnboundedDuration = (seconds: number): boolean => seconds >= UNBOUNDED_SECONDS;

/** `Number.isFinite` for a media duration: known, and not a stand-in for `Infinity`. */
export const isBoundedDuration = (seconds: number): boolean => seconds < UNBOUNDED_SECONDS;
