import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { it } from 'node:test';

import { chromium, firefox, type Page } from 'playwright';

import { bundleModules } from '../../test-utils/player-boot';
import { sharedTestBrowser } from '../../test-utils/test-browser';
import { testEngines } from '../../test-utils/test-engines';

const bundle = bundleModules([
  "export { harvestYoutubeHeatmapJson, installYoutubeMain } from './providers/youtube/player-main';",
  "export { fetchPageMedia } from './platform/page-fetch';"
], 'HeatmapTest');

const LANDING = 'landing0000';
const VIDEO = 'heatmap0001';
const OTHER = 'heatmap0002';
const PLAIN = 'noheatmap00';
/** A cued player: YouTube gives it no response until it plays. */
const CUED = '';

/** A watch-next response (synthetic, in YouTube's shape); without `intensity` the video has no Most Replayed data. */
const watchNext = (video: string, intensity?: number) => ({
  currentVideoEndpoint: { watchEndpoint: { videoId: video } },
  ...(intensity === undefined ? {} : {
    frameworkUpdates: { entityBatchUpdate: { mutations: [{ payload: { macroMarkersListEntity: {
      externalVideoId: video,
      markersList: { markerType: 'MARKER_TYPE_HEATMAP', markers: [0, 1000, 2000].map(startMillis => ({
        startMillis: String(startMillis), durationMillis: '1000', intensityScoreNormalized: intensity
      })) }
    } } }] } }
  })
});

/** A tab opened directly on the landing video, whose heatmap ytInitialData carries; the page's globals keep naming it. */
async function setup(page: Page): Promise<void> {
  await page.route('https://www.youtube.com/**', route => route.fulfill({
    status: 200, contentType: 'text/html',
    body: '<!doctype html><ytd-app><div id="movie_player"><video class="html5-main-video"></video></div></ytd-app>'
  }));
  await page.goto(`https://www.youtube.com/watch?v=${LANDING}`);
  await page.addScriptTag({ content: `${bundle}\nwindow.HeatmapTest = HeatmapTest;` });
  await page.evaluate(`(() => {
    window.ytInitialData = ${JSON.stringify(watchNext(LANDING, 0.1))};
    window.playing = '${LANDING}';
    const response = videoId => ({ videoDetails: { videoId, lengthSeconds: '3' } });
    window.ytInitialPlayerResponse = response('${LANDING}');
    document.getElementById('movie_player').getPlayerResponse = () => window.playing ? response(window.playing) : null;
    window.HeatmapTest.installYoutubeMain(window.HeatmapTest.fetchPageMedia);
  })()`);
}

/** The URL and the player move to another video without a page load. */
const open = (page: Page, path: string, video: string): Promise<void> => page.evaluate(([url, id]) => {
  history.pushState(null, '', url);
  (window as unknown as { playing: string }).playing = id;
}, [path, video]);

/** One of YouTube's events, dispatched on ytd-app; returns the intensities published on that same event. */
const published = (page: Page, name: string, detail: unknown): Promise<number[]> => page.evaluate(([type, data]) => {
  document.querySelector('ytd-app')?.dispatchEvent(new CustomEvent(type as string, { bubbles: true, composed: true, detail: data }));
  const snapshot = document.getElementById('theater-everywhere-youtube-snapshot')?.textContent || '{}';
  const { heatmap } = JSON.parse(snapshot) as { heatmap?: { segments?: Array<{ intensity: number }> } };
  return (heatmap?.segments ?? []).map(segment => segment.intensity);
}, [name, detail]);

/** YouTube's completion event with the page data it fetched. */
const finish = (page: Page, response: unknown): Promise<number[]> =>
  published(page, 'yt-navigate-finish', { response: { page: 'watch', response } });

