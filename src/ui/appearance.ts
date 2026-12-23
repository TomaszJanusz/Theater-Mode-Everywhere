import {
  applyAccentColorPreset,
  DEFAULT_ACCENT_COLOR,
  resolveAccentColorPreset,
  type AccentColorPreset
} from '../accentTheme';
import { raisedCaptionBandMin } from '../media-features/caption-dock';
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

/**
 * Where the fitted picture ends inside its video box, matching the box's `object-fit`
 * and the vertical keyword of `object-position`. Fill, Stretch and unknown sizes
 * reach the box edges, so the rect is the box.
 */
export function pictureEdgeInsets(frame: PictureFrame, fit: VideoFitMode, position: string): PictureEdgeInsets {
  const { videoWidth, videoHeight, viewportWidth: width, viewportHeight: height } = frame;
  if (fit !== 'contain' || !(videoWidth > 0 && videoHeight > 0 && width > 0 && height > 0)) return { end: 0, bottom: 0 };
  const scale = Math.min(width / videoWidth, height / videoHeight);
  const slackX = Math.max(0, width - videoWidth * scale);
  const slackY = Math.max(0, height - videoHeight * scale);
  return { end: slackX / 2, bottom: position.includes('top') ? slackY : slackY / 2 };
}

/**
 * Widest picture Raised lifts. Raised is made for a 16:9 picture over a short caption bar; a wider one
 * (2:1, 2.35:1, 2.39:1) would leave a tall bar below, with the captions far from the picture, so it
 * stays centered. The margin over 16:9 (1.78) keeps 1.85:1 and 1.9:1 (DCI) pictures raised.
 */
export const RAISED_MAX_ASPECT = 1.95;

/** The picture is no wider than Raised lifts. Unknown sizes keep the stored Raised choice until measured. */
export function pictureFitsRaised(frame: PictureFrame): boolean {
  const { videoWidth, videoHeight } = frame;
  if (!(videoWidth > 0 && videoHeight > 0)) return true;
  return videoWidth / videoHeight <= RAISED_MAX_ASPECT;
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
 * The bar under the picture that Raised captions sit in. A raised picture has the whole letterbox below it;
 * a picture too wide to raise stays centered and its captions take the lower half instead of covering it.
 * 0 when captions rest as in Centered: another layout or fit, Raised waiting for subtitles, an unmeasured
 * frame, or a bar too short for one row.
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
 * Letterbox alignment inside a full-viewport video box. Fill, stretch, a window without a bottom bar
 * and a picture wider than Raised lifts stay centered.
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
  if (fit === 'contain' && effective === 'top' && (!frame || (pictureHasLetterbox(frame) && pictureFitsRaised(frame)))) return 'center top';
  return 'center center';
}
