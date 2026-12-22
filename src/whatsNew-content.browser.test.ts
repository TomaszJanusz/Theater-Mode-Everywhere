import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';


import { sharedEngineBrowsers } from './test-utils/engine-browsers';
import { bundleModules } from './test-utils/player-boot';
import { readStylesheet } from './test-utils/styles';
import { skipUnlessEngine, testEngines } from './test-utils/test-engines';

const bundle = bundleModules([
  "export { buildWhatsNewContent, WHATS_NEW_RELEASES } from './whatsNew-content';",
  "export { openWhatsNewDialog } from './whatsNew';",
  "export { languageRuntime } from './i18n-runtime';"
], 'Announcement');
const browsers = sharedEngineBrowsers();
const catalogs = Object.fromEntries(['en', 'pl', 'ar'].map(locale => [locale,
  JSON.parse(readFileSync(new URL(`../_locales/${locale}/messages.json`, import.meta.url), 'utf8'))
]));

it('renders static English semantic content safely and refreshes localized dialog labels in place', { skip: skipUnlessEngine('chromium'), timeout: 30_000 }, async t => {
  const page = await (await browsers.chromium.newContext(t)).newPage();
  await page.setContent('<html><body><button id="opener">Open</button></body></html>');
  await page.evaluate('window.__name = value => value');
  await page.evaluate(catalogs => {
    const sent: string[] = [];
    Object.assign(window, { sent, chrome: {
      runtime: { sendMessage: async ({ action, locale }: { action: string; locale: string }) => { sent.push(action); return catalogs[locale]; } },
      storage: { local: { get: async () => ({ pendingUpdate: { version: '2.2.0', since: '2.1' } }) } }
    } });
    // Any HTML parsing in the announcement/dialog renderer fails this regression.
    Object.defineProperty(Element.prototype, 'innerHTML', { set() { throw new Error('HTML parsing is forbidden'); } });
  }, catalogs);
  await page.addScriptTag({ content: bundle });
  await page.locator('#opener').focus();
  await page.evaluate('void Announcement.openWhatsNewDialog()');
  await page.getByRole('dialog').waitFor();
  // Opening the highlights acknowledges the announced update; the background owns that write.
  assert.deepEqual(await page.evaluate('sent'), ['acknowledge-update']);
  const root = page.locator('.whats-new-content');
  assert.equal(await root.getAttribute('lang'), 'en');
  assert.equal(await root.getAttribute('dir'), 'ltr');
  // A 2.1 upgrader (announced since 2.1) sees 2.2 only.
  assert.deepEqual(await root.locator('h3 strong').allTextContents(), ['Here is Theater Mode Everywhere 2.2!']);
  assert.equal(await root.locator(':scope > p').first().textContent(), "I'm happy to share 2.2. Echoey recordings are easier to listen to, the channel behind a video now sits beside its title, and YouTube playlists, video quality and a sleep timer are in the theater player.");
  assert.equal(await root.locator(':scope > p strong').textContent(), 'the theater player');
  assert.deepEqual(await root.locator('ul > li').allTextContents(), [
    "Videos recorded in echoing rooms are easier to listen to with Echo reduction in the player's Audio settings (Off, Light or Strong). It works only in the range of the human voice, and only on the tail that lingers after someone stops speaking, so deep bass and most music are left as they were. If audio effects ever leave the sound noticeably behind the picture on your speakers or headphones, a note under the audio settings says by how much and how to fix it.",
    "With Rich Theater Experience, the creator's name and avatar sit next to the title in an arrow tinted with the color of their avatar, on YouTube, Twitch, bilibili.com, SOOP, Vimeo and Patreon. Click it to open their page in a new tab while your video keeps playing, hover a collaboration to see each creator in their own color, or open a creator from YouTube's end-of-video recommendations. Prefer just the title? Turn off Channel beside the title in Settings → Appearance, or Show the channel for one service.",
    "Keep tabs from talking over each other with Pause other tabs in Settings → Features (off by default). When the tab you're using starts playing sound, videos and music in your other tabs and windows pause automatically, even outside theater mode. Calls and muted videos are left alone, a short notification sound doesn't pause anything, and nothing resumes until you press play.",
    "No need to leave theater mode to change Video quality on YouTube and Twitch anymore. With Rich Theater Experience on, the player's settings menu lists the resolutions the service offers alongside Auto, for both live streams and past broadcasts, and YouTube remembers your pick for the next video too.",
    "Watching a YouTube playlist, mix or queue? A Playlist button beside Previous and Next (or Shift+Q) opens the list above the controls bar when Rich Theater Experience is on, so you can see what's next and jump to another video.",
    "For late-night watching, set a Sleep timer in the player's settings menu (from 15 minutes up to 4 hours) or press Shift+S to step through durations, and playback pauses across your theater tabs when time is up. While it runs, a small moon beside the settings button counts down the minutes left.",
    'Theater mode now has one volume for every service and remembers the level you last used, on any site, in a new tab and after a reload.',
    "Twitch live channels now work with AutoTheater, opening theater mode once a stream plays while waiting behind Twitch's content warning if there is one. On streams where Twitch offers live rewind, you can also rewind with the timeline or seek keys and click LIVE to jump back to the live edge.",
    "Reddit joins Rich Theater Experience, so video posts show their own title instead of the page name and list their captions in the subtitles menu (turning them on automatically if Reddit's captions were on). Moving to another video post updates both, and pressing Space to play or pause now works there too.",
    "Looking for a specific key? A new search box in Settings → Keyboard shortcuts lets you filter by action name or key combination, and pressing Esc brings the full list back.",
    "And plenty of smaller fixes along the way: the volume you set on YouTube stays when the next video starts, a setting you change in one tab won't be overwritten by another open tab, YouTube chapters show up when you open a video from Home or search, and titles on Twitch and bilibili.com keep up when the stream or video changes."
  ]);
  // Key names are key caps (text only), not plain words.
  assert.deepEqual(await root.locator('kbd').allTextContents(), ['Shift', 'Q', 'Shift', 'S', 'Space', 'Esc']);
  assert.deepEqual(await root.locator('li strong').allTextContents(), [
    'Echo reduction',
    "the creator's name and avatar sit next to the title",
    'Pause other tabs',
    'Video quality',
    'Playlist',
    'Sleep timer',
    'one volume for every service',
    'Twitch live channels',
    'Reddit',
    'search box in Settings → Keyboard shortcuts'
  ]);
  // 2.2 alone has no external contributor thanks note, so the dialog note stays hidden.
  assert.equal(await page.locator('.whats-new-thanks').count(), 0);
  assert.equal(await page.locator('.te-dialog-note').isHidden(), true);
  await page.locator('.te-dialog-btn-primary').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.te-dialog-close').evaluate(el => el === document.activeElement), true, 'close button is in the focus loop');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.te-dialog-body').evaluate(el => el === document.activeElement), true, 'shared scroll area is in the focus loop');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.te-dialog-btn-primary').evaluate(el => el === document.activeElement), true, 'focus wraps back to primary button');
  const englishBody = await root.textContent();
  for (const locale of ['pl', 'ar', 'en']) {
    await page.evaluate(`Announcement.languageRuntime.set('${locale}')`);
    assert.equal(await page.locator('.te-dialog-title').textContent(), catalogs[locale].whatsNewDialogTitle.message);
    assert.equal(await page.locator('.te-dialog-btn-primary').textContent(), catalogs[locale].dialogAcknowledge.message);
    assert.equal(await root.textContent(), englishBody);
    assert.equal(await page.locator('.te-dialog-close').getAttribute('aria-label'), catalogs[locale].dialogClose.message);
  }
  // Even HTML-like text can only become text nodes; the renderer has no HTML sink.
  const payload = '<script>throw new Error("injected")</script><img src=x onerror=alert(1)>';
  const safe = await page.evaluate(payload => {
    const api = (window as unknown as { Announcement: {
      WHATS_NEW_RELEASES: Array<{ heading: string }>; buildWhatsNewContent(): HTMLElement;
    } }).Announcement;
    api.WHATS_NEW_RELEASES[0].heading = payload;
    const content = api.buildWhatsNewContent();
    return { heading: content.querySelector('h3')?.textContent, injected: content.querySelectorAll('script, img').length };
  }, payload);
  assert.deepEqual(safe, { heading: payload, injected: 0 });
  // A link is only ever an absolute https: address; any other keeps its text without becoming a link.
  const links = await page.evaluate(() => {
    const api = (window as unknown as { Announcement: {
      WHATS_NEW_RELEASES: Array<{ thanks: unknown[] }>; buildWhatsNewContent(): HTMLElement;
    } }).Announcement;
    api.WHATS_NEW_RELEASES[0].thanks = ['Thanks to ', ...['javascript:alert(1)', 'http://github.com/wesleyel', '//github.com/wesleyel', 'data:text/html,x', 'https://github.com/wesleyel']
      .map((href, index) => ({ link: `link${index}`, href }))];
    const thanks = api.buildWhatsNewContent().querySelector('.whats-new-thanks')!;
    return { text: thanks.textContent, hrefs: [...thanks.querySelectorAll('a')].map(link => link.getAttribute('href')) };
  });
  assert.deepEqual(links, { text: 'Thanks to link0link1link2link3link4', hrefs: ['https://github.com/wesleyel'] });
  await page.locator('.te-dialog-btn-primary').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#opener').evaluate(el => el === document.activeElement), true);
});

