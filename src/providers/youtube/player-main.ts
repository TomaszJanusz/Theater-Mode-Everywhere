import { readPageResponseBytes } from '../../platform/page-body';
import { isChildFrameMessage } from '../../protocol/frame-messages';
import {
  createTimedtextCacheRecord,
  isYoutubeTimedtextUrl,
  selectCaptionTrackOption,
  signYoutubeCaptionUrl,
  timedtextHasPot,
  timedtextTrackRequest,
  timedtextVideoId,
  youtubePageVideoId,
  type CachedTimedtext,
  type CaptionTrackRequest
} from '../../media-features/youtube-caption-url';
import { findYoutubeChapterMarkers } from '../../media-features/parsers/youtube-chapters';
import {
  findYoutubeHeatmap,
  youtubeHeatmapHarvestMatchesPage,
  youtubeWatchJsonVideoId,
  type YoutubeHeatmap
} from '../../media-features/parsers/youtube-heatmap';
import { MAX_CAPTION_BYTES } from '../../platform/bounded-body';
import { discoverParentOrigin } from '../../platform/parent-origin';
import { mediaProviderIntegrationEnabled } from '../../media-features/provider-flags';
import { sanitizeContentTitle, type ContentAuthor } from '../../media-features/content-title';
import { readYoutubePlayerMetadata, youtubeRecord } from '../../media-features/parsers/youtube-player-response';
import { publishHiddenJson } from '../../platform/hidden-json';
import { parseYoutubeCaptions } from '../../protocol/page-requests';
import { isYouTubeHost } from '../hosts';
import type { ProviderServices } from '../provider-api';
import { MINIPLAYER_SURFACE } from '../video-candidates';
import { installYouTubeAudio } from './audio-main';
import { installEndScreenChannels } from './end-screen-main';
import { YOUTUBE_HARVEST_EVENT, youtubeEvents } from './events';
import { youtubeHarvestTarget } from './harvest-target';
import { readYoutubeOwner, youtubeAuthors } from './owner-main';
import { seekForbiddenInMain } from './playback-main';
import { youtubePlayerControl } from './player-controls';
import { installYouTubePlaylist } from './playlist-panel-main';
import { installYouTubeQueueNavigation } from './queue-main';
import {
  createTimedtextBodyCache,
  MAX_TIMEDTEXT_STRING_LENGTH,
  TIMEDTEXT_CACHE_STRING_BUDGET
} from './timedtext-cache';
import { WatchChapterMemory, navigationChapters } from './watch-chapters';
import { youtubeWatchPlayback } from './watch-playback';

export function youtubeIntegrationEnabled(): boolean {
  return mediaProviderIntegrationEnabled('youtube');
}

/** The runtime's page-media fetch, lent at install so its requests stay marked as the extension's own. */
let fetchPageMedia: ProviderServices['main']['fetchPageMedia'] | null = null;

function qualifiesHeatmapUrl(url: string, pageUrl: string): boolean {
  return youtubeIntegrationEnabled() && isYouTubeHost() && youtubeHarvestTarget(url, pageUrl) === 'heatmap';
}

const timedtextCache = createTimedtextBodyCache();
const timedtextAuthUrls: string[] = [];
const YOUTUBE_SNAPSHOT_SCRIPT_ID = 'theater-everywhere-youtube-snapshot';
const YOUTUBE_CAPTION_AUTH_ID = 'theater-everywhere-youtube-caption-auth';
let captionMintInFlight: Promise<string | null> | null = null;
const lastCaptionMintFailedAt = new Map<string, number>();
let youtubeHeatmapHarvest: (YoutubeHeatmap & { videoId: string | null }) | null = null;
const navigatedChapters = new WatchChapterMemory();
/** The last in-app navigation's watch-next response: its video's heatmap, and an owner newer than the rendered page's. */
let navigatedWatch: unknown = null;
let youtubeHarvestNotifyTimer = 0;

function notifyYoutubeHarvest(): void {
  if (youtubeHarvestNotifyTimer) return;
  youtubeHarvestNotifyTimer = window.setTimeout(() => {
    youtubeHarvestNotifyTimer = 0;
    window.dispatchEvent(new CustomEvent(YOUTUBE_HARVEST_EVENT));
  }, 80);
}

/**
 * The content id YouTube data must describe. Off a watch URL nothing identifies the video, and
 * nothing is checked (`strict` false, `id` null), except while the player is parked in the
 * miniplayer: then data must match that player's own confirmed id, it is unknown (null) while
 * the player reads disagree, and page DOM, which describes the page, never stands in for it.
 * The isolated adapter applies the same rule with the id it reads through the miniplayer bridge.
 */
type ExpectedVideo = { id: string | null; strict: boolean };

function expectedYoutubeVideo(): ExpectedVideo {
  const pageId = youtubePageVideoId(window.location.href);
  if (pageId || !document.querySelector(`${MINIPLAYER_SURFACE} #movie_player`)) return { id: pageId, strict: false };
  return { id: youtubeWatchPlayback.miniplayerVideo?.(document)?.identity ?? null, strict: true };
}

