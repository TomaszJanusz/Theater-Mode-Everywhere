import type { VolumeTarget } from '../../playback-surface';

/**
 * Isolated <-> MAIN: the volume of YouTube's player, which only MAIN can reach. The isolated world dispatches a request
 * on the theater's `<video>` whose detail is a JSON change (`{}` only reads); MAIN applies it through the player and
 * answers before that dispatch returns, with the player's state as JSON in a reply event on the same video. Details
 * are strings because Firefox hides content-script objects from page code. Page scripts can see and forge both
 * events, so each side validates what it reads; a forged answer can only misdescribe the page's own player.
 */
export const YOUTUBE_VOLUME_REQUEST = 'theater-everywhere-youtube-volume';
export const YOUTUBE_VOLUME_STATE = 'theater-everywhere-youtube-volume-state';

/** The player's own state: `volume` is YouTube's whole percentage, which it keeps while muted. */
export type YoutubeVolumeState = { volume: number; muted: boolean };
/** A theater change: `volume` is the theater's fraction of full volume. */
export type YoutubeVolumeChange = { volume?: number; muted?: boolean };

const MAX_DETAIL_CHARS = 100;

/** The theater's fraction as YouTube's percentage; `setVolume` keeps whole numbers. */
export const toYoutubeVolume = (level: number): number => Math.round(Math.min(1, Math.max(0, level)) * 100);

function parseObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length > MAX_DETAIL_CHARS) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function parseVolumeState(raw: unknown): YoutubeVolumeState | null {
  const data = parseObject(raw);
  const volume = data?.volume;
  if (typeof volume !== 'number' || !(volume >= 0 && volume <= 100) || typeof data?.muted !== 'boolean') return null;
  return { volume, muted: data.muted };
}

export function parseVolumeChange(raw: unknown): YoutubeVolumeChange | null {
  const data = parseObject(raw);
  if (!data) return null;
  const { volume, muted } = data;
  if (volume !== undefined && (typeof volume !== 'number' || !(volume >= 0 && volume <= 1))) return null;
  if (muted !== undefined && typeof muted !== 'boolean') return null;
  return { volume, muted };
}

/** Videos whose player answered without taking a change: they keep the element's own volume, as without the bridge. */
const refused = new WeakSet<HTMLVideoElement>();

function ask(video: HTMLVideoElement, change: YoutubeVolumeChange): YoutubeVolumeState | null {
  if (refused.has(video)) return null;
  let answer: unknown = null;
  const listener = (event: Event) => { answer = (event as CustomEvent<unknown>).detail; };
  video.addEventListener(YOUTUBE_VOLUME_STATE, listener);
  try {
    video.dispatchEvent(new CustomEvent(YOUTUBE_VOLUME_REQUEST, { composed: true, detail: JSON.stringify(change) }));
  } finally {
    video.removeEventListener(YOUTUBE_VOLUME_STATE, listener);
  }
  return parseVolumeState(answer);
}

/** True once the player took the change; false leaves it to the element. */
function changePlayer(video: HTMLVideoElement, change: YoutubeVolumeChange, took: (state: YoutubeVolumeState) => boolean): boolean {
  const state = ask(video, change);
  if (state && took(state)) return true;
  if (state) refused.add(video);
  return false;
}

/**
 * The theater's volume target on YouTube (`ProviderHooks.hostVolume`): the player's own volume and mute, as its slider
 * and mute button set them. YouTube keeps that level for the next video in the tab and applies it to the element
 * itself, scaled by its loudness normalization (an ad sits lower than the level it reports), so the theater shows the
 * level YouTube reports, not the element's. Without the MAIN half or the player API, it is the element itself.
 */
export function youtubeHostVolume(video: HTMLVideoElement): VolumeTarget {
  return {
    get volume() {
      const state = ask(video, {});
      return state ? state.volume / 100 : video.volume;
    },
    set volume(level: number) {
      if (!changePlayer(video, { volume: level }, state => Math.round(state.volume) === toYoutubeVolume(level))) video.volume = level;
    },
    get muted() {
      return ask(video, {})?.muted ?? video.muted;
    },
    set muted(muted: boolean) {
      if (!changePlayer(video, { muted }, state => state.muted === muted)) video.muted = muted;
    }
  };
}
