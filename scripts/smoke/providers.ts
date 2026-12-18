import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { BrowserContext, Page, Route } from './helpers';
import { extensionWorker, ROOT } from './helpers';
import { assertAutoTheaterEntry } from './provider-auto-theater';

/** Asks the MAIN-world watch bridge about the page's player; null means no provider answered. */
export const watchBridgeQuery = (page: Page) => () => page.evaluate(() => {
  window.dispatchEvent(new CustomEvent('theater-everywhere-watch-replacement-query', { detail: 'pilot-query' }));
  const video = document.querySelector('video')!;
  const result = video.getAttribute('data-te-watch-replacement-response');
  video.removeAttribute('data-te-watch-replacement-response');
  return result;
});

const SOOP = 'https://vod.sooplive.com/player/211006561';
const fixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
window.historyPublications = 0;
window.hostKeys = 0;
window.addEventListener('theater-everywhere-soop-navigate', () => window.historyPublications++);
history.replaceState(null, '', location.href);
window.earlyHistoryPublications = window.historyPublications;
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
</script></head><body>
<div id="webplayer" class="chat_open"><div id="player"><video id="video" muted style="width:640px;height:360px"></video>
<button class="play next" onclick="window.nextClicks=(window.nextClicks||0)+1">Next</button></div>
<div id="chatting_area"><div class="chatbox">Native chat<input></div></div></div>
<h1 class="broadcast_title">SOOP pilot recording</h1><div class="nickname">Pilot streamer</div>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
</script></body></html>`;

/** Installed-extension evidence on intercepted host URLs; no live service or diagnostic injection. */
export async function assertProviderScripts(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'soopIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'stbbs.sooplive.com') {
      await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ result: 1, data: [{ title: 'Intro', time_sec: 0 }, { title: 'Later', time_sec: 1 }] }) });
    } else if (url.pathname === '/fixture.webm') {
      await route.fulfill({ contentType: 'video/webm', body: media });
    } else {
      await route.fulfill({ contentType: 'text/html', body: fixture });
    }
  };
  const hosts = /^https:\/\/(?:vod\.sooplive\.com\.?|stbbs\.sooplive\.com|player\.example\.test|sooplive\.com\.evil\.test)\//;
  await context.route(hosts, handler);
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, soopIntegrationEnabled: true }));
    // Admission is host-wide: a catalog -> recording SPA navigation must need no additional script.
    await page.goto('https://vod.sooplive.com/');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 1, 'MAIN history hook must precede the first host script');
    await page.evaluate(`history.pushState(null, '', '/player/211006561')`);
    await page.waitForFunction(() => { const video = document.querySelector('video'); return video && video.readyState >= 2; });
    const bridge = await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('theater-everywhere-watch-replacement-query', { detail: 'pilot-query' }));
      const video = document.querySelector('video')!;
      const result = video.getAttribute('data-te-watch-replacement-response');
      video.removeAttribute('data-te-watch-replacement-response');
      return result;
    });
    assert.equal(bridge, 'pilot-query', 'MAIN provider must answer the validated watch bridge');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously, without loading or replaying the key');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    await page.locator('.theater-title-hud-title').filter({ hasText: 'SOOP pilot recording' }).first().waitFor({ state: 'attached' });
    await page.locator('.theater-scrubber-chapter-mark').first().waitFor({ state: 'attached' });
    await page.locator('.playlist-next-btn:not([disabled])').waitFor({ state: 'attached' });
    await page.keyboard.press('Shift+N');
    assert.equal(await page.evaluate('window.nextClicks'), 1);
    await page.evaluate(`history.pushState(null, '', '/')`);
    await page.waitForFunction(() => !document.documentElement.classList.contains('theater-everywhere-html-active'));

    // Registration survives preference changes. MAIN identity stays available with RTE off.
    await worker.evaluate(() => chrome.storage.sync.set({ soopIntegrationEnabled: false }));
    await page.goto(SOOP);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-soop-integration-off') && document.querySelector('video')!.readyState >= 2);
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    await worker.evaluate(() => chrome.storage.sync.set({ soopIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-soop-integration-off'));
    await page.locator('.theater-title-hud-title').filter({ hasText: 'SOOP pilot recording' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    for (const url of ['https://player.example.test/', 'https://sooplive.com.evil.test/']) {
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
      assert.equal(await page.evaluate('window.earlyHistoryPublications'), 0, url);
      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor();
      await page.keyboard.press('Escape');
    }
    await page.goto('https://vod.sooplive.com./');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 1, 'terminal DNS dot keeps provider admission');
    await page.goto('https://player.example.test/');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    // Own-frame admission: generic parent, SOOP child; no top-level-only registration assumption.
    await page.evaluate(url => { const frame = document.createElement('iframe'); frame.src = url; document.body.append(frame); }, SOOP);
    const child = page.frameLocator('iframe');
    await child.locator('video').waitFor();
    const frame = page.frames().find(frame => frame.url() === SOOP)!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await frame.evaluate('window.earlyHistoryPublications'), 1);
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 0);
    await assertAutoTheaterEntry(page, context, 'soop', { url: SOOP, navigate: page => page.evaluate(() => history.pushState(null, '', '/player/211006562')) });
    console.log(`smoke provider scripts: SOOP registration in both worlds, early history, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), navigation, RTE off/on, generic/spoofed host, own-frame admission passed (installed fixture)`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'soopIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}

const PATREON = 'https://www.patreon.com/posts/pilot-post-12345678';
const patreonFixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
window.historyPublications = 0;
window.hostKeys = 0;
window.addEventListener('theater-everywhere-patreon-navigate', () => window.historyPublications++);
history.replaceState(null, '', location.href);
window.earlyHistoryPublications = window.historyPublications;
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
</script></head><body>
<h1 data-tag="post-title">Patreon pilot post</h1>
<video id="video" muted style="width:640px;height:360px"></video>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
</script></body></html>`;

