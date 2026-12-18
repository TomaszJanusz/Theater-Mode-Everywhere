import type { ChatThemeAdapter } from '../chat/adapters/types';
import type { ChatActivation, ChatSurface } from '../chat/types';
import type { ParsedChatLocation } from '../chat/url';
import type { AuthorBylineControl, AuthorBylineHost } from '../core/author-byline';
import type { EndScreenSource, PlaybackEndSource } from '../core/end-screen';
import type { PlaylistPanelBar, PlaylistPanelControl } from '../core/playlist-panel';
import type { ProviderStage } from '../core/provider-presentation';
import type { ServiceActionSource } from '../core/service-actions';
import type { VideoQualityControl, VideoQualityMenuHost } from '../core/video-quality';
import type { MediaFetchRequest } from '../media-features/fetch-allowlist';
import type { parseCaptionPayload } from '../media-features/parsers/captions';
import type { MediaProbeSnapshot } from '../media-features/probe';
import type { MediaProviderId } from '../media-features/provider-flags';
import type { HostCaptionLayoutSource, MediaFeaturesAdapter, TimelineMarkerSource } from '../media-features/types';
import type { NavigationObserver } from '../platform/navigation-visit';
import type { PlaybackSurface, VolumeTarget } from '../playback-surface';
import type { PlaylistAction, PlaylistDirection } from '../playlist-nav';
import type { MediaSeekDetail } from '../protocol/media-seek';

import type { observeProviderDom } from './dom-watch';
import type { LauncherPlacementFactory } from './launcher-placement';
import type { ServiceActionOptions } from './native-service-actions';
import type { CollectedControl, PlaylistHelpers } from './playlist-controls';
import type { ProviderTimeline } from './timeline/types';
import type { WatchPlayback } from './watch-playback';

export type ProviderWorld = 'isolated' | 'main';
export type ProviderChat = {
  parseLocation(url: URL): ParsedChatLocation | null;
  /** Hosts that can show a watch-page chat. */
  matchesHost(hostname: string): boolean;
  /** Hosts whose chat elements keep their keys, when wider than `matchesHost` (a chat outside watch routes). */
  matchesEventHost?(hostname: string): boolean;
  detect(document: Document, href: string): ChatSurface | null;
  /** `surface` is the chat already detected, if any; a service may offer activation only while it is collapsed. */
  activation(document: Document, href: string, surface?: ChatSurface | null): ChatActivation | null;
  eventSelector: string;
  /** Chat-owned elements a selector cannot express (custom element families, chat frames, open portals). */
  matchesEvent?(element: Element): boolean;
  activationSelector: string;
  shellSelector: string;
  /** Events at the page (document or window) after which the chat may have moved to a new route. */
  navigationEvents: readonly string[];
  /**
   * Watches the bound surface for native open/close flips that change no structure, such as a class on a
   * player wrapper, and calls `changed` (no reads) so the controller re-reads. Returns idempotent cleanup.
   */
  observeVisibility?(surface: ChatSurface, changed: () => void): () => void;
  /** Finer structure rules for services whose chat mounts through custom elements or frames. */
  structure?: {
    attributeChanged(target: Element, name: string | null): boolean;
    /** The frame source names this service's chat document. */
    frameSource(src: string): boolean;
    mayMount(node: Element): boolean;
    /** Chat transcript nodes, skipped before any subtree scan. */
    transcript(node: Element): boolean;
  };
  /** Palette integration. Without it a non-native theme stays unavailable and the service keeps its appearance. */
  theme?: {
    /** The document that holds the chat's palette, such as the chat iframe's. */
    document(surface: ChatSurface): Document | null;
    adapter(document: Document, surface: ChatSurface): ChatThemeAdapter;
    /** Service layers outside the chat (menus, emote pickers) that carry the palette; adding or removing one re-applies it. */
    portals?: string;
  };
};

/** Hooks both worlds' entries may register: MAIN's shortcut capture and fetch admission need them too. */
type SharedProviderHooks = {
  id: MediaProviderId;
  contractVersion: 1;
  /** Watch identity and main-video checks; a provider without AutoTheater registers none. */
  watchPlayback?: WatchPlayback;
  /**
   * Fetch admission for this provider's media URLs. Optional: a rule the background broker must also apply
   * (it has no provider registry), such as YouTube's timedtext, stays in the shared allowlist.
   */
  allowsMediaFetch?(request: MediaFetchRequest, base?: string): boolean;
  /** Host events the shared runtime follows on this provider's pages, by what they signal. */
  events?: {
    /** The host starts replacing its page: page reads abort and the theater viewport holds. */
    navigationStart?: readonly string[];
    /** The host may have rebuilt DOM that observers watch (playlist controls, actions). */
    domChange?: readonly string[];
    /** New media data (title, captions, chapters) may be available; window-level, any target. */
    media?: readonly string[];
  };
  chat?: ProviderChat;
  /**
   * Play or pause the theater's `video` through the host's own player, for hosts whose model of playing would
   * disagree with a paused element. True once done; false leaves the element to the caller, as for an ended title or a
   * player that cannot be reached. The theater asks in the world it acts in: MAIN for Space, the isolated world for the
   * bar and other shortcuts, where the provider's isolated half passes the request to its MAIN half.
   */
  hostPlayback?(action: 'play' | 'pause', video: HTMLVideoElement): boolean;
};

