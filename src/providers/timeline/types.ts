import type { MediaSeekDetail } from '../../protocol/media-seek';

export type { MediaSeekDetail };

export type TimelineBounds = {
  start: number;
  end: number;
};

export type HostSeekInput = {
  target: number;
  windowLive: boolean;
  atLiveEdge: boolean;
  resumeAfterSeek: boolean;
};

export type HostSeekDispatch = {
  detail: MediaSeekDetail;
  rememberResume: boolean;
};

export type ProviderTimeline = {
  liveHint?(video: HTMLVideoElement): boolean;
  isAtLiveHead?(video: HTMLVideoElement): boolean;
  /** `false`: the host forbids seeking in this live stream (no DVR), whatever the media's seekable ranges say. */
  liveBounds?(video: HTMLVideoElement): TimelineBounds | false | null;
  vodDuration?(video: HTMLVideoElement): number | null;
  readClock?(video: HTMLVideoElement | null): number | null;
  observeClock?(
    video: HTMLVideoElement | null,
    onClock: (published: number | null) => void
  ): (() => void) | null;
  /** A dispatch may name another `time` than `input.target` where the host cannot land; the bar shows that one. */
  mediaSeek?(video: HTMLVideoElement, input: HostSeekInput): HostSeekDispatch | null;
  /** A dispatch that names a `time` cannot go live now (an ad); the bar shows that time instead of the edge. */
  liveSeek?(video: HTMLVideoElement): HostSeekDispatch | null;
};