/** Patreon loads per host: installed-extension evidence on intercepted host URLs, as for SOOP. */
export async function assertPatreonProvider(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'patreonIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    if (new URL(route.request().url()).pathname === '/fixture.webm') await route.fulfill({ contentType: 'video/webm', body: media });
    else await route.fulfill({ contentType: 'text/html', body: patreonFixture });
  };
  const hosts = /^https:\/\/(?:www\.patreon\.com\.?|patreon\.com\.evil\.test|player\.example\.test)\//;
  await context.route(hosts, handler);
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, patreonIntegrationEnabled: true }));
    await page.goto('https://www.patreon.com/home');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 1, 'MAIN history hook must precede the first host script');
    await page.evaluate(`history.pushState(null, '', '/posts/pilot-post-12345678')`);
    await page.waitForFunction(() => { const video = document.querySelector('video'); return video && video.readyState >= 2; });
    assert.equal(await page.evaluate('window.historyPublications'), 2, 'a pushState navigation is published to the isolated world');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously, without loading or replaying the key');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    await page.locator('.theater-title-hud-head').filter({ hasText: 'Patreon pilot post' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // Registration survives preference changes.
    await worker.evaluate(() => chrome.storage.sync.set({ patreonIntegrationEnabled: false }));
    await page.goto(PATREON);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-patreon-integration-off') && document.querySelector('video')!.readyState >= 2);
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    await worker.evaluate(() => chrome.storage.sync.set({ patreonIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-patreon-integration-off'));
    await page.locator('.theater-title-hud-head').filter({ hasText: 'Patreon pilot post' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    for (const url of ['https://player.example.test/', 'https://patreon.com.evil.test/']) {
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
      assert.equal(await page.evaluate('window.earlyHistoryPublications'), 0, url);
      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor();
      await page.keyboard.press('Escape');
    }
    await page.goto('https://www.patreon.com./home');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 1, 'terminal DNS dot keeps provider admission');
    await page.goto('https://player.example.test/');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    // Own-frame admission: generic parent, Patreon child.
    await page.evaluate(url => { const frame = document.createElement('iframe'); frame.src = url; document.body.append(frame); }, PATREON);
    await page.frameLocator('iframe').locator('video').waitFor();
    const frame = page.frames().find(frame => frame.url() === PATREON)!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await frame.evaluate('window.earlyHistoryPublications'), 1);
    assert.equal(await page.evaluate('window.earlyHistoryPublications'), 0);
    await assertAutoTheaterEntry(page, context, 'patreon', { url: PATREON, navigate: page => page.evaluate(() => history.pushState(null, '', '/posts/other-post-87654321')) });
    console.log(`smoke provider scripts: Patreon registration in both worlds, early history, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), navigation, RTE off/on, generic/spoofed host, own-frame admission passed (installed fixture)`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'patreonIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}

const VIMEO = 'https://vimeo.com/123456';
const VIMEO_CLIP = 'https://vimeo.com/1160188722';
const vimeoClipFixture = `<!doctype html><html><head><title>Generic fixture title</title></head><body>
<div class="player"><video id="video" muted loop style="width:640px;height:360px"></video></div>
<script>
window.next = { router: { query: { clipId: location.pathname.slice(1) } } };
const load = () => fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
// The host rebuilds its player for each clip.
window.spaTo = id => {
  window.next.router.query = { clipId: id };
  history.pushState(null, '', '/' + id);
  const video = document.createElement('video');
  video.id = 'video'; video.muted = true; video.loop = true; video.style.cssText = 'width:640px;height:360px';
  document.querySelector('.player').replaceChildren(video);
  load();
};
load();
</script></body></html>`;
const vimeoFixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
window.hostKeys = 0;
window.playerConfig = { video: { id: 123456, title: 'Vimeo pilot clip', duration: 1 } };
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
</script></head><body>
<div class="player"><video id="video" muted style="width:640px;height:360px"></video></div>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
</script></body></html>`;

/** Vimeo loads per host: installed-extension evidence on intercepted host URLs, as for SOOP and Patreon. */
export async function assertVimeoProvider(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'vimeoIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    if (new URL(route.request().url()).pathname === '/fixture.webm') await route.fulfill({ contentType: 'video/webm', body: media });
    else await route.fulfill({ contentType: 'text/html', body: new URL(route.request().url()).pathname === '/1160188722' ? vimeoClipFixture : vimeoFixture });
  };
  const hosts = /^https:\/\/(?:vimeo\.com\.?|player\.vimeo\.com|player\.example\.test|vimeo\.com\.evil\.test)\//;
  await context.route(hosts, handler);
  const query = watchBridgeQuery(page);
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, vimeoIntegrationEnabled: true }));
    await page.goto(VIMEO);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
    assert.equal(await query(), 'pilot-query', 'MAIN provider must answer the validated watch bridge');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously, without loading or replaying the key');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    // The title comes from the provider: MAIN reads the player config, the isolated adapter validates it.
    await page.locator('.theater-title-hud-head').filter({ hasText: 'Vimeo pilot clip' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // Registration survives preference changes.
    await worker.evaluate(() => chrome.storage.sync.set({ vimeoIntegrationEnabled: false }));
    await page.goto(VIMEO);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-vimeo-integration-off') && document.querySelector('video')!.readyState >= 2);
    assert.equal(await query(), 'pilot-query', 'MAIN identity stays available with RTE off');
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    await worker.evaluate(() => chrome.storage.sync.set({ vimeoIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-vimeo-integration-off'));
    await page.locator('.theater-title-hud-head').filter({ hasText: 'Vimeo pilot clip' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // Subdomains and the terminal DNS dot keep admission; look-alike hosts stay generic.
    for (const url of ['https://player.vimeo.com/video/123456', 'https://vimeo.com./123456']) {
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
      assert.equal(await query(), 'pilot-query', url);
    }
    for (const url of ['https://player.example.test/', 'https://vimeo.com.evil.test/123456']) {
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
      assert.equal(await query(), null, `${url} must not load the Vimeo provider`);
      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor();
      assert.equal(await page.locator('.theater-title-hud-head').filter({ hasText: 'Vimeo pilot clip' }).count(), 0, url);
      await page.keyboard.press('Escape');
    }
    // The real vimeo.com clip page is a Next.js app without a playerConfig; its router names the clip.
    await assertAutoTheaterEntry(page, context, 'vimeo', { url: VIMEO_CLIP, navigate: page => page.evaluate('window.spaTo("654321")') });
    console.log(`smoke provider scripts: Vimeo registration in both worlds, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), title through the provider, volume through YouTube's player, RTE off/on, subdomain and DNS dot, generic/spoofed host passed`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'vimeoIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}

const YOUTUBE = 'https://www.youtube.com/watch?v=abcdefghijk';
const youtubeFixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
// The page's first script: YouTube's MAIN hooks must already observe responses, and the entry key must beat this listener.
window.earlyWrapped = !/\\[native code\\]/.test(Function.prototype.toString.call(window.fetch))
  && !/\\[native code\\]/.test(Function.prototype.toString.call(Response.prototype.json));
window.hostKeys = 0;
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
window.ytInitialPlayerResponse = { videoDetails: { videoId: 'abcdefghijk', title: 'YouTube pilot video', lengthSeconds: '2' } };
</script></head><body>
<ytd-watch-flexy video-id="abcdefghijk"><div id="movie_player" class="html5-video-player">
<video class="html5-main-video" muted style="width:640px;height:360px"></video></div></ytd-watch-flexy>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
// The volume API of YouTube's player (providers/youtube/volume-main.ts); only the page world can call it.
window.ytVolume = { level: 60, muted: false };
Object.assign(document.getElementById('movie_player'), {
  getVolume: () => ytVolume.level, isMuted: () => ytVolume.muted,
  setVolume: level => { ytVolume.level = level; }, mute: () => { ytVolume.muted = true; }, unMute: () => { ytVolume.muted = false; }
});
</script></body></html>`;

/** YouTube loads per host: installed-extension evidence on intercepted host URLs, as for SOOP. */
export async function assertYoutubeProvider(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'youtubeIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/fixture.webm') await route.fulfill({ contentType: 'video/webm', body: media });
    else await route.fulfill({ contentType: 'text/html; charset=utf-8', body: youtubeFixture });
  };
  const hosts = /^https:\/\/(?:www\.youtube\.com\.?|www\.youtube-nocookie\.com|www\.youtube\.com\.evil\.test|player\.example\.test)\//;
  const ready = () => page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts')
    && (document.querySelector('video')?.readyState ?? 0) >= 2);
  await context.route(hosts, handler);
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, youtubeIntegrationEnabled: true }));
    await page.goto(YOUTUBE);
    await ready();
    assert.equal(await page.evaluate('window.earlyWrapped'), true, 'YouTube harvest must observe responses before the first host script');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously on YouTube');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    // Isolated adapter, MAIN probe and snapshot all come from YouTube's own scripts now.
    await page.locator('.theater-everywhere-title-hud').filter({ hasText: 'YouTube pilot video' }).first().waitFor({ state: 'attached' });
    // The theater's volume is YouTube's: a step crosses from the isolated world to the player through the MAIN half.
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction('window.ytVolume.level === 65');
    await page.locator('.theater-volume-slider[aria-valuetext="65%"]').waitFor({ state: 'attached' });
    // Leaving the watch route through YouTube's SPA events ends a session that began there.
    await page.evaluate(() => {
      history.pushState(null, '', '/feed/subscriptions');
      for (const name of ['yt-navigate-start', 'yt-navigate-finish', 'yt-page-data-updated']) document.dispatchEvent(new Event(name));
    });
    await page.waitForFunction(() => !document.documentElement.classList.contains('theater-everywhere-html-active'));

    // RTE off keeps generic entry; switching it on without a reload brings YouTube's data back.
    await worker.evaluate(() => chrome.storage.sync.set({ youtubeIntegrationEnabled: false }));
    await page.goto(YOUTUBE);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-youtube-integration-off'));
    await ready();
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    await worker.evaluate(() => chrome.storage.sync.set({ youtubeIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-youtube-integration-off'));
    await page.locator('.theater-everywhere-title-hud').filter({ hasText: 'YouTube pilot video' }).first().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // A spoofed host stays generic; the terminal DNS dot keeps admission.
    await page.goto('https://www.youtube.com.evil.test/watch?v=abcdefghijk');
    await ready();
    assert.equal(await page.evaluate('window.earlyWrapped'), false, 'no YouTube script on a look-alike host');
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    await page.keyboard.press('Escape');
    await page.goto('https://www.youtube.com./watch?v=abcdefghijk');
    await ready();
    assert.equal(await page.evaluate('window.earlyWrapped'), true, 'terminal DNS dot keeps YouTube admission');

    // A third-party page embedding YouTube: the embed frame gets YouTube, the generic parent does not.
    await page.goto('https://player.example.test/');
    await ready();
    const embed = 'https://www.youtube-nocookie.com/embed/abcdefghijk';
    await page.evaluate(url => { const frame = document.createElement('iframe'); frame.src = url; frame.width = '640'; frame.height = '360'; document.body.append(frame); }, embed);
    await page.frameLocator('iframe').locator('video').waitFor();
    const frame = page.frames().find(candidate => candidate.url() === embed)!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await frame.evaluate('window.earlyWrapped'), true, 'the embed frame registers YouTube');
    assert.equal(await page.evaluate('window.earlyWrapped'), false, 'the generic parent loads no YouTube script');
    console.log(`smoke YouTube provider scripts: MAIN hooks before the first host script, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), title through the provider, volume through YouTube's player, SPA exit, RTE off/on, spoofed host, terminal dot, embed in a generic page passed (installed fixture)`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'youtubeIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}

