import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { raisedCaptionRestBottom } from '../media-features/caption-dock';
import { DEFAULT_PICTURE_ALIGN, DEFAULT_RAISE_ONLY_WITH_SUBTITLES, effectivePictureAlign, horizontalLetterboxPx, objectPositionForPicture, pictureEdgeInsets, pictureFitsRaised, pictureHasLetterbox, raisedCaptionBand, resolvePictureAlign, resolveRaiseOnlyWithSubtitles, stepPictureAlign, type PictureFrame } from './appearance';

const widescreen: PictureFrame = { videoWidth: 1920, videoHeight: 1080, viewportWidth: 1920, viewportHeight: 1200 };
const matched: PictureFrame = { videoWidth: 1920, videoHeight: 1080, viewportWidth: 1920, viewportHeight: 1080 };
const ultrawide: PictureFrame = { videoWidth: 1920, videoHeight: 1080, viewportWidth: 2560, viewportHeight: 1080 };

describe('picture edge insets', () => {
  it('splits a letterbox evenly when centered and puts all of it below a raised picture', () => {
    assert.deepEqual(pictureEdgeInsets(widescreen, 'contain', 'center center'), { end: 0, bottom: 60 });
    assert.deepEqual(pictureEdgeInsets(widescreen, 'contain', 'center top'), { end: 0, bottom: 120 });
  });

  it('measures pillarbox bars at the end edge and leaves a matched frame flush', () => {
    assert.deepEqual(pictureEdgeInsets(ultrawide, 'contain', 'center center'), { end: 320, bottom: 0 });
    assert.deepEqual(pictureEdgeInsets(ultrawide, 'contain', 'center top'), { end: 320, bottom: 0 });
    assert.deepEqual(pictureEdgeInsets(matched, 'contain', 'center top'), { end: 0, bottom: 0 });
  });

  it('treats Fill, Stretch and unmeasured media as the whole box', () => {
    assert.deepEqual(pictureEdgeInsets(widescreen, 'cover', 'center center'), { end: 0, bottom: 0 });
    assert.deepEqual(pictureEdgeInsets(widescreen, 'fill', 'center top'), { end: 0, bottom: 0 });
    assert.deepEqual(pictureEdgeInsets({ ...widescreen, videoWidth: 0 }, 'contain', 'center top'), { end: 0, bottom: 0 });
  });
});