/** Whether data reporting `videoId` (null when it reports none) may describe the expected video. */
function describesExpected(expected: ExpectedVideo, videoId: string | null | undefined): boolean {
  if (expected.strict) return expected.id !== null && videoId === expected.id;
  return !expected.id || !videoId || videoId === expected.id;
}

function rememberYoutubeHeatmap(found: YoutubeHeatmap, videoId: string | null): boolean {
  const segments = found.segments || [];
  const prev = youtubeHeatmapHarvest;
  const same = Boolean(
    prev
    && prev.videoId === videoId
    && prev.source === found.source
    && prev.segments?.length === segments.length
    && prev.segments?.[0]?.startMs === segments[0]?.startMs
    && prev.segments?.[0]?.intensity === segments[0]?.intensity
    && prev.segments?.[segments.length - 1]?.intensity === segments[segments.length - 1]?.intensity
    && prev.floor === found.floor
  );
  youtubeHeatmapHarvest = { ...found, videoId, segments };
  return !same;
}

function dropStaleYoutubeHeatmapHarvest(expected: ExpectedVideo): void {
  if (youtubeHeatmapHarvest && expected.id && youtubeHeatmapHarvest.videoId && youtubeHeatmapHarvest.videoId !== expected.id) {
    youtubeHeatmapHarvest = null;
  }
}

function heatmapPayload(found: YoutubeHeatmap): YoutubeHeatmap {
  return {
    source: found.source,
    ...(found.segments ? { segments: found.segments } : {}),
    ...(found.floor && found.floor > 0 ? { floor: found.floor } : {})
  };
}

/**
 * `findYoutubeHeatmap` walks up to tens of thousands of nodes, and every snapshot publish (load
 * timers, YouTube events, harvests) asked the same page and player objects again. YouTube replaces
 * those objects when content changes instead of editing them, and a heatmap delivered later arrives
 * through the harvested response, so a result stays valid for its root object and expected id.
 */
const heatmapWalks = new WeakMap<object, Map<string, YoutubeHeatmap | null>>();

function findYoutubeHeatmapOnce(root: unknown, pageId: string | null): YoutubeHeatmap | null {
  if (!root || typeof root !== 'object') return null;
  let byPage = heatmapWalks.get(root);
  if (!byPage) {
    byPage = new Map();
    heatmapWalks.set(root, byPage);
  }
  const key = pageId ?? '';
  const known = byPage.get(key);
  if (known !== undefined) return known;
  const found = findYoutubeHeatmap(root, pageId);
  byPage.set(key, found);
  return found;
}

function heatmapForCurrentPage(playerRaw: unknown, page: ExpectedVideo): YoutubeHeatmap | undefined {
  dropStaleYoutubeHeatmapHarvest(page);
  // Off a watch URL the player's own response names the video, such as a channel's trailer, and only data naming it
  // too may describe it: ytInitialData and a remembered heatmap outlive the video they came with. A cued player, as
  // on a return to the channel, has no response yet; `playerRaw` is then the tab's first video's.
  const expected = page.id || page.strict ? page : { id: youtubeResponseVideoId(livePlayerResponse()), strict: true };
  const pageId = expected.id;
  const win = window as Window & { ytInitialData?: unknown };
  const fromInitial = findYoutubeHeatmapOnce(win.ytInitialData, pageId);
  const initialId = youtubeWatchJsonVideoId(win.ytInitialData);
  if (fromInitial?.segments && youtubeHeatmapHarvestMatchesPage(pageId, initialId) && describesExpected(expected, initialId)) {
    rememberYoutubeHeatmap(fromInitial, pageId || initialId);
    return heatmapPayload(fromInitial);
  }
  const fromPlayer = findYoutubeHeatmapOnce(playerRaw, pageId);
  const playerId = youtubeWatchJsonVideoId(playerRaw) || youtubeResponseVideoId(playerRaw);
  if (fromPlayer?.segments && youtubeHeatmapHarvestMatchesPage(pageId, playerId) && describesExpected(expected, playerId)) {
    rememberYoutubeHeatmap(fromPlayer, pageId || playerId);
    return heatmapPayload(fromPlayer);
  }
  // Later videos' data comes with their navigation. Only the video it names gets it.
  if (pageId && youtubeWatchJsonVideoId(navigatedWatch) === pageId) {
    const fromNavigation = findYoutubeHeatmapOnce(navigatedWatch, pageId);
    if (fromNavigation?.segments) return heatmapPayload(fromNavigation);
  }
  if (
    youtubeHeatmapHarvest?.segments
    && youtubeHeatmapHarvestMatchesPage(pageId, youtubeHeatmapHarvest.videoId)
    && describesExpected(expected, youtubeHeatmapHarvest.videoId)
  ) {
    return heatmapPayload(youtubeHeatmapHarvest);
  }
  return undefined;
}

