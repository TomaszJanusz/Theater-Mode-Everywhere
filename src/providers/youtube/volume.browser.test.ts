import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { chromium, firefox, type Page } from 'playwright';

import { bootPlayer, bundlePlayer, enterTheater } from '../../test-utils/player-boot';
import { exitTheater } from '../../test-utils/player-scenarios/state';
import { sharedTestBrowser } from '../../test-utils/test-browser';
import { selectTestEngines } from '../../test-utils/test-engines';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const MEDIA = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
const browsers = { Chromium: sharedTestBrowser(chromium), Firefox: sharedTestBrowser(firefox) };

// YouTube's volume model, as measured logged out on 2026-12-18: the player keeps its own level and mute (the API
// behind its slider and mute button) and applies them to the element itself, scaled by its loudness normalization:
// during an ad the element sat at 16% while getVolume() said 60. Every video it starts gets the player's level again,
// so a level written only to the element is lost at the next video. `window.yt.api = false` takes the API away
// (another player or a changed YouTube); `window.yt.adopt = false` makes setVolume ignore the level, and
// `window.yt.throws = true` makes every call throw, as the API can while YouTube replaces its player.
const PAGE = `<!doctype html><meta charset="utf-8"><title>YouTube volume</title>
<style>body{margin:0;background:#111}#movie_player{width:960px;height:540px;position:relative}video{width:960px;height:540px}</style>
<div id="movie_player" class="html5-video-player"><div class="html5-video-container"><video src="/vod.webm"></video></div></div>
<script>
  const player = document.getElementById('movie_player');
  const video = player.querySelector('video');
  const yt = window.yt = { level: 60, muted: false, scale: 1, api: new URLSearchParams(location.search).get('api') !== 'no', adopt: true, throws: false, calls: [] };
  const apply = () => { video.volume = yt.level / 100 * yt.scale; video.muted = yt.muted; };
  const live = () => { if (yt.throws) throw new Error('the player is being replaced'); };
  if (yt.api) Object.assign(player, {
    getVolume: () => (live(), yt.level),
    isMuted: () => (live(), yt.muted),
    setVolume: level => { live(); yt.calls.push('setVolume'); if (yt.adopt) yt.level = Math.round(level); apply(); },
    mute: () => { live(); yt.calls.push('mute'); yt.muted = true; apply(); },
    unMute: () => { live(); yt.calls.push('unMute'); yt.muted = false; apply(); }
  });
  window.nextVideo = () => new Promise(resolve => {
    video.addEventListener('loadedmetadata', () => { apply(); resolve(); }, { once: true });
    video.src = '/vod.webm?next';
  });
  window.startAd = scale => { player.classList.add('ad-showing'); yt.scale = scale; apply(); };
  window.endAd = () => { player.classList.remove('ad-showing'); yt.scale = 1; apply(); };
  // YouTube's own slider, outside theater.
  window.youtubeSlider = level => { yt.level = level; apply(); };
  apply();
</script>`;

const SETTINGS = { keepControlsVisible: true, volumeBoostEnabled: true };

const routeYoutube = (page: Page) => page.route('https://www.youtube.com/**', route => route.fulfill(
  new URL(route.request().url()).pathname === '/vod.webm' ? { body: MEDIA, contentType: 'video/webm' } : { contentType: 'text/html', body: PAGE }));

async function boot(page: Page, query = ''): Promise<void> {
  await routeYoutube(page);
  await page.goto(`https://www.youtube.com/watch?v=volume${query}`);
  await page.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
  await bootPlayer(page, { settings: SETTINGS, mainWorld: true, bundle: bundlePlayer() });
  await enterTheater(page);
}

type Levels = { slider: string | null; element: number; elementMuted: boolean; youtube: number; youtubeMuted: boolean };

const levels = (page: Page): Promise<Levels> => page.evaluate(() => {
  const slider = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-volume-slider');
  const video = document.querySelector('video')!;
  const yt = (window as unknown as { yt: { level: number; muted: boolean } }).yt;
  return {
    slider: slider?.getAttribute('aria-valuetext') ?? null,
    element: Math.round(video.volume * 100),
    elementMuted: video.muted,
    youtube: yt.level,
    youtubeMuted: yt.muted
  };
});

