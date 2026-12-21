import { isBoundedDuration, isUnboundedDuration } from '../../media-duration';
import { LIVE_EDGE_SECONDS } from '../timeline-limits';

/**
 * Twitch live rewind ("DVR", offered to subscribers on some channels), measured on twitch.tv (2026-12, Amazon IVS
 * 1.60). Rewinding reloads the same `<video>` with the broadcast's growing recording (`/vod/v2/<dvrVideoID>.m3u8`);
 * going live reloads the channel playlist. The timeline runs in stream time throughout, `[0, live edge]`, as Twitch's
 * own seekbar does. Rewound, the recording's `currentTime` is stream time. Live, `currentTime` is not: it restarts at 0
 * with every load, and again when Twitch pauses the live load or tears it down for a rewind, while `getStartOffset()`
 * lags a new load. The live load always plays at the edge, so its playhead is the edge Twitch reports (the seekbar's
 * `liveDuration`), advanced in real time.
 *
 * MAIN reads Twitch's React props and player and publishes a small state on the video; the isolated timeline reads it
 * synchronously. Nothing here touches the page.
 */

/** Rewind availability, from `playerPublicPropsContext.content` on the player controls. */
export type TwitchDvrContent = {
  dvrVideoId: string;
  /** The live channel the content names; absent while rewound. */
  channel: string | null;
  /** Twitch's own "has been rewound" flag: set by a rewind and kept after returning to live. */
  rewound: boolean;
};

export type TwitchDvrPhase = 'live' | 'rewound';

/** What MAIN publishes on the video. */
export type TwitchDvrState = {
  dvrVideoId: string;
  phase: TwitchDvrPhase;
  /** The live edge in stream time when sampled (Twitch's seekbar `liveDuration`). */
  liveEnd: number;
  /** `Date.now()` of that sample; the live edge advances in real time. */
  sampledAt: number;
};

export const TWITCH_DVR_DATASET = 'teTwitchDvr';

const VIDEO_ID = /^\d{1,20}$/;
const LOGIN = /^[a-z0-9_]{1,25}$/;
/** Twitch keeps a broadcast's recording for at most 48 h; anything longer than a week is not a stream time. */
const MAX_STREAM_SECONDS = 7 * 24 * 60 * 60;
/**
 * The live edge leads the recording's end by about 20 s (seekbar `liveDuration` vs `vodLength`, measured). Once the
 * recording stops growing (the stream ended, or Twitch stopped reporting), the edge stops this far past it instead of
 * running ahead of a stream that may be over.
 */
const MAX_EDGE_LEAD_SECONDS = 60;
/**
 * The closest a rewind from the live load goes to the edge, the one number to check on the next rewind-capable stream.
 * Measured on twitch.tv: `dvrSeek(target, liveDuration)` returns to live when `liveDuration - target` is under a
 * threshold between 15 and 25 s; the recording's end ranged from 16 s behind the edge to 10 s ahead of it, and a
 * seek to its end landed tens of seconds early; Twitch's own ArrowLeft at live landed about 20 s back. Nearer than
 * this, a rewind could bounce straight back to live or run off the recording; here it neither snaps nor strands.
 */
export const MIN_LIVE_REWIND_SECONDS = 30;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const streamTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_STREAM_SECONDS;

/**
 * The rewind a stream offers, or null. Twitch names the stream's recording (`dvrVideoID`) and says whether this viewer
 * may rewind it (`isDVRUnavailable`); only an explicit `false` counts, so a missing or changed field leaves the stream
 * live-only. A past broadcast or an offline channel's autoplay names no `dvrVideoID`.
 */
export function parseTwitchDvrContent(raw: unknown): TwitchDvrContent | null {
  if (!isRecord(raw) || raw.isDVRUnavailable !== false) return null;
  const id = raw.dvrVideoID;
  if (typeof id !== 'string' || !VIDEO_ID.test(id)) return null;
  const login = typeof raw.channelLogin === 'string' ? raw.channelLogin.toLowerCase() : null;
  const type = raw.type;
  if (type !== 'live' && !(type === 'vod' && raw.isDVR === true)) return null;
  return { dvrVideoId: id, channel: login && LOGIN.test(login) ? login : null, rewound: raw.isDVR === true };
}

/**
 * What the player plays for this content: its channel live, its recording, or neither (a source swap in flight, a
 * channel switch the props have not caught up with, an unrelated VOD).
 */