export function harvestYoutubeHeatmapJson(url: string, data: unknown): void {
  if (!qualifiesHeatmapUrl(url, window.location.href)) return;
  const expected = expectedYoutubeVideo();
  const pageId = expected.id;
  const found = findYoutubeHeatmap(data, pageId);
  if (!found?.segments) return;
  const jsonId = youtubeWatchJsonVideoId(data);
  if (!youtubeHeatmapHarvestMatchesPage(pageId, jsonId) || !describesExpected(expected, jsonId)) return;
  const videoId = pageId || jsonId;
  // Remembered without a video, it would pass for whichever one opens next.
  if (!videoId || !rememberYoutubeHeatmap(found, videoId)) return;
  publishCurrentYoutubeSnapshot();
  notifyYoutubeHarvest();
}

export function harvestYoutubeHeatmapText(url: string, text: string): void {
  if (!qualifiesHeatmapUrl(url, window.location.href)) return;
  if (!text || text.length > 8_000_000 || !/^\s*[\[{]/.test(text)) return;
  if (
    !text.includes('MARKER_TYPE_HEATMAP')
    && !text.includes('HEATSEEKER')
    && !text.includes('heatmapRenderer')
  ) return;
  try {
    harvestYoutubeHeatmapJson(url, JSON.parse(text));
  } catch {
    // Host body was not JSON.
  }
}

function isAuxiliaryYoutubePlayer(el: Element | null): boolean {
  if (!el) return true;
  if (el.id === 'shorts-player' || el.id === 'inline-player' || el.id === 'inline-preview-player') return true;
  return Boolean(el.closest('ytd-shorts, ytd-video-preview, ytd-miniplayer, [hidden]'));
}

type YoutubePlayer = Element & {
  getOption?: (module: string, option: string, params?: Record<string, unknown>) => unknown;
  setOption?: (module: string, option: string, value: Record<string, unknown>) => void;
  loadModule?: (module: string) => void;
  unloadModule?: (module: string) => void;
  toggleSubtitles?: () => void;
  getPlayerResponse?: () => unknown;
  setSize?: (width: number, height: number) => void;
  seekTo?: (time: number, allowSeekAhead: boolean) => void;
  seekToLiveHead?: () => void;
};

/** Hover and inline previews: their player responses never describe the viewer's video. */
function isPreviewYoutubePlayer(el: Element): boolean {
  return el.id === 'inline-player' || el.id === 'inline-preview-player'
    || Boolean(el.closest('ytd-video-preview, ytd-moving-thumbnail-renderer, ytd-inline-playback-player'));
}

function findYoutubePlayer(): YoutubePlayer | null {
  const movie = document.getElementById('movie_player');
  if (movie && !isAuxiliaryYoutubePlayer(movie)) return movie;
  const players = Array.from(document.querySelectorAll('.html5-video-player'));
  // Then the player parked in the miniplayer while it shows, then a hidden watch page or Shorts
  // player; never a preview's.
  return players.find((el) => !isAuxiliaryYoutubePlayer(el))
    || document.querySelector(`${MINIPLAYER_SURFACE} .html5-video-player`)
    || (movie && !isPreviewYoutubePlayer(movie) ? movie : null)
    || players.find((el) => !isPreviewYoutubePlayer(el))
    || null;
}

function publishYoutubeSnapshot(snapshot: Record<string, unknown> | null): void {
  publishHiddenJson(YOUTUBE_SNAPSHOT_SCRIPT_ID, snapshot);
}

function timedtextUrlsFromPerformance(): string[] {
  try {
    return performance.getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => /\/api\/timedtext/i.test(name));
  } catch {
    return [];
  }
}

function youtubeCaptionAuthSources(videoId: string | null): string[] {
  const pageId = expectedYoutubeVideo().id;
  const want = videoId || pageId;
  const urls = [
    ...timedtextUrlsFromPerformance(),
    ...timedtextCache.records().map((item) => item.url),
    ...timedtextAuthUrls
  ];
  const out: string[] = [];
  for (const url of urls.reverse()) {
    if (!timedtextHasPot(url)) continue;
    const id = timedtextVideoId(url);
    if (want && id && id !== want) continue;
    if (pageId && id && id !== pageId) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function publishYoutubeCaptionAuth(): void {
  try {
    if (!youtubeIntegrationEnabled()) {
      publishHiddenJson(YOUTUBE_CAPTION_AUTH_ID, null);
      return;
    }
    const urls = youtubeCaptionAuthSources(expectedYoutubeVideo().id);
    publishHiddenJson(YOUTUBE_CAPTION_AUTH_ID, urls.slice(0, 8));
  } catch {
    // Publishing must never break the host player.
  }
}

export function publishCurrentYoutubeSnapshot(): void {
  try {
    publishYoutubeSnapshot(youtubeIntegrationEnabled() ? readYoutubeSnapshot() : null);
    publishYoutubeCaptionAuth();
  } catch {
    // Publishing must never break the host player.
  }
}

function rememberTimedtextAuthUrl(url: string): void {
  const index = timedtextAuthUrls.indexOf(url);
  if (index >= 0) timedtextAuthUrls.splice(index, 1);
  timedtextAuthUrls.push(url);
  if (timedtextAuthUrls.length > 8) timedtextAuthUrls.shift();
  publishYoutubeCaptionAuth();
}

export function harvestTimedtextJson(url: string, data: unknown): void {
  if (!youtubeIntegrationEnabled() || !isYouTubeHost() || !isAllowedTimedtextUrl(url)) return;
  if (!Array.isArray(youtubeRecord(data)?.events)) return;
  // Native JSON3 is already parsed. Preserve the signed URL without turning
  // the object back into a string just to populate the textual body cache.
  rememberTimedtextAuthUrl(url);
  const record = createTimedtextCacheRecord(url, '');
  if (record) postTimedtextToTop(record);
}

export function cacheTimedtextBody(url: string, body: string): void {
  // String.length is UTF-16 code units. The network read is capped separately
  // by MAX_CAPTION_BYTES (UTF-8 bytes) before decode.
  if (!url || !body || body.length > MAX_TIMEDTEXT_STRING_LENGTH || !/timedtext/i.test(url)) return;
  const record = createTimedtextCacheRecord(url, body);
  if (!record) return;
  const stored = timedtextCache.put(record);
  if (stored === 'unchanged') return;
  if (timedtextHasPot(record.url)) rememberTimedtextAuthUrl(record.url);
  else if (stored === 'stored') publishYoutubeCaptionAuth();
  if (stored === 'stored') postTimedtextToTop(record);
}

function postTimedtextToTop(record: CachedTimedtext): void {
  if (window === window.top) return;
  const target = discoverParentOrigin();
  if (!target) return;
  try {
    if (!isYouTubeHost(new URL(target).hostname)) return;
    window.top?.postMessage({ type: 'theater-everywhere-timedtext-body', record }, target);
  } catch {
    // Cross-origin embeds cannot share the caption cache.
  }
}

function findCachedBody(url: string): string | null {
  return timedtextCache.find(url);
}

export function readCachedTimedtextBody(url: string): string | null {
  return findCachedBody(url);
}

export function readTimedtextCacheUsage(): { retainedStringLength: number; stringBudget: number; tracks: number } {
  return {
    retainedStringLength: timedtextCache.retainedStringLength(),
    stringBudget: TIMEDTEXT_CACHE_STRING_BUDGET,
    tracks: timedtextCache.trackCount()
  };
}

/** Consume the single qualified clone supplied by MAIN. */
export function captureTimedtextResponse(url: string, response: Response): void {
  const finalUrl = (response && response.url) || url;
  if (!finalUrl || !/timedtext/i.test(finalUrl) || !response || !response.ok) return;
  const generation = captionOperation;
  readPageResponseBytes(response, MAX_CAPTION_BYTES, undefined,
    { isCurrent: () => generation === captionOperation && youtubeIntegrationEnabled(), navigationStart: youtubeEvents.navigationStart }).then((buffer) => {
    if (buffer) cacheTimedtextBody(finalUrl, new TextDecoder().decode(buffer));
  }).catch(() => {});
}

let captionOperation = 0;

function invalidateYoutubeCaptions(): void {
  captionOperation += 1;
  timedtextCache.notePageVideo(expectedYoutubeVideo().id);
}

function playerCaptionTracks(player: YoutubePlayer): Record<string, unknown>[] {
  // Without includeAsr the list leaves out auto-generated tracks, and the player ignores a partial ASR track.
  const list = typeof player.getOption === 'function' ? player.getOption('captions', 'tracklist', { includeAsr: true }) : null;
  return Array.isArray(list) ? list.flatMap((value) => {
    const track = youtubeRecord(value);
    return track && typeof track.languageCode === 'string'
      && (track.kind === undefined || typeof track.kind === 'string') ? [track] : [];
  }) : [];
}

function captionTrackFromPlayer(player: YoutubePlayer, request: CaptionTrackRequest): Record<string, unknown> | null {
  return selectCaptionTrackOption(playerCaptionTracks(player), request);
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForCaptionTracklist(player: YoutubePlayer, current: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (current() && Date.now() - started < timeoutMs) {
    try {
      if (typeof player.loadModule === 'function') player.loadModule('captions');
    } catch {
      // Module may already be loaded.
    }
    if (playerCaptionTracks(player).length > 0) return;
    await waitMs(100);
  }
}

function captionRequestIsCurrent(player: YoutubePlayer | null, generation: number): () => boolean {
  if (!player) return () => false;
  const video = player.querySelector('video');
  const currentSrc = video?.currentSrc || '';
  const source = video?.getAttribute('src');
  const sourceObject = video?.srcObject;
  const expected = expectedYoutubeVideo();
  const pageId = expected.id;
  const responseId = typeof player.getPlayerResponse === 'function' ? youtubeResponseVideoId(player.getPlayerResponse()) : null;
  if (!describesExpected(expected, responseId)) return () => false;
  return () => generation === captionOperation
    && youtubeIntegrationEnabled()
    && findYoutubePlayer() === player
    && player.querySelector('video') === video
    && (video?.currentSrc || '') === currentSrc
    && video?.getAttribute('src') === source
    && video?.srcObject === sourceObject
    && expectedYoutubeVideo().id === pageId
    && (typeof player.getPlayerResponse === 'function' ? youtubeResponseVideoId(player.getPlayerResponse()) : null) === responseId;
}

async function ensureYoutubeCaptions(request: CaptionTrackRequest, forceReset = false): Promise<boolean> {
  const generation = ++captionOperation;
  const player = findYoutubePlayer();
  if (!player) return false;
  const current = captionRequestIsCurrent(player, generation);
  const button = player.querySelector<HTMLElement>('.ytp-subtitles-button');
  if (!current()) return false;
  if (forceReset) {
    try {
      if (typeof player.unloadModule === 'function') player.unloadModule('captions');
    } catch {
      // Player may not expose unloadModule.
    }
    disablePlayerCaptions(player, button);
    await waitMs(80);
    if (!current()) return false;
  }
  await waitForCaptionTracklist(player, current);
  if (!current()) return false;
  try {
    const track = captionTrackFromPlayer(player, request);
    if (track && typeof player.setOption === 'function') {
      player.setOption('captions', 'track', track);
      return true;
    }
  } catch {
    // Fall through to the control button.
  }
  if (!current()) return false;
  const alreadyOn = button?.getAttribute('aria-pressed') === 'true';
  if (!alreadyOn && button?.isConnected && player.contains(button)) {
    button.click();
    return true;
  }
  if (!alreadyOn && typeof player.toggleSubtitles === 'function') {
    player.toggleSubtitles();
    return true;
  }
  return alreadyOn;
}

function disablePlayerCaptions(player: YoutubePlayer | null, button: HTMLElement | null): void {
  if (!player?.isConnected || findYoutubePlayer() !== player) return;
  if (button?.isConnected && player.contains(button) && button.getAttribute('aria-pressed') === 'true') {
    button.click();
    return;
  }
  try {
    if (typeof player?.setOption === 'function') player.setOption('captions', 'track', {});
  } catch {
    // Native captions can stay off without this.
  }
}

function disableYoutubeCaptions(): void {
  invalidateYoutubeCaptions();
  const player = findYoutubePlayer();
  disablePlayerCaptions(player, player?.querySelector<HTMLElement>('.ytp-subtitles-button') || null);
}

function waitForCachedBody(url: string, timeoutMs: number): Promise<string | null> {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      const found = findCachedBody(url);
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(null);
        return;
      }
      window.setTimeout(tick, 80);
    };
    tick();
  });
}