it('shows older releases below 2.2, keeping their thanks notes and profile links in the focus loop', { skip: skipUnlessEngine('chromium'), timeout: 30_000 }, async t => {
  const page = await (await browsers.chromium.newContext(t)).newPage();
  await page.setContent('<html><body></body></html>');
  await page.evaluate('window.__name = value => value');
  await page.evaluate(catalogs => {
    Object.assign(window, { chrome: {
      runtime: { sendMessage: async ({ locale }: { locale: string }) => catalogs[locale] },
      storage: { local: { get: async () => ({ pendingUpdate: { version: '2.2.0', since: '1.9' } }) } }
    } });
  }, catalogs);
  await page.addScriptTag({ content: bundle });
  await page.evaluate('void Announcement.openWhatsNewDialog()');
  await page.getByRole('dialog').waitFor();
  assert.deepEqual(await page.locator('.whats-new-content h3 strong').allTextContents(),
    ['Here is Theater Mode Everywhere 2.2!', 'Here is Theater Mode Everywhere 2.1!', 'Here is Theater Mode Everywhere 2.0!']);
  assert.deepEqual(await page.locator('.whats-new-thanks em').allTextContents(), [
    'Big thanks to @wesleyel for the groundwork behind the playback speed keys and holding Seek Forward for 2x.',
    'Big thanks to @liango2 for the idea of the always-visible interface and to Denis for the idea of automatically entering theater mode.'
  ]);
  const profiles = page.locator('.whats-new-thanks a');
  assert.deepEqual(await profiles.evaluateAll(links => links.map(link => ({
    text: link.textContent, href: link.getAttribute('href'), target: link.getAttribute('target'), rel: link.getAttribute('rel')
  }))), [
    { text: '@wesleyel', href: 'https://github.com/wesleyel', target: '_blank', rel: 'noopener noreferrer' },
    { text: '@liango2', href: 'https://github.com/liango2', target: '_blank', rel: 'noopener noreferrer' }
  ]);
  assert.equal(await page.locator('.whats-new-thanks').getAttribute('lang'), 'en');
  assert.equal(await page.locator('.whats-new-thanks').getAttribute('dir'), 'ltr');
  await page.locator('.te-dialog-btn-primary').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.getByRole('link', { name: '@wesleyel' }).evaluate(el => el === document.activeElement), true, '@wesleyel is in the focus loop');
});

