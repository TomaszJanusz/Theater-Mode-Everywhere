import type { AudioBlock } from '../audio-settings';
import type { AuthorBylineControl } from '../core/author-byline';
import type { FrameCoordinator } from '../core/frame-coordinator';
import type { ExitFrom, ExitOrigin, PlayerCommand, PlayerSession } from '../core/player-session';
import {
  mediaHasSource,
  requestVideoPlay
} from '../host-play';
import type { CaptionLanguagePreference } from '../media-features/caption-preference';
import type { CaptionStyle } from '../media-features/caption-style';
import type { ContentTitle } from '../media-features/content-title';
import type { CaptionHudPayload } from '../media-features/controller';
import { defaultMediaProviderFlags, type MediaProviderFlags } from '../media-features/provider-flags';
import type { PlaybackSurface } from '../playback-surface';
import type { PlaylistDirection, PlaylistNavState } from '../playlist-nav';

import type { VideoFitMode } from './appearance';
import type { t as translate } from './messages';
import {
  destroyPlayerUi,
  eventPathIncludes,
  eventPathMatches,
  mountPlayerUi,
  queryPlayerUi,
  queryPlayerUiAll
} from './root';
import type { PlayerUiState, PlayerUiStore } from './store';


export interface BoostedVideoElement extends HTMLVideoElement {
  _audioCtx?: AudioContext;
  _gainNode?: GainNode;
  _sourceNode?: MediaElementAudioSourceNode;
  _logicalVolume?: number;
  _lastAudibleVolume?: number;
}

export type ChromeRefs = {
  activeVideo: HTMLVideoElement | null;
  ancestorsList: HTMLElement[];
  isInitialized: boolean;
  isTransitioning: boolean;
  toolbarTimer: ReturnType<typeof setTimeout> | null;
  toolbarKeyboardInteractionActive: boolean;
  toolbarActivityBlockedUntil: number;
  /** The ended curtain is showing (ended-curtain.ts). */
  playbackEnded: boolean;
  currentToggleFullscreen: (() => void) | null;
  onVolumeAdjustedCallback: (() => void) | null;
  captionPreferenceMap: Record<string, CaptionLanguagePreference>;
  audioPreferenceMap: Record<string, string>;
  subtitlesOn: boolean;
  playbackDecisionRevision: number;
  providerFlags: MediaProviderFlags;
  helpOverlay: HTMLElement | null;
  parentPlaylistNav: PlaylistNavState;
  childPlaylistNav: PlaylistNavState;
  /** The embedding page confirmed it mirrors this frame's session and owns its fullscreen. */
  embedderLinked: boolean;
};

/** What the language notice says about audio, with tracks named as the Audio track menu names them. */
export type AudioTrackHudReport = {
  /** The track playing now, or null when the host marks none. */
  playing: string | null;
  /** Set after a refused pick: the track asked for, or null when it was no longer offered. */
  refused?: string | null;
  /** The viewer chose Default: the service decides again and the current track stays. */
  isDefault?: boolean;
};