export function isAllowedTimedtextUrl(url: string): boolean {
  return isYoutubeTimedtextUrl(url, window.location.href);
}

async function fetchTimedtextDirect(url: string): Promise<string | null> {
  const href = window.location.href;
  const generation = captionOperation;
  const current = () => window.location.href === href && generation === captionOperation && youtubeIntegrationEnabled();
  const candidates: string[] = [];
  const add = (value: string) => {
    if (value && !candidates.includes(value) && isAllowedTimedtextUrl(value)) candidates.push(value);
  };
  const videoId = timedtextVideoId(url) || expectedYoutubeVideo().id;
  const signed = signYoutubeCaptionUrl(url, youtubeCaptionAuthSources(videoId));
  publishYoutubeCaptionAuth();
  add(signed);
  try {
    const parsed = new URL(signed, window.location.href);
    parsed.searchParams.set('fmt', 'json3');
    add(parsed.toString());
  } catch {
    // Keep the original caption URL.
  }
  if (!timedtextHasPot(signed)) return null;
  for (const candidate of candidates.slice(0, 4)) {
    if (!current()) return null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetchPageMedia?.(candidate, { credentials: 'include', signal: controller.signal });
      if (!response) continue;
      const buffer = await readPageResponseBytes(response, MAX_CAPTION_BYTES, controller.signal, { isCurrent: current, navigationStart: youtubeEvents.navigationStart });
      if (!buffer) continue;
      const text = new TextDecoder().decode(buffer);
      if (!text || text.trim().length < 20) continue;
      const start = text.trim().slice(0, 80).toLowerCase();
      if (start.startsWith('<!doctype') || start.startsWith('<html')) continue;
      cacheTimedtextBody(candidate, text);
      return text;
    } catch {
      // Try the next signed caption URL.
    } finally {
      window.clearTimeout(timer);
    }
  }
  return null;
}

