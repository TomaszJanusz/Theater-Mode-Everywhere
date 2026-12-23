import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Page } from 'playwright';

import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { bootPlayer, enterTheater } from '../test-utils/player-boot';
import { testEngines } from '../test-utils/test-engines';
import { canvasVideoFixture, serveFixture } from '../test-utils/video-fixtures';

import { objectPositionForPicture } from './appearance';

const browsers = sharedEngineBrowsers();
const LIGHT_FIXTURE = canvasVideoFixture({ title: 'Raised wide picture' });
/** Each fixture names its video, so page callbacks reach it in the light DOM or a shadow root alike. */
const FIXTURES = {
  'light DOM': LIGHT_FIXTURE.replace('</body>', '<script>window.fixtureVideo = document.querySelector("video");</script></body>'),
  // The same player inside an open shadow root: its media events stay in the shadow tree.
  'open shadow root': LIGHT_FIXTURE.replace('</body>', `<script>
    const shadowHost = document.createElement('div');
    document.body.prepend(shadowHost);
    const moved = document.querySelector('video');
    moved.style.cssText = 'width:960px;height:540px';
    shadowHost.attachShadow({ mode: 'open' }).append(moved);
    moved.play();
    window.fixtureVideo = moved;
  </script></body>`)
};
type FixtureWindow = { fixtureVideo: HTMLVideoElement };