const IQIYI = 'https://www.iq.com/play/spring-of-the-blade-episode-1-198yzaqjce8?lang=en_us';
const iqiyiFixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
window.hostKeys = 0;
window.__playerdata__ = { __dash: { data: { tvid: 4546375215960300, program: { video: [{ duration: 1 }] }, p: { bt: 0.2, et: 0.6, ete: 0.9 } } } };
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
</script></head><body>
<h1 class="intl-play-title"><a class="intl-album-title" href="//www.iq.com/album/spring-of-the-blade-2026-1nby7voujqx"><span class="intl-album-title-word-wrap"><span>Spring of The Blade </span></span></a>Episode 1</h1>
<div id="flashbox"><iqpdiv class="iqp-player"><video id="video" muted style="width:640px;height:360px"></video></iqpdiv></div>
<ul class="intl-episodes-list"><li class="selected"><a href="//www.iq.com/play/spring-of-the-blade-episode-1-198yzaqjce8">1</a></li></ul>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
</script></body></html>`;

/** iQIYI loads per host: installed-extension evidence on intercepted host URLs, as for Vimeo and Patreon. */
export async function assertIqiyiProvider(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'iqiyiIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    if (new URL(route.request().url()).pathname === '/fixture.webm') await route.fulfill({ contentType: 'video/webm', body: media });
    else await route.fulfill({ contentType: 'text/html', body: iqiyiFixture });
  };
  const hosts = /^https:\/\/(?:www\.iq\.com|player\.example\.test|www\.iq\.com\.evil\.test|www\.iqiyi\.com)\//;
  await context.route(hosts, handler);
  const query = watchBridgeQuery(page);
  const title = () => page.locator('.theater-title-hud-head').filter({ hasText: 'Spring of The Blade' }).first();
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, iqiyiIntegrationEnabled: true }));
    await page.goto(IQIYI);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
    assert.equal(await query(), 'pilot-query', 'MAIN provider must answer the validated watch bridge');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously, without loading or replaying the key');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    // The title comes from the provider's adapter reading the play heading.
    await title().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // Registration survives preference changes.
    await worker.evaluate(() => chrome.storage.sync.set({ iqiyiIntegrationEnabled: false }));
    await page.goto(IQIYI);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-iqiyi-integration-off') && document.querySelector('video')!.readyState >= 2);
    assert.equal(await query(), 'pilot-query', 'MAIN identity stays available with RTE off');
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    assert.equal(await title().count(), 0, 'no service title with RTE off');
    await worker.evaluate(() => chrome.storage.sync.set({ iqiyiIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-iqiyi-integration-off'));
    await title().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // Look-alike hosts and the domestic iqiyi.com stay generic.
    for (const url of ['https://player.example.test/play/x-198yzaqjce8', 'https://www.iq.com.evil.test/play/x-198yzaqjce8', 'https://www.iqiyi.com/play/x-198yzaqjce8']) {
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts') && document.querySelector('video')!.readyState >= 2);
      assert.equal(await query(), null, `${url} must not load the iQIYI provider`);
      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor();
      assert.equal(await title().count(), 0, url);
      await page.keyboard.press('Escape');
    }
    await assertAutoTheaterEntry(page, context, 'iqiyi', { url: IQIYI });
    console.log(`smoke provider scripts: iQIYI registration in both worlds, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), title through the provider, volume through YouTube's player, RTE off/on, generic/spoofed/domestic host passed`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'iqiyiIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}