export async function fetchTimedtextWithPot(url: string): Promise<string | null> {
  if (!youtubeIntegrationEnabled()) return null;
  const current = captionRequestIsCurrent(findYoutubePlayer(), captionOperation);
  const requestedVideoId = timedtextVideoId(url);
  const cached = findCachedBody(url);
  if (cached) return cached;
  const direct = await fetchTimedtextDirect(url);
  if (direct) return direct;
  const videoId = timedtextVideoId(url) || url;
  const failedAt = lastCaptionMintFailedAt.get(videoId) || 0;
  if (Date.now() - failedAt < 1500) return findCachedBody(url);
  if (captionMintInFlight) {
    await captionMintInFlight;
    const afterWait = findCachedBody(url);
    if (afterWait) return afterWait;
  }

  if (!current()) return findCachedBody(url);
  const expected = expectedYoutubeVideo();
  if (requestedVideoId ? !describesExpected(expected, requestedVideoId) : expected.strict && !expected.id) return null;

  captionMintInFlight = (async () => {
    if (!await ensureYoutubeCaptions(timedtextTrackRequest(url), true)) return null;
    return waitForCachedBody(url, 8000);
  })();

  try {
    const body = await captionMintInFlight;
    if (!body) lastCaptionMintFailedAt.set(videoId, Date.now());
    else lastCaptionMintFailedAt.delete(videoId);
    return body;
  } finally {
    captionMintInFlight = null;
  }
}