/** The slider repaints on the element's `volumechange`, a task after the change; wait for the expected reading. */
async function expectLevels(page: Page, expected: Partial<Levels>, message: string): Promise<void> {
  await page.waitForFunction(expected => {
    const slider = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-volume-slider');
    return expected.slider === undefined || slider?.getAttribute('aria-valuetext') === expected.slider;
  }, expected, { timeout: 5_000 }).catch(() => {});
  const actual = await levels(page);
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, actual[key as keyof Levels]])), expected, message);
}

async function press(page: Page, key: string, times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
}

for (const name of selectTestEngines(['Chromium', 'Firefox'] as const, name => name)) {
  it(`${name}: theater volume is YouTube's own, kept for the next video, through ads, mute and boost`, { timeout: 60_000 }, async t => {
    const page = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await boot(page);
    await expectLevels(page, { slider: '60%', element: 60, youtube: 60 }, 'theater starts at YouTube\'s level');

    await press(page, 'ArrowUp', 8);
    await expectLevels(page, { slider: '100%', element: 100, youtube: 100 }, 'the level goes to YouTube\'s player');
    await page.evaluate(() => (window as unknown as { nextVideo(): Promise<void> }).nextVideo());
    await expectLevels(page, { slider: '100%', element: 100, youtube: 100 }, 'YouTube keeps it for the next video');

    // An ad plays quieter than the level YouTube reports; the slider shows YouTube's level and a step moves it.
    await page.evaluate(() => (window as unknown as { startAd(scale: number): void }).startAd(0.27));
    await expectLevels(page, { slider: '100%', element: 27, youtube: 100 }, 'the ad keeps YouTube\'s scaling');
    await press(page, 'ArrowDown');
    await expectLevels(page, { slider: '95%', element: 26, youtube: 95 }, 'a step during the ad is YouTube\'s');
    await page.evaluate(() => (window as unknown as { endAd(): void }).endAd());
    await expectLevels(page, { slider: '95%', element: 95, youtube: 95 }, 'the content returns at the new level');

    await press(page, 'm');
    await expectLevels(page, { slider: '0%', elementMuted: true, youtube: 95, youtubeMuted: true }, 'mute is YouTube\'s mute');
    await press(page, 'ArrowDown');
    await expectLevels(page, { slider: '0%', youtube: 90, youtubeMuted: true }, 'a step down while muted keeps it muted');
    await press(page, 'ArrowUp');
    await expectLevels(page, { slider: '95%', element: 95, elementMuted: false, youtube: 95, youtubeMuted: false }, 'a step up unmutes');
    await page.locator('.volume-btn').click();
    await expectLevels(page, { slider: '0%', youtubeMuted: true }, 'the speaker button mutes YouTube');
    await page.locator('.volume-btn').click();
    await expectLevels(page, { slider: '95%', youtube: 95, youtubeMuted: false }, 'and unmutes it at its level');

    // Above 100% the boost is the extension's gain on top of YouTube at full level.
    await press(page, 'ArrowUp', 2);
    await expectLevels(page, { slider: '120%', element: 100, youtube: 100 }, 'boost keeps YouTube at 100');
    await press(page, 'ArrowDown');
    await expectLevels(page, { slider: '100%', youtube: 100 }, 'back to 100% without boost');
    await page.locator('.theater-volume-slider').evaluate((input: HTMLInputElement) => {
      input.value = '0.4';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expectLevels(page, { slider: '40%', element: 40, youtube: 40 }, 'the slider sets YouTube\'s level');

    // Leaving theater keeps the level: it is YouTube's own now, shown by its own slider.
    await exitTheater(page);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { yt: { level: number } }).yt.level), 40, 'exit keeps YouTube\'s level');
    // YouTube's own slider moves it outside theater; theater has a volume of its own and starts again at the level
    // last chosen in theater, which YouTube's player takes. Its `volumechange` is over before the controls mount.
    await page.evaluate(() => new Promise<void>(resolve => {
      document.querySelector('video')!.addEventListener('volumechange', () => resolve(), { once: true });
      (window as unknown as { youtubeSlider(level: number): void }).youtubeSlider(30);
    }));
    await enterTheater(page);
    await expectLevels(page, { slider: '40%', element: 40, youtube: 40 }, 'theater starts at its own level, as YouTube\'s');
    await press(page, 'ArrowDown');
    await expectLevels(page, { slider: '35%', youtube: 35 }, 'and steps from it');
    assert.deepEqual(errors, []);
  });

  it(`${name}: without YouTube's volume API, or when it ignores a level or throws, theater volume stays the element's`, { timeout: 60_000 }, async t => {
    const page = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await boot(page, '&api=no');
    await press(page, 'ArrowUp', 2);
    await expectLevels(page, { slider: '70%', element: 70, youtube: 60 }, 'no API: the element takes the level');
    await press(page, 'm');
    await expectLevels(page, { slider: '0%', elementMuted: true, youtubeMuted: false }, 'no API: the element mutes');

    const refusing = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    refusing.on('pageerror', error => errors.push(error.message));
    await boot(refusing);
    await refusing.evaluate(() => { (window as unknown as { yt: { adopt: boolean } }).yt.adopt = false; });
    await press(refusing, 'ArrowUp');
    await expectLevels(refusing, { slider: '65%', element: 65, youtube: 60 }, 'a refused level goes to the element');
    await press(refusing, 'ArrowUp');
    await expectLevels(refusing, { slider: '70%', element: 70, youtube: 60 }, 'and so does every later one');
    assert.deepEqual(await refusing.evaluate(() => (window as unknown as { yt: { calls: string[] } }).yt.calls), ['setVolume'],
      'the player is asked once, then left alone');

    // A throwing API is no answer: the element keeps the level, and the page reports no error of ours.
    const throwing = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    throwing.on('pageerror', error => errors.push(error.message));
    await boot(throwing);
    await throwing.evaluate(() => { (window as unknown as { yt: { throws: boolean } }).yt.throws = true; });
    await press(throwing, 'ArrowUp');
    await expectLevels(throwing, { slider: '65%', element: 65, youtube: 60 }, 'a throwing player leaves the level to the element');
    await press(throwing, 'm');
    await expectLevels(throwing, { slider: '0%', elementMuted: true, youtubeMuted: false }, 'and the mute');
    assert.deepEqual(errors, []);
  });

  it(`${name}: in a YouTube embed, the volume keys the embedding page forwards go to YouTube's player`, { timeout: 60_000 }, async t => {
    const page = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://player.example.test/**', route => route.fulfill({ contentType: 'text/html',
      body: '<body style="margin:0"><iframe src="https://www.youtube.com/embed/volume" style="width:1200px;height:650px;border:0"></iframe></body>' }));
    await routeYoutube(page);
    await page.goto('https://player.example.test/');
    const child = page.frames().find(frame => frame !== page.mainFrame())!;
    await child.waitForFunction(() => document.querySelector('video')!.readyState >= 1);
    await bootPlayer(page, { settings: SETTINGS });
    await bootPlayer(child, { settings: SETTINGS, mainWorld: true, bundle: bundlePlayer() });
    await page.keyboard.press('t');
    await page.locator('iframe[data-theater-everywhere]').waitFor({ state: 'attached' });
    await child.locator('video[data-theater-everywhere]').waitFor({ state: 'attached' });
    // The embedding page keeps the keyboard and forwards the keys to the embed's theater.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    await page.keyboard.press('ArrowUp');
    await child.waitForFunction(() => Math.round(document.querySelector('video')!.volume * 100) === 65);
    assert.equal(await child.evaluate(() => (window as unknown as { yt: { level: number } }).yt.level), 65, 'the step is YouTube\'s');
    assert.deepEqual(errors, []);
  });
}
