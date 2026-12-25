import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';

import type { Frame, Page } from 'playwright';

import { installChromeStub } from '../test-utils/chrome-stub';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { bundlePlayer, enterTheater, playerStylesheets } from '../test-utils/player-boot';
import { testEngines } from '../test-utils/test-engines';
import { canvasVideoFixture, serveFixture } from '../test-utils/video-fixtures';

import { CENTERED_HUD_VISIBLE_MS, HUD_FADE_OUT_MS } from './hud';

const browsers = sharedEngineBrowsers();
const FIXTURE = canvasVideoFixture({ title: 'Lost extension fixture' });
const CATALOG = Object.fromEntries(Object.entries(JSON.parse(
  readFileSync(new URL('../../_locales/pl/messages.json', import.meta.url), 'utf8')) as Record<string, { message: string }>)
  .map(([key, { message }]) => [key, message]));
const NOTICE = CATALOG.extensionUpdatedNotice;

// A Polish browser. `loseExtension` leaves what Chromium 152 leaves in an open page when the extension reloads: the
// objects stay, `runtime.id` goes, and every call throws.
const EXTENSION = `(() => {
  const messages = ${JSON.stringify(CATALOG)};
  window.sent = [];
  Object.assign(window.chrome, {
    runtime: { id: 'extension', sendMessage: (message, reply) => { window.sent.push(message.action); reply?.(); return Promise.resolve(); } },
    i18n: { getMessage: key => messages[key] ?? '' }
  });
  window.loseExtension = () => {
    const lost = () => { throw new Error('Extension context invalidated.'); };
    delete chrome.runtime.id;
    chrome.runtime.sendMessage = chrome.i18n.getMessage = lost;
    for (const area of [chrome.storage.sync, chrome.storage.local]) area.get = area.set = lost;
  };
})()`;

/** The installed player's order: the extension API is there before the content script evaluates; `installed: false` leaves it without an id. */
async function boot(frame: Page | Frame, { installed = true } = {}): Promise<void> {
  const styles = playerStylesheets();
  await installChromeStub(frame, { sync: { keepControlsVisible: true }, local: {} });
  await frame.evaluate(EXTENSION);
  if (!installed) await frame.evaluate('delete chrome.runtime.id');
  await frame.addScriptTag({ content: 'window.__name = fn => fn;' });
  await frame.addStyleTag({ content: styles.page });
  await frame.addScriptTag({ content: bundlePlayer() });
  await frame.evaluate(`TheaterTest.setPlayerUiCss(${JSON.stringify(styles.ui)}); TheaterTest.bootstrapPlayerRuntime();`);
  await frame.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
}

const lose = (frame: Page | Frame) => frame.evaluate('loseExtension()');
const sent = (frame: Page | Frame, action: string) => frame.evaluate(`sent.filter(sent => sent === '${action}').length`);
/** The centred notice; it renders in the same task as the action that reports it. */
const notices = (frame: Page | Frame) => frame.locator('.theater-everywhere-volume-overlay').allInnerTexts();

async function clickSettingsRow(page: Page): Promise<void> {
  await page.locator('.player-settings-btn').click();
  await page.locator('.extension-settings-btn').click();
  await page.locator('.theater-settings-menu').waitFor({ state: 'hidden' });
}

describe('a page whose extension was updated', () => {
  for (const engine of testEngines()) {
    const open = async (t: TestContext) => {
      const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
      await page.clock.install();
      return page;
    };
    /** Past the notice, its fade and the lockout between two theater toggles. */
    const pass = (page: Page) => page.clock.runFor(CENTERED_HUD_VISIBLE_MS + HUD_FADE_OUT_MS);

    it(`says nothing while the extension is there in ${engine}`, { timeout: 45_000 }, async t => {
      const page = await open(t);
      await serveFixture(page, FIXTURE, 'http://lost-extension.test/');
      await boot(page);
      await enterTheater(page);
      assert.deepEqual(await notices(page), []);
      await clickSettingsRow(page);
      assert.equal(await sent(page, 'open-options-page'), 1);
      assert.deepEqual(await notices(page), []);
    });

    it(`says nothing on a page that never had the extension in ${engine}`, { timeout: 45_000 }, async t => {
      const page = await open(t);
      await serveFixture(page, FIXTURE, 'http://lost-extension.test/');
      await boot(page, { installed: false });
      await enterTheater(page);
      assert.deepEqual(await notices(page), []);
      await clickSettingsRow(page);
      assert.deepEqual(await notices(page), []);
    });

    it(`asks for a reload on the first entry and on each action that needs the extension in ${engine}`, { timeout: 45_000 }, async t => {
      const page = await open(t);
      await serveFixture(page, FIXTURE, 'http://lost-extension.test/');
      await boot(page);
      await lose(page);
      await enterTheater(page);
      // In the browser's language, although native i18n is gone by now.
      assert.deepEqual(await notices(page), [NOTICE]);
      await pass(page);
      assert.deepEqual(await notices(page), []);

      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor({ state: 'detached' });
      await pass(page);
      await enterTheater(page);
      assert.deepEqual(await notices(page), []);

      await clickSettingsRow(page);
      assert.deepEqual(await notices(page), [NOTICE]);
      await pass(page);

      await page.keyboard.press('Shift+S');
      assert.deepEqual(await notices(page), [NOTICE]);
      await pass(page);

      await page.locator('.player-settings-btn').click();
      await page.locator('.sleep-timer-btn .theater-stepper-btn[data-direction="1"]').click();
      assert.deepEqual(await notices(page), [NOTICE]);
      await pass(page);

      await page.keyboard.press('h');
      // The rest of the player falls back to English without native i18n.
      await page.getByRole('button', { name: 'Customize shortcuts' }).click();
      assert.deepEqual(await notices(page), [NOTICE]);

      // Leaving theater takes the notice with it.
      await page.locator('.theater-help-overlay').waitFor({ state: 'detached' });
      await page.keyboard.press('t');
      await page.locator('.theater-controls-wrapper').waitFor({ state: 'detached' });
      assert.deepEqual(await notices(page), []);
    });

    it(`reports an update that arrives during theater once Settings is asked for in ${engine}`, { timeout: 45_000 }, async t => {
      const page = await open(t);
      await serveFixture(page, FIXTURE, 'http://lost-extension.test/');
      await boot(page);
      await enterTheater(page);
      await lose(page);
      await clickSettingsRow(page);
      assert.deepEqual(await notices(page), [NOTICE]);
    });

    it(`shows one notice for an embedded player, in its own frame, in ${engine}`, { timeout: 45_000 }, async t => {
      const page = await open(t);
      await page.route('http://embedder.test/', route => route.fulfill({ contentType: 'text/html',
        body: '<body style="margin:0"><iframe src="http://lost-extension.test/" style="width:1200px;height:650px;border:0"></iframe></body>' }));
      await page.route('http://lost-extension.test/', route => route.fulfill({ contentType: 'text/html', body: FIXTURE }));
      await page.goto('http://embedder.test/');
      const child = page.frame({ url: 'http://lost-extension.test/' })!;
      for (const frame of [page, child]) {
        await boot(frame);
        await lose(frame);
      }
      await child.locator('video').hover();
      await child.locator('body').press('t');
      await page.locator('iframe[data-theater-everywhere]').waitFor({ state: 'attached' });
      await child.locator('.theater-controls-wrapper.visible').waitFor();
      assert.deepEqual(await notices(child), [NOTICE]);
      assert.deepEqual(await notices(page), []);
    });
  }
});