/** Hooks the isolated-world runtime reads. */
type IsolatedOnlyHooks = {
  playbackEnd?: (element: HTMLElement) => PlaybackEndSource | undefined;
  endScreen?: (element: HTMLElement) => EndScreenSource;
  createAdapter?: (video: HTMLVideoElement | null) => MediaFeaturesAdapter;
  /** Native presentation remains active with the data integration disabled. */
  stage?: ProviderStage;
  /** Video discovery rules, active with the data integration disabled like `stage`. */
  discovery?: {
    /** A still-connected video the host has emptied for good, which a loaded replacement may supersede. */
    abandonedVideo?(video: HTMLVideoElement): boolean;
    /** The best theater candidate among the page's videos, such as the on-screen player over a blurred hero; null leaves the generic choice. */
    rankBest?(videos: HTMLVideoElement[]): HTMLVideoElement | null;
    /** Prepares an open shadow root discovery walks into, such as sizing a player's inner frame. */
    prepareShadowRoot?(shadowRoot: ShadowRoot): void;
    /** Containers whose hidden videos are standby elements, excluded from discovery and switching. */
    standbySelector?: string;
    /** False when a replacement video belongs to another player container than the current one. */
    sharesPlaybackHost?(current: HTMLVideoElement, replacement: HTMLVideoElement): boolean;
  };
  /** A fresh source per composite adapter; the source owns caption measurements and cleanup. */
  hostCaptions?: () => HostCaptionLayoutSource;
  /** The adapter leaves its title to native page metadata rather than providing a service title. */
  titleFromPage?: boolean;
  /**
   * The host swaps the playing element without the replacement reporting a new duration, so the theater reloads this
   * provider's media data after an element reset (while its integration is on).
   */
  refreshOnElementReset?: boolean;
  launcherPlacement?: LauncherPlacementFactory;
  /** Host clocks, live bounds and seek dispatch in the isolated world. */
  timeline?: ProviderTimeline;
  timelineMarkers?: (video: HTMLElement) => TimelineMarkerSource | null;
  /** `options` binds the source to the theater session's document, surface, chapters and seek. */
  serviceActions?: (options: ServiceActionOptions) => ServiceActionSource;
  /** A host player that is not a `<video>`: its target, session and frame. */
  playback?: ProviderPlayback;
  /**
   * The volume and mute of the host player that owns `video`, for a host that keeps its own level and applies it to
   * the element itself (YouTube, on every new video and scaled during ads). The theater's volume, mute and boost read
   * and write it instead of the element, so the host adopts the level. It must act on the element itself whenever
   * the host player cannot be reached.
   */
  hostVolume?(video: HTMLVideoElement): VolumeTarget;
  navigation?: {
    /** Scopes the host's controls to the player holding the video; without it every control on the page counts. */
    playerSelector?: string;
    readControls?(root: ParentNode): CollectedControl[];
    /** Host surfaces whose changes can alter navigation; any mutation inside them counts. */
    surfaces?: string;
    /**
     * Host players whose own structure, class or `data-videoid` changes can alter navigation; mutations inside them
     * count only for controls (buttons, links, added elements), as on any other page.
     */
    players?: string;
    /** Clock or countdown paint inside a player that never alters navigation. */
    paints?: string;
    /** Host control elements other than buttons and links (custom elements) whose own changes can alter navigation. */
    controls?: string;
    /**
     * A host lookup the provider caches only while the navigation watcher observes `doc`, such as Next hosts deep in
     * shadow roots: taken once per subscription; the watcher calls `invalidate` on every structural change and `release` at its end.
     */
    retainCache?(doc: Document): { invalidate(): void; release(): void };
    /** Host steps for directions no host control or queue offers, such as a native Next the player unmounts with its chrome. */
    fallback?(root: ParentNode, video: HTMLVideoElement | null | undefined, href: () => string): PlaylistAction[];
    /** Host queue actions; each claimed direction (including a confirmed end) hides host controls for it. */
    queue?(root: ParentNode, video: HTMLVideoElement | null | undefined, helpers: PlaylistHelpers): { actions: PlaylistAction[]; claimed: Set<PlaylistDirection> };
  };
  /** The bar's playlist toggle and panel for the player holding `element`, built with `mountPlaylistPanel`. */
  playlistPanel?: (element: HTMLElement, bar: PlaylistPanelBar) => PlaylistPanelControl | undefined;
  /** The settings menu's Video quality row for the player holding `element`, built with `mountVideoQualityMenu`. */
  videoQuality?: (element: HTMLElement, host: VideoQualityMenuHost) => VideoQualityControl | undefined;
  /** The title plate's author panel for the player holding `element`, built with `mountAuthorByline`. */
  authorByline?: (element: HTMLElement, host: AuthorBylineHost) => AuthorBylineControl | undefined;
};