export type PlayerChromeActions = {
  applyTheaterElementInlineStyles(element: HTMLElement): void;
  restoreTheaterElementInlineStyles(element: HTMLElement): void;
  bindTheaterAncestors(element: HTMLElement): void;
  injectStylesIntoShadowRoot(shadowRoot: ShadowRoot): void;
  preventDoubleToggle(event: Event): void;
  createCustomControls(video: HTMLVideoElement | PlaybackSurface): void;
  destroyCustomControls(): void;
  showToolbar(event?: Event): void;
  suppressToolbarActivity(): void;
  hideToolbar(): void;
  scheduleToolbarHide(): void;
  updateCaptionDock(immediate?: boolean): void;
  /** The bar is visible or still fading out. */
  controlsBarShowing(bar: HTMLElement): boolean;
  closeTheaterPopovers(): void;
  blurMouseToggle(event: MouseEvent, button: HTMLElement): void;
  hideHelpOverlay(restoreFocus?: boolean): void;
  showHelpOverlay(): void;
  toggleHelpOverlay(): void;
  adjustVolume(video: PlaybackSurface, direction: 'up' | 'down'): void;
  /** Sets the session's level (TME's volume at entry) on a mounting surface; the host's stays until the viewer chooses one. */
  mountVolume(video: PlaybackSurface): void;
  /** The viewer's own level: applied, and saved as TME's volume unless it is 0. */
  setVolumeLevel(video: PlaybackSurface, level: number): void;
  rememberAudibleVolume(video: PlaybackSurface, volume: number): void;
  restoreAudibleVolume(video: PlaybackSurface): number;
  isVideoSilent(video: PlaybackSurface): boolean;
  toggleVideoMute(video: PlaybackSurface): void;
  persistCaptionPreference(pref: CaptionLanguagePreference): void;
  /** Saves this service's audio language; null returns it to the service default. */
  persistAudioPreference(preference: string | null): void;
  /** Shows `changes` at once and saves them unless a slider is still being dragged. */
  persistCaptionStyle(changes: Partial<CaptionStyle>, save: boolean): void;
  persistVideoFitMode(mode: VideoFitMode): void;
  applyTheaterVideoFit(mode?: VideoFitMode): void;
  applySubtitleLayout(on: boolean): void;
  showCaptionHud(payload: CaptionHudPayload): void;
  showAudioTrackHud(report: AudioTrackHudReport): void;
  syncContentTitle(title: ContentTitle | null, byline?: AuthorBylineControl): void;
  createPlayerHeader(): HTMLElement;
  executeCommand(command: PlayerCommand): void;
  findBestVideo(): HTMLVideoElement | null;
  findAllVideosDeep(root?: Document | ShadowRoot): HTMLVideoElement[];
  cycleTheaterVideo(direction?: 'next' | 'prev'): void;
  exitTheaterMode(origin?: ExitOrigin, sessionId?: string, from?: ExitFrom): void;
  enterTheaterMode(element: HTMLElement, sessionId?: string, nonce?: string): void;
  focusTheaterPage(): void;
  syncAudioSettings(): void;
  audioBlock(video: HTMLVideoElement): AudioBlock | null;
  refreshHostPlayerLayout(): void;
  setIcon(element: HTMLElement, svg: string): void;
  setTooltipContent(element: HTMLElement, rawText: string): void;
  escapeHtml(value: string): string;
  triggerSeekIndicator(direction: 'left' | 'right'): void;
  triggerVolumeIndicator(logicalVolume: number, muted: boolean, action: 'up' | 'down'): void;
  triggerStatusIndicator(text: string, icon: string, level?: string): void;
  /** Whether an update cut this page off from the extension; if so, tells the viewer to reload the page. */
  reportLostExtension(): boolean;
  triggerPlaybackIndicator(action: 'play' | 'pause'): void;
  dismissPlaybackIndicator(): void;
  /** The action a PLAY_PAUSE command would perform now, or null without a playable surface. */
  nextPlaybackAction(): 'play' | 'pause' | null;
  seekHostTime(video: PlaybackSurface, time: number): void;
  playlistNavigationAvailable(): PlaylistNavState;
  subscribePlaylistNavigation(listener: (state: PlaylistNavState) => void): () => void;
  requestParentPlaylistNav(snapshot?: PlaylistNavState): void;
  /** Hands a fullscreen request to the embedding page when it owns the session's fullscreen. */
  requestEmbedderFullscreen(): boolean;
  activatePlaylistStep(direction: PlaylistDirection): void;
};

export type PlayerChromeContext = {
  session: PlayerSession;
  uiStore: PlayerUiStore;
  frames: FrameCoordinator;
  refs: ChromeRefs;
  ui: () => PlayerUiState;
  t: typeof translate;
  queryPlayerUi: typeof queryPlayerUi;
  queryPlayerUiAll: typeof queryPlayerUiAll;
  mountPlayerUi: typeof mountPlayerUi;
  destroyPlayerUi: typeof destroyPlayerUi;
  eventPathIncludes: typeof eventPathIncludes;
  eventPathMatches: typeof eventPathMatches;
  paintOverlay: (element: HTMLElement) => void;
  mediaHasSource: typeof mediaHasSource;
  requestVideoPlay: typeof requestVideoPlay;
  actions: PlayerChromeActions;
};

export function createPlayerChromeContext(
  parts: Omit<PlayerChromeContext, 'actions'>
): PlayerChromeContext {
  return { ...parts, actions: {} as PlayerChromeActions };
}

export function createChromeRefs(): ChromeRefs {
  // Discovery is a hint, not an owner of a player removed by the host.
  let activeVideo: WeakRef<HTMLVideoElement> | null = null;
  return {
    get activeVideo() {
      const video = activeVideo?.deref();
      if (video?.isConnected) return video;
      activeVideo = null;
      return null;
    },
    set activeVideo(video: HTMLVideoElement | null) {
      activeVideo = video ? new WeakRef(video) : null;
    },
    ancestorsList: [],
    isInitialized: false,
    isTransitioning: false,
    toolbarTimer: null,
    toolbarKeyboardInteractionActive: false,
    toolbarActivityBlockedUntil: 0,
    playbackEnded: false,
    currentToggleFullscreen: null,
    onVolumeAdjustedCallback: null,
    captionPreferenceMap: {},
    audioPreferenceMap: {},
    subtitlesOn: false,
    playbackDecisionRevision: 0,
    providerFlags: defaultMediaProviderFlags(),
    helpOverlay: null,
    parentPlaylistNav: { previous: false, next: false, previousRestarts: false, previousPreview: null, nextPreview: null },
    childPlaylistNav: { previous: false, next: false, previousRestarts: false, previousPreview: null, nextPreview: null },
    embedderLinked: false
  };
}

export function bindRootHelpers(): Pick<
  PlayerChromeContext,
  | 'queryPlayerUi'
  | 'queryPlayerUiAll'
  | 'mountPlayerUi'
  | 'destroyPlayerUi'
  | 'eventPathIncludes'
  | 'eventPathMatches'
  | 'mediaHasSource'
  | 'requestVideoPlay'
> {
  return {
    queryPlayerUi,
    queryPlayerUiAll,
    mountPlayerUi,
    destroyPlayerUi,
    eventPathIncludes,
    eventPathMatches,
    mediaHasSource,
    requestVideoPlay
  };
}
