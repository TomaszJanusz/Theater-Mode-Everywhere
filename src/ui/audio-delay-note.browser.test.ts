import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Page } from 'playwright';

import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { bootPlayer, enterTheater } from '../test-utils/player-boot';
import { testEngines } from '../test-utils/test-engines';

const browsers = sharedEngineBrowsers();
const note = (ms: number) => `Sound lags the picture by about ${ms} ms on this audio device. To fix it, turn off audio effects and volume boost, then reload the page.`;

/**
 * A canvas stream, and a stand-in for the MAIN world: it answers every audio settings event the way the runtime does
 * (media-audio-runtime-wiring.browser.test.ts proves that), routing the element on its first non-neutral setting and
 * then publishing `window.reportedOutput` as its context's report. It counts the events, so a test can tell which
 * reads were refreshed.
 */
const FIXTURE = `<!doctype html><html><head><title>Audio delay</title>
  <style>body { margin:0; background:#111; } video { width:960px; height:540px; background:#000; }</style>
  </head><body><div class="video-js"><video id="player" title="Audio delay" muted playsinline></video></div>
  <script>
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const video = document.getElementById('player');
    video.srcObject = canvas.captureStream(12);
    video.play();
    window.reportedOutput = '0.010666666666666666 48000';
    window.settingsEvents = 0;
    window.addEventListener('theater-everywhere-audio', event => {
      const media = event.composedPath()[0];
      window.settingsEvents++;
      if (media.dataset.theaterBoostReady !== 'true' && media.dataset.theaterVoice === 'light') media.dataset.theaterBoostReady = 'true';
      if (media.dataset.theaterBoostReady === 'true') media.dataset.theaterAudioOutput = window.reportedOutput;
    }, true);
  </script></body></html>`;

async function boot(page: Page): Promise<void> {
  await page.route('http://audio-delay.test/**', route => route.fulfill({ contentType: 'text/html', body: FIXTURE }));
  await page.goto('http://audio-delay.test/');
  await bootPlayer(page, { settings: { keepControlsVisible: true } });
  await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).readyState >= 2);
  await enterTheater(page);
  await page.locator('.player-settings-btn').click();
  await page.locator('.theater-settings-menu.visible').waitFor();
}

/** The audio note as shown, and how many processing rows stay beside it. */
function audioMenu(page: Page) {
  return page.evaluate(`(() => {
    const root = document.getElementById('theater-everywhere-ui').shadowRoot;
    const visible = (element) => Boolean(element && element.getClientRects().length);
    const note = root.querySelector('.theater-settings-note');
    return {
      note: visible(note) ? note.textContent : null,
      rows: [...root.querySelectorAll('.theater-settings-menu [data-settings-group="processing"] .theater-settings-row')].filter(visible).length
    };
  })()`) as Promise<{ note: string | null; rows: number }>;
}

const waitForNote = (page: Page, text: string | null) => page.waitForFunction(text => {
  const shown = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector<HTMLElement>('.theater-settings-note');
  return (shown && shown.getClientRects().length ? shown.textContent : null) === text;
}, text);

describe('the audio delay note', () => {
  for (const engine of testEngines()) {
    it(`appears below the audio rows only while a routed element's output is slow, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 800 } })).newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await boot(page);
      assert.deepEqual(await audioMenu(page), { note: null, rows: 5 }, 'nothing is routed yet');

      // Voice routes the element; Chromium has not measured the output yet, so its report is the base latency alone.
      const voice = (direction: 1 | -1) => page.locator(`.audio-voice-btn .theater-stepper-btn[data-direction="${direction}"]`).click();
      await voice(1);
      await page.waitForFunction(() => document.querySelector('video')!.dataset.theaterAudioOutput !== undefined);
      assert.deepEqual(await audioMenu(page), { note: null, rows: 5 });

      // Chromium finishes measuring the output without telling anyone: the change made with the menu open asks again.
      const report = (output: string) => page.evaluate(next => { (window as unknown as { reportedOutput: string }).reportedOutput = next; }, output);
      await report('0.13 48000');
      await waitForNote(page, note(140));

      // A slower output, reported while the menu is closed: opening it asks the MAIN world again.
      await page.keyboard.press('Escape');
      await page.locator('.theater-settings-menu.visible').waitFor({ state: 'detached' });
      await report('0.15 48000');
      const before = await page.evaluate(() => (window as unknown as { settingsEvents: number }).settingsEvents);
      await page.locator('.player-settings-btn').click();
      await waitForNote(page, note(160));
      assert.ok(await page.evaluate(() => (window as unknown as { settingsEvents: number }).settingsEvents) > before);
      // 150 ms of output and 12 ms of voice processing; the rows stay, and the note reads as a sentence.
      assert.deepEqual(await audioMenu(page), { note: note(160), rows: 5 });
      const style = await page.locator('.theater-settings-note').evaluate(element => {
        const { letterSpacing, textAlign, textTransform } = getComputedStyle(element);
        return { letterSpacing, textAlign, textTransform };
      });
      assert.deepEqual(style, { letterSpacing: 'normal', textAlign: 'start', textTransform: 'none' });

      // Turning the effect off leaves the element routed and the delay in place.
      await voice(-1);
      await waitForNote(page, note(150));

      // A fast output shows nothing.
      await report('0.03 48000');
      await voice(1);
      await waitForNote(page, null);
      assert.deepEqual(errors, []);
    });
  }
});