const TWITCH = 'https://www.twitch.tv/videos/123456789';
const twitchFixture = `<!doctype html><html><head><title>Generic fixture title</title><script>
// The page's first script: Twitch's MAIN harvest must already observe responses, while fetch stays the host's own.
window.earlyHarvest = !/\\[native code\\]/.test(Function.prototype.toString.call(Response.prototype.json));
window.nativeFetch = /\\[native code\\]/.test(Function.prototype.toString.call(window.fetch));
window.hostKeys = 0;
window.addEventListener('keydown', event => {
  if (event.code === 'KeyT') { window.hostKeys++; event.stopImmediatePropagation(); event.preventDefault(); }
}, true);
</script></head><body>
<div class="video-player"><div data-a-target="video-ref"><video muted style="width:640px;height:360px"></video></div></div>
<h2 data-a-target="video-title" title="Twitch pilot VOD">Twitch pilot VOD</h2>
<section data-test-selector="chat-room-component-layout"><textarea data-a-target="chat-input"></textarea></section>
<script>
fetch('/fixture.webm').then(response => response.blob()).then(blob => { document.querySelector('video').src = URL.createObjectURL(blob); });
</script></body></html>`;

// A live channel page: Twitch's media player sits on the video-ref's React fiber (30 levels up, as measured on
// twitch.tv) and reports the channel it loaded; a live stream's duration is infinite. Its router changes the URL
// first (openChannel) and the player loads the next channel into the same element afterwards (loadChannel).
const twitchLiveFixture = `<!doctype html><html><head><title>Generic fixture title</title></head><body>
<div class="persistent-player"><div class="video-player"><div class="video-ref" data-a-target="video-ref"><video muted style="width:640px;height:360px"></video></div></div></div>
<script>
const video = document.querySelector('video');
const player = { login: location.pathname.slice(1).toLowerCase(), broadcast: '1001' };
Object.defineProperty(video, 'duration', { get: () => Infinity });
const instance = { getHTMLVideoElement: () => video, getLoadedChannelLogin: () => player.login, getState: () => 'Playing',
  getSessionData: () => ({ 'BROADCAST-ID': player.broadcast }) };
let fiber = { memoizedProps: { mediaPlayerInstance: instance } };
for (let depth = 0; depth < 30; depth++) fiber = { return: fiber, memoizedProps: {} };
document.querySelector('.video-ref').__reactFiber$smoke = fiber;
window.openChannel = login => history.pushState({}, '', '/' + login);
window.loadChannel = login => { player.login = login; player.broadcast = '2002'; video.dispatchEvent(new Event('playing')); };
fetch('/fixture.webm').then(response => response.blob()).then(blob => { video.src = URL.createObjectURL(blob); });
</script></body></html>`;

