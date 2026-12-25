import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { chromium, firefox } from 'playwright';

import { bootPlayer, bundlePlayer, enterTheater } from '../../test-utils/player-boot';
import { readStylesheet } from '../../test-utils/styles';
import { sharedTestBrowser } from '../../test-utils/test-browser';
import { testEngines } from '../../test-utils/test-engines';
import { serveFixture, vodVideoFixture } from '../../test-utils/video-fixtures';
import type { EndScreenItem } from '../end-screen-view';

const recorded = readFileSync(new URL('../../../test/host-fixtures/youtube-end-screen.html', import.meta.url), 'utf8');
const url = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
/** The watch-next end screen MAIN reads the tiles' channels from: the first tile's channel, and another name for the second. */
const CHANNEL_URL = 'https://www.youtube.com/@wojanplus';
const byline = (text: string, canonicalBaseUrl: string) => ({ runs: [{ text, navigationEndpoint: { browseEndpoint: { browseId: 'UC1nMQUe6G6tm5Q35Y7Un73g', canonicalBaseUrl } } }] });
const initialData = { currentVideoEndpoint: { watchEndpoint: { videoId: 'jNQXAC9IVRw' } }, playerOverlays: { playerOverlayRenderer: { endScreen: {
  watchNextEndScreenRenderer: { results: [
    { endScreenVideoRenderer: { videoId: 'YQ8wOO9bvps', shortBylineText: byline('Wojan PLUS', '/@wojanplus') } },
    { endScreenVideoRenderer: { videoId: 'rXnu-4_vDaY', shortBylineText: byline('Not Czajnik', '/@other') } }
  ] } } } } };
const fixture = vodVideoFixture({ title: 'End-screen fixture' }).replace('<body>',
  '<body><ytd-watch-flexy video-id="jNQXAC9IVRw">' + recorded).replace('</body>', '</ytd-watch-flexy></body>');

