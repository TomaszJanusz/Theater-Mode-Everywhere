import { isUnboundedDuration } from '../../media-duration';
import type { MediaSeekDetail } from '../../protocol/media-seek';

import {
  decodeTwitchDvrState,
  encodeTwitchDvrState,
  parseLiveDuration,
  parseTwitchDvrContent,
  planTwitchDvrSeek,
  TWITCH_DVR_DATASET,
  twitchDvrClock,
  twitchDvrMatchesMedia,
  twitchDvrPhase,
  type TwitchDvrContent,
  type TwitchDvrPhase,
  type TwitchDvrState
} from './dvr';
import { reactPropsAbove, twitchLoadedChannel, twitchLoadedVideo, twitchMediaPlayer, twitchShowsAd, type TwitchMediaPlayer } from './media-player';

/**
 * MAIN world. Reads Twitch's rewind state on player events, publishes it on the video for the isolated timeline, and
 * performs the theater's seeks through Twitch's own `dvrSeek`, which reloads between the live stream and its recording.
 */

/** Measured depths above the controls (9) and the seekbar (11) on twitch.tv, 2026-12, with room for wrappers. */
const MAX_PROPS_DEPTH = 20;
/**
 * The live edge moves with real time. A republished sample replaces the last one only when it disagrees with the
 * last one advanced to now by more than this, so steady playback writes the attribute only when the phase changes.
 */
const RESAMPLE_DRIFT_SECONDS = 2;

type DvrSeek = (target: number, liveDuration: number) => unknown;
type Controls = { content: TwitchDvrContent; dvrSeek: DvrSeek };
type Reading = { content: TwitchDvrContent; dvrSeek: DvrSeek; phase: TwitchDvrPhase | null; loadedVideo: string | null; liveEnd: number | null };

const playerOf = (video: HTMLVideoElement): Element | null => video.closest('.video-player');

/** The player controls' props: the content Twitch plays and its playback context, which seeks across loads. */
function readControls(video: HTMLVideoElement): Controls | null {
  const element = playerOf(video)?.querySelector('[data-a-target="player-controls"]');
  if (!element) return null;
  const props = reactPropsAbove(element, MAX_PROPS_DEPTH, candidate => 'videoPlaybackContext' in candidate && 'playerPublicPropsContext' in candidate);
  const publicProps = props?.playerPublicPropsContext as { content?: unknown } | null | undefined;
  const playback = props?.videoPlaybackContext as { dvrSeek?: unknown } | null | undefined;
  const content = parseTwitchDvrContent(publicProps?.content);
  const dvrSeek = playback?.dvrSeek;
  if (!content || typeof dvrSeek !== 'function') return null;
  return { content, dvrSeek: (target, liveDuration) => (dvrSeek as DvrSeek).call(playback, target, liveDuration) };
}

/** Twitch's seekbar `liveDuration`: the live edge in stream time. The seekbar exists only on rewind-capable streams. */
function readSeekbarLiveEnd(video: HTMLVideoElement): number | null {
  const element = playerOf(video)?.querySelector('[data-a-target="player-controls"] [data-a-target="player-seekbar"]');
  if (!element) return null;
  const props = reactPropsAbove(element, MAX_PROPS_DEPTH, candidate => 'liveDuration' in candidate);
  return parseLiveDuration(props?.liveDuration);
}

function publishedState(video: HTMLVideoElement): TwitchDvrState | null {
  return decodeTwitchDvrState(video.dataset[TWITCH_DVR_DATASET]);
}

/**
 * Recording id -> channel, learned while the channel plays live. Rewound, neither the player nor the content names the
 * channel any more, and automatic entry must still tie the recording to the page's channel.
 */
const recordingChannels = new Map<string, string>();
const MAX_RECORDING_CHANNELS = 16;

function rememberRecordingChannel(content: TwitchDvrContent, channel: string | null): void {
  if (!channel || recordingChannels.get(content.dvrVideoId) === channel) return;
  recordingChannels.delete(content.dvrVideoId);
  recordingChannels.set(content.dvrVideoId, channel);
  if (recordingChannels.size > MAX_RECORDING_CHANNELS) recordingChannels.delete(recordingChannels.keys().next().value as string);
}

function read(video: HTMLVideoElement, now: number): Reading | null {
  const controls = readControls(video);
  const player = controls && twitchMediaPlayer(video);
  if (!controls || !player) return null;
  const loadedVideo = twitchLoadedVideo(player);
  const loadedChannel = twitchLoadedChannel(player);
  const phase = twitchDvrPhase(controls.content, { video: loadedVideo, channel: loadedChannel });
  if (phase === 'live') rememberRecordingChannel(controls.content, loadedChannel);
  const liveEnd = sampleLiveEnd(video, phase === 'live' ? player : null, controls.content.dvrVideoId, now);
  return { content: controls.content, dvrSeek: controls.dvrSeek, phase, loadedVideo, liveEnd };
}

