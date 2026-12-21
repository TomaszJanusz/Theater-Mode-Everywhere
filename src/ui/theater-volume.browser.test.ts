import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';

import type { BrowserContext, Page, Route } from 'playwright';

import { readLeftKey, readSettingUpdate } from '../core/setting-updates';
import { installContextChromeStub } from '../test-utils/chrome-stub-context';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { PROVIDER_ENTRIES, bundleModules, playerStylesheets } from '../test-utils/player-boot';
import { exitTheater } from '../test-utils/player-scenarios/state';
import { testEngines } from '../test-utils/test-engines';

// TME keeps one volume of its own: the level last chosen in theater, in any tab and on any service. Two tabs of one
// profile share `chrome.storage.sync`, and their saves go through the background's queue, as in the extension.

const browsers = sharedEngineBrowsers();
const BUNDLE = bundleModules([
  ...PROVIDER_ENTRIES,
  "export { bootstrapPlayerRuntime } from './ui/player-runtime';",
  "export { setPlayerUiCss } from './ui/root';",
  "export { installMainWorldRuntime } from './platform/main-world-runtime';"
], 'TheaterVolume');
const STYLES = playerStylesheets();
const VOD = readFileSync(new URL('../../test/fixtures/vod.webm', import.meta.url));

/** A plain `<video>` at the element's own full volume. */
const PLAIN = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#111}video{width:960px;height:540px;display:block}</style>
<video src="/fixtures/vod.webm" playsinline></video>`;

/**
 * YouTube's volume model (see `providers/youtube/volume.browser.test.ts`): its player keeps a level of its own, starts
 * every tab at the level it stored (60 here), and applies its level to each video it loads.
 */
const YOUTUBE = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#111}#movie_player,video{width:960px;height:540px}</style>
<div id="movie_player" class="html5-video-player"><video src="/fixtures/vod.webm" playsinline></video></div>
<script>
  const player = document.getElementById('movie_player');
  const video = player.querySelector('video');
  const yt = window.yt = { level: 60, muted: false };
  const apply = () => { video.volume = yt.level / 100; video.muted = yt.muted; };
  Object.assign(player, {
    getVolume: () => yt.level,
    isMuted: () => yt.muted,
    setVolume: level => { yt.level = Math.round(level); apply(); },
    mute: () => { yt.muted = true; apply(); },
    unMute: () => { yt.muted = false; apply(); }
  });
  window.nextVideo = () => new Promise(resolve => {
    video.addEventListener('loadedmetadata', () => { apply(); resolve(); }, { once: true });
    video.src = '/fixtures/vod.webm?next';
  });
  apply();
</script>`;

const PLAIN_URL = 'https://first.example/watch';
const YOUTUBE_URL = 'https://www.youtube.com/watch?v=volumevolume';

type Saved = Record<string, unknown>;
type Levels = { slider: string | null; element: number; youtube: number | null };

async function serveFixtures(context: BrowserContext): Promise<void> {
  const fulfill = (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/fixtures/vod.webm') return route.fulfill({ contentType: 'video/webm', body: VOD });
    return route.fulfill({ contentType: 'text/html', body: url.hostname === 'www.youtube.com' ? YOUTUBE : PLAIN });
  };
  await context.route('https://www.youtube.com/**', fulfill);
  await context.route('https://*.example/**', fulfill);
}

/**
 * Storage shared by the tabs of `context`. `volumes` lists the stored theater volume after each write, so a test sees
 * every write, and `stored` waits until storage holds a level.
 */
async function sharedStorage(context: BrowserContext, store: Saved, missesEvents?: (page: Page) => boolean) {
  const volumes: unknown[] = [];
  const waiters = new Set<() => void>();
  await installContextChromeStub(context, store, {
    missesEvents,
    onWrite: () => {
      volumes.push(store.theaterVolume);
      for (const check of [...waiters]) check();
    }
  });
  const stored = (level: number) => new Promise<void>(resolve => {
    const check = () => {
      if (store.theaterVolume !== level) return;
      waiters.delete(check);
      resolve();
    };
    waiters.add(check);
    check();
  });
  return { volumes, stored };
}

async function openTab(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
  await page.addStyleTag({ content: STYLES.page });
  await page.addScriptTag({ content: BUNDLE });
  await page.evaluate(`TheaterVolume.installMainWorldRuntime(); TheaterVolume.setPlayerUiCss(${JSON.stringify(STYLES.ui)}); TheaterVolume.bootstrapPlayerRuntime();`);
  return page;
}

async function enterTheater(page: Page): Promise<void> {
  await page.bringToFront();
  await page.keyboard.press('t');
  await page.locator('.theater-controls-wrapper.visible').waitFor();
}

const levels = (page: Page): Promise<Levels> => page.evaluate(() => ({
  slider: document.getElementById('theater-everywhere-ui')?.shadowRoot?.querySelector('.theater-volume-slider')?.getAttribute('aria-valuetext') ?? null,
  element: Math.round(document.querySelector('video')!.volume * 100),
  youtube: (window as unknown as { yt?: { level: number } }).yt?.level ?? null
}));

/** The slider repaints on the element's `volumechange`, a task after the change: wait for its reading, then compare all. */
async function expectLevels(page: Page, expected: Levels, message: string): Promise<void> {
  await page.waitForFunction(text => document.getElementById('theater-everywhere-ui')?.shadowRoot
    ?.querySelector('.theater-volume-slider')?.getAttribute('aria-valuetext') === text, expected.slider, { timeout: 5_000 }).catch(() => {});
  assert.deepEqual(await levels(page), expected, message);
}

async function press(page: Page, key: string, times: number): Promise<void> {
  await page.bringToFront();
  for (let step = 0; step < times; step += 1) await page.keyboard.press(key);
}

