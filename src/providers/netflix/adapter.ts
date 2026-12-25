import { sanitizeContentTitle } from '../../media-features/content-title';
import type {
  CaptionActivationResult,
  CaptionTrack,
  MediaCapabilities,
  MediaFeaturesAdapter,
  PreviewSource,
  PreviewFrame
} from '../../media-features/types';

import { NetflixAudioClient, type AudioRecoveryClock } from './audio-client';
import {
  NETFLIX_ACK_EVENT,
  NETFLIX_CAPTION_EVENT,
  captionRequestDetail,
  parseNetflixCaptionAck,
  readPublishedSnapshot,
  selectableTextTracks,
  selectCaptionTarget,
  type NetflixSnapshot,
  type NetflixTextTrack
} from './page';
import { NETFLIX_PREVIEW_EVENT, NETFLIX_PREVIEW_ID, parseNetflixPreviewFrame } from './preview';
import { netflixWatchId } from './session';


function toCaptionTrack(track: NetflixTextTrack): CaptionTrack {
  return {
    id: `netflix:${track.id}`,
    language: track.language,
    label: track.label,
    kind: track.kind,
    source: 'netflix',
    delivery: 'host'
  };
}

function bareTrackId(id: string): string {
  return id.startsWith('netflix:') ? id.slice('netflix:'.length) : id;
}

const NETFLIX_CAPTION_ACK_TIMEOUT_MS = 750;

type NetflixCaptionTarget = Pick<Window, 'addEventListener' | 'removeEventListener' | 'dispatchEvent' | 'setTimeout' | 'clearTimeout'>;

