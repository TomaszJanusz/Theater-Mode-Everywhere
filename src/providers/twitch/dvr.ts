import { LIVE_EDGE_SECONDS } from '../timeline-limits';

/**
 * Twitch live rewind ("DVR", offered to subscribers on some channels), measured on twitch.tv (2026-12, Amazon IVS
 * 1.60). Rewinding reloads the same `<video>` with the broadcast's growing recording (`/vod/v2/<dvrVideoID>.m3u8`);
 * going live reloads the channel playlist. The two clocks differ: rewound, `currentTime` is seconds since the stream
 * started; live, it restarts at 0 with every load and the player's `getStartOffset()` is where that load began in
 * stream time. The timeline runs in stream time throughout: `[0, live end]`, as Twitch's own seekbar does.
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
  /** Stream time = `currentTime + offset`: the live load's start offset, 0 on the recording. */
  offset: number;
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
 * `dvrSeek(target, liveDuration)` returns to live when `liveDuration - target` is under a threshold measured between
 * 15 and 25 s. Live or not is decided here, so a short rewind from the live edge passes a duration at least this far
 * ahead of the target and Twitch rewinds instead of reloading the live stream.
 */
export const LIVE_SNAP_MARGIN_SECONDS = 60;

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
  return JSON.stringify([state.dvrVideoId, state.phase, state.offset, state.liveEnd, state.sampledAt]);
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
  if (!Array.isArray(data) || data.length !== 5) return null;
  const [dvrVideoId, phase, offset, liveEnd, sampledAt] = data as unknown[];
  if (typeof dvrVideoId !== 'string' || !VIDEO_ID.test(dvrVideoId)) return null;
  if (phase !== 'live' && phase !== 'rewound') return null;
  if (!streamTime(offset) || (phase === 'rewound' && offset !== 0)) return null;
  if (parseLiveDuration(liveEnd) === null) return null;
  if (typeof sampledAt !== 'number' || !Number.isFinite(sampledAt) || sampledAt <= 0) return null;
  return { dvrVideoId, phase, offset, liveEnd: liveEnd as number, sampledAt };
}

/**
 * Whether the media element agrees with the published phase: a live load reports an infinite duration, the recording
 * a finite one. Between the two (a swap's `NaN`, or an event that reached the bar before MAIN republished) the state
 * describes another load and must not place the clock.
 */
export function twitchDvrMatchesMedia(state: TwitchDvrState, duration: number): boolean {
  return state.phase === 'live' ? duration === Number.POSITIVE_INFINITY : Number.isFinite(duration) && duration > 0;
}

/** The playhead in stream time. */
export function twitchDvrClock(state: TwitchDvrState, currentTime: number): number | null {
  if (!Number.isFinite(currentTime) || currentTime < 0) return null;
  return state.offset + currentTime;
}

/**
 * The live edge now, in stream time. Live, the playhead is the edge (Twitch shows the stream at its edge, and a
 * paused live load resumes there). Rewound, the last sample advances with real time, but not past the recording by
 * more than the measured lead, and never behind the playhead.
 */
export function twitchDvrLiveEnd(state: TwitchDvrState, media: { currentTime: number; duration: number }, now: number): number | null {
  const clock = twitchDvrClock(state, media.currentTime);
  if (clock === null) return null;
  if (state.phase === 'live') return clock;
  const elapsed = Math.max(0, (now - state.sampledAt) / 1000);
  let end = state.liveEnd + elapsed;
  // Only the extrapolation is capped: a sample Twitch reported stands.
  if (Number.isFinite(media.duration)) end = Math.min(end, Math.max(state.liveEnd, media.duration + MAX_EDGE_LEAD_SECONDS));
  return Math.max(end, clock);
}

export type TwitchDvrSeekPlan =
  | { kind: 'none' }
  | { kind: 'live'; liveDuration: number }
  | { kind: 'rewind'; target: number; liveDuration: number };

/**
 * One theater seek in stream time against the live edge Twitch reports now. A target at the edge goes live, which on
 * the live load is nothing to do: `dvrSeek` would reload the stream, so a frame step or End at live is dropped. Any
 * other target rewinds, however close: Twitch's own arrow keys rewind 10 s from live too.
 */
export function planTwitchDvrSeek(
  phase: TwitchDvrPhase,
  liveEnd: number,
  request: { live: true } | { time: number }
): TwitchDvrSeekPlan {
  const atEdge = 'live' in request || liveEnd - request.time <= LIVE_EDGE_SECONDS;
  if (atEdge) return phase === 'rewound' ? { kind: 'live', liveDuration: liveEnd } : { kind: 'none' };
  const target = Math.max(0, (request as { time: number }).time);
  return { kind: 'rewind', target, liveDuration: Math.max(liveEnd, target + LIVE_SNAP_MARGIN_SECONDS) };
}