/**
 * The live edge now. Twitch's seekbar is the source. Only without it does the live load's `getStartOffset() +
 * currentTime` stand in, and only while the element plays an unbounded live load: the player can name the live playlist
 * while the element still plays the recording, or keep a previous broadcast's offset, and either would over-read the
 * edge. Both sources can lag (Twitch resets the live load to 0 when it pauses it or tears it down for a rewind) but
 * neither leads, so the highest of the reading and this stream's last sample, advanced to now, is the edge.
 */
function sampleLiveEnd(video: HTMLVideoElement, liveLoad: TwitchMediaPlayer | null, dvrVideoId: string, now: number): number | null {
  let end = readSeekbarLiveEnd(video) ?? liveLoadEnd(video, liveLoad) ?? 0;
  const previous = publishedState(video);
  if (previous?.dvrVideoId === dvrVideoId) end = Math.max(end, previous.liveEnd + Math.max(0, (now - previous.sampledAt) / 1000));
  return parseLiveDuration(end);
}

function liveLoadEnd(video: HTMLVideoElement, liveLoad: TwitchMediaPlayer | null): number | null {
  if (!isUnboundedDuration(video.duration)) return null;
  const start = liveLoad?.getStartOffset?.();
  const position = video.currentTime;
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || !Number.isFinite(position) || position <= 0) return null;
  return start + position;
}

function sameSample(previous: TwitchDvrState | null, next: TwitchDvrState): boolean {
  if (!previous || previous.dvrVideoId !== next.dvrVideoId || previous.phase !== next.phase) return false;
  const advanced = previous.liveEnd + (next.sampledAt - previous.sampledAt) / 1000;
  return Math.abs(advanced - next.liveEnd) <= RESAMPLE_DRIFT_SECONDS;
}

/**
 * A `dvrSeek` that switches loads (live to the recording or back) reloads the element for a second or more. Seeks
 * meanwhile (a scrubber press and its release, a drag, repeated arrow keys) would land on the old load or on none, so
 * only the latest waits and runs once the new load plays; the switch is given up after this long.
 */
const SWITCH_TIMEOUT_MS = 8_000;
/** A replayed seek this close to where the switch landed (the release of the press that started it) is already done. */
const SETTLED_SEEK_SECONDS = 1;

type SeekRequest = { live: true } | { time: number };
/** `dvrVideoId` binds the switch to its stream: another channel's load never runs a seek queued for this one. */
type Switch = { dvrVideoId: string; from: TwitchDvrPhase; until: number; next: SeekRequest | null };
const switches = new WeakMap<HTMLVideoElement, Switch>();

/**
 * Republish the video's rewind state. A stream without rewind, or Twitch internals that are missing or changed, remove
 * it, which leaves today's live and VOD behavior. While the player is between loads of the same stream (phase unknown)
 * the last state stays: the isolated side already refuses it until the media agrees. Another stream, or another
 * recording loaded before Twitch's props follow, drops it.
 */
export function publishTwitchDvr(video: HTMLVideoElement, now = Date.now()): void {
  const reading = read(video, now);
  const previous = publishedState(video);
  if (!reading) {
    switches.delete(video);
    if (video.dataset[TWITCH_DVR_DATASET] !== undefined) delete video.dataset[TWITCH_DVR_DATASET];
    return;
  }
  if (reading.phase === null || reading.liveEnd === null) {
    const otherRecording = reading.loadedVideo !== null && reading.loadedVideo !== reading.content.dvrVideoId;
    if (previous && (otherRecording || previous.dvrVideoId !== reading.content.dvrVideoId)) {
      switches.delete(video);
      delete video.dataset[TWITCH_DVR_DATASET];
    }
    return;
  }
  const next: TwitchDvrState = { dvrVideoId: reading.content.dvrVideoId, phase: reading.phase, liveEnd: reading.liveEnd, sampledAt: now };
  if (!sameSample(previous, next)) video.dataset[TWITCH_DVR_DATASET] = encodeTwitchDvrState(next);
  finishSwitch(video, next, now);
}

/**
 * A switch is over once the other load plays and the media agrees; the seek that waited for it runs then. A switch
 * that outlived its timeout (Twitch refused it, or another stream took over) runs nothing.
 */