/** Hooks the MAIN-world runtime reads. */
type MainOnlyHooks = {
  /** Response harvesting through the core's single fetch, Response and XHR observers. */
  harvest?: ProviderHarvest;
  /** A loader for page fetches of this provider's URLs (already admitted by the allowlist); null uses the default. */
  pageFetch?(url: string): Promise<string | null> | null;
  /** Perform a requested seek through the host player; false leaves it to the next provider or the element. */
  seek?(detail: MediaSeekDetail, video: Element | null): boolean;
  /** This provider's entry in the snapshot probe result, read on each probe request. */
  probe?(): unknown;
  /**
   * A snapshot that needs page requests, such as metadata APIs: answered once per isolated `requestProviderProbe`,
   * after it settles (a rejection answers null), and only while the provider's integration is enabled. `signal`
   * aborts when a newer request supersedes this one, at the requester's timeout and on teardown. The provider still
   * rejects its own stale results, such as after a route change.
   */
  probeAsync?(signal: AbortSignal): Promise<unknown>;
  /** Called once at startup, after registration closed and the harvest observers are installed. */
  install?: () => void;
  /** A theater element that is a host player rather than a video and plays through its own `paused`/`play`/`pause`. */
  playbackElement?(element: Element): boolean;
};

/** The playback session a provider opens for a non-video host player; the theater drives `surface`. */
export type ProviderPlaybackSession = {
  surface: PlaybackSurface;
  needsPointerCatcher: boolean;
  dispose(): void;
};

export type ProviderPlayback = {
  /**
   * This document is the provider's player frame, embedded by its host page: discovery stays out of it and the
   * theater keys ask the parent to toggle (`FRAME_HOST_TOGGLE`). Registered from the frame's own document.
   */
  frameDocument?: boolean;
  /** The theater target among the page's videos and host players; undefined leaves the generic choice. */
  theaterTarget?(discovery: { best: HTMLVideoElement | null; switchable: HTMLVideoElement[] }): HTMLElement | null | undefined;
  /** Fullscreen follows the current theater target instead of the active video. */
  fullscreenFollowsTarget?: boolean;
  openSession?(element: HTMLElement, options: { isCurrent(): boolean; onReplacement(element: HTMLElement): void }): ProviderPlaybackSession | null;
  /** A `FRAME_HOST_TOGGLE` from the provider's own player frame on this page, validated against its frame and origin. */
  hostToggle?(event: { source: unknown; origin: string; data: unknown }, page: { hostname: string; href: string; root: ParentNode }):
    { action: 'toggle' | 'fullscreen'; host: HTMLElement } | null;
  /** Player frames on the page that are not ordinary child frames: frame messages skip them. */
  playerFrameWindows?(root: ParentNode): unknown[];
};

type Forbidden<T> = { [K in keyof T]?: never };

/**
 * What an entry registers in its own world. The other world's hooks are `never`, so a hook the runtime of that
 * world would silently ignore is a compile error rather than lost behavior.
 */
export type IsolatedProviderHooks = SharedProviderHooks & IsolatedOnlyHooks & Forbidden<MainOnlyHooks>;
export type MainProviderHooks = SharedProviderHooks & MainOnlyHooks & Forbidden<IsolatedOnlyHooks>;
export type ProviderWorldHooks = { isolated: IsolatedProviderHooks; main: MainProviderHooks };

/** The registry's merged view of a provider: whichever hooks its entries registered. Stateful shared services come from the runtime. */
export type ProviderHooks = SharedProviderHooks & IsolatedOnlyHooks & MainOnlyHooks;

/**
 * Registered harvest. The core keeps the only wrapper of fetch, Response.json/text and XHR, owns the single fetch
 * clone and the byte caps, and skips the extension's own requests; a provider only qualifies and consumes.
 */