describe('picture align', () => {
  it('steps from Centered to Raised and holds at both ends instead of wrapping', () => {
    assert.equal(stepPictureAlign('center', 1), 'top');
    assert.equal(stepPictureAlign('top', 1), 'top');
    assert.equal(stepPictureAlign('top', -1), 'center');
    assert.equal(stepPictureAlign('center', -1), 'center');
  });

  it('raises a fitted picture and keeps every other fit centered', () => {
    assert.equal(objectPositionForPicture('contain', 'top'), 'center top');
    assert.equal(objectPositionForPicture('contain', 'center'), 'center center');
    assert.equal(objectPositionForPicture('cover', 'top'), 'center center');
    assert.equal(objectPositionForPicture('fill', 'top'), 'center center');
  });

  it('falls back to centered when a raised picture has no bottom bar', () => {
    assert.equal(horizontalLetterboxPx(widescreen), 120);
    assert.equal(horizontalLetterboxPx(matched), 0);
    assert.equal(horizontalLetterboxPx(ultrawide), 0);
    assert.equal(pictureHasLetterbox(widescreen), true);
    assert.equal(pictureHasLetterbox(matched), false);
    assert.equal(pictureHasLetterbox(ultrawide), false);
    assert.equal(objectPositionForPicture('contain', 'top', widescreen), 'center top');
    assert.equal(objectPositionForPicture('contain', 'top', matched), 'center center');
    assert.equal(objectPositionForPicture('contain', 'top', ultrawide), 'center center');
    assert.equal(objectPositionForPicture('contain', 'center', widescreen), 'center center');
    assert.equal(objectPositionForPicture('cover', 'top', widescreen), 'center center');
    const unknown: PictureFrame = {
      videoWidth: 0,
      videoHeight: 0,
      viewportWidth: 1920,
      viewportHeight: 1080
    };
    assert.equal(objectPositionForPicture('contain', 'top', unknown), 'center top');
    assert.equal(horizontalLetterboxPx(unknown), 0);
    assert.equal(raisedCaptionBand('contain', 'top', unknown), 0);
    assert.equal(raisedCaptionBand('contain', 'top', widescreen), 120);
    assert.equal(raisedCaptionBand('contain', 'center', widescreen), 0);
    const sliver: PictureFrame = { videoWidth: 1920, videoHeight: 1080, viewportWidth: 1920, viewportHeight: 1082 };
    assert.equal(horizontalLetterboxPx(sliver), 2);
    assert.equal(pictureHasLetterbox(sliver), false);
    assert.equal(objectPositionForPicture('contain', 'top', sliver), 'center center');
    assert.equal(raisedCaptionBand('contain', 'top', sliver), 0);
  });

  it('keeps a picture wider than 16:9 centered, with Raised captions in the bar under it', () => {
    // A 2.35:1 clip in a 16:9 window: raised, it would leave a 174px bar below and none above.
    const scope: PictureFrame = { videoWidth: 854, videoHeight: 364, viewportWidth: 1280, viewportHeight: 720 };
    assert.equal(pictureFitsRaised(scope), false);
    assert.equal(objectPositionForPicture('contain', 'top', scope), 'center center');
    assert.equal(Math.round(raisedCaptionBand('contain', 'top', scope)), 87);
    assert.equal(raisedCaptionBand('contain', 'center', scope), 0);
    assert.equal(raisedCaptionBand('contain', 'top', scope, { raiseOnlyWithSubtitles: true, subtitlesOn: false }), 0);
    assert.equal(raisedCaptionBand('cover', 'top', scope), 0);
    // The lower half of a short window's bar cannot hold a row: captions rest as in Centered.
    assert.equal(raisedCaptionBand('contain', 'top', { ...scope, viewportWidth: 640, viewportHeight: 360 }), 0);
  });

  it('still raises 16:9, 1.85:1 and 1.9:1 pictures and taller ones', () => {
    const window1610 = { viewportWidth: 1920, viewportHeight: 1200 };
    for (const [videoWidth, videoHeight] of [[1920, 1080], [1998, 1080], [4096, 2160], [1920, 1012]] as const) {
      const frame = { videoWidth, videoHeight, ...window1610 };
      assert.equal(pictureFitsRaised(frame), true, `${videoWidth}x${videoHeight}`);
      assert.equal(objectPositionForPicture('contain', 'top', frame), 'center top');
      assert.equal(raisedCaptionBand('contain', 'top', frame), horizontalLetterboxPx(frame));
    }
    for (const [videoWidth, videoHeight] of [[2000, 1000], [1920, 804], [1920, 800]] as const) {
      assert.equal(pictureFitsRaised({ videoWidth, videoHeight, ...window1610 }), false, `${videoWidth}x${videoHeight}`);
    }
    assert.equal(pictureFitsRaised({ videoWidth: 1080, videoHeight: 1920, ...window1610 }), true);
    assert.equal(pictureFitsRaised({ videoWidth: 0, videoHeight: 0, ...window1610 }), true);
  });

  it('measures the band beside a 150px vertical tab column', () => {
    const sidebar = 150;
    const content: PictureFrame = {
      videoWidth: 1920,
      videoHeight: 1080,
      viewportWidth: 1512 - sidebar,
      viewportHeight: 900
    };
    const besideTabs = horizontalLetterboxPx(content);
    const fullWindow = horizontalLetterboxPx({ ...content, viewportWidth: 1512 });
    assert.ok(besideTabs > fullWindow);
    assert.equal(Math.round(besideTabs), 134);
    assert.equal(raisedCaptionRestBottom(besideTabs, 88, content.viewportHeight), 23);
    assert.equal(raisedCaptionRestBottom(horizontalLetterboxPx(widescreen), 88, widescreen.viewportHeight), 16);
  });

  it('raises as soon as one default caption line, padding and edge gap fit', () => {
    // 800px of 16:9 video is 450px tall; the remaining height becomes the bottom band.
    const frame = { ...widescreen, viewportWidth: 800 };
    for (const [band, expected] of [[57.7, false], [57.8, true], [57.9, true]] as const) {
      const measured = { ...frame, viewportHeight: 450 + band };
      const position = objectPositionForPicture('contain', 'top', measured);
      assert.equal(pictureHasLetterbox(measured), expected, `${band}px band`);
      assert.equal(position, expected ? 'center top' : 'center center');
      assert.equal(raisedCaptionBand('contain', 'top', measured) > 0, expected);
      assert.equal(raisedCaptionBand('contain', 'center', measured), 0);
      assert.equal(objectPositionForPicture('contain', 'center', measured), 'center center');
      assert.equal(objectPositionForPicture('cover', 'top', measured), 'center center');
      assert.equal(objectPositionForPicture('fill', 'top', measured), 'center center');
      assert.equal(objectPositionForPicture('contain', 'top', measured, {
        raiseOnlyWithSubtitles: true, subtitlesOn: false
      }), 'center center');
      assert.equal(objectPositionForPicture('contain', 'top', measured, {
        raiseOnlyWithSubtitles: true, subtitlesOn: true
      }), position);
    }
  });

  it('keeps unknown frames raised without treating them as a measured caption band', () => {
    for (const dimension of ['videoWidth', 'videoHeight', 'viewportWidth', 'viewportHeight'] as const) {
      const frame = { ...widescreen, [dimension]: 0 };
      assert.equal(pictureHasLetterbox(frame), true);
      assert.equal(objectPositionForPicture('contain', 'top', frame), 'center top');
      assert.equal(raisedCaptionBand('contain', 'top', frame), 0);
    }
  });

  it('keeps a raised picture centered until subtitles are on', () => {
    const held = { raiseOnlyWithSubtitles: true, subtitlesOn: false };
    const shown = { raiseOnlyWithSubtitles: true, subtitlesOn: true };
    assert.equal(effectivePictureAlign('top', true, false), 'center');
    assert.equal(effectivePictureAlign('top', true, true), 'top');
    assert.equal(effectivePictureAlign('top', false, false), 'top');
    assert.equal(effectivePictureAlign('center', true, true), 'center');
    assert.equal(objectPositionForPicture('contain', 'top', widescreen, held), 'center center');
    assert.equal(objectPositionForPicture('contain', 'top', widescreen, shown), 'center top');
    assert.equal(objectPositionForPicture('contain', 'top', widescreen, { raiseOnlyWithSubtitles: false, subtitlesOn: false }), 'center top');
    assert.equal(objectPositionForPicture('contain', 'center', widescreen, shown), 'center center');
    assert.equal(objectPositionForPicture('cover', 'top', widescreen, shown), 'center center');
    assert.equal(objectPositionForPicture('contain', 'top', undefined, held), 'center center');
    assert.equal(objectPositionForPicture('contain', 'top', undefined, shown), 'center top');
    const sliver: PictureFrame = { videoWidth: 1920, videoHeight: 1080, viewportWidth: 1920, viewportHeight: 1082 };
    assert.equal(objectPositionForPicture('contain', 'top', sliver, shown), 'center center');
    assert.equal(resolveRaiseOnlyWithSubtitles(true), true);
    assert.equal(resolveRaiseOnlyWithSubtitles(false), false);
    assert.equal(resolveRaiseOnlyWithSubtitles(undefined), true);
    assert.equal(resolveRaiseOnlyWithSubtitles('false'), true);
  });

  it('defaults a fresh install to Raised only with subtitles and keeps saved choices', () => {
    assert.equal(DEFAULT_PICTURE_ALIGN, 'top');
    assert.equal(DEFAULT_RAISE_ONLY_WITH_SUBTITLES, true);
    assert.equal(resolvePictureAlign(undefined), 'top');
    assert.equal(resolvePictureAlign('nope'), 'top');
    assert.equal(resolvePictureAlign('center'), 'center');
    assert.equal(resolvePictureAlign('top'), 'top');
  });
});
