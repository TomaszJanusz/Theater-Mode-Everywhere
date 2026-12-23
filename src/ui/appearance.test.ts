import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { raisedCaptionRestBottom } from '../media-features/caption-dock';
import { DEFAULT_PICTURE_ALIGN, DEFAULT_RAISE_ONLY_WITH_SUBTITLES, effectivePictureAlign, horizontalLetterboxPx, objectPositionForPicture, pictureEdgeInsets, pictureHasLetterbox, pictureTopShare, raisedCaptionBand, resolvePictureAlign, resolveRaiseOnlyWithSubtitles, stepPictureAlign, type PictureFrame } from './appearance';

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

  // Room for the two caption rows Raised always allows: two 37.8px lines, padding and the edge gap.
  const twoRows = 95.6;
  const frameOf = (videoWidth: number, videoHeight: number, viewportWidth: number, viewportHeight: number): PictureFrame =>
    ({ videoWidth, videoHeight, viewportWidth, viewportHeight });

  it('lifts a picture wider than 16:9 only until two caption rows fit below it', () => {
    // A 2.35:1 clip in a 16:9 window: raised all the way, it would leave a 174px bar below and none above.
    const scope = frameOf(854, 364, 1280, 720);
    assert.equal(objectPositionForPicture('contain', 'top', scope), 'center 45.2%');
    assert.ok(Math.abs(raisedCaptionBand('contain', 'top', scope) - twoRows) < 0.1);
    // A tall letterbox is split evenly once each half holds both rows.
    assert.equal(objectPositionForPicture('contain', 'top', frameOf(2350, 1000, 1920, 1200)), 'center center');
    assert.equal(Math.round(raisedCaptionBand('contain', 'top', frameOf(2350, 1000, 1920, 1200))), 191);
    // Full-screen 2:1 and 2.2:1 in a 720p window keep both rows clear of the picture.
    for (const frame of [frameOf(2000, 1000, 1920, 1080), frameOf(2200, 1000, 1280, 720), frameOf(2390, 1000, 1920, 969)]) {
      assert.ok(raisedCaptionBand('contain', 'top', frame) >= twoRows - 0.1, JSON.stringify(frame));
      assert.notEqual(objectPositionForPicture('contain', 'top', frame), 'center center');
    }
    assert.equal(raisedCaptionBand('contain', 'center', scope), 0);
    assert.equal(raisedCaptionBand('contain', 'top', scope, { raiseOnlyWithSubtitles: true, subtitlesOn: false }), 0);
    assert.equal(objectPositionForPicture('contain', 'top', scope, { raiseOnlyWithSubtitles: true, subtitlesOn: false }), 'center center');
    assert.equal(raisedCaptionBand('cover', 'top', scope), 0);
  });

  it('gives a wide picture the whole bar when the letterbox is short, so the cut-off has no jump while its letterbox is under two rows', () => {
    // 2.35:1 in windows whose letterbox holds fewer than two rows: raised as before, the bar all below.
    for (const frame of [frameOf(2350, 1000, 1366, 657), frameOf(2350, 1000, 1536, 730)]) {
      assert.equal(objectPositionForPicture('contain', 'top', frame), 'center top');
      assert.ok(Math.abs(raisedCaptionBand('contain', 'top', frame) - horizontalLetterboxPx(frame)) < 0.01);
    }
    const atLimit = frameOf(1950, 1000, 1920, 1080);
    const past = frameOf(1951, 1000, 1920, 1080);
    assert.equal(objectPositionForPicture('contain', 'top', atLimit), 'center top');
    assert.ok(Math.abs(raisedCaptionBand('contain', 'top', atLimit) - raisedCaptionBand('contain', 'top', past)) < 1);
  });

  it('keeps 16:9, 1.85:1, 1.9:1 and taller pictures at the top, even over a tall letterbox', () => {
    for (const viewport of [[1920, 1200], [1600, 1200]] as const) {
      for (const [videoWidth, videoHeight] of [[1920, 1080], [1998, 1080], [4096, 2160], [1920, 1012]] as const) {
        const frame = frameOf(videoWidth, videoHeight, viewport[0], viewport[1]);
        assert.equal(objectPositionForPicture('contain', 'top', frame), 'center top', JSON.stringify(frame));
        assert.ok(Math.abs(raisedCaptionBand('contain', 'top', frame) - horizontalLetterboxPx(frame)) < 0.01);
      }
    }
  });

  it('leaves room for two rows at the chosen subtitle size', () => {
    const scope = frameOf(854, 364, 1280, 720);
    const letterbox = horizontalLetterboxPx(scope);
    for (const captionScale of [0.5, 1, 1.5, 2, 3, 4]) {
      // Two rows of the scaled 37.8px line, their 12px padding and the 8px edge gap; never more than the letterbox.
      const rows = 2 * 37.8 * captionScale + 20;
      const band = raisedCaptionBand('contain', 'top', scope, { captionScale });
      assert.ok(band >= Math.min(letterbox, rows) - 0.2, `${captionScale}: ${band}px for ${rows}px of rows`);
    }
    assert.equal(objectPositionForPicture('contain', 'top', scope, { captionScale: 2 }), 'center 1.8%');
    assert.equal(objectPositionForPicture('contain', 'top', scope, { captionScale: 3 }), 'center top');
    assert.equal(objectPositionForPicture('contain', 'top', scope, { captionScale: 0.5 }), 'center center');
  });

  it('reads the share of the letterbox above the picture from a position', () => {
    assert.equal(pictureTopShare('center top'), 0);
    assert.equal(pictureTopShare('center center'), 0.5);
    assert.equal(pictureTopShare('center 45.2%'), 0.452);
    assert.equal(pictureTopShare(''), 0.5);
    assert.deepEqual(pictureEdgeInsets(frameOf(1920, 800, 900, 600), 'contain', 'center 20%'), { end: 0, bottom: 180 });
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