for (const engine of testEngines()) {
  const type = { chromium, firefox }[engine];
  const browser = sharedTestBrowser(type);
  const withPage = (name: string, body: (page: Page) => Promise<void>) => it(`${engine}: ${name}`, { timeout: 30_000 }, async t => {
    if (!existsSync(type.executablePath())) { t.skip('Browser not installed'); return; }
    const page = await (await browser.newContext(t)).newPage();
    await setup(page);
    await body(page);
  });

  withPage('an in-app navigation brings the new video\'s heatmap', async page => {
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(VIDEO, 0.5)), [0.5, 0.5, 0.5]);
    await open(page, `/watch?v=${OTHER}`, OTHER);
    assert.deepEqual(await finish(page, watchNext(OTHER, 0.9)), [0.9, 0.9, 0.9]);
  });

  withPage('a response for another video is not this video\'s heatmap', async page => {
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(OTHER, 0.9)), [], 'a late response names a video the page has left');
    assert.deepEqual(await finish(page, watchNext(VIDEO, 0.5)), [0.5, 0.5, 0.5]);
  });

  withPage('a video without a heatmap does not keep the previous one\'s', async page => {
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(VIDEO, 0.5)), [0.5, 0.5, 0.5]);
    await open(page, `/watch?v=${PLAIN}`, PLAIN);
    assert.deepEqual(await finish(page, watchNext(PLAIN)), []);
  });

  withPage('a heatmap that names no video stays with the video its response names', async page => {
    const heatMarkers = [0, 1000, 2000].map(timeRangeStartMillis => ({
      heatMarkerRenderer: { timeRangeStartMillis, markerDurationMillis: 1000, heatMarkerIntensityScoreNormalized: 0.5 }
    }));
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, { ...watchNext(VIDEO), heatmapRenderer: { heatMarkers } }), [0.5, 0.5, 0.5]);
    // The URL and the player are on the next video before its navigation finishes.
    await open(page, `/watch?v=${OTHER}`, OTHER);
    assert.deepEqual(await published(page, 'yt-page-data-updated', null), []);
  });

  withPage('a channel page\'s own player does not get the last video\'s heatmap', async page => {
    // Nothing was navigated yet: the page data still names the video the tab was opened on.
    await open(page, '/@channel', PLAIN);
    assert.deepEqual(await finish(page, {}), [], 'the directly loaded video');
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(VIDEO, 0.5)), [0.5, 0.5, 0.5]);
    await open(page, '/@channel', PLAIN);
    assert.deepEqual(await finish(page, {}), [], 'a video opened in-app');
    await open(page, `/watch?v=${LANDING}`, LANDING);
    assert.deepEqual(await finish(page, {}), [0.1, 0.1, 0.1], 'back on its own video the heatmap returns');
  });

  withPage('a return to a channel page, whose player is only cued, does not get the first video\'s heatmap', async page => {
    await open(page, '/@channel', PLAIN);
    assert.deepEqual(await finish(page, {}), []);
    await open(page, `/watch?v=${LANDING}`, LANDING);
    assert.deepEqual(await finish(page, {}), [0.1, 0.1, 0.1]);
    await open(page, '/@channel', CUED);
    assert.deepEqual(await finish(page, {}), []);
  });

  withPage('a miniplayer whose video is not confirmed gets no heatmap', async page => {
    const park = (reported: string): Promise<void> => page.evaluate(id => {
      const player = document.getElementById('movie_player') as HTMLElement & { getVideoData?: () => { video_id: string } };
      player.getVideoData = () => ({ video_id: id });
      const miniplayer = document.querySelector('ytd-miniplayer') ?? document.createElement('ytd-miniplayer');
      miniplayer.append(player);
      const app = document.querySelector('ytd-app');
      app?.setAttribute('miniplayer-is-active', '');
      app?.append(miniplayer);
    }, reported);
    await open(page, '/', LANDING);
    await park(OTHER);
    assert.deepEqual(await finish(page, {}), [], 'the player names another video than its response');
    await park(LANDING);
    assert.deepEqual(await finish(page, {}), [0.1, 0.1, 0.1], 'both name the parked video');
  });

  withPage('page data that names no video is not a channel page player\'s heatmap', async page => {
    await page.evaluate(data => { (window as unknown as { ytInitialData: unknown }).ytInitialData = data; },
      { frameworkUpdates: watchNext('', 0.9).frameworkUpdates });
    await open(page, '/@channel', PLAIN);
    assert.deepEqual(await finish(page, {}), []);
  });

  withPage('a channel page playing the last video keeps its heatmap', async page => {
    await open(page, '/@channel', LANDING);
    assert.deepEqual(await finish(page, {}), [0.1, 0.1, 0.1], 'the directly loaded video');
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(VIDEO, 0.5)), [0.5, 0.5, 0.5]);
    await open(page, '/@channel', VIDEO);
    assert.deepEqual(await finish(page, {}), [0.5, 0.5, 0.5], 'a video opened in-app');
  });

  withPage('a heatmap fetched on a channel page shows only for the video it names', async page => {
    const fetched = (response: unknown): Promise<void> => page.evaluate(data => (window as unknown as {
      HeatmapTest: { harvestYoutubeHeatmapJson(url: string, data: unknown): void };
    }).HeatmapTest.harvestYoutubeHeatmapJson('https://www.youtube.com/youtubei/v1/next', data), response);
    await open(page, '/@channel', PLAIN);
    await fetched({ frameworkUpdates: watchNext('', 0.9).frameworkUpdates });
    assert.deepEqual(await finish(page, {}), [], 'on the channel page');
    await open(page, `/watch?v=${VIDEO}`, VIDEO);
    assert.deepEqual(await finish(page, watchNext(VIDEO)), [], 'on the next video');
    await open(page, '/@channel', PLAIN);
    await fetched(watchNext(PLAIN, 0.7));
    assert.deepEqual(await finish(page, {}), [0.7, 0.7, 0.7], 'a response naming the playing video counts');
  });
}