function youtubeResponseVideoId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const videoId = youtubeRecord(youtubeRecord(raw)?.videoDetails)?.videoId;
  return typeof videoId === 'string' ? videoId : null;
}

function livePlayerResponse(): unknown {
  try {
    const player = findYoutubePlayer();
    return typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
  } catch {
    return null;
  }
}

function pickYoutubePlayerResponse(expected: ExpectedVideo): unknown {
  const win = window as Window & { ytInitialPlayerResponse?: unknown; ytplayer?: unknown };
  const live = livePlayerResponse();
  const boot = win.ytInitialPlayerResponse || null;
  let config: unknown = null;
  try {
    const args = youtubeRecord(youtubeRecord(youtubeRecord(win.ytplayer)?.config)?.args);
    if (args?.raw_player_response) {
      config = args.raw_player_response;
    } else if (typeof args?.player_response === 'string') {
      config = JSON.parse(args.player_response);
    }
  } catch {
    config = null;
  }
  const pageId = expected.id;
  const candidates = [live, boot, config].filter((item) => item && typeof item === 'object');
  const matching = candidates.find((item) => {
    const videoId = youtubeResponseVideoId(item);
    return videoId && describesExpected(expected, videoId);
  });
  if (matching) return matching;
  // Playlist advances update ?v= before getPlayerResponse(). Returning the
  // previous video here would keep stale storyboards in theater chrome.
  return pageId || expected.strict ? null : (live || boot || config);
}

function usableYoutubeDomTitle(value: string | null): string | null {
  if (!value || /^youtube$/i.test(value)) return null;
  return value;
}

function readYoutubeDomTitle(): string | null {
  const heading = document.querySelector(
    'h1.ytd-watch-metadata yt-formatted-string, h1.ytd-watch-metadata, #title h1, .ytp-title-link'
  );
  const fromHeading = usableYoutubeDomTitle(sanitizeContentTitle(heading?.textContent));
  if (fromHeading) return fromHeading;
  const og = usableYoutubeDomTitle(sanitizeContentTitle(
    document.querySelector('meta[name="title"], meta[property="og:title"]')?.getAttribute('content')
  ));
  if (og) return og;
  return usableYoutubeDomTitle(sanitizeContentTitle(document.title.replace(/\s+-\s+YouTube$/i, '')));
}

/** The watch-next responses MAIN holds: the latest in-app navigation's, then the tab's first page's. */
const watchResponses = () => [navigatedWatch, (window as Window & { ytInitialData?: unknown }).ytInitialData];

/** The response's channel, or every collaborator, completed from the watch-next response for the same video. */
function authorsOf(raw: unknown): { authors?: ContentAuthor[] } {
  const owner = readYoutubeOwner(raw);
  const videoId = youtubeResponseVideoId(raw);
  return owner && videoId ? { authors: youtubeAuthors(owner, videoId, watchResponses()) } : {};
}

export function readYoutubeSnapshot(): Record<string, unknown> | null {
  try {
    const expected = expectedYoutubeVideo();
    const raw = pickYoutubePlayerResponse(expected);
    const metadata = readYoutubePlayerMetadata(raw);
    const heatmap = heatmapForCurrentPage(raw, expected);
    // The watch heading, og:title and document title describe the page, which a parked player is not.
    const domTitle = (!expected.strict && readYoutubeDomTitle()) || undefined;
    if (!metadata) {
      if (!heatmap && !domTitle) return null;
      const videoId = expected.id;
      return {
        ...(videoId ? { videoId: videoId.slice(0, 20) } : {}),
        ...(domTitle ? { title: domTitle } : {}),
        ...(heatmap ? { heatmap } : {})
      };
    }

    const playerVideoId = metadata.videoId || null;
    let markers = findYoutubeChapterMarkers(raw);
    if (markers.length === 0) {
      const win = window as Window & { ytInitialData?: unknown };
      const initialId = youtubeWatchJsonVideoId(win.ytInitialData);
      const wantId = expected.id || playerVideoId;
      // ytInitialData is the page's: a parked player's chapters come from it only when it names that video.
      if (expected.strict ? initialId === wantId : !wantId || !initialId || initialId === wantId) {
        markers = findYoutubeChapterMarkers(win.ytInitialData);
      }
      // ytInitialData describes only the tab's first video; later ones are read from their navigation.
      if (markers.length === 0 && wantId) markers = navigatedChapters.markers(wantId) ?? [];
    }

    return {
      ...metadata,
      ...(metadata.title || domTitle ? { title: metadata.title || domTitle } : {}),
      ...authorsOf(raw),
      markers,
      ...(heatmap ? { heatmap } : {})
    };
  } catch {
    return null;
  }
}

