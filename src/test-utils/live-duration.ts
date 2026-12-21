/**
 * A live Twitch stream's `<video>` duration in Firefox 155, measured on twitch.tv (2026-12): the 64-bit microsecond
 * maximum Twitch's player writes, which Chromium reports as Infinity.
 */
export const FIREFOX_LIVE_DURATION = 9223372036854.775;

/** What a live stream reports in Chromium and in Firefox; live behavior holds for both. */
export const LIVE_DURATIONS = [Infinity, FIREFOX_LIVE_DURATION] as const;
