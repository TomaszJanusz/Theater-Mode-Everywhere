import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { chromium, firefox, type Page } from 'playwright';

import { bootPlayer, bundlePlayer, enterTheater } from '../../test-utils/player-boot';
import { sharedTestBrowser } from '../../test-utils/test-browser';
import { selectTestEngines } from '../../test-utils/test-engines';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const MEDIA = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
const browsers = { Chromium: sharedTestBrowser(chromium), Firefox: sharedTestBrowser(firefox) };

// Fixture evidence, not a twitch.tv pass. A subscriber's session on a rewind-capable stream (2026-12, Amazon IVS 1.60)
// recorded: the player controls' props 9 fiber levels above `[data-a-target="player-controls"]` (content.dvrVideoID,
// isDVRUnavailable, videoPlaybackContext.dvrSeek), the seekbar's 11 above `[data-a-target="player-seekbar"]`
// (liveDuration), the media player 30 above the video-ref, and the clocks of the timeline below: live, currentTime
// restarts at 0 each load and getStartOffset() is where it began; rewound, the same element plays the recording
// (`/vod/v2/<id>`) in stream time. The fake dvrSeek reloads as Twitch's does, returning to live within 20 s of the edge.
const PAGE = `<!doctype html><meta charset="utf-8"><title>somechannel - Twitch</title>
<style>body{margin:0;background:#111}.video-player{width:960px;height:540px;position:relative}video{width:960px;height:540px}</style>
<div class="video-player"><div data-a-target="video-ref"><video muted loop src="/vod.webm"></video></div>
<div data-a-target="player-controls"><div><div data-a-target="player-seekbar"></div></div></div></div>
<script>
  const VOD = '2600000001';
  const video = document.querySelector('video');
  const host = window.twitch = {
    phase: 'live', dvr: true, channel: 'somechannel', startOffset: 15649.85, time: 87.31, liveDuration: 15737,
    recording: 15751.233, calls: [], writes: [], reloads: [], land: null
  };
  Object.defineProperty(video, 'duration', { configurable: true, get: () => host.phase === 'live' ? Infinity : host.recording });
  // As measured: live, the whole 2^30 s range; rewound, the recording so far.
  Object.defineProperty(video, 'seekable', { configurable: true, get: () => {
    const end = host.phase === 'live' ? 1073741824 : host.recording;
    return { length: 1, start: () => 0, end: () => end };
  } });
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => host.time, set: value => host.writes.push(value) });
  const content = () => !host.dvr ? { type: 'live', channelLogin: host.channel }
    : host.phase === 'live'
      ? { type: 'live', channelLogin: host.channel, dvrVideoID: VOD, isDVRUnavailable: false }
      : { type: 'vod', isDVR: true, dvrVideoID: VOD, vodID: VOD, isDVRUnavailable: false };
  // Switching loads takes Twitch a moment: the element empties and plays the other playlist later, when the test lands it.
  const reload = patch => host.reloads.push(patch);
  host.land = () => {
    Object.assign(host, host.reloads.shift());
    for (const type of ['emptied', 'loadstart', 'durationchange', 'playing']) video.dispatchEvent(new Event(type));
  };
  const playback = {
    dvrSeek(target, liveDuration) {
      host.calls.push([Math.round(target * 100) / 100, Math.round(liveDuration * 100) / 100]);
      if (liveDuration - target < 20) {
        reload({ phase: 'live', startOffset: host.liveDuration, time: 0.31 });
        return true;
      }
      if (host.phase === 'rewound') host.time = target;
      else reload({ phase: 'rewound', time: target });
      return false;
    }
  };
  const player = {
    getHTMLVideoElement: () => video,
    getLoadedChannelLogin: () => host.phase === 'live' ? host.channel : undefined,
    getPath: () => host.phase === 'live' ? 'https://usher.ttvnw.net/api/v2/channel/hls/' + host.channel + '.m3u8?sig=x' : 'https://usher.ttvnw.net/vod/v2/' + VOD + '.m3u8?sig=x',
    getStartOffset: () => host.phase === 'live' ? host.startOffset : 0.27,
    getState: () => 'Playing',
    getSessionData: () => host.phase === 'live' ? { 'BROADCAST-ID': '42' } : {}
  };
  const fiber = (props, depth) => {
    let node = { memoizedProps: props };
    for (let i = 0; i < depth; i += 1) node = { return: node, memoizedProps: {} };
    return node;
  };
  document.querySelector('[data-a-target="video-ref"]').__reactFiber$fixture = fiber({ mediaPlayerInstance: player }, 30);
  document.querySelector('[data-a-target="player-controls"]').__reactFiber$fixture = fiber({
    videoPlaybackContext: playback, uiContext: {}, get playerPublicPropsContext() { return { content: content() }; }
  }, 9);
  document.querySelector('[data-a-target="player-seekbar"]').__reactFiber$fixture = fiber({
    get liveDuration() { return host.dvr ? host.liveDuration : undefined; }, contentType: 'live', mutedSegments: []
  }, 11);
</script>`;

