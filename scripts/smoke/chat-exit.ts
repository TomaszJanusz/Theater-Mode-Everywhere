import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { closeInstallSetup } from './first-run-setup';
import { extensionWorker, ROOT, timeScenario, type BrowserContext, type Route } from './helpers';

const WATCH = 'https://www.youtube.com/watch?v=chatexit001';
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

/**
 * A chat change made just before the page goes is saved while the background is asleep, as it usually is while
 * someone watches. Chromium drops a message sent on `pagehide` then, so the page leaves the change in storage.
 */
export async function assertChatSavedOnExit(
  unpackedDir: string, launchExtension: (userDataDir: string, unpackedDir: string) => Promise<BrowserContext>
): Promise<void> {
  // A profile of its own: the install's defaults, the seeded chat, and the save on exit.
  return timeScenario('assertChatSavedOnExit', { syncWrites: 3 }, async () => {
    const profile = mkdtempSync(path.join(tmpdir(), 'te-smoke-chat-exit-'));
    let context: BrowserContext | null = null;
    try {
      context = await launchExtension(profile, unpackedDir);
      await closeInstallSetup(context);
      const worker = await extensionWorker(context);
      await worker.evaluate(chat => chrome.storage.sync.set({ nativeChatPreferences: { youtube: chat } }), SAVED_CHAT);
      const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
      await context.route('https://www.youtube.com/**', (route: Route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/fixture.webm') return route.fulfill({ contentType: 'video/webm', body: media });
        const body = pathname === '/live_chat' ? '<!doctype html><yt-live-chat-app></yt-live-chat-app>' : watchPage;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
      });

      const page = await context.newPage();
      await page.goto(WATCH);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts')
        && (document.querySelector('video')?.readyState ?? 0) >= 2);
      await page.keyboard.press('t');
      await page.locator('.theater-chat-separator').waitFor();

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

      // Hidden and left in one task, well within the save delay.
      await Promise.all([page.waitForURL('about:blank'), page.evaluate(() => {
        document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector<HTMLButtonElement>('.theater-chat-toggle')!.click();
        window.location.href = 'about:blank';
      }).catch(() => undefined)]);

      // The extension page keeps a copy of storage current, so the waits below can poll it: Playwright does not
      // await a predicate's promise. Callbacks stay anonymous: tsx names named ones through a `__name` helper.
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
      await observer.waitForFunction(() => (window as unknown as StorageView).saved?.youtube?.visible === false, undefined, { timeout: 15_000 })
        .catch(() => assert.fail('Hiding chat just before leaving the page was not saved while the background slept'));
      assert.deepEqual(await observer.evaluate(() => (window as unknown as StorageView).saved), { youtube: { ...SAVED_CHAT, visible: false } },
        'only the hidden chat changed');
      await observer.waitForFunction(() => (window as unknown as StorageView).left === 0);
      console.log('smoke:chromium chat hidden just before leaving a page is saved while the background sleeps');
    } finally {
      await context?.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}