async function newContext(engine: 'chromium' | 'firefox', t: TestContext): Promise<BrowserContext> {
  return browsers[engine].newContext(t, { reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
}

describe('one theater volume for every tab and service', () => {
  for (const engine of testEngines()) {
    it(`starts every theater session at the level last chosen in any tab, on a plain video and on YouTube, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const store: Saved = { keepControlsVisible: true };
      const { volumes, stored } = await sharedStorage(context, store);
      await serveFixtures(context);
      const errors: string[] = [];
      context.on('weberror', error => errors.push(error.error().message));

      const plain = await openTab(context, PLAIN_URL);
      await enterTheater(plain);
      await expectLevels(plain, { slider: '100%', element: 100, youtube: null }, 'until a level is chosen, theater keeps the page\'s');
      await press(plain, 'ArrowDown', 4);
      await expectLevels(plain, { slider: '80%', element: 80, youtube: null }, 'the plain video steps down');
      await stored(0.8);
      assert.deepEqual(volumes, [0.8], 'four steps cost one write');

      // YouTube starts this tab at its own stored level (60); theater sets TME's through YouTube's player.
      const youtube = await openTab(context, YOUTUBE_URL);
      await enterTheater(youtube);
      await expectLevels(youtube, { slider: '80%', element: 80, youtube: 80 }, 'YouTube starts at the level chosen on the plain video');
      await youtube.evaluate(() => (window as unknown as { nextVideo(): Promise<void> }).nextVideo());
      await expectLevels(youtube, { slider: '80%', element: 80, youtube: 80 }, 'and keeps it for the next video');
      assert.deepEqual(volumes, [0.8], 'starting at the level writes nothing');

      await press(youtube, 'ArrowDown', 6);
      await expectLevels(youtube, { slider: '50%', element: 50, youtube: 50 }, 'YouTube steps down');
      await stored(0.5);
      assert.deepEqual(volumes, [0.8, 0.5]);

      // The other tab keeps playing as it was; its next theater session starts at the new level.
      await expectLevels(plain, { slider: '80%', element: 80, youtube: null }, 'a level chosen elsewhere does not change this tab\'s sound');
      await plain.bringToFront();
      await exitTheater(plain);
      await enterTheater(plain);
      await expectLevels(plain, { slider: '50%', element: 50, youtube: null }, 'the plain video\'s next session starts at YouTube\'s level');

      // A new tab, or the same page reloaded: YouTube offers its stored 60 again, theater starts at TME's level.
      await youtube.close();
      const reloaded = await openTab(context, YOUTUBE_URL);
      await enterTheater(reloaded);
      await expectLevels(reloaded, { slider: '50%', element: 50, youtube: 50 }, 'a new YouTube tab starts at the level last chosen');
      assert.deepEqual(volumes, [0.8, 0.5], 'entering and leaving theater never writes');
      assert.deepEqual(errors, []);
    });

    it(`keeps the level another tab chose when a tab that missed it enters theater, and sends a level chosen just before the page goes, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const store: Saved = { keepControlsVisible: true, theaterVolume: 0.8 };
      let frozen: Page | null = null;
      const { volumes, stored } = await sharedStorage(context, store, page => page === frozen);
      await serveFixtures(context);
      const older = await openTab(context, PLAIN_URL);
      const newer = await openTab(context, YOUTUBE_URL);

      frozen = older;
      await enterTheater(newer);
      await expectLevels(newer, { slider: '80%', element: 80, youtube: 80 }, 'YouTube starts at the stored level');
      await press(newer, 'ArrowDown', 6);
      await stored(0.5);
      // The older tab still holds 0.8: it never sends that back, only a level the viewer chooses there.
      await enterTheater(older);
      await exitTheater(older);
      const waiting = await older.evaluate(() => {
        const runtime = (window as unknown as { chrome: { runtime: { sendMessage(message: unknown): unknown } } }).chrome.runtime;
        const sent: unknown[] = [];
        runtime.sendMessage = message => { sent.push(message); return Promise.resolve(true); };
        // A save still waiting for the viewer to stop goes now, as the page goes.
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
        return JSON.parse(JSON.stringify(sent)) as unknown[];
      });
      assert.deepEqual(waiting, [], 'a tab that only enters and leaves theater saves nothing');
      assert.equal(store.theaterVolume, 0.5);
      assert.deepEqual(volumes, [0.5]);

      // A drag released just before the page goes: the page sends the level and leaves it in local storage, under one key.
      const result = await newer.evaluate(() => {
        const extension = (window as unknown as { chrome: { runtime: { sendMessage(message: unknown): unknown }; storage: Record<string, unknown> } }).chrome;
        const sent: unknown[] = [];
        const left: Array<Record<string, unknown>> = [];
        extension.runtime.sendMessage = message => { sent.push(message); return Promise.resolve(true); };
        extension.storage.local = { set: async (items: Record<string, unknown>) => { left.push(items); } };
        const slider = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector<HTMLInputElement>('.theater-volume-slider')!;
        slider.value = '0.3';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const pending = sent.length + left.length;
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
        return { pending, sent: JSON.parse(JSON.stringify(sent)) as unknown[], left };
      });
      assert.equal(result.pending, 0, 'a change waits until the viewer stops');
      assert.equal(result.left.length, 1);
      const [[key, entry]] = Object.entries(result.left[0]);
      const update = { key: 'theaterVolume', level: 0.3 };
      assert.equal(readLeftKey(key), key);
      assert.deepEqual(readSettingUpdate(entry), update, 'one update the background accepts');
      assert.deepEqual(result.sent, [{ action: 'update-setting', update, key }], 'sent under the same key');
    });
  }
});