describe('YouTube end tiles (recorded DOM fixture, not live host evidence)', () => {
  for (const engine of testEngines()) {
    const browser = sharedTestBrowser(({ chromium, firefox })[engine]);
    it(`end-only display, native SPA activation, stale visits, autoplay, RTE and cleanup in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await browser.newContext(t, { viewport: { width: 1280, height: 720 } });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      // The recorded URLs remain intact; fixture checks never contact the thumbnail CDN.
      await page.route('https://*.ytimg.com/**', route => route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#334155"/></svg>' }));
      await serveFixture(page, fixture, url);
      await page.evaluate(data => {
        Object.assign(window, { ytInitialData: data });
        const player = document.querySelector('#movie_player')!;
        const video = document.querySelector('video')!;
        player.prepend(video);
        player.classList.remove('ended-mode');
        // The fixture uses YouTube's native links but supplies a deterministic host SPA handler.
        for (const anchor of player.querySelectorAll<HTMLAnchorElement>('a')) anchor.addEventListener('click', event => {
          event.preventDefault();
          document.dispatchEvent(new Event('yt-navigate-start', { bubbles: true }));
          history.pushState({}, '', anchor.href);
          document.querySelector('ytd-watch-flexy')!.setAttribute('video-id', new URL(anchor.href).searchParams.get('v')!);
          player.classList.remove('ended-mode');
          video.currentTime = 0;
          document.dispatchEvent(new Event('yt-navigate-finish', { bubbles: true }));
        });
      }, initialData);
      await bootPlayer(page, { mainWorld: true, bundle: bundlePlayer([
        "export { createYouTubeEndScreen } from './providers/youtube/end-screen';",
        "export { readYouTubeSuggestions } from './providers/youtube/end-screen-model';",
        "import { openProviderSettings } from '../options/provider-settings';",
        "import { createYouTubeSettings } from './providers/youtube/settings';",
        "import { PROVIDER_SETTINGS } from './providers/catalog';",
        "export async function openRecommendations() { const store = createYouTubeSettings(); await store.ready; const modal = openProviderSettings({ ...PROVIDER_SETTINGS.find(p => p.id === 'youtube'), name: 'YouTube' }, store); modal.closed.then(() => store.dispose()); }"
      ]) });
      await page.waitForFunction(() => document.querySelector('video')!.readyState >= 2);
      await enterTheater(page);
      assert.equal(await page.locator('.theater-end-screen-tile').count(), 0, 'pause never shows tiles even with an ended-mode host fixture');
      const extracted = await page.evaluate<EndScreenItem[]>('TheaterTest.readYouTubeSuggestions(document).map(entry => entry.item)');
      assert.equal(extracted.length, 3);
      assert.equal(extracted[0].channel, 'Wojan PLUS');
      assert.equal(extracted[0].durationText, '18:06');
      assert.equal(extracted[0].thumbnailUrl, 'https://i1.ytimg.com/vi/YQ8wOO9bvps/hqdefault.jpg');
      const end = async () => {
        await page.evaluate(async () => {
          document.querySelector('#movie_player')!.classList.add('ended-mode');
          const video = document.querySelector('video')!;
          video.currentTime = video.duration - 0.15;
          await video.play();
        });
        await page.locator('.theater-end-screen-tile').first().waitFor();
      };
      await end();
      assert.equal(await page.locator('.theater-end-screen-tile').count(), 3);
      // MAIN's end-screen data links the first tile's channel; a name that differs from the tile's stays text.
      const channelLinks = page.locator('a.theater-end-screen-channel');
      assert.deepEqual(await channelLinks.evaluateAll(links => links.map(link => [link.textContent, link.getAttribute('href')])),
        [['Wojan PLUS', CHANNEL_URL]]);
      const switchInput = page.locator('.theater-recommendations-setting input');
      await switchInput.click();
      await page.locator('.theater-end-screen').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.theater-ended-curtain').count(), 1);
      assert.equal(await switchInput.isVisible(), true);
      assert.deepEqual(await page.evaluate(async () => (await chrome.storage.sync.get('providerSettings')).providerSettings), { youtube: { showRecommendations: false } });
      // The options content is production code against the same extension storage edge.
      await page.addStyleTag({ content: readStylesheet(new URL('../../../options/options.css', import.meta.url)) });
      await page.evaluate('TheaterTest.openRecommendations()');
      const modalSwitch = page.locator('.te-dialog-provider-settings').getByRole('switch', { name: 'Show recommendations', exact: true });
      assert.equal(await modalSwitch.isChecked(), false);
      await modalSwitch.press('Space');
      await page.locator('.theater-end-screen-tile').first().waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.te-dialog-overlay').waitFor({ state: 'detached' });
      await switchInput.focus();
      await page.keyboard.press('Space');
      await page.locator('.theater-end-screen').waitFor({ state: 'detached' });
      assert.equal(await switchInput.evaluate(input => (input.getRootNode() as ShadowRoot).activeElement === input), true);
      await page.keyboard.press('Space');
      await page.locator('.theater-end-screen-tile').first().waitFor();
      await page.locator('.fullscreen-btn').click();
      await page.waitForFunction(() => Boolean(document.fullscreenElement));
      assert.equal(await page.locator('.theater-end-screen-tile').first().isVisible(), true, 'tiles stay visible in fullscreen');
      await page.locator('.fullscreen-btn').click();
      await page.waitForFunction(() => !document.fullscreenElement);
      await page.locator('.player-settings-btn').click();
      await page.locator('.theater-settings-menu.visible').waitFor();
      assert.equal(await page.locator('.theater-settings-menu').evaluate(menu => {
        const box = menu.getBoundingClientRect();
        const root = menu.getRootNode() as ShadowRoot;
        return menu.contains(root.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), true, 'the menu paints above the provider tiles');
      await page.locator('.player-settings-btn').click();
      await page.setViewportSize({ width: 640, height: 360 });
      assert.equal(await page.locator('.theater-end-screen').evaluate(grid => {
        const parent = grid.parentElement!.getBoundingClientRect();
        const box = grid.getBoundingClientRect();
        return box.left >= parent.left && box.right <= parent.right && box.top >= parent.top && box.bottom <= parent.bottom;
      }), true, 'the tiles stay within the picture after resize');
      await page.setViewportSize({ width: 1280, height: 720 });
      // A snapshot and anchor retained across an A -> B -> A visit are still stale.
      assert.equal(await page.evaluate(`(async () => {
        const source = TheaterTest.createYouTubeEndScreen(document.querySelector('video'));
        await Promise.resolve();
        const stop = source.subscribe(() => {});
        const snapshot = source.read();
        const oldTile = document.querySelector('#theater-everywhere-ui').shadowRoot.querySelector('.theater-end-screen-tile');
        document.dispatchEvent(new Event('yt-navigate-start'));
        document.dispatchEvent(new Event('yt-navigate-finish'));
        oldTile.click();
        const rejected = !source.activate(snapshot.items[0].id, snapshot.mediaId);
        stop(); source.dispose(); source.dispose();
        return rejected;
      })()`), true);
      assert.equal(page.url(), url, 'a click queued from the old mount cannot navigate');
      await page.locator('.theater-end-screen-tile').first().waitFor();
      // Each tile is the video's link: the browser opens modified and middle clicks itself, the page and theater stay.
      const link = page.locator('.theater-end-screen-tile').first();
      assert.equal(await link.getAttribute('href'), extracted[0].href);
      assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
      // The new tab is proven by its request and the `response` this route gives it. Not by its `page` or
      // `requestfinished` event: when a new tab commits while DevTools is still attaching, headless Chromium drops what
      // the tab's renderer reports (Page.frameNavigated, Network.loadingFinished) and Playwright never emits them; the
      // request and response come from the browser process. This page's own route (`serveFixture`) takes its whole
      // origin, so only another tab's request reaches the context route.
      const opened: string[] = [];
      await context.route('https://www.youtube.com/**', route => {
        opened.push(route.request().url());
        return route.fulfill({ contentType: 'text/html', body: '<title>Opened</title>' });
      });
      for (const options of [{ modifiers: ['ControlOrMeta'] }, { button: 'middle' }] satisfies Array<Parameters<typeof link.click>[0]>) {
        opened.length = 0;
        await Promise.all([context.waitForEvent('response', response => response.url() === extracted[0].href), link.click(options)]);
        assert.deepEqual(opened, [extracted[0].href], `${JSON.stringify(options)} opens the link in another tab`);
        assert.equal(page.url(), url, `${JSON.stringify(options)} leaves the page`);
        assert.equal(await page.locator('.theater-end-screen-tile').count(), 3);
      }
      // The channel opens in another tab on a plain click; the video does not open and the tiles stay.
      opened.length = 0;
      await Promise.all([context.waitForEvent('response', response => response.url() === CHANNEL_URL), channelLinks.first().click()]);
      assert.deepEqual(opened, [CHANNEL_URL], 'the channel link opens the channel in another tab');
      assert.equal(page.url(), url, 'the channel link leaves the video page and theater in place');
      assert.equal(await page.locator('.theater-end-screen-tile').count(), 3);
      opened.length = 0;
      await channelLinks.first().focus();
      await Promise.all([context.waitForEvent('response', response => response.url() === CHANNEL_URL), page.keyboard.press('Enter')]);
      assert.deepEqual(opened, [CHANNEL_URL], 'Enter on the channel link opens it the same way');
      assert.equal(page.url(), url);
      for (const other of context.pages()) if (other !== page) await other.close();
      await page.locator('.theater-end-screen-tile').first().click();
      await page.waitForURL('**v=YQ8wOO9bvps');
      assert.equal(await page.locator('html.theater-everywhere-html-active').count(), 1, 'native fixture SPA navigation preserves theater');
      await page.locator('.theater-end-screen').waitFor({ state: 'detached' });
      // Exercise the real runtime's keyboard capture in both worlds, not just native link behavior.
      for (const [key, id, index] of [['Enter', 'rXnu-4_vDaY', 1], ['Enter', 'YQ8wOO9bvps', 0]] as const) {
        await end();
        await page.locator('.theater-end-screen-tile').nth(index).focus();
        await page.keyboard.press(key);
        await page.waitForURL(`**v=${id}`);
        assert.equal(await page.locator('html.theater-everywhere-html-active').count(), 1, `${key} keeps theater active`);
        await page.locator('.theater-end-screen').waitFor({ state: 'detached' });
      }
      await end();
      await page.evaluate(() => document.documentElement.setAttribute('data-te-youtube-integration-off', ''));
      await page.locator('.theater-end-screen').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.theater-ended-curtain').count(), 1, 'RTE off keeps the generic curtain');
      await page.locator('.close-btn').click();
      assert.equal(await page.locator('.theater-ended-curtain').count(), 0);
      await page.evaluate(() => document.dispatchEvent(new Event('yt-navigate-finish')));
      assert.equal(await page.locator('.theater-end-screen').count(), 0);
    });
  }
});
