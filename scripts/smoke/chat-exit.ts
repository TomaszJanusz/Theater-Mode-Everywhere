import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { closeInstallSetup } from './first-run-setup';
import { extensionWorker, ROOT, timeScenario, type BrowserContext, type ExtensionBackground, type Page, type Route } from './helpers';

const WATCH = 'https://www.youtube.com/watch?v=chatexit001';
const HOSTS = 'https://www.youtube.com/**';
const SAVED_CHAT = { visible: true, width: 340, theme: 'native' };

/** Storage as the extension page last read it. */
interface StorageView { saved?: { youtube?: { visible?: boolean } }; left?: number }

const watchPage = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: #111; }
  video { width: 960px; height: 540px; display: block; }
  #chat, #chat-container { display: block; width: 340px; height: 420px; }
</style></head><body><ytd-watch-flexy video-id="chatexit001">
  <div id="movie_player" class="html5-video-player"><video muted autoplay loop playsinline src="/fixture.webm"></video></div>
  <div id="secondary"><div id="chat-container"><ytd-live-chat-frame id="chat">
    <iframe id="chatframe" src="https://www.youtube.com/live_chat?v=chatexit001"></iframe>
  </ytd-live-chat-frame></div></div>
</ytd-watch-flexy></body></html>`;

/** Serves the watch page, its chat and its video; resolves with what stops serving them. */
async function serveWatchPage(context: BrowserContext): Promise<() => Promise<void>> {
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = (route: Route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/fixture.webm') return route.fulfill({ contentType: 'video/webm', body: media });
    const body = pathname === '/live_chat' ? '<!doctype html><yt-live-chat-app></yt-live-chat-app>' : watchPage;
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
  };
  await context.route(HOSTS, handler);
  return () => context.unroute(HOSTS, handler);
}

/** Opens the watch page in a new tab and enters theater, where the chat toggle is. */
async function watchInTheater(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(WATCH);
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts')
    && (document.querySelector('video')?.readyState ?? 0) >= 2);
  await page.keyboard.press('t');
  await page.locator('.theater-chat-toggle').waitFor({ state: 'attached' });
  return page;
}

/** Toggles chat `times` times and leaves the page in the same task, well within the save delay. */
async function toggleChatAndLeave(page: Page, times = 1): Promise<void> {
  await Promise.all([page.waitForURL('about:blank'), page.evaluate(times => {
    const toggle = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector<HTMLButtonElement>('.theater-chat-toggle')!;
    for (let click = 0; click < times; click++) toggle.click();
    window.location.href = 'about:blank';
  }, times).catch(() => undefined)]);
  await page.close();
}

/** Waits on the extension page's copy of storage (see below) until chat shows `visible` and no update a page left remains. */
async function waitForSavedChat(observer: Page, visible: boolean, failure: string): Promise<void> {
  await observer.waitForFunction(visible => (window as unknown as StorageView).saved?.youtube?.visible === visible, visible, { timeout: 15_000 })
    .catch(() => assert.fail(failure));
  assert.deepEqual(await observer.evaluate(() => (window as unknown as StorageView).saved), { youtube: { ...SAVED_CHAT, visible } },
    'only the chat visibility changed');
  await observer.waitForFunction(() => (window as unknown as StorageView).left === 0);
}

/**
 * A chat change made just before the page goes is saved while the background is asleep, as it usually is while
 * someone watches, and while it is awake. Chromium drops a message sent on `pagehide` to a sleeping background, so the
 * page also leaves the change in storage; an awake background gets both copies and applies the change once.
 */
export async function assertChatSavedOnExit(
  unpackedDir: string, launchExtension: (userDataDir: string, unpackedDir: string) => Promise<BrowserContext>
): Promise<void> {
  // A profile of its own: the install's defaults, the seeded chat, and the two saves on exit.
  return timeScenario('assertChatSavedOnExit', { syncWrites: 4 }, async () => {
    const profile = mkdtempSync(path.join(tmpdir(), 'te-smoke-chat-exit-'));
    let context: BrowserContext | null = null;
    try {
      context = await launchExtension(profile, unpackedDir);
      await closeInstallSetup(context);
      const worker = await extensionWorker(context);
      await worker.evaluate(chat => chrome.storage.sync.set({ nativeChatPreferences: { youtube: chat } }), SAVED_CHAT);
      await serveWatchPage(context);
      const page = await watchInTheater(context);

      // An extension page's session stops the background; the page itself is gone first, so nothing wakes it.
      const popup = new URL('/popup/popup.html', worker.url()).href;
      const observer = await context.newPage();
      await observer.goto(popup);
      const cdp = await context.newCDPSession(observer);
      await observer.goto('about:blank');
      await cdp.send('ServiceWorker.enable');
      const stopped = new Promise<void>(resolve => cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
        if (versions.some(version => version.runningStatus === 'stopped')) resolve();
      }));
      await cdp.send('ServiceWorker.stopAllWorkers');
      await stopped;
      await toggleChatAndLeave(page);

      // The extension page keeps a copy of storage current, so the waits can poll it: Playwright does not await a
      // predicate's promise. Callbacks stay anonymous: tsx names named ones through a `__name` helper.
      await observer.goto(popup);
      await observer.evaluate(() => {
        const view = window as unknown as StorageView;
        const read: Array<() => Promise<void>> = [];
        read.push(async () => {
          const [sync, local] = await Promise.all([chrome.storage.sync.get('nativeChatPreferences'), chrome.storage.local.get(null)]);
          view.saved = sync.nativeChatPreferences;
          view.left = Object.keys(local).filter(key => key.startsWith('settingUpdate:')).length;
        });
        chrome.storage.onChanged.addListener(() => void read[0]());
        return read[0]();
      });
      await waitForSavedChat(observer, false, 'Hiding chat just before leaving the page was not saved while the background slept');
      console.log('smoke:chromium chat hidden just before leaving a page is saved while the background sleeps');

      // The background is awake from that save: the message and the stored copy both reach it. Chat shows again
      // in a new page whatever was saved, so hiding and showing it is what changes the saved value back.
      await toggleChatAndLeave(await watchInTheater(context), 2);
      await waitForSavedChat(observer, true, 'Showing chat just before leaving the page was not saved while the background ran');
      console.log('smoke:chromium chat shown just before leaving a page is saved while the background runs, its stored copy removed');
    } finally {
      await context?.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}

/**
 * Resolves with the saved chat once it shows `visible` and no update a page left remains in the background's storage.
 * Callbacks stay anonymous: tsx names named ones through a `__name` helper the background does not have.
 */
function savedChatIn(background: ExtensionBackground, visible: boolean): Promise<unknown> {
  return background.evaluate(visible => new Promise(resolve => {
    const check: Array<() => Promise<void>> = [];
    check.push(async () => {
      const [sync, local] = await Promise.all([chrome.storage.sync.get('nativeChatPreferences'), chrome.storage.local.get(null)]);
      const saved = sync.nativeChatPreferences as StorageView['saved'];
      if (saved?.youtube?.visible !== visible || Object.keys(local).join(' ').includes('settingUpdate:')) return;
      chrome.storage.onChanged.removeListener(check[0]);
      resolve(saved);
    });
    chrome.storage.onChanged.addListener(check[0]);
    void check[0]();
  }), visible);
}

/**
 * Firefox drops a `chrome.storage.local` write a page makes on `pagehide`, so there the page's message carries the
 * change. Its background stays awake through the smoke.
 */
export async function assertFirefoxChatOnExit(context: BrowserContext): Promise<void> {
  // The seeded chat, the save on exit, and putting back what was stored.
  return timeScenario('assertFirefoxChatOnExit', { syncWrites: 3 }, async () => {
    const background = await extensionWorker(context);
    const before = await background.evaluate(() => chrome.storage.sync.get('nativeChatPreferences'));
    await background.evaluate(chat => chrome.storage.sync.set({ nativeChatPreferences: { youtube: chat } }), SAVED_CHAT);
    const stopServing = await serveWatchPage(context);
    try {
      await toggleChatAndLeave(await watchInTheater(context));
      // The debugger request times out if the save never comes.
      const saved = await savedChatIn(background, false)
        .catch(() => assert.fail('Hiding chat just before leaving the page was not saved in Firefox'));
      assert.deepEqual(saved, { youtube: { ...SAVED_CHAT, visible: false } }, 'only the chat visibility changed');
      console.log('smoke:firefox chat hidden just before leaving a page is saved');
    } finally {
      await stopServing();
      await background.evaluate(stored => stored.nativeChatPreferences === undefined
        ? chrome.storage.sync.remove('nativeChatPreferences') : chrome.storage.sync.set(stored), before);
    }
  });
}