/** Twitch loads per host: installed-extension evidence on intercepted host URLs, as for YouTube. */
export async function assertTwitchProvider(page: Page, context: BrowserContext): Promise<void> {
  const worker = await extensionWorker(context);
  const saved = await worker.evaluate(() => chrome.storage.sync.get(['autoEnterTheater', 'twitchIntegrationEnabled']));
  const media = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
  const handler = async (route: Route) => {
    const { hostname, pathname } = new URL(route.request().url());
    if (pathname === '/fixture.webm') await route.fulfill({ contentType: 'video/webm', body: media });
    else if (hostname === 'www.twitch.tv' && /^\/\w+$/.test(pathname) && pathname !== '/videos') await route.fulfill({ contentType: 'text/html; charset=utf-8', body: twitchLiveFixture });
    else await route.fulfill({ contentType: 'text/html; charset=utf-8', body: twitchFixture });
  };
  const hosts = /^https:\/\/(?:www\.twitch\.tv|player\.twitch\.tv|www\.twitch\.tv\.evil\.test|player\.example\.test)\//;
  const ready = () => page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts')
    && (document.querySelector('video')?.readyState ?? 0) >= 2);
  const title = () => page.locator('.theater-everywhere-title-hud').filter({ hasText: 'Twitch pilot VOD' }).first();
  const query = watchBridgeQuery(page);
  await context.route(hosts, handler);
  try {
    await worker.evaluate(() => chrome.storage.sync.set({ autoEnterTheater: false, twitchIntegrationEnabled: true }));
    await page.goto(TWITCH);
    await ready();
    assert.equal(await page.evaluate('window.earlyHarvest'), true, 'Twitch harvest must observe responses before the first host script');
    assert.equal(await page.evaluate('window.nativeFetch && /\\[native code\\]/.test(Function.prototype.toString.call(window.fetch))'), true,
      'wrapFetch: false leaves the host transport unwrapped');
    assert.equal(await query(), 'pilot-query', 'MAIN provider must answer the validated watch bridge');
    const first = await page.evaluate(() => {
      const begin = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true }));
      return { entered: document.documentElement.classList.contains('theater-everywhere-html-active'), milliseconds: performance.now() - begin };
    });
    assert.equal(first.entered, true, 'first t enters synchronously on Twitch');
    assert.equal(await page.evaluate('window.hostKeys'), 0, 'early key capture beats the host listener');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('theater-everywhere-twitch-stage')), true, 'stage through the provider');
    await title().waitFor({ state: 'attached' });
    // A key typed in the chat stays the chat's, in both worlds.
    await page.locator('[data-a-target="chat-input"]').focus();
    await page.keyboard.press('t');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('theater-everywhere-html-active')), true, 't in the chat input does not exit');
    await page.locator('[data-a-target="chat-input"]').blur();
    await page.keyboard.press('Escape');

    // RTE off keeps the native stage and generic entry; switching it on without a reload brings the title back.
    await worker.evaluate(() => chrome.storage.sync.set({ twitchIntegrationEnabled: false }));
    await page.goto(TWITCH);
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-te-twitch-integration-off'));
    await ready();
    assert.equal(await query(), 'pilot-query', 'MAIN identity stays available with RTE off');
    await page.keyboard.press('t');
    await page.locator('.theater-controls-wrapper').waitFor();
    assert.equal(await title().count(), 0, 'no service title with RTE off');
    await worker.evaluate(() => chrome.storage.sync.set({ twitchIntegrationEnabled: true }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-te-twitch-integration-off'));
    await title().waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');

    // A chat-only popout stays the host's: no harvest observers, no theater, the key reaches Twitch.
    await page.goto('https://www.twitch.tv/popout/somechannel/chat');
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    assert.equal(await page.evaluate('window.earlyHarvest'), false, 'the MAIN runtime stays out of a chat document');
    await page.keyboard.press('t');
    assert.equal(await page.evaluate('window.hostKeys'), 1, 'the popout keeps its keys');
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('theater-everywhere-html-active')), false);

    // A look-alike host stays generic.
    await page.goto('https://www.twitch.tv.evil.test/videos/123456789');
    await ready();
    assert.equal(await page.evaluate('window.earlyHarvest'), false, 'no Twitch script on a look-alike host');
    assert.equal(await query(), null, 'no Twitch watch bridge on a look-alike host');

    // A third-party page embedding Twitch's player: the player frame gets Twitch, the generic parent does not.
    await page.goto('https://player.example.test/');
    await ready();
    const embed = 'https://player.twitch.tv/?video=v123456789&parent=player.example.test';
    await page.evaluate(url => { const frame = document.createElement('iframe'); frame.src = url; frame.width = '640'; frame.height = '360'; document.body.append(frame); }, embed);
    await page.frameLocator('iframe').locator('video').waitFor();
    const frame = page.frames().find(candidate => candidate.url() === embed)!;
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
    assert.equal(await frame.evaluate('window.earlyHarvest'), true, 'the player frame registers Twitch');
    assert.equal(await page.evaluate('window.earlyHarvest'), false, 'the generic parent loads no Twitch script');
    await assertAutoTheaterEntry(page, context, 'twitch', { url: TWITCH });
    await assertAutoTheaterEntry(page, context, 'twitch', {
      url: 'https://www.twitch.tv/somechannel?sr=a',
      navigate: async page => {
        type Router = { openChannel(login: string): void; loadChannel(login: string): void };
        await page.evaluate(() => (window as unknown as Router).openChannel('otherchannel'));
        await page.evaluate(() => (window as unknown as Router).loadChannel('otherchannel'));
      }
    });
    console.log(`smoke Twitch provider scripts: MAIN harvest before the first host script with fetch unwrapped, first t synchronous (${first.milliseconds.toFixed(1)} ms; includes existing theater work), stage and title through the provider, chat keys, RTE off/on, chat-only popout, spoofed host, player embed in a generic page, AutoTheater on a VOD and on live channels across an SPA channel switch passed (installed fixture)`);
  } finally {
    await context.unroute(hosts, handler);
    await worker.evaluate(async saved => {
      await chrome.storage.sync.remove(['autoEnterTheater', 'twitchIntegrationEnabled']);
      await chrome.storage.sync.set(saved);
    }, saved);
  }
}