for (const engine of testEngines()) {
  it(`${engine}: highlights keep thanks and actions visible while scrolling and resizing`, { timeout: 30_000 }, async t => {
    const page = await (await browsers[engine].newContext(t, { viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' })).newPage();
    await page.setContent('<html><body><button id="opener">Open</button></body></html>');
    await page.addStyleTag({ content: readStylesheet(new URL('../options/options.css', import.meta.url)) });
    // Settings marks its root through the shared observer; this harness has no extension runtime.
    await page.addStyleTag({ content: readFileSync(new URL('../src/appearance-tokens.css', import.meta.url), 'utf8') });
    await page.evaluate('window.__name = value => value');
    await page.evaluate(() => {
      document.documentElement.dataset.motion = 'reduced';
      Object.assign(window, { chrome: {
        runtime: { sendMessage: async () => undefined },
        // Announced since 2.0: shows 2.2 above 2.1, whose thanks note pins below the scroll body.
        storage: { local: { get: async () => ({ pendingUpdate: { version: '2.2.0', since: '2.0' } }) } }
      } });
    });
    await page.addScriptTag({ content: bundle });
    await page.locator('#opener').focus();
    await page.evaluate('void Announcement.openWhatsNewDialog()');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal((await dialog.boundingBox())!.width, 850);
    const scroll = page.locator('.te-dialog-body');
    const thanks = page.locator('.whats-new-thanks');
    const initialThanks = await thanks.boundingBox();
    assert.ok(await scroll.evaluate(el => el.scrollHeight > el.clientHeight));
    await scroll.focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const el = document.querySelector('.te-dialog-body')!;
      return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1;
    });
    assert.deepEqual(await thanks.boundingBox(), initialThanks);
    // The body's scroll shadow ends exactly at the note's separator: no gap, no overlap, in every scroll state.
    const meets = () => page.evaluate(() => document.querySelector('.te-dialog-note')!.getBoundingClientRect().top
      - document.querySelector('.te-dialog-body')!.getBoundingClientRect().bottom);
    assert.ok(Math.abs(await meets()) < 0.5);
    await page.evaluate(() => { document.querySelector('.te-dialog-body')!.scrollTop = 0; });
    assert.ok(Math.abs(await meets()) < 0.5);
    for (const viewport of [{ width: 375, height: 550 }, { width: 800, height: 400 }]) {
      await page.setViewportSize(viewport);
      for (const locator of [dialog, thanks, page.locator('.te-dialog-close'), page.locator('.te-dialog-btn-primary')]) {
        const box = (await locator.boundingBox())!;
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height);
      }
      assert.ok(await scroll.evaluate(el => el.clientHeight > 0 && el.scrollWidth <= el.clientWidth));
    }
    // A profile link opens in a new tab and leaves the highlights open.
    await page.context().route('https://github.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Profile</title>' }));
    const [profile] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('link', { name: '@wesleyel' }).click()]);
    await profile.waitForLoadState();
    assert.equal(profile.url(), 'https://github.com/wesleyel');
    assert.equal(await profile.evaluate(() => window.opener), null);
    await profile.close();
    await dialog.waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await page.locator('#opener').evaluate(el => el === document.activeElement));
    await page.evaluate('void Announcement.openWhatsNewDialog()');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await page.locator('#opener').evaluate(el => el === document.activeElement));
  });
}
