import {
  applyAccentColorPreset,
  DEFAULT_ACCENT_COLOR,
  resolveAccentColorPreset,
  type AccentColorPreset
} from '../accentTheme';
import { CAPTION_DEFAULT_LINE_HEIGHT, raisedCaptionBandMin } from '../media-features/caption-dock';
import { stepLevel } from '../step-level';
import { t } from './messages';
import { PICTURE_ALIGNS, type PictureAlign } from './picture-align-settings';

export { applyAccentColorPreset, DEFAULT_ACCENT_COLOR, resolveAccentColorPreset };
export type { AccentColorPreset };
export {
  DEFAULT_PICTURE_ALIGN, DEFAULT_RAISE_ONLY_WITH_SUBTITLES, PICTURE_ALIGN_STORAGE_KEY, PICTURE_ALIGNS,
  RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY, resolvePictureAlign, resolveRaiseOnlyWithSubtitles
} from './picture-align-settings';
export type { PictureAlign } from './picture-align-settings';

export const VIDEO_FIT_STORAGE_KEY = 'videoFitMode';
export const VIDEO_FIT_MODES = ['contain', 'cover', 'fill'] as const;
export type VideoFitMode = (typeof VIDEO_FIT_MODES)[number];
export const DEFAULT_VIDEO_FIT: VideoFitMode = 'contain';

export function resolveVideoFitMode(value: unknown): VideoFitMode {
  return typeof value === 'string' && VIDEO_FIT_MODES.includes(value as VideoFitMode)
    ? value as VideoFitMode
    : DEFAULT_VIDEO_FIT;
}

export const VIDEO_FIT_LABEL_KEYS: Record<VideoFitMode, string> = {
  contain: 'videoFitContain',
  cover: 'videoFitCover',
  fill: 'videoFitFill'
};

/** One fit mode down or up, held at the ends; the cycle shortcut wraps on its own. */
export function stepVideoFitMode(mode: VideoFitMode, direction: 1 | -1): VideoFitMode {
  return stepLevel(VIDEO_FIT_MODES, mode, direction);
}

export function videoFitLabel(mode: VideoFitMode): string {
  return t(VIDEO_FIT_LABEL_KEYS[mode]);
}

/** One layout down or up in the options page's order, held at the ends; the cycle shortcut flips on its own. */
export function stepPictureAlign(align: PictureAlign, direction: 1 | -1): PictureAlign {
  return stepLevel(PICTURE_ALIGNS, align, direction);
}

export type PicturePositionOptions = {
  raiseOnlyWithSubtitles?: boolean;
  subtitlesOn?: boolean;
  /** The position written for the last measured video, kept while the next one has no size yet. */
  lastPosition?: string;
};

/** Raised stays the saved choice. This only decides where the picture sits right now. */
export function effectivePictureAlign(
  align: PictureAlign,
  raiseOnlyWithSubtitles: boolean,
  subtitlesOn: boolean
): PictureAlign {
  if (align === 'top' && raiseOnlyWithSubtitles && !subtitlesOn) return 'center';
  return align;
}

export type PictureFrame = {
  videoWidth: number;
  videoHeight: number;
  viewportWidth: number;
  viewportHeight: number;
};

/** Height of the horizontal bar under a fitted picture. Unknown sizes report no measurable band. */
export function horizontalLetterboxPx(frame: PictureFrame): number {
  const { videoWidth, videoHeight, viewportWidth, viewportHeight } = frame;
  if (!(videoWidth > 0 && videoHeight > 0 && viewportWidth > 0 && viewportHeight > 0)) return 0;
  const fittedHeight = viewportWidth * videoHeight / videoWidth;
  return Math.max(0, viewportHeight - fittedHeight);
}

/** Distances from the right and bottom edges of the video box to the visible picture. */
export type PictureEdgeInsets = { end: number; bottom: number };

/** Share of the vertical letterbox above the picture for an `object-position`: 0 at the top, 0.5 centered. */
export function pictureTopShare(position: string): number {
  if (position.includes('top')) return 0;
  const vertical = position.trim().split(/\s+/).pop() ?? '';
  return vertical.endsWith('%') ? Number.parseFloat(vertical) / 100 : 0.5;
}

/**
 * Where the fitted picture ends inside its video box, matching the box's `object-fit`
 * and the vertical part of `object-position`. Fill, Stretch and unknown sizes
 * reach the box edges, so the rect is the box.
 */
