import type { HostSeekDispatch, HostSeekInput, ProviderTimeline } from '../timeline/types';

import {
  decodeTwitchDvrState,
  planTwitchDvrSeek,
  TWITCH_DVR_DATASET,
  twitchDvrClock,
  twitchDvrLiveEnd,
  twitchDvrMatchesMedia,
  type TwitchDvrState
} from './dvr';
import { twitchShowsAd } from './media-player';

/**
 * Isolated world: Twitch's live rewind on the theater timeline, from the state MAIN publishes on the video
 * (`dvr-main.ts`). The bar reads it on every frame, so the last decoded attribute is reused while it is unchanged.
 */
const decoded = new WeakMap<HTMLVideoElement, { raw: string; state: TwitchDvrState | null }>();

/** The published state, only while the media agrees with it; otherwise the generic live and VOD rules apply. */
function dvrState(video: HTMLVideoElement): TwitchDvrState | null {
  const raw = video.dataset?.[TWITCH_DVR_DATASET];
  if (raw === undefined) return null;
  let entry = decoded.get(video);
  if (entry?.raw !== raw) {
    entry = { raw, state: decodeTwitchDvrState(raw) };
    decoded.set(video, entry);
  }
  return entry.state && twitchDvrMatchesMedia(entry.state, video.duration) ? entry.state : null;
}

const LIVE: HostSeekDispatch = { detail: { live: true }, rememberResume: false };
const at = (time: number): HostSeekDispatch => ({ detail: { time }, rememberResume: false });

/** Twitch seeks nowhere during an ad (MAIN drops the request too): the playhead, so the bar stays where it is. */
function adPlayhead(video: HTMLVideoElement, state: TwitchDvrState, now: number): number | null {
  return twitchShowsAd(video) ? twitchDvrClock(state, video, now) : null;
}

/**
 * Stream time, which only Twitch's dvrSeek understands. The plan is MAIN's, so a rewind from the live load names the
 * target MAIN will send (no nearer the edge than Twitch can play) and the bar shows that one. A seek with nothing to do
 * on the live load (a stream younger than the minimum rewind) names the edge, which MAIN drops, instead of falling
 * through to `currentTime` or leaving the bar on a target nobody seeks to.
 */
function seekDispatch(video: HTMLVideoElement, input: HostSeekInput): HostSeekDispatch | null {
  const state = dvrState(video);
  if (!state) return null;
  const now = Date.now();
  const playhead = adPlayhead(video, state, now);
  if (playhead !== null) return at(playhead);
  if (input.atLiveEdge) return LIVE;
  const liveEnd = twitchDvrLiveEnd(state, video, now);
  const plan = planTwitchDvrSeek(state.phase, liveEnd, { time: input.target });
  if (plan.kind === 'rewind') return at(plan.target);
  return plan.kind === 'live' ? LIVE : at(liveEnd);
}

function liveSeek(video: HTMLVideoElement): HostSeekDispatch | null {
  const state = dvrState(video);
  if (!state) return null;
  const playhead = adPlayhead(video, state, Date.now());
  return playhead === null ? LIVE : at(playhead);
}

export const twitchTimeline: ProviderTimeline = {
  // Rewound, the media is a finite recording; the hint keeps it a live stream that is behind its edge.
  liveHint: video => dvrState(video) !== null,
  liveBounds(video) {
    const state = dvrState(video);
    return state ? { start: 0, end: twitchDvrLiveEnd(state, video, Date.now()) } : null;
  },
  readClock(video) {
    const state = video && dvrState(video);
    return state ? twitchDvrClock(state, video, Date.now()) : null;
  },
  mediaSeek: seekDispatch,
  liveSeek
};
