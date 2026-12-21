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

import { ENTRY_SHORTCUT_ATTRIBUTE } from './entry-shortcuts';

// TME keeps one volume of its own on a device: the level last chosen in theater, in any tab and on any service. Two
// tabs of one profile share `chrome.storage.local`, and their saves go through the background's queue, as in the
// extension.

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

/** Two videos: theater takes the larger, and the switch shortcut moves it to the other, which plays at 30%. */
const TWO = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#111}video{display:block}</style>
<video id="first" src="/fixtures/vod.webm" playsinline style="width:960px;height:540px"></video>
<video id="second" src="/fixtures/vod.webm?second" playsinline style="width:480px;height:270px"></video>
<script>document.getElementById('second').volume = 0.3;</script>`;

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
const TWO_URL = 'https://two.example/watch';
const YOUTUBE_URL = 'https://www.youtube.com/watch?v=volumevolume';

type Saved = Record<string, unknown>;
type Levels = { slider: string | null; element: number; youtube: number | null };

async function serveFixtures(context: BrowserContext): Promise<void> {
  const fulfill = (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/fixtures/vod.webm') return route.fulfill({ contentType: 'video/webm', body: VOD });
    const page = { 'www.youtube.com': YOUTUBE, 'two.example': TWO }[url.hostname] ?? PLAIN;
    return route.fulfill({ contentType: 'text/html', body: page });
  };
  await context.route('https://www.youtube.com/**', fulfill);
  await context.route('https://*.example/**', fulfill);
}

/** Storage shared by the tabs of `context`; `local` holds TME's volume, and `volumes` lists each one written. */
async function sharedStorage(context: BrowserContext, local: Saved, options: { sync?: Saved; missesEvents?: (page: Page) => boolean } = {}) {
  const volumes: unknown[] = [];
  await installContextChromeStub(context, options.sync ?? { keepControlsVisible: true }, {
    local,
    missesEvents: options.missesEvents,
    onWrite: values => {
      if (Object.hasOwn(values, 'theaterVolume')) volumes.push(values.theaterVolume);
    }
  });
  return volumes;
}

type VolumeSaves = Array<{ level: unknown; done: unknown }>;

/**
 * Waits until `page` has sent `level` as TME's volume and the background has saved it. The stub settles a send once
 * every other tab has had the change event, so afterwards they all know the level.
 */
async function stored(page: Page, level: number): Promise<void> {
  await page.waitForFunction(level => (window as unknown as { volumeSaves: VolumeSaves }).volumeSaves.some(save => save.level === level), level, { timeout: 5_000 });
  await page.evaluate(() => Promise.all((window as unknown as { volumeSaves: VolumeSaves }).volumeSaves.map(save => save.done)));
}

/**
 * A tab whose clock stands still: a change waits for its save until the test runs the clock on (`stopChanging`), and
 * the theater key's 200 ms lockout after a toggle ends only when the test lets that time pass.
 */
async function openTab(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  await page.goto(url, { waitUntil: 'load' });
  // Records each theater volume the page sends, with the send's promise: see `stored`.
  await page.evaluate(() => {
    const runtime = (window as unknown as { chrome: { runtime: { sendMessage(message: unknown): unknown } } }).chrome.runtime;
    const send = runtime.sendMessage;
    const saves: VolumeSaves = (window as unknown as { volumeSaves: VolumeSaves }).volumeSaves = [];
    runtime.sendMessage = message => {
      const done = send(message);
      const { update } = message as { update?: { key?: unknown; level?: unknown } };
      if (update?.key === 'theaterVolume') saves.push({ level: update.level, done });
      return done;
    };
  });
  await page.waitForFunction(() => [...document.querySelectorAll('video')].every(video => video.readyState >= 1));
  await page.addStyleTag({ content: STYLES.page });
  await page.addScriptTag({ content: BUNDLE });
  await page.evaluate(`TheaterVolume.installMainWorldRuntime(); TheaterVolume.setPlayerUiCss(${JSON.stringify(STYLES.ui)}); TheaterVolume.bootstrapPlayerRuntime();`);
  // The runtime takes the theater key once it has read the settings; it publishes its entry keys as it does.
  await page.waitForFunction(name => document.documentElement.hasAttribute(name), ENTRY_SHORTCUT_ATTRIBUTE);
  return page;
}

/** The viewer stops changing the level: the page saves it once a second passes. */
const stopChanging = (page: Page) => page.clock.runFor(1_000);

/** Enters theater again past the theater key's 200 ms lockout, well within the save's 1 s wait. */
async function reenter(page: Page): Promise<void> {
  await page.clock.runFor(300);
  await enterTheater(page);
}

async function enterTheater(page: Page): Promise<void> {
  await page.bringToFront();
  await page.keyboard.press('t');
  await page.locator('.theater-controls-wrapper.visible').waitFor();
}

const levels = (page: Page): Promise<Levels> => page.evaluate(() => ({
  slider: document.getElementById('theater-everywhere-ui')?.shadowRoot?.querySelector('.theater-volume-slider')?.getAttribute('aria-valuetext') ?? null,
  element: Math.round((document.querySelector<HTMLVideoElement>('video[data-theater-everywhere]') ?? document.querySelector('video')!).volume * 100),
  youtube: (window as unknown as { yt?: { level: number } }).yt?.level ?? null
}));

/** The slider repaints on the element's `volumechange`, a task after the change: wait for its reading, then compare all. */
async function expectLevels(page: Page, expected: Levels, message: string): Promise<void> {
  await page.waitForFunction(text => document.getElementById('theater-everywhere-ui')?.shadowRoot
    ?.querySelector('.theater-volume-slider')?.getAttribute('aria-valuetext') === text, expected.slider, { timeout: 5_000 }).catch(() => {});
  assert.deepEqual(await levels(page), expected, message);
}

const plainLevels = (slider: string, element = Number.parseInt(slider, 10)): Levels => ({ slider, element, youtube: null });

async function press(page: Page, key: string, times: number): Promise<void> {
  await page.bringToFront();
  for (let step = 0; step < times; step += 1) await page.keyboard.press(key);
}

/** A drag along the slider: one `input` per position. */
async function drag(page: Page, positions: number[]): Promise<void> {
  await page.evaluate(values => {
    const slider = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector<HTMLInputElement>('.theater-volume-slider')!;
    for (const value of values) {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, positions);
}

/** The updates the page sends as it goes: a save still waiting for the viewer to stop goes now, to the background. */
const updatesAsPageGoes = (page: Page): Promise<unknown[]> => page.evaluate(() => {
  const runtime = (window as unknown as { chrome: { runtime: { sendMessage(message: unknown): unknown } } }).chrome.runtime;
  const send = runtime.sendMessage;
  const updates: unknown[] = [];
  runtime.sendMessage = message => {
    updates.push((message as { update: unknown }).update);
    return send(message);
  };
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
  runtime.sendMessage = send;
  return JSON.parse(JSON.stringify(updates)) as unknown[];
});

const audio = (page: Page) => page.evaluate(() => {
  const video = document.querySelector('video')!;
  return { volume: Math.round(video.volume * 100), muted: video.muted };
});

async function newContext(engine: 'chromium' | 'firefox', t: TestContext): Promise<BrowserContext> {
  return browsers[engine].newContext(t, { reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
}

describe('one theater volume for every tab and service', () => {
  for (const engine of testEngines()) {
    it(`starts every theater session at the level last chosen in any tab, on a plain video and on YouTube, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const local: Saved = {};
      const volumes = await sharedStorage(context, local);
      await serveFixtures(context);
      const errors: string[] = [];
      context.on('weberror', error => errors.push(error.error().message));

      const plain = await openTab(context, PLAIN_URL);
      await enterTheater(plain);
      await expectLevels(plain, plainLevels('100%'), 'until a level is chosen, theater keeps the page\'s');
      await press(plain, 'ArrowDown', 4);
      await expectLevels(plain, plainLevels('80%'), 'the plain video steps down');
      await stopChanging(plain);
      await stored(plain, 0.8);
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
      await stopChanging(youtube);
      await stored(youtube, 0.5);
      assert.deepEqual(volumes, [0.8, 0.5]);

      // The other tab, which has had the change, keeps playing as it was; its next theater session starts at the new level.
      await expectLevels(plain, plainLevels('80%'), 'a level chosen elsewhere does not change this tab\'s sound');
      await plain.bringToFront();
      await exitTheater(plain);
      await reenter(plain);
      await expectLevels(plain, plainLevels('50%'), 'the plain video\'s next session starts at YouTube\'s level');

      // A level chosen just before leaving starts the next session even before it is saved.
      await press(plain, 'ArrowDown', 2);
      await exitTheater(plain);
      await reenter(plain);
      await expectLevels(plain, plainLevels('40%'), 'the next session starts at the level not saved yet');
      assert.deepEqual(volumes, [0.8, 0.5], 'still waiting for the viewer to stop');
      await stopChanging(plain);
      await stored(plain, 0.4);

      // A new tab, or the same page reloaded: YouTube offers its stored 60 again, theater starts at TME's level.
      await youtube.close();
      const reloaded = await openTab(context, YOUTUBE_URL);
      await enterTheater(reloaded);
      await expectLevels(reloaded, { slider: '40%', element: 40, youtube: 40 }, 'a new YouTube tab starts at the level last chosen');
      assert.deepEqual(volumes, [0.8, 0.5, 0.4], 'entering and leaving theater never writes');
      assert.deepEqual(errors, []);
    });

    it(`keeps the level another tab chose when a tab that missed it enters theater, and sends a level chosen just before the page goes, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const local: Saved = { theaterVolume: 0.8 };
      let frozen: Page | null = null;
      const volumes = await sharedStorage(context, local, { missesEvents: page => page === frozen });
      await serveFixtures(context);
      const older = await openTab(context, PLAIN_URL);
      const newer = await openTab(context, YOUTUBE_URL);

      frozen = older;
      await enterTheater(newer);
      await expectLevels(newer, { slider: '80%', element: 80, youtube: 80 }, 'YouTube starts at the stored level');
      await press(newer, 'ArrowDown', 6);
      await stopChanging(newer);
      await stored(newer, 0.5);
      // The older tab still holds 0.8: it never sends that back, only a level the viewer chooses there.
      await enterTheater(older);
      await exitTheater(older);
      assert.deepEqual(await updatesAsPageGoes(older), [], 'a tab that only enters and leaves theater saves nothing');
      assert.equal(local.theaterVolume, 0.5);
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

    it(`saves nothing for a change that ends in silence, and keeps a muted host muted, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const local: Saved = { theaterVolume: 0.8 };
      const volumes = await sharedStorage(context, local);
      await serveFixtures(context);
      const page = await openTab(context, PLAIN_URL);
      const level = (value: number) => ({ key: 'theaterVolume', level: value });

      await enterTheater(page);
      await expectLevels(page, plainLevels('80%'), 'theater starts at the stored level');
      await press(page, 'ArrowDown', 16);
      await expectLevels(page, plainLevels('0%'), 'the keys step down to silence');
      assert.deepEqual(await updatesAsPageGoes(page), [], 'keys that end in silence save nothing');
      await press(page, 'ArrowUp', 2);
      assert.deepEqual(await updatesAsPageGoes(page), [level(0.1)], 'keys back out of silence save the new level');

      await drag(page, [0.6, 0.3, 0]);
      await expectLevels(page, plainLevels('0%'), 'the drag ends at the bottom');
      assert.deepEqual(await updatesAsPageGoes(page), [], 'nor does a drag released at the bottom');
      await drag(page, [0, 0.2, 0.4]);
      assert.deepEqual(await updatesAsPageGoes(page), [level(0.4)], 'a drag up from the bottom saves where it ends');
      await stored(page, 0.4);
      assert.deepEqual(volumes, [0.1, 0.4]);

      // Mute stays the host's: theater sets its level on a muted video and leaves it muted.
      await exitTheater(page);
      await page.evaluate(() => Object.assign(document.querySelector('video')!, { volume: 1, muted: true }));
      await reenter(page);
      assert.deepEqual(await audio(page), { volume: 40, muted: true }, 'a muted host stays muted');
      // A host at volume 0 that is not muted gets the level.
      await exitTheater(page);
      await page.evaluate(() => Object.assign(document.querySelector('video')!, { volume: 0, muted: false }));
      await reenter(page);
      assert.deepEqual(await audio(page), { volume: 40, muted: false }, 'a host at 0 starts at the level');
    });

    it(`starts at 100% at most, keeps the session's own level for a replacement video, and takes the stored one at the next entry, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const local: Saved = { theaterVolume: 0.8 };
      const sync: Saved = { keepControlsVisible: true, volumeBoostEnabled: true };
      const volumes = await sharedStorage(context, local, { sync });
      await serveFixtures(context);
      const page = await openTab(context, TWO_URL);

      await enterTheater(page);
      await expectLevels(page, plainLevels('80%'), 'theater starts at the stored level');
      await press(page, 'ArrowUp', 6);
      await expectLevels(page, plainLevels('140%', 100), 'the keys step into boost');
      await stopChanging(page);
      await stored(page, 1);
      assert.deepEqual(volumes, [1], 'a boosted level is saved as 100%');

      // Another tab, boost on too, starts at 100%: a gain chosen for one video does not start the next one louder.
      const other = await openTab(context, PLAIN_URL);
      await enterTheater(other);
      await expectLevels(other, plainLevels('100%'), 'the other tab starts at 100%, without boost');
      // It chooses 50%: this tab, which has had the change, plays on at its own level, also on the video it switches to.
      await press(other, 'ArrowDown', 10);
      await stopChanging(other);
      await stored(other, 0.5);
      await page.bringToFront();
      await page.keyboard.press('Shift+T');
      await page.waitForFunction(() => document.getElementById('second')!.hasAttribute('data-theater-everywhere'));
      await expectLevels(page, plainLevels('140%', 100), 'the replacement video plays at the session\'s level, not its own 30% or the other tab\'s');

      await page.evaluate(() => (window as unknown as { chrome: typeof chrome }).chrome.storage.sync.set({ volumeBoostEnabled: false }));
      await expectLevels(page, plainLevels('100%'), 'turning boost off brings the session to 100%');
      await exitTheater(page);
      await enterTheater(page);
      await expectLevels(page, plainLevels('50%'), 'the next entry takes the stored level');
      assert.deepEqual(volumes, [1, 0.5]);
    });

    it(`keeps each video at its own level until the viewer chooses one in theater, also after muting and unmuting, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const volumes = await sharedStorage(context, {});
      await serveFixtures(context);
      const page = await openTab(context, TWO_URL);

      await enterTheater(page);
      await expectLevels(page, plainLevels('100%'), 'nothing chosen yet: the page\'s own level');
      await page.keyboard.press('m');
      await page.keyboard.press('m');
      await page.keyboard.press('Shift+T');
      await page.waitForFunction(() => document.getElementById('second')!.hasAttribute('data-theater-everywhere'));
      await expectLevels(page, plainLevels('30%'), 'the next video keeps its own 30%, not the unmuted 100%');
      await stopChanging(page);
      assert.deepEqual(volumes, [], 'muting is not a level');
      // The viewer's first level starts the session's: the video switched back to plays at it.
      await press(page, 'ArrowDown', 2);
      await page.keyboard.press('Shift+T');
      await page.waitForFunction(() => document.getElementById('first')!.hasAttribute('data-theater-everywhere'));
      await expectLevels(page, plainLevels('20%'), 'the first video plays at the level chosen on the second');
      await stopChanging(page);
      assert.deepEqual(volumes, [0.2]);
    });
  }
});