/** Resizes the fixture's canvas; its capture stream then plays at that size and the video reports `resize`. */
async function setPictureSize(page: Page, width: number, height: number): Promise<void> {
  await page.evaluate(([w, h]) => {
    // Chromium exposes the source canvas on the track, Firefox on the stream.
    const stream = (window as unknown as FixtureWindow).fixtureVideo.srcObject as MediaStream & { canvas?: HTMLCanvasElement };
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { canvas?: HTMLCanvasElement };
    const canvas = track.canvas ?? stream.canvas;
    if (!canvas) throw new Error('the fixture stream has no source canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.fillRect(0, 0, w, h);
  }, [width, height]);
  await page.waitForFunction(([w, h]) => {
    const video = (window as unknown as FixtureWindow).fixtureVideo;
    return video.videoWidth === w && video.videoHeight === h;
  }, [width, height]);
}

/** The settled layout: the picture's position and whether captions use the bar under it. */
function waitForLayout(page: Page, position: string, captionsInBand: boolean): Promise<unknown> {
  return page.waitForFunction(([expected, band]) => {
    const root = document.documentElement;
    return (window as unknown as FixtureWindow).fixtureVideo.style.getPropertyValue('object-position') === expected
      && root.classList.contains('theater-everywhere-picture-top') === band;
  }, [position, captionsInBand] as const);
}

/** The position the layout rule gives a 2:1 picture in the 1280x800 window at a subtitle size. */
const wide = (captionScale: number) => objectPositionForPicture('contain', 'top',
  { videoWidth: 1280, videoHeight: 640, viewportWidth: 1280, viewportHeight: 800 }, { captionScale });

describe('Raised layout with a picture wider than 16:9', () => {
  for (const engine of testEngines()) {
    for (const [placement, fixture] of Object.entries(FIXTURES)) {
      it(`follows size, subtitle size and layout changes of a wide picture, and restores on exit (${placement}, ${engine})`, { timeout: 60_000 }, async t => {
        // The 2:1 picture leaves 160px: more than two rows need at 100%, less than at 200%.
        assert.match(wide(1), /^center \d+(\.\d)?%$/);
        const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 800 } })).newPage();
        await serveFixture(page, fixture, 'http://raised-wide.test/');
        await bootPlayer(page, { settings: { pictureAlign: 'top', raiseOnlyWithSubtitles: false, videoFitMode: 'contain' } });
        await page.waitForFunction(() => {
          const video = (window as unknown as FixtureWindow).fixtureVideo;
          return video.readyState >= 2 && video.videoWidth === 1280;
        });
        await enterTheater(page);
        await waitForLayout(page, 'center top', true);
        // A 2:1 programme after a 16:9 one, as after an ad or a format switch: same element, new size.
        await setPictureSize(page, 1280, 640);
        await waitForLayout(page, wide(1), true);
        await setPictureSize(page, 1280, 720);
        await waitForLayout(page, 'center top', true);
        await setPictureSize(page, 1280, 640);
        await waitForLayout(page, wide(1), true);
        // Larger subtitles need more room below: 150% lifts the picture further, 200% to the top.
        await page.keyboard.press('+');
        await waitForLayout(page, wide(1.5), true);
        await page.keyboard.press('+');
        await waitForLayout(page, 'center top', true);
        await page.keyboard.press('-');
        await page.keyboard.press('-');
        await waitForLayout(page, wide(1), true);
        // Between sources the video has no size: the picture keeps its place instead of sliding up and back,
        // and a layout switch still applies at once.
        const positionsBetweenSources = await page.evaluate(async () => {
          const video = (window as unknown as FixtureWindow).fixtureVideo;
          const seen: string[] = [];
          const observer = new MutationObserver(() => { seen.push(video.style.getPropertyValue('object-position')); });
          observer.observe(video, { attributes: true, attributeFilter: ['style'] });
          const stream = video.srcObject;
          const emptied = new Promise(resolve => video.addEventListener('emptied', resolve, { once: true }));
          video.srcObject = null;
          await emptied;
          // The layout answers `emptied` in the next frame; three frames cover its read and write.
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
          observer.disconnect();
          (window as unknown as { heldStream: MediaProvider | null }).heldStream = stream;
          return seen;
        });
        assert.ok(!positionsBetweenSources.includes('center top'), JSON.stringify(positionsBetweenSources));
        await page.keyboard.press('Shift+L');
        await waitForLayout(page, 'center center', false);
        await page.keyboard.press('Shift+L');
        await waitForLayout(page, wide(1), true);
        await page.evaluate(async () => {
          const video = (window as unknown as FixtureWindow).fixtureVideo;
          video.srcObject = (window as unknown as { heldStream: MediaProvider | null }).heldStream;
          await video.play();
        });
        await waitForLayout(page, wide(1), true);
        await page.locator('.close-btn').dispatchEvent('click');
        await page.waitForFunction(() => !document.documentElement.classList.contains('theater-everywhere-html-active'));
        const restored = await page.evaluate(() => ({
          position: (window as unknown as FixtureWindow).fixtureVideo.style.getPropertyValue('object-position'),
          rootPosition: document.documentElement.style.getPropertyValue('--theater-object-position'),
          band: document.documentElement.classList.contains('theater-everywhere-picture-top')
        }));
        assert.deepEqual(restored, { position: '', rootPosition: '', band: false });
      });
    }

    it(`does not carry a measured size into a later session or to a replacement video (${engine})`, { timeout: 60_000 }, async t => {
      const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 800 } })).newPage();
      await serveFixture(page, FIXTURES['light DOM'], 'http://raised-wide.test/');
      // The theater toggle ignores presses for 200 ms; run that latch on the fake clock.
      await page.clock.install();
      await bootPlayer(page, { settings: { pictureAlign: 'top', raiseOnlyWithSubtitles: false, videoFitMode: 'contain' } });
      await page.waitForFunction(() => (window as unknown as FixtureWindow).fixtureVideo.videoWidth === 1280);
      await enterTheater(page);
      await setPictureSize(page, 1280, 640);
      await waitForLayout(page, wide(1), true);
      // A new session on the same element, before its next source has a size, starts from the stored choice.
      await page.keyboard.press('Escape');
      await page.clock.runFor(300);
      await page.evaluate(async () => {
        const video = (window as unknown as FixtureWindow).fixtureVideo;
        (window as unknown as { heldStream: MediaProvider | null }).heldStream = video.srcObject;
        const emptied = new Promise(resolve => video.addEventListener('emptied', resolve, { once: true }));
        video.srcObject = null;
        await emptied;
      });
      await enterTheater(page);
      await waitForLayout(page, 'center top', false);
      await page.evaluate(async () => {
        const video = (window as unknown as FixtureWindow).fixtureVideo;
        video.srcObject = (window as unknown as { heldStream: MediaProvider | null }).heldStream;
        await video.play();
      });
      await waitForLayout(page, wide(1), true);
      // The host swaps in another, still empty video: it gets no size from the one it replaces.
      await page.evaluate(() => {
        const spare = document.createElement('video');
        spare.id = 'spare';
        spare.muted = true;
        document.body.append(spare);
        (window as unknown as FixtureWindow).fixtureVideo.remove();
        (window as unknown as FixtureWindow).fixtureVideo = spare;
      });
      await waitForLayout(page, 'center top', false);
    });
  }
});