/**
 * Makes YouTube lay its controls out again for the player's size after theater. YouTube sizes the control bar,
 * chapter segments and settings menu from the live player size, but redoes that only when its cached size changes,
 * and it never caches a zero-area size. Theater leaves the player with no height, so a fullscreen toggle there lays
 * the controls out for a size the cache never held; back at the cached size, setSize() (which only re-measures) sees
 * no change. Measured one pixel narrower first, the size changes twice and the controls follow the real size.
 */
function refreshYoutubePlayerLayout(): void {
  // During theater the player has no area and YouTube ignores its size; the refreshes after exit do this.
  if (document.documentElement.classList.contains('theater-everywhere-html-active')) return;
  const player = findYoutubePlayer();
  const host = player instanceof HTMLElement ? player : null;
  if (!player || !host || typeof player.setSize !== 'function') return;
  const width = host.clientWidth;
  const height = host.clientHeight;
  if (width <= 1 || height <= 0) return;

  const { style } = host;
  const hadStyle = host.hasAttribute('style');
  const inlineWidth = style.getPropertyValue('width');
  const inlinePriority = style.getPropertyPriority('width');
  try {
    style.setProperty('width', `${width - 1}px`, 'important');
    player.setSize(width - 1, height);
  } catch {
    // A player without the API keeps its layout.
  } finally {
    if (inlineWidth) style.setProperty('width', inlineWidth, inlinePriority);
    else style.removeProperty('width');
    if (!hadStyle && !host.getAttribute('style')) host.removeAttribute('style');
  }
  try {
    player.setSize(width, height);
  } catch {
    // As above.
  }
}

function youtubeProgressBar(player: YoutubePlayer | null): Element | null {
  return player ? youtubePlayerControl(player, '.ytp-progress-bar') : null;
}

function youtubeWallNow(player: YoutubePlayer | null): number | null {
  const now = Number(youtubeProgressBar(player)?.getAttribute('aria-valuenow'));
  return Number.isFinite(now) ? now : null;
}

function youtubeWallLiveHead(player: YoutubePlayer | null): number | null {
  const max = Number(youtubeProgressBar(player)?.getAttribute('aria-valuemax'));
  return Number.isFinite(max) ? max : null;
}

export function handleYoutubeMediaSeek(detail: { live?: boolean; time?: number }, video: Element | null): boolean {
  const player = findYoutubePlayer();
  try {
    if (detail.live === true) {
      const liveHead = youtubeWallLiveHead(player);
      if (typeof player?.seekTo === 'function' && liveHead != null) {
        player.seekTo(liveHead, true);
      }
      if (typeof player?.seekToLiveHead === 'function') {
        player.seekToLiveHead();
      }
      return true;
    }
    // A live stream without DVR: consume the request, so neither YouTube nor the media element seeks.
    if (video instanceof HTMLVideoElement && seekForbiddenInMain(video)) return true;
    if (typeof detail.time === 'number' && Number.isFinite(detail.time) && typeof player?.seekTo === 'function') {
      const videoEl = video instanceof HTMLVideoElement ? video : null;
      const html5Now = videoEl ? videoEl.currentTime : NaN;
      const wallNow = youtubeWallNow(player);
      const wallMax = youtubeWallLiveHead(player);
      const liveBadge = player ? youtubePlayerControl(player, '.ytp-live-badge') : null;
      const atLiveHead = Boolean(liveBadge?.classList?.contains('ytp-live-badge-is-livehead'));
      const stored = videoEl ? Number(videoEl.dataset.teYtWallOffset) : NaN;
      const ariaBehind = wallMax != null && wallNow != null ? wallMax - wallNow : NaN;
      let offset = NaN;
      if (atLiveHead && wallMax != null && Number.isFinite(html5Now)) {
        offset = wallMax - html5Now;
      } else if (Number.isFinite(ariaBehind) && ariaBehind > 2 && wallNow != null && Number.isFinite(html5Now)) {
        offset = wallNow - html5Now;
      } else if (Number.isFinite(stored)) {
        offset = stored;
      } else if (wallNow != null && Number.isFinite(html5Now)) {
        offset = wallNow - html5Now;
      }
      // Prefer the mapping content already stored. Wall and HTML5 clocks
      // disagree while a DVR seek is in flight.
      if (Number.isFinite(stored) && Number.isFinite(offset) && Math.abs(offset - stored) > 5) {
        offset = stored;
      }
      if (Number.isFinite(offset)) {
        player.seekTo(detail.time + offset, true);
        return true;
      }
    }
  } catch {
    // Watch-page player may not expose live seek helpers.
  }
  return false;
}