type Bar = {
  live: boolean; behind: boolean; locked: boolean; disabled: string | null; speedHidden: boolean;
  calls: number[][]; writes: number[]; seekRequests: string[];
};

async function boot(page: Page): Promise<void> {
  await page.route('https://www.twitch.tv/**', route => route.fulfill(route.request().url().endsWith('/vod.webm')
    ? { body: MEDIA, contentType: 'video/webm' }
    : { contentType: 'text/html', body: PAGE }));
  await page.goto('https://www.twitch.tv/somechannel');
  await page.waitForFunction(() => document.querySelector('video')!.readyState >= 2);
  await bootPlayer(page, {
    settings: { keepControlsVisible: true },
    mainWorld: true,
    bundle: bundlePlayer(["export { twitchWatchPlayback } from './providers/twitch/watch-playback';"])
  });
  await page.evaluate(() => {
    const w = window as unknown as { seekRequests: string[] };
    w.seekRequests = [];
    window.addEventListener('theater-everywhere-media-seek', event => w.seekRequests.push((event as CustomEvent<string>).detail));
    // MAIN publishes on player events; the first one after install reads the live load.
    document.querySelector('video')!.dispatchEvent(new Event('playing'));
  });
  await enterTheater(page);
}

const bar = (page: Page): Promise<Bar> => page.evaluate(() => {
  const root = document.getElementById('theater-everywhere-ui')!.shadowRoot!;
  const readout = root.querySelector('.theater-time-elapsed')!;
  const scrubber = root.querySelector<HTMLElement>('.theater-scrubber-container')!;
  const w = window as unknown as { twitch: { calls: number[][]; writes: number[] }; seekRequests: string[] };
  return {
    live: readout.classList.contains('theater-time-live'),
    behind: readout.classList.contains('theater-time-live-behind'),
    locked: scrubber.classList.contains('theater-scrubber-live-locked'),
    disabled: scrubber.getAttribute('aria-disabled'),
    speedHidden: root.querySelector<HTMLElement>('.theater-speed-container')?.hidden === true,
    calls: w.twitch.calls.splice(0),
    writes: w.twitch.writes.splice(0),
    seekRequests: w.seekRequests.splice(0)
  };
});

/** Twitch's pending reload plays the other load now; a seek waiting for it runs on its events. */
async function land(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as unknown as { twitch: { reloads: unknown[] } }).twitch.reloads.length === 1);
  await page.evaluate(() => (window as unknown as { twitch: { land(): void } }).twitch.land());
}

/** Once Twitch's reload (and any seek waiting for it) is done, the bar repaints on the next timeupdate. */
const settle = (page: Page, behind: boolean) => page.waitForFunction(behind => {
  if ((window as unknown as { twitch: { reloads: unknown[] } }).twitch.reloads.length) return false;
  document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
  const readout = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-time-elapsed')!;
  return readout.classList.contains('theater-time-live') && readout.classList.contains('theater-time-live-behind') === behind;
}, behind);

