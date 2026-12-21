/**
 * TME's own volume, in `chrome.storage.local`: the audible level the viewer last chose in theater on this device, on
 * any service and in any tab. Each theater session starts at it; until the viewer first chooses one, theater keeps the
 * host's level. It suits this device's speakers, so it does not sync, and it stops at 100%: boost stays a choice for
 * the session, as a gain picked for one quiet video must not start every other one louder.
 */
export const THEATER_VOLUME_KEY = 'theaterVolume';

/** A saved theater volume: an audible level up to 100%; anything else is none. */
export const resolveTheaterVolume = (value: unknown): number | undefined =>
  typeof value === 'number' && value > 0 && value <= 1 ? value : undefined;