export function twitchDvrPhase(
  content: TwitchDvrContent,
  loaded: { video: string | null; channel: string | null }
): TwitchDvrPhase | null {
  if (loaded.video !== null) return content.rewound && loaded.video === content.dvrVideoId ? 'rewound' : null;
  if (loaded.channel === null) return null;
  return content.channel === null || content.channel === loaded.channel ? 'live' : null;
}

/** A sample of Twitch's seekbar `liveDuration` (whole seconds since the stream started). */
export function parseLiveDuration(value: unknown): number | null {
  return streamTime(value) && value > 0 ? value : null;
}

export function encodeTwitchDvrState(state: TwitchDvrState): string {
  return JSON.stringify([state.dvrVideoId, state.phase, state.liveEnd, state.sampledAt]);
}

/** The published state, or null. The attribute is on a page element, so it is validated like any page data. */
export function decodeTwitchDvrState(raw: unknown): TwitchDvrState | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(data) || data.length !== 4) return null;
  const [dvrVideoId, phase, liveEnd, sampledAt] = data as unknown[];
  if (typeof dvrVideoId !== 'string' || !VIDEO_ID.test(dvrVideoId)) return null;
  if (phase !== 'live' && phase !== 'rewound') return null;
  if (parseLiveDuration(liveEnd) === null) return null;
  if (typeof sampledAt !== 'number' || !Number.isFinite(sampledAt) || sampledAt <= 0) return null;
  return { dvrVideoId, phase, liveEnd: liveEnd as number, sampledAt };
}

/**
 * Whether the media element agrees with the published phase: a live load reports an unbounded duration, the recording
 * a finite one. Between the two (a swap's `NaN`, or an event that reached the bar before MAIN republished) the state
 * describes another load and must not place the clock.
 */
export function twitchDvrMatchesMedia(state: TwitchDvrState, duration: number): boolean {
  return state.phase === 'live' ? isUnboundedDuration(duration) : isBoundedDuration(duration) && duration > 0;
}

type Media = { currentTime: number; duration: number };

/**
 * The live edge now, in stream time: the last sample advanced in real time. Rewound, not past the recording by more
 * than the measured lead (a stream that ended stops growing), and never behind the playhead.
 */
export function twitchDvrLiveEnd(state: TwitchDvrState, media: Media, now: number): number {
  const end = state.liveEnd + Math.max(0, (now - state.sampledAt) / 1000);
  if (state.phase === 'live') return end;
  // Only the extrapolation is capped: a sample Twitch reported stands.
  const capped = Number.isFinite(media.duration) ? Math.min(end, Math.max(state.liveEnd, media.duration + MAX_EDGE_LEAD_SECONDS)) : end;
  return Number.isFinite(media.currentTime) ? Math.max(capped, media.currentTime) : capped;
}

/** The playhead in stream time: the edge on the live load, the recording's own clock rewound. */
export function twitchDvrClock(state: TwitchDvrState, media: Media, now: number): number | null {
  if (state.phase === 'live') return twitchDvrLiveEnd(state, media, now);
  return Number.isFinite(media.currentTime) && media.currentTime >= 0 ? media.currentTime : null;
}

export type TwitchDvrSeekPlan =
  | { kind: 'none' }
  | { kind: 'live'; liveDuration: number }
  | { kind: 'rewind'; target: number; liveDuration: number };

/**
 * One theater seek in stream time against the live edge. A target at the edge goes live, which on the live load is
 * nothing to do: `dvrSeek` would reload the stream, so a frame step or End at live is dropped. A rewind from the live
 * load goes at least `MIN_LIVE_REWIND_SECONDS` back (none at all while the stream is younger than that); on the
 * recording, Twitch decides near the edge, as its own seekbar does. Both worlds plan with this, so the bar shows the
 * target MAIN sends.
 */
export function planTwitchDvrSeek(
  phase: TwitchDvrPhase,
  liveEnd: number,
  request: { live: true } | { time: number }
): TwitchDvrSeekPlan {
  const atEdge = 'live' in request || liveEnd - request.time <= LIVE_EDGE_SECONDS;
  if (atEdge) return phase === 'rewound' ? { kind: 'live', liveDuration: liveEnd } : { kind: 'none' };
  let target = Math.max(0, (request as { time: number }).time);
  if (phase === 'live') {
    if (liveEnd < MIN_LIVE_REWIND_SECONDS) return { kind: 'none' };
    target = Math.min(target, liveEnd - MIN_LIVE_REWIND_SECONDS);
  }
  return { kind: 'rewind', target, liveDuration: liveEnd };
}