for (const name of selectTestEngines(['Chromium', 'Firefox'] as const, name => name)) {
  it(`${name}: Twitch live rewind seeks through Twitch from the live edge and back, behind-live in between`, { timeout: 60_000 }, async t => {
    const page = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await boot(page);

    let now = await bar(page);
    assert.deepEqual([now.live, now.behind, now.locked, now.disabled], [true, false, false, 'false'], 'live at the edge, and the timeline works');
    assert.equal(now.speedHidden, true, 'no speed control on a live stream');

    // A frame step at the edge must not make Twitch reload the live stream.
    await page.keyboard.press(',');
    await page.keyboard.press('.');
    now = await bar(page);
    assert.deepEqual(now.calls, [], 'nothing to do at the edge');
    assert.deepEqual(now.writes, [], 'stream time never lands on the live load\'s currentTime');

    // ArrowLeft from the edge: a 5 s rewind in stream time, with a duration far enough ahead that Twitch does not snap back.
    await page.keyboard.press('ArrowLeft');
    await land(page);
    await settle(page, true);
    now = await bar(page);
    const edge = 15649.85 + 87.31;
    assert.deepEqual(now.calls, [[Math.round((edge - 5) * 100) / 100, Math.round((edge + 55) * 100) / 100]]);
    assert.deepEqual([now.live, now.behind, now.locked], [true, true, false], 'rewound: a live stream behind its edge, not a recording');
    assert.equal(now.speedHidden, true);
    assert.deepEqual(now.writes, []);

    // Rewound, a further step seeks inside the recording through Twitch as well.
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => (window as unknown as { twitch: { calls: unknown[] } }).twitch.calls.length === 1);
    now = await bar(page);
    assert.deepEqual(now.calls, [[Math.round((edge - 10) * 100) / 100, Math.round((edge + 50) * 100) / 100]]);

    // Automatic entry ties the rewound recording to the page's channel.
    assert.deepEqual(await page.evaluate(() => {
      const playback = (window as unknown as { TheaterTest: { twitchWatchPlayback: { mainVideo(doc: Document, id: string, purpose: string): Element | null } } })
        .TheaterTest.twitchWatchPlayback;
      return [playback.mainVideo(document, 'live:somechannel', 'entry') !== null, playback.mainVideo(document, 'live:otherchannel', 'entry') !== null];
    }), [true, false], 'a rewound stream is still its channel\'s live video');

    // The LIVE readout goes back to the edge Twitch reports, through dvrSeek, and the bar follows.
    await page.locator('.theater-time-elapsed').click();
    await land(page);
    await settle(page, false);
    now = await bar(page);
    assert.equal(now.calls.length, 1);
    const [target, duration] = now.calls[0];
    assert.equal(target, duration, 'go live: dvrSeek at the live duration');
    assert.ok(target >= 15737, `the edge advances while rewound (${target})`);
    assert.deepEqual([now.live, now.behind], [true, false]);

    // Pointer seeking from the edge rewinds to the point under the pointer (within a pixel's worth of the bar).
    await page.evaluate(() => {
      document.querySelector('video')!.dispatchEvent(new Event('playing'));
    });
    const box = (await page.locator('.theater-scrubber-container').boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    await land(page);
    await settle(page, true);
    now = await bar(page);
    assert.equal(now.calls.length, 1, 'the release of the same press is not a second reload');
    const edgeNow = await page.evaluate(() => (window as unknown as { twitch: { startOffset: number } }).twitch.startOffset + 0.31);
    assert.ok(Math.abs(now.calls[0][0] - edgeNow / 2) < edgeNow / 100, `half way back (${now.calls[0][0]})`);
    assert.deepEqual(now.writes, []);

    // Arrow keys pressed faster than Twitch reloads: the first starts the rewind, the last runs once the recording plays.
    await page.locator('.theater-time-elapsed').click();
    await land(page);
    await settle(page, false);
    await bar(page);
    const start = await page.evaluate(() => (window as unknown as { twitch: { startOffset: number } }).twitch.startOffset + 0.31);
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowLeft');
    await land(page);
    await settle(page, true);
    now = await bar(page);
    assert.deepEqual(now.calls.map(([target]) => Math.round(target - start)), [-5, -15], 'one reload, then the latest target');
    assert.equal(await page.evaluate(() => (window as unknown as { twitch: { time: number } }).twitch.time), now.calls[1][0]);

    // The same element then plays a stream without rewind: today's locked live bar, and no seek reaches Twitch.
    await page.evaluate(() => {
      const host = (window as unknown as { twitch: { phase: string; dvr: boolean; channel: string; time: number } }).twitch;
      Object.assign(host, { phase: 'live', dvr: false, channel: 'somechannel', time: 3 });
      for (const type of ['emptied', 'loadstart', 'durationchange', 'playing']) document.querySelector('video')!.dispatchEvent(new Event(type));
    });
    await page.waitForFunction(() => {
      document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
      return document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-scrubber-live-locked') !== null;
    });
    await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.deepEqual([now.live, now.locked, now.disabled], [true, true, 'true']);
    assert.deepEqual(now.calls, []);
    assert.deepEqual(now.writes, []);
    assert.equal(await page.evaluate(() => document.querySelector('video')!.hasAttribute('data-te-twitch-dvr')), false, 'the state is gone');
    assert.deepEqual(errors, []);
  });
}