export function netflixCaptionRequestId(): string {
  return `te-nf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Isolated content and the page MAIN world cannot share a mutable object on
 * CustomEvent.detail. Firefox denies that crossing. Both sides pass a JSON string.
 */
export function requestNetflixHostCaption(
  trackId: string | null,
  target: NetflixCaptionTarget = window,
  timeoutMs = NETFLIX_CAPTION_ACK_TIMEOUT_MS,
  videoId?: string
): Promise<boolean> {
  const requestId = netflixCaptionRequestId();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      target.removeEventListener(NETFLIX_ACK_EVENT, onAck);
      target.clearTimeout(timer);
      resolve(ok);
    };
    const onAck = (event: Event) => {
      const ack = parseNetflixCaptionAck((event as CustomEvent<unknown>).detail);
      if (!ack || ack.requestId !== requestId) return;
      finish(ack.ok);
    };
    const timer = target.setTimeout(() => finish(false), timeoutMs);
    target.addEventListener(NETFLIX_ACK_EVENT, onAck);
    target.dispatchEvent(new CustomEvent(NETFLIX_CAPTION_EVENT, {
      detail: captionRequestDetail({ requestId, trackId, videoId })
    }));
  });
}

export class NetflixAdapter implements MediaFeaturesAdapter {
  private previewVideoId: string | null = null;
  private previewCache = new Map<number, PreviewFrame>();
  /** The track shown in the menu because Netflix already had it on; TME never requested it. */
  private mirrored: { videoId: string | undefined; trackId: string } | null = null;
  private resetting = false;
  private readonly audio: NetflixAudioClient;
  constructor(video: HTMLVideoElement | null = null, clock?: AudioRecoveryClock) { this.audio = new NetflixAudioClient(video, clock); }
  private read(): NetflixSnapshot | null {
    const snapshot = readPublishedSnapshot();
    const watchId = typeof window === 'undefined' ? null : netflixWatchId(window.location?.pathname || '');
    return watchId && snapshot?.videoId !== watchId ? null : snapshot;
  }

  mediaId(): string | null {
    return this.read()?.videoId || null;
  }

  getTitle(): string | null {
    return sanitizeContentTitle(this.read()?.title) || null;
  }

  getSubtitle(): string | null {
    const snapshot = this.read();
    return snapshot?.title ? sanitizeContentTitle(snapshot.subtitle) : null;
  }

  async probe(): Promise<MediaCapabilities> {
    const snapshot = this.read();
    const tracks = snapshot?.captions === false ? [] : selectableTextTracks(snapshot?.tracks || []);
    return { captions: tracks.length > 0, chapters: false, previews: snapshot?.previews === true };
  }

  async listCaptionTracks(): Promise<CaptionTrack[]> {
    const snapshot = this.read();
    if (snapshot?.captions === false) return [];
    return selectableTextTracks(snapshot?.tracks || []).map(toCaptionTrack);
  }

  /**
   * Netflix's own selection for this title. Its off track, one the menu does not list, or a forced-narrative track
   * (Netflix selects one of those when the viewer has subtitles off) is none.
   */
  hostCaptionTrack(): string | null {
    const snapshot = this.read();
    const selected = selectCaptionTarget(snapshot?.tracks || [], snapshot?.selectedTrackId ?? null);
    return selected && !selected.none && !selected.forced ? toCaptionTrack(selected).id : null;
  }

  /**
   * Netflix applies a selection itself and may remember it, so only a change is sent. A track Netflix already shows
   * is mirrored without a request; Off is not sent when the player merely resets or a mirrored track goes away.
   */
  async activateCaptionTrack(id: string | null): Promise<CaptionActivationResult> {
    const snapshot = this.read();
    if (id != null) {
      if (snapshot?.captions === false) return { status: 'failed', delivery: 'none', cues: [] };
      const target = selectCaptionTarget(snapshot?.tracks || [], bareTrackId(id));
      if (!target || target.none) return { status: 'failed', delivery: 'none', cues: [] };
      const shown = target.id === snapshot?.selectedTrackId;
      this.mirrored = shown ? { videoId: snapshot?.videoId, trackId: target.id } : null;
      if (!shown && !await this.request(target.id, snapshot?.videoId)) return { status: 'failed', delivery: 'none', cues: [] };
      return { status: 'active', delivery: 'host', cues: [] };
    }
    const { mirrored } = this;
    this.mirrored = null;
    const gone = mirrored && (snapshot?.videoId !== mirrored.videoId || !selectCaptionTarget(snapshot?.tracks || [], mirrored.trackId));
    if (!this.resetting && !gone && !await this.request(null, snapshot?.videoId)) return { status: 'failed', delivery: 'none', cues: [] };
    return { status: 'off', delivery: 'none', cues: [] };
  }

  private async request(trackId: string | null, videoId: string | undefined): Promise<boolean> {
    try {
      return await requestNetflixHostCaption(trackId, window, NETFLIX_CAPTION_ACK_TIMEOUT_MS, videoId);
    } catch {
      return false;
    }
  }

  listAudioTracks() { return this.audio.list(); }
  selectAudioTrack(id: string, mediaId: string | null) { return this.audio.select(id, mediaId); }
  observeAudioTracks(onChange: () => void) { return this.audio.observe(onChange); }

  getChapters(): Promise<never[]> {
    return Promise.resolve([]);
  }

  async getPreviewSource(): Promise<PreviewSource> {
    return this.read()?.previews ? { kind: 'sprite', provider: 'netflix' } : { kind: 'none', reason: 'unsupported' };
  }

  getPreviewFrame(time: number, duration: number): PreviewFrame | null {
    const snapshot = this.read();
    if (!snapshot?.previews || !snapshot.videoId || !Number.isFinite(time) || time < 0) return null;
    if (this.previewVideoId !== snapshot.videoId) {
      this.previewCache.clear();
      this.previewVideoId = snapshot.videoId;
    }
    const target = Math.max(0, Math.floor(Math.min(time, duration || time) / 5) * 5);
    const cached = this.previewCache.get(target);
    if (cached) return cached;
    // The host returns an already decoded JPEG synchronously; only JSON strings
    // cross worlds, and no manifest, license, or subtitle download is requested.
    window.dispatchEvent(new CustomEvent(NETFLIX_PREVIEW_EVENT, { detail: JSON.stringify({ videoId: snapshot.videoId, time: target }) }));
    const frame = parseNetflixPreviewFrame(document.getElementById(NETFLIX_PREVIEW_ID)?.textContent, snapshot.videoId, target);
    if (frame) {
      this.previewCache.set(target, frame);
      if (this.previewCache.size > 24) this.previewCache.delete(this.previewCache.keys().next().value!);
    }
    return frame;
  }

  async reload(): Promise<void> {
    this.read();
  }

  invalidate(): void {
    this.mirrored = null;
    // The controller clears captions in the same turn as a reset. That Off is not the viewer's.
    this.resetting = true;
    queueMicrotask(() => { this.resetting = false; });
    this.previewVideoId = null;
    this.previewCache.clear();
    this.audio.invalidate();
  }

  dispose(): void {
    this.previewVideoId = null;
    this.previewCache.clear();
    this.audio.dispose();
  }
}