/** The probe hook: the current snapshot, also republished for the isolated world's synchronous reads. */
export function probeYoutube(): Record<string, unknown> | null {
  let snapshot: Record<string, unknown> | null = null;
  try {
    snapshot = youtubeIntegrationEnabled() ? readYoutubeSnapshot() : null;
  } catch {
    snapshot = null;
  }
  publishYoutubeSnapshot(snapshot);
  return snapshot;
}

export function installYoutubeMain(pageMedia: NonNullable<typeof fetchPageMedia>): void {
  fetchPageMedia = pageMedia;
  installYouTubeQueueNavigation();
  installYouTubePlaylist();
  installEndScreenChannels(watchResponses);
  installYouTubeAudio();
  timedtextCache.notePageVideo(expectedYoutubeVideo().id);
  window.addEventListener('message', (event: MessageEvent) => {
    if (window !== window.top) return;
    try {
      if (!isYouTubeHost(new URL(event.origin).hostname)) return;
    } catch {
      return;
    }
    const data = youtubeRecord(event.data);
    const record = youtubeRecord(data?.record);
    if (data?.type === 'theater-everywhere-timedtext-body' && typeof record?.body === 'string') {
      if (!isChildFrameMessage(event)) return;
      if (typeof record.url !== 'string' || !isAllowedTimedtextUrl(record.url) || record.body.length > MAX_TIMEDTEXT_STRING_LENGTH) return;
      const cached = createTimedtextCacheRecord(record.url, record.body);
      if (!cached) return;
      if (!cached.body) { rememberTimedtextAuthUrl(cached.url); return; }
      const stored = timedtextCache.put(cached);
      if (stored === 'unchanged') return;
      if (timedtextHasPot(cached.url)) rememberTimedtextAuthUrl(cached.url);
      else if (stored === 'stored') publishYoutubeCaptionAuth();
    }
  });

  ['yt-navigate-start', 'yt-navigate-finish', 'yt-page-data-updated', 'yt-player-updated'].forEach((name) => {
    window.addEventListener(name, invalidateYoutubeCaptions);
    document.addEventListener(name, invalidateYoutubeCaptions);
  });
  document.addEventListener('loadstart', (event) => {
    if (event.target === findYoutubePlayer()?.querySelector('video')) invalidateYoutubeCaptions();
  }, true);

  // In-app navigation hands over the page data it fetched; YouTube streams that get_watch body, so no harvest sees it.
  // Captured, so the chapters, the channels and the heatmap are known before the publishes below read them.
  document.addEventListener('yt-navigate-finish', (event) => {
    const pageData = youtubeRecord((event as CustomEvent<unknown>).detail)?.response;
    navigatedChapters.remember(navigationChapters(pageData));
    // Only a watch page's response replaces it, so a miniplayer keeps its video's while the tab browses.
    const response = youtubeRecord(pageData)?.response;
    if (youtubeWatchJsonVideoId(response)) navigatedWatch = response;
  }, true);
  ['yt-navigate-finish', 'yt-page-data-updated', 'yt-player-updated'].forEach((name) => {
    window.addEventListener(name, publishCurrentYoutubeSnapshot);
    document.addEventListener(name, publishCurrentYoutubeSnapshot);
  });
  [0, 300, 1000, 2500].forEach((ms) => {
    window.setTimeout(publishCurrentYoutubeSnapshot, ms);
  });

  window.addEventListener('theater-everywhere-youtube-captions', (event: Event) => {
    const request = parseYoutubeCaptions((event as CustomEvent<unknown>).detail);
    if (!request) return;
    const { requestId } = request;
    const respond = (ok: boolean) => {
      window.dispatchEvent(new CustomEvent('theater-everywhere-youtube-captions-result', {
        detail: { requestId, ok }
      }));
    };
    try {
      if (!youtubeIntegrationEnabled()) {
        if (!request.enabled) invalidateYoutubeCaptions();
        respond(false);
        return;
      }
      if (request.enabled) {
        void ensureYoutubeCaptions({
          languageCode: request.language ?? null,
          kind: request.kind ?? null,
          translationCode: request.translation ?? null,
          name: null
        }, true).then(respond, () => respond(false));
        return;
      } else {
        disableYoutubeCaptions();
      }
      respond(true);
    } catch {
      respond(false);
    }
  });

  window.addEventListener('theater-everywhere-host-layout-refresh', () => {
    refreshYoutubePlayerLayout();
  });
}
