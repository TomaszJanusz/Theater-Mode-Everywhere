import {
  parseVolumeChange, toYoutubeVolume, YOUTUBE_VOLUME_REQUEST, YOUTUBE_VOLUME_STATE,
  type YoutubeVolumeChange, type YoutubeVolumeState
} from './volume-bridge';

/**
 * The API behind YouTube's own volume slider and mute button, measured logged out (player of 2026-12): `setVolume`
 * takes whole percentages and keeps the mute state, `mute`/`unMute` keep the level, and the player applies both to
 * the element at once and again for every video it loads in the tab. Unlike its own controls, the API does not
 * update the level a new tab starts with (`yt-player-volume`).
 */
export type YoutubeVolumePlayer = {
  getVolume(): unknown;
  setVolume(volume: number): void;
  isMuted(): unknown;
  mute(): void;
  unMute(): void;
};

type YoutubePlayerElement = HTMLElement & YoutubeVolumePlayer;

const METHODS = ['getVolume', 'setVolume', 'isMuted', 'mute', 'unMute'] as const;

/** The watch, miniplayer or embed player that owns `video`, while it offers that API. */
function volumePlayer(video: HTMLVideoElement): YoutubePlayerElement | null {
  const player = video.closest<YoutubePlayerElement>('.html5-video-player');
  return player && METHODS.every(name => typeof player[name] === 'function') ? player : null;
}

export function readYoutubeVolume(player: YoutubeVolumePlayer): YoutubeVolumeState | null {
  const volume = player.getVolume();
  const muted = player.isMuted();
  return typeof volume === 'number' && volume >= 0 && volume <= 100 && typeof muted === 'boolean' ? { volume, muted } : null;
}

/** Applies a theater change the way YouTube's own controls do, then reads the player back. */
export function applyYoutubeVolume(player: YoutubeVolumePlayer, change: YoutubeVolumeChange): YoutubeVolumeState | null {
  if (change.volume !== undefined) player.setVolume(toYoutubeVolume(change.volume));
  if (change.muted === true) player.mute();
  else if (change.muted === false) player.unMute();
  return readYoutubeVolume(player);
}

/** MAIN's half of `volume-bridge.ts`: answers only for a player with the whole API, so anything else stays the element's. */
export function installYoutubeVolume(): void {
  window.addEventListener(YOUTUBE_VOLUME_REQUEST, event => {
    const video = event.composedPath()[0];
    const change = parseVolumeChange((event as CustomEvent<unknown>).detail);
    if (!(video instanceof HTMLVideoElement) || !change) return;
    let state: YoutubeVolumeState | null = null;
    try {
      const player = volumePlayer(video);
      state = player && applyYoutubeVolume(player, change);
    } catch {
      state = null; // The player API can throw while YouTube swaps players.
    }
    if (state) video.dispatchEvent(new CustomEvent(YOUTUBE_VOLUME_STATE, { detail: JSON.stringify(state) }));
  }, true);
}