function finishSwitch(video: HTMLVideoElement, state: TwitchDvrState, now: number): void {
  const pending = switches.get(video);
  if (!pending) return;
  if (pending.dvrVideoId !== state.dvrVideoId || now >= pending.until) {
    switches.delete(video);
    return;
  }
  if (state.phase === pending.from || !twitchDvrMatchesMedia(state, video.duration)) return;
  switches.delete(video);
  const request = pending.next;
  const landed = twitchDvrClock(state, video, now);
  if (request && !('time' in request && landed !== null && Math.abs(request.time - landed) <= SETTLED_SEEK_SECONDS)) {
    seek(video, request, now);
  }
}

function seek(video: HTMLVideoElement, request: SeekRequest, now: number): void {
  const pending = switches.get(video);
  if (pending && now < pending.until) {
    pending.next = request;
    return;
  }
  switches.delete(video);
  const reading = read(video, now);
  if (!reading?.phase || reading.liveEnd === null || twitchShowsAd(video)) return;
  const plan = planTwitchDvrSeek(reading.phase, reading.liveEnd, request);
  if (plan.kind === 'none') return;
  const switching = plan.kind === 'live' || reading.phase === 'live';
  try {
    if (plan.kind === 'live') reading.dvrSeek(plan.liveDuration, plan.liveDuration);
    else reading.dvrSeek(plan.target, plan.liveDuration);
  } catch {
    // A changed Twitch build: the seek is lost, the stream plays on.
    return;
  }
  // Twitch may switch synchronously (its events then already republished), or start loading later.
  if (switching && publishedState(video)?.phase === reading.phase) {
    switches.set(video, { dvrVideoId: reading.content.dvrVideoId, from: reading.phase, until: now + SWITCH_TIMEOUT_MS, next: null });
  }
}

/**
 * The MAIN seek hook. A video that carries a rewind state owns its theater seeks, which are in stream time: they never
 * fall through to `currentTime`, which on the live load counts from another origin. A request Twitch cannot take now
 * (an ad, props gone) is dropped, as Twitch's own seekbar drops it.
 */
export function handleTwitchDvrSeek(detail: MediaSeekDetail, video: Element | null): boolean {
  if (!(video instanceof HTMLVideoElement) || video.dataset[TWITCH_DVR_DATASET] === undefined) return false;
  if (detail.live !== true && detail.time === undefined) return false;
  const now = Date.now();
  const request: SeekRequest = detail.live === true ? { live: true } : { time: detail.time as number };
  // This request supersedes one waiting for a reload; republishing may find the reload done and run it.
  const pending = switches.get(video);
  const waiting = pending !== undefined && now < pending.until;
  if (waiting) pending.next = request;
  publishTwitchDvr(video, now);
  if (!waiting) seek(video, request, now);
  return true;
}

/**
 * The live channel whose recording the video plays rewound, or null: the content's channel, else the one this tab saw
 * play the same recording live.
 */
export function twitchRewoundChannel(video: HTMLVideoElement): string | null {
  const reading = read(video, Date.now());
  if (reading?.phase !== 'rewound') return null;
  return reading.content.channel ?? recordingChannels.get(reading.content.dvrVideoId) ?? null;
}

/** Events that start, end or reshape a load. Steady playback (`timeupdate`) never reads React props. */
const REPUBLISH_EVENTS = ['loadstart', 'loadedmetadata', 'durationchange', 'playing', 'pause', 'seeked', 'emptied'] as const;
/**
 * On a cold page Twitch can mount its controls and seekbar after the load's last such event, which would leave the bar
 * locked until the next pause. A load that publishes no state therefore retries on this many `timeupdate`s (about ten
 * seconds), once per load, and stops at the first state.
 */
const COLD_RETRY_TIMEUPDATES = 40;
/** Retries left for the video's current load; 0 once spent or once it published. */
const coldRetries = new WeakMap<HTMLVideoElement, number>();

export function installTwitchDvr(): void {
  // Media events do not bubble; capture on the document reaches the player's video however Twitch mounts it, and runs
  // before the theater's own listeners on the element, so they read the state of the load that fired the event.
  const onMedia = (event: Event) => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || !video.closest('[data-a-target="video-ref"]')) return;
    publishTwitchDvr(video);
    if (video.dataset[TWITCH_DVR_DATASET] !== undefined) coldRetries.set(video, 0);
    else if (event.type === 'loadstart' || !coldRetries.has(video)) coldRetries.set(video, COLD_RETRY_TIMEUPDATES);
  };
  const onTimeUpdate = (event: Event) => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement)) return;
    const left = coldRetries.get(video);
    if (!left) return;
    publishTwitchDvr(video);
    coldRetries.set(video, video.dataset[TWITCH_DVR_DATASET] === undefined ? left - 1 : 0);
  };
  for (const type of REPUBLISH_EVENTS) document.addEventListener(type, onMedia, true);
  document.addEventListener('timeupdate', onTimeUpdate, true);
}
