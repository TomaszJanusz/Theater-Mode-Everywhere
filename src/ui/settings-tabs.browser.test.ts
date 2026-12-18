import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';

import type { BrowserContext, Page, Route } from 'playwright';

import type { ChatState } from '../chat';
import type { CaptionStyle } from '../media-features/caption-style';
import { installContextChromeStub } from '../test-utils/chrome-stub-context';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { PROVIDER_ENTRIES, bundleModules, playerStylesheets } from '../test-utils/player-boot';
import { testEngines } from '../test-utils/test-engines';

// Two tabs of one profile share `chrome.storage.sync`: a change saved in one tab must survive whatever an
// older tab saves next, and an open tab follows it without undoing what its own viewer is still changing.

declare global {
  interface Window {
    SettingsTabs: { nativeChatState(): ChatState | null };
  }
}

type Saved = Record<string, unknown>;
type ChatPreference = { visible: boolean; width: number; theme?: string };

const browsers = sharedEngineBrowsers();
const BUNDLE = bundleModules([
  ...PROVIDER_ENTRIES,
  "export { bootstrapPlayerRuntime } from './ui/player-runtime';",
  "export { setPlayerUiCss } from './ui/root';",
  "export { installMainWorldRuntime } from './platform/main-world-runtime';",
  "export { nativeChatState } from './ui/chat';"
], 'SettingsTabs');
const STYLES = playerStylesheets();
const VOD = readFileSync(new URL('../../test/fixtures/vod.webm', import.meta.url));
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:10:00.000\nHello world\n';
const SAVED_CHAT = { youtube: { visible: true, width: 340, theme: 'native' } };

