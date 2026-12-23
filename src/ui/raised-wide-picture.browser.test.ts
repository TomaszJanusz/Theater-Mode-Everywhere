import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Page } from 'playwright';

import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { bootPlayer, enterTheater } from '../test-utils/player-boot';
import { testEngines } from '../test-utils/test-engines';
import { canvasVideoFixture, serveFixture } from '../test-utils/video-fixtures';

const browsers = sharedEngineBrowsers();
const FIXTURE = canvasVideoFixture({ title: 'Raised wide picture' });

/** Resizes the fixture's canvas; its capture stream then plays at that size and the video reports `resize`. */
async function setPictureSize(page: Page, width: number, height: number): Promise<void> {
  await page.evaluate(([w, h]) => {
    // Chromium exposes the source canvas on the track, Firefox on the stream.
    const stream = document.querySelector('video')!.srcObject as MediaStream & { canvas?: HTMLCanvasElement };
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { canvas?: HTMLCanvasElement };
    const canvas = track.canvas ?? stream.canvas;
    if (!canvas) throw new Error('the fixture stream has no source canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.fillRect(0, 0, w, h);
  }, [width, height]);
  await page.waitForFunction(([w, h]) => {
    const video = document.querySelector('video')!;
    return video.videoWidth === w && video.videoHeight === h;
  }, [width, height]);
}

/** The settled layout: the picture's position and whether captions use the bar under it. */
function waitForLayout(page: Page, position: string, captionsInBand: boolean): Promise<unknown> {
  return page.waitForFunction(([expected, band]) => {
    const root = document.documentElement;
    return document.querySelector('video')!.style.getPropertyValue('object-position') === expected
      && root.classList.contains('theater-everywhere-picture-top') === band;
  }, [position, captionsInBand] as const);
}

describe('Raised layout with a picture wider than 16:9', () => {
  for (const engine of testEngines()) {
    it(`centers a wide picture, raises 16:9 again after the switch, and restores on exit in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 900 } })).newPage();
      await serveFixture(page, FIXTURE, 'http://raised-wide.test/');
      await bootPlayer(page, { settings: { pictureAlign: 'top', raiseOnlyWithSubtitles: false, videoFitMode: 'contain' } });
      await page.waitForFunction(() => {
        const video = document.querySelector('video');
        return Boolean(video && video.readyState >= 2 && video.videoWidth === 1280);
      });
      await enterTheater(page);
      await waitForLayout(page, 'center top', true);
      // A 2.35:1 programme after a 16:9 one, as after an ad or a format switch: same element, new size.
      await setPictureSize(page, 1280, 544);
      await waitForLayout(page, 'center center', true);
      await setPictureSize(page, 1280, 720);
      await waitForLayout(page, 'center top', true);
      await setPictureSize(page, 1280, 544);
      await waitForLayout(page, 'center center', true);
      await page.locator('.close-btn').dispatchEvent('click');
      await page.waitForFunction(() => !document.documentElement.classList.contains('theater-everywhere-html-active'));
      const restored = await page.evaluate(() => ({
        position: document.querySelector('video')!.style.getPropertyValue('object-position'),
        band: document.documentElement.classList.contains('theater-everywhere-picture-top')
      }));
      assert.deepEqual(restored, { position: '', band: false });
    });
  }
});
