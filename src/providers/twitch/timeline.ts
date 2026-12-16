import type { HostSeekDispatch, HostSeekInput, ProviderTimeline } from '../timeline/types';

import {
  decodeTwitchDvrState,
  TWITCH_DVR_DATASET,
  twitchDvrClock,
  twitchDvrLiveEnd,
  twitchDvrMatchesMedia,
  type TwitchDvrState
} from './dvr';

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

function seekDispatch(video: HTMLVideoElement, input: HostSeekInput): HostSeekDispatch | null {
  if (!dvrState(video)) return null;
  // Stream time, which only Twitch's dvrSeek understands; MAIN decides whether the target means going live.
  return { detail: input.atLiveEdge ? { live: true } : { time: input.target }, rememberResume: false };
}

export const twitchTimeline: ProviderTimeline = {
  // Rewound, the media is a finite recording; the hint keeps it a live stream that is behind its edge.
  liveHint: video => dvrState(video) !== null,
  liveBounds(video) {
    const state = dvrState(video);
    const end = state && twitchDvrLiveEnd(state, video, Date.now());
    return end ? { start: 0, end } : null;
  },
  readClock(video) {
    const state = video && dvrState(video);
    return state ? twitchDvrClock(state, video.currentTime) : null;
  },
  mediaSeek: seekDispatch,
  liveSeek: video => dvrState(video) ? { detail: { live: true }, rememberResume: false } : null
};