const youtubeWatch = (id: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: #111; }
  video { width: 960px; height: 540px; display: block; }
  #chat, #chat-container { display: block; width: 340px; height: 420px; }
</style></head><body><ytd-watch-flexy video-id="${id}">
  <div id="movie_player" class="html5-video-player"><video muted autoplay loop playsinline src="/fixtures/vod.webm"></video></div>
  <div id="secondary"><div id="chat-container"><ytd-live-chat-frame id="chat">
    <iframe id="chatframe" src="https://www.youtube.com/live_chat?v=${id}"></iframe>
  </ytd-live-chat-frame></div></div>
</ytd-watch-flexy></body></html>`;

const CAPTIONED_VIDEO = `<!doctype html><html><body>
  <video src="/fixtures/vod.webm" muted style="width:640px;height:360px">
    <track kind="subtitles" srclang="en" label="English" src="/fixtures/en.vtt" default>
  </video>
</body></html>`;

async function serveFixtures(context: BrowserContext): Promise<void> {
  const fulfill = (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/fixtures/vod.webm') return route.fulfill({ contentType: 'video/webm', body: VOD });
    if (url.pathname === '/fixtures/en.vtt') return route.fulfill({ contentType: 'text/vtt', body: VTT });
    if (url.pathname.startsWith('/live_chat')) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><yt-live-chat-app></yt-live-chat-app>' });
    if (url.hostname === 'www.youtube.com') return route.fulfill({ contentType: 'text/html', body: youtubeWatch(url.searchParams.get('v') ?? '') });
    return route.fulfill({ contentType: 'text/html', body: CAPTIONED_VIDEO });
  };
  await context.route('https://www.youtube.com/**', fulfill);
  await context.route('https://*.example/**', fulfill);
}

/** Opens `url` in a new tab of `context` and enters theater there, as the viewer would. */
async function openTab(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.goto(url, { waitUntil: 'load' });
  await page.addStyleTag({ content: STYLES.page });
  await page.addScriptTag({ content: BUNDLE });
  await page.evaluate(`SettingsTabs.installMainWorldRuntime(); SettingsTabs.setPlayerUiCss(${JSON.stringify(STYLES.ui)}); SettingsTabs.bootstrapPlayerRuntime();`);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
  await page.keyboard.press('t');
  await page.locator('.theater-controls-wrapper.visible').waitFor();
  return page;
}

/** Shared storage for the tabs of one context, and waits for what it holds, woken by each write. */
async function sharedStorage(context: BrowserContext, store: Saved, missesEvents?: (page: Page) => boolean) {
  const waiters = new Set<() => void>();
  await installContextChromeStub(context, store, { missesEvents, onWrite: () => { for (const check of [...waiters]) check(); } });
  const until = <T>(read: () => unknown, expected: Partial<T>): Promise<T> => new Promise(resolve => {
    const check = () => {
      const value = read() as Record<string, unknown> | undefined;
      if (!value || !Object.entries(expected).every(([key, field]) => value[key] === field)) return;
      waiters.delete(check);
      resolve(structuredClone(value) as T);
    };
    waiters.add(check);
    check();
  });
  return {
    chat: (expected: Partial<ChatPreference>) =>
      until<ChatPreference>(() => (store.nativeChatPreferences as Record<string, unknown> | undefined)?.youtube, expected),
    style: (expected: Partial<CaptionStyle>) => until<CaptionStyle>(() => store.captionStyle, expected)
  };
}

const chatState = (page: Page) => page.evaluate(() => window.SettingsTabs.nativeChatState());

async function chatReady(page: Page): Promise<void> {
  await page.waitForFunction(() => window.SettingsTabs.nativeChatState()?.visible === true);
  await page.locator('.theater-chat-separator').waitFor();
}

/** Keyboard steps on the separator: Left widens the chat by 10 px, Right narrows it. */
async function stepChatWidth(page: Page, key: 'ArrowLeft' | 'ArrowRight', times: number): Promise<void> {
  await page.locator('.theater-chat-separator').focus();
  for (let index = 0; index < times; index += 1) await page.keyboard.press(key);
}

async function chooseChatTheme(page: Page, theme: 'light' | 'native' | 'dark'): Promise<void> {
  await page.locator('.player-settings-btn').click();
  await page.locator('.theater-chat-theme-select').selectOption(theme);
  await page.locator('.player-settings-btn').click();
}

async function openSubtitleOptions(page: Page): Promise<void> {
  await page.locator('.cc-btn').click();
  await page.locator('.theater-cc-menu-options').click();
  await page.locator('.theater-caption-options-dialog').waitFor();
}

/** Sets a range control as a drag ends: `input` while it moves, `change` when released. */
async function setRange(page: Page, selector: string, value: string): Promise<void> {
  await page.locator(selector).evaluate((input: HTMLInputElement, next) => {
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function newContext(engine: 'chromium' | 'firefox', t: TestContext): Promise<BrowserContext> {
  return browsers[engine].newContext(t, { reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
}

describe('settings shared by two tabs', () => {
  for (const engine of testEngines()) {
    it(`keeps the chat width and theme saved in a newer tab when an older tab that missed them hides its chat in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const store: Saved = { keepControlsVisible: true, nativeChatPreferences: structuredClone(SAVED_CHAT) };
      let frozen: Page | null = null;
      const saved = await sharedStorage(context, store, page => page === frozen);
      await serveFixtures(context);
      const older = await openTab(context, 'https://www.youtube.com/watch?v=olderolderx');
      const newer = await openTab(context, 'https://www.youtube.com/watch?v=newernewerx');
      await chatReady(older);
      await chatReady(newer);

      frozen = older;
      await newer.bringToFront();
      await stepChatWidth(newer, 'ArrowLeft', 6);
      await chooseChatTheme(newer, 'dark');
      await saved.chat({ width: 400, theme: 'dark' });

      await older.bringToFront();
      await older.locator('.theater-chat-toggle').click();
      const chat = await saved.chat({ visible: false });
      assert.deepEqual(chat, { visible: false, width: 400, theme: 'dark' }, 'the older tab saved only what it changed');
    });

    it(`keeps subtitle style fields and the volume a tab set when another tab changes its own in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const saved = await sharedStorage(context, { keepControlsVisible: true });
      await serveFixtures(context);
      const first = await openTab(context, 'https://first.example/watch');
      const second = await openTab(context, 'https://second.example/watch');
      await setRange(first, '.theater-volume-slider', '1');
      await setRange(second, '.theater-volume-slider', '0.6');

      // Both dialogs open from the same style; each tab changes a different field.
      await openSubtitleOptions(first);
      await openSubtitleOptions(second);
      await setRange(second, '.theater-caption-size-row input[type="range"]', '3');
      await saved.style({ fontScale: 2 });
      await first.locator('.theater-caption-toggle').click();
      const style = await saved.style({ dropShadow: false });
      assert.equal(style.fontScale, 2, 'the first tab kept the size the second tab chose');

      // Volume stays with each tab: no setting carries it, so neither tab's saves move the other's.
      assert.equal(await first.evaluate(() => document.querySelector('video')!.volume), 1);
      assert.equal(await second.evaluate(() => document.querySelector('video')!.volume), 0.6);
    });

    it(`follows chat width and theme from another tab without moving the width this tab is dragging in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await newContext(engine, t);
      const store: Saved = { keepControlsVisible: true, nativeChatPreferences: structuredClone(SAVED_CHAT) };
      const saved = await sharedStorage(context, store);
      await serveFixtures(context);
      const dragging = await openTab(context, 'https://www.youtube.com/watch?v=draggingtab');
      const other = await openTab(context, 'https://www.youtube.com/watch?v=othertabxxx');
      await chatReady(dragging);
      await chatReady(other);

      await stepChatWidth(other, 'ArrowLeft', 4);
      await saved.chat({ width: 380 });
      await dragging.waitForFunction(() => window.SettingsTabs.nativeChatState()?.width === 380);

      // The viewer holds the separator still long enough for the width to be saved, as a drag may.
      await dragging.bringToFront();
      const box = await dragging.locator('.theater-chat-separator').boundingBox();
      assert.ok(box, 'the separator is shown');
      const start = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      await dragging.mouse.move(start.x, start.y);
      await dragging.mouse.down();
      await dragging.mouse.move(start.x - 60, start.y, { steps: 6 });
      await saved.chat({ width: 440 });

      // Meanwhile a narrower, darker chat is saved elsewhere (the other tab is behind this one, so it saves
      // directly). A live drag writes the pointer's width again every frame, so a jump would last one frame:
      // the separator's reported width records every step.
      await dragging.locator('.theater-chat-separator').evaluate(separator => {
        const widths: string[] = [];
        (window as Window & { __widths?: string[] }).__widths = widths;
        new MutationObserver(() => widths.push(separator.getAttribute('aria-valuenow') ?? ''))
          .observe(separator, { attributeFilter: ['aria-valuenow'] });
      });
      await other.evaluate(() => chrome.storage.sync.set({ nativeChatPreferences: { youtube: { visible: true, width: 400, theme: 'dark' } } }));
      assert.equal((store.nativeChatPreferences as { youtube: ChatPreference }).youtube.width, 400);
      await dragging.waitForFunction(() => window.SettingsTabs.nativeChatState()?.theme === 'dark');
      assert.equal((await chatState(dragging))?.width, 440);
      const widths = await dragging.evaluate(() => (window as Window & { __widths?: string[] }).__widths ?? []);
      assert.ok(widths.every(width => width === '440'), `the width under the pointer jumped: ${widths.join(', ')}`);

      // The drag is the newer change, so its width is saved over the one saved meanwhile.
      await dragging.mouse.up();
      assert.deepEqual(await saved.chat({ width: 440 }), { visible: true, width: 440, theme: 'dark' });
      await other.waitForFunction(() => window.SettingsTabs.nativeChatState()?.width === 440);
    });
  }
});