export type ProviderHarvest = {
  /** Select a target before any body is read; `url` can be empty for host-built Responses. Null leaves the response. */
  qualify(url: string, pageUrl: string): string | null;
  json?(target: string, url: string, data: unknown): void;
  text?(target: string, url: string, text: string): void;
  /** Targets whose fetch body the provider reads itself: `response` gets the one owned clone (text/JSON only, capped). */
  cloneTargets?: readonly string[];
  response?(target: string, url: string, clone: Response): void;
  /**
   * Targets whose XHR `blob` bodies the core reads as UTF-8 text and passes to `text`, for hosts that request metadata
   * as Blobs. The core streams the body within the text cap and a 15 s deadline, and cancels it on any committed
   * navigation (even back to the same URL; not a state-only `replaceState`), back/forward, a hash change or page
   * hide/show; such a read is dropped. `platform/navigation-visit.ts` states the guarantee and its residual gap.
   * Text only: binary bodies use `binaryTargets`.
   */
  blobTextTargets?: readonly string[];
  /**
   * Targets whose bodies are binary, such as BIF thumbnail sets. The core reads their fetch clone and their XHR
   * `arraybuffer` or `blob` body itself, up to `MAX_BINARY_HARVEST_BYTES` and within the page read's 15 s deadline,
   * and passes the bytes once to `binary` while the page URL is unchanged and the provider's integration is enabled.
   * These targets never reach `json`, `text` or `response`; their fetch responses skip the text Content-Type check.
   */
  binaryTargets?: readonly string[];
  binary?(target: string, url: string, bytes: ArrayBuffer): void;
  /**
   * False on hosts that replace fetch with their own transport, where a wrapper breaks playback (Twitch's VOD
   * seeking): Response and XHR observers still harvest. Any registered provider can veto the wrapper this way.
   */
  wrapFetch?: boolean;
};

/** Stateful shared owners each world's runtime lends to providers, so no provider bundles a second instance. */
export type ProviderServices = {
  isolated: {
    requestPageFetch(url: string, timeoutMs?: number): Promise<string | null>;
    /** The MAIN-world snapshot probe; registered providers read their own entry of `providers`. */
    requestMediaProbe(timeoutMs?: number): Promise<MediaProbeSnapshot>;
    /**
     * The provider's own MAIN `probeAsync` value, unvalidated: page scripts can forge a reply, so the provider must
     * validate it. Null when MAIN refuses (not registered there, no hook, integration off), on timeout (also when the
     * MAIN runtime is missing), or when a newer request for the same provider supersedes it: one requester per
     * provider, normally its adapter.
     */
    requestProviderProbe(provider: MediaProviderId, timeoutMs?: number): Promise<unknown>;
    serviceElementToken(element: Element): number;
    // Stateless, but large and used by most providers: lent rather than bundled into each provider script.
    observeProviderDom: typeof observeProviderDom;
    parseCaptionPayload: typeof parseCaptionPayload;
    /** Discovery helpers also bundled by providers read the document runtime's registered standby containers. */
    standbyVideoSelector?(): string;
    /**
     * The registered providers' play/pause (`ProviderHooks.hostPlayback`), for the code the background runs in the page
     * to pause other tabs (`platform/pause-other-tabs.ts`), which shares this world but not this runtime's modules.
     */
    hostPlayback?(action: 'play' | 'pause', video: HTMLVideoElement): boolean;
  };
  main: {
    /** Page-owned media download, marked as the extension's own so the harvest observers skip it. */
    fetchPageMedia(url: string, init: RequestInit): Promise<Response | null>;
    /**
     * The page's committed navigations (`platform/navigation-visit.ts`), from the runtime's single watcher: the first
     * call installs it, so history is wrapped only on pages whose provider asks.
     */
    navigationObserver(): NavigationObserver;
  };
};
export type ProviderRuntimeApi<W extends ProviderWorld = ProviderWorld> = {
  contractVersion: 1;
  register(hooks: ProviderWorldHooks[W]): boolean;
  start(): void;
  services?: ProviderServices[W];
};
const apiKey = (world: ProviderWorld) => Symbol.for(`theater-everywhere.provider-runtime.${world}`);

/**
 * Whether this runtime is the one exposed. The property is not configurable and a page outlives the build that injected
 * it (an update reinjects the scripts into open pages), so a second injection must not throw: `Reflect.defineProperty`
 * reports the refusal and the first runtime stays.
 */
export const exposeProviderRuntime = <W extends ProviderWorld>(world: W, api: ProviderRuntimeApi<W>) =>
  Reflect.defineProperty(window, apiKey(world), { value: api });

/** Each world has its own API; nothing is passed through DOM or across the world boundary. */
export function providerRuntime<W extends ProviderWorld>(world: W): ProviderRuntimeApi<W> | undefined {
  const api: unknown = (window as unknown as Record<symbol, unknown>)[apiKey(world)];
  if (!api || typeof api !== 'object' || !('contractVersion' in api) || api.contractVersion !== 1) return undefined;
  // Only the runtime entry writes this object, before provider entries in the same js array.
  return api as ProviderRuntimeApi<W>;
}