export function pictureEdgeInsets(frame: PictureFrame, fit: VideoFitMode, position: string): PictureEdgeInsets {
  const { videoWidth, videoHeight, viewportWidth: width, viewportHeight: height } = frame;
  if (fit !== 'contain' || !(videoWidth > 0 && videoHeight > 0 && width > 0 && height > 0)) return { end: 0, bottom: 0 };
  const scale = Math.min(width / videoWidth, height / videoHeight);
  const slackX = Math.max(0, width - videoWidth * scale);
  const slackY = Math.max(0, height - videoHeight * scale);
  return { end: slackX / 2, bottom: slackY * (1 - pictureTopShare(position)) };
}

/**
 * Widest picture Raised lifts all the way to the top. Raised is made for a 16:9 picture over a short
 * caption bar; the margin over 16:9 (1.78) keeps 1.85:1 and 1.9:1 (DCI) pictures there.
 */
export const RAISED_MAX_ASPECT = 1.95;

/**
 * Share of the letterbox Raised leaves above the picture. Up to RAISED_MAX_ASPECT the picture sits at the top.
 * A wider one (2:1, 2.35:1, 2.39:1) rises only until two caption rows fit below it, so a tall letterbox
 * stays split around the picture, and a short one still gives captions the whole bar.
 */
export function raisedTopShare(frame: PictureFrame): number {
  const { videoWidth, videoHeight } = frame;
  const letterbox = horizontalLetterboxPx(frame);
  if (letterbox <= 0 || videoWidth / videoHeight <= RAISED_MAX_ASPECT) return 0;
  const below = Math.min(letterbox, Math.max(letterbox / 2, raisedCaptionBandMin(2 * CAPTION_DEFAULT_LINE_HEIGHT)));
  return 1 - below / letterbox;
}

/**
 * A fitted picture leaves a usable bar when the viewport is taller than the video
 * by at least one caption line plus its padding and edge gap. A sliver stays
 * centered. Unknown sizes keep the stored Raised choice until measured.
 */
export function pictureHasLetterbox(frame: PictureFrame): boolean {
  const { videoWidth, videoHeight, viewportWidth, viewportHeight } = frame;
  if (!(videoWidth > 0 && videoHeight > 0 && viewportWidth > 0 && viewportHeight > 0)) return true;
  return horizontalLetterboxPx(frame) >= raisedCaptionBandMin();
}

/**
 * The bar under the picture that Raised captions sit in: the whole letterbox under a raised picture, or the
 * part a wide picture leaves below it. 0 when captions rest as in Centered: another layout or fit, Raised
 * waiting for subtitles, an unmeasured frame, or a bar too short for one row.
 */
export function raisedCaptionBand(
  fit: VideoFitMode,
  align: PictureAlign,
  frame: PictureFrame,
  options?: PicturePositionOptions
): number {
  if (fit !== 'contain') return 0;
  if (effectivePictureAlign(align, options?.raiseOnlyWithSubtitles === true, options?.subtitlesOn === true) !== 'top') return 0;
  const band = pictureEdgeInsets(frame, fit, objectPositionForPicture(fit, align, frame, options)).bottom;
  return band >= raisedCaptionBandMin() ? band : 0;
}

/**
 * Letterbox alignment inside a full-viewport video box. Fill, stretch and a window without a bottom bar
 * stay centered. While the video's size is unknown (between sources), Raised keeps `lastPosition`, or the
 * top before the first measurement.
 */
export function objectPositionForPicture(
  fit: VideoFitMode,
  align: PictureAlign,
  frame?: PictureFrame,
  options?: PicturePositionOptions
): string {
  const effective = effectivePictureAlign(
    align,
    options?.raiseOnlyWithSubtitles === true,
    options?.subtitlesOn === true
  );
  if (fit !== 'contain' || effective !== 'top') return 'center center';
  if (!frame) return 'center top';
  if (!(frame.videoWidth > 0 && frame.videoHeight > 0)) return options?.lastPosition || 'center top';
  if (!pictureHasLetterbox(frame)) return 'center center';
  const share = raisedTopShare(frame);
  if (share >= 0.5) return 'center center';
  return share > 0 ? `center ${Math.round(share * 1000) / 10}%` : 'center top';
}
