import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { chromium, firefox, type Page } from 'playwright';

import { LIVE_DURATIONS } from '../../test-utils/live-duration';
import { bootPlayer, bundlePlayer, enterTheater } from '../../test-utils/player-boot';
import { sharedTestBrowser } from '../../test-utils/test-browser';
import { selectTestEngines } from '../../test-utils/test-engines';

import { MIN_LIVE_REWIND_SECONDS } from './dvr';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const MEDIA = readFileSync(path.join(ROOT, 'test/fixtures/vod.webm'));
const browsers = { Chromium: sharedTestBrowser(chromium), Firefox: sharedTestBrowser(firefox) };

// Fixture evidence, not a twitch.tv pass. A subscriber's session on a rewind-capable stream (2026-12, Amazon IVS 1.60)
// recorded the props this fake carries: the player controls' 9 fiber levels above `[data-a-target="player-controls"]`
// (content.dvrVideoID, isDVRUnavailable, videoPlaybackContext.dvrSeek), the seekbar's 11 above
// `[data-a-target="player-seekbar"]` (liveDuration, advancing in real time), the media player 30 above the video-ref.
// The fake reproduces the recorded media states, not atomic swaps:
// - the live load's duration is `live`: Infinity as Chromium reports it, or Firefox's 64-bit microsecond maximum (measured
//   signed out on a live channel, Firefox 155), whose seekable range ends there too;
// - the live load's currentTime counts from the load (getStartOffset() is where it began); pausing it and starting a
//   rewind reset it to 0 with the duration still unbounded;
// - a rewind swaps in two steps (an empty NaN load on the recording's playlist, then the finite recording) and lands
//   a few seconds short of the target; going live swaps the same way, and getStartOffset() stays stale;
// - dvrSeek returns to live within 20 s of the duration it is given, and seeks inside the recording once rewound.
// The test lands each swap step (`land`), so the bar is observed between them.
const twitchPage = (live: number) => `<!doctype html><meta charset="utf-8"><title>somechannel - Twitch</title>
<style>body{margin:0;background:#111}.video-player{width:960px;height:540px;position:relative}video{width:960px;height:540px}</style>
<div class="video-player"><div data-a-target="video-ref"><video muted loop src="/vod.webm"></video></div>
<div data-a-target="player-controls"><div><div data-a-target="player-seekbar"></div></div></div></div>
<script>
  const VOD = '2600000001';
  const video = document.querySelector('video');
  const host = window.twitch = {
    dvr: true, channel: 'somechannel', content: 'live', loaded: 'channel', duration: ${live}, time: 87.31,
    startOffset: 15649.85, edgeBase: 15737, edgeAt: Date.now(), recording: 15751.233,
    calls: [], writes: [], steps: [], switches: 0
  };
  const edge = () => Math.floor(host.edgeBase + (Date.now() - host.edgeAt) / 1000);
  Object.defineProperty(video, 'duration', { configurable: true, get: () => host.duration });
  // As measured: live, the whole 2^30 s range (Chromium) or up to the duration (Firefox); rewound, the recording so far;
  // empty between loads.
  Object.defineProperty(video, 'seekable', { configurable: true, get: () => {
    const end = host.duration === Infinity ? 1073741824 : host.duration;
    return Number.isNaN(end) ? { length: 0 } : { length: 1, start: () => 0, end: () => end };
  } });
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => host.time, set: value => host.writes.push(value) });
  const fire = types => { for (const type of types) video.dispatchEvent(new Event(type)); };
  host.land = () => {
    const [patch, events] = host.steps.shift();
    Object.assign(host, patch);
    fire(events);
  };
  const swap = (empty, loaded) => {
    host.switches += 1;
    host.steps.push([empty, ['emptied', 'loadstart']], [loaded, ['durationchange', 'loadedmetadata', 'playing']]);
  };
  const content = () => !host.dvr ? { type: 'live', channelLogin: host.channel }
    : host.content === 'live'
      ? { type: 'live', channelLogin: host.channel, dvrVideoID: VOD, isDVRUnavailable: false }
      : { type: 'vod', isDVR: true, dvrVideoID: VOD, vodID: VOD, isDVRUnavailable: false };
  const playback = {
    dvrSeek(target, liveDuration) {
      host.calls.push([Math.round(target * 100) / 100, Math.round(liveDuration * 100) / 100]);
      if (liveDuration - target < 20) {
        host.content = 'live';
        swap({ loaded: 'channel', duration: NaN, time: 0 }, { duration: ${live}, time: 0.31 });
        return true;
      }
      if (host.loaded === VOD) {
        host.time = target;
        fire(['seeking', 'seeked']);
        return false;
      }
      host.content = 'rewound';
      Object.assign(host, { time: 0 });
      fire(['pause']);
      swap({ loaded: VOD, duration: NaN, time: target - 6 }, { duration: host.recording });
      return false;
    }
  };
  const player = {
    getHTMLVideoElement: () => video,
    getLoadedChannelLogin: () => host.loaded === 'channel' ? host.channel : undefined,
    getPath: () => host.loaded === 'channel'
      ? 'https://usher.ttvnw.net/api/v2/channel/hls/' + host.channel + '.m3u8?sig=x'
      : 'https://usher.ttvnw.net/vod/v2/' + host.loaded + '.m3u8?sig=x',
    getStartOffset: () => host.loaded === 'channel' ? host.startOffset : 0.27,
    getState: () => 'Playing',
    getSessionData: () => host.loaded === 'channel' ? { 'BROADCAST-ID': '42' } : {}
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
    get liveDuration() { return host.dvr ? edge() : undefined; }, contentType: 'live', mutedSegments: []
  }, 11);
</script>`;

type Host = {
  calls: number[][]; writes: number[]; steps: unknown[]; switches: number; time: number; startOffset: number;
  dvr: boolean; loaded: string; duration: number; land(): void;
};
type Bar = {
  live: boolean; behind: boolean; locked: boolean; disabled: string | null; speedHidden: boolean; value: number;
  calls: number[][]; writes: number[]; edge: number;
};

async function boot(page: Page, live: number): Promise<void> {
  const body = twitchPage(live);
  await page.route('https://www.twitch.tv/**', route => route.fulfill(route.request().url().endsWith('/vod.webm')
    ? { body: MEDIA, contentType: 'video/webm' }
    : { contentType: 'text/html', body }));
  await page.goto('https://www.twitch.tv/somechannel');
  await page.waitForFunction(() => document.querySelector('video')!.readyState >= 2);
  await bootPlayer(page, {
    settings: { keepControlsVisible: true },
    mainWorld: true,
    bundle: bundlePlayer(["export { twitchWatchPlayback } from './providers/twitch/watch-playback';"])
  });
  // MAIN publishes on player events; the first one after install reads the live load.
  await page.evaluate(() => document.querySelector('video')!.dispatchEvent(new Event('playing')));
  await enterTheater(page);
}

/** The bar after a timeupdate repaints it, and Twitch's calls and element writes since the last read. */
const bar = (page: Page): Promise<Bar> => page.evaluate(() => {
  document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
  const root = document.getElementById('theater-everywhere-ui')!.shadowRoot!;
  const readout = root.querySelector('.theater-time-elapsed')!;
  const scrubber = root.querySelector<HTMLElement>('.theater-scrubber-container')!;
  const host = (window as unknown as { twitch: Host & { edgeBase: number; edgeAt: number } }).twitch;
  return {
    live: readout.classList.contains('theater-time-live'),
    behind: readout.classList.contains('theater-time-live-behind'),
    locked: scrubber.classList.contains('theater-scrubber-live-locked'),
    disabled: scrubber.getAttribute('aria-disabled'),
    speedHidden: root.querySelector<HTMLElement>('.theater-speed-container')?.hidden === true,
    value: Number(scrubber.getAttribute('aria-valuenow')),
    calls: host.calls.splice(0),
    writes: host.writes.splice(0),
    edge: Math.floor(host.edgeBase + (Date.now() - host.edgeAt) / 1000)
  };
});

const host = <K extends 'switches' | 'time' | 'startOffset'>(page: Page, key: K): Promise<Host[K]> =>
  page.evaluate(key => (window as unknown as { twitch: Host }).twitch[key], key);

/** Twitch plays the next step of its swap: the empty load, then the other playlist. */
async function land(page: Page, steps = 2): Promise<void> {
  for (let step = 0; step < steps; step += 1) {
    await page.waitForFunction(() => (window as unknown as { twitch: Host }).twitch.steps.length > 0);
    await page.evaluate(() => (window as unknown as { twitch: Host }).twitch.land());
  }
}

/** Waits for the bar's live readout, behind the edge or at it. */
const settle = (page: Page, behind: boolean) => page.waitForFunction(behind => {
  document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
  const readout = document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-time-elapsed')!;
  return readout.classList.contains('theater-time-live') && readout.classList.contains('theater-time-live-behind') === behind;
}, behind);

const near = (actual: number, expected: number, tolerance: number, message: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);

for (const name of selectTestEngines(['Chromium', 'Firefox'] as const, name => name)) for (const live of LIVE_DURATIONS) {
  it(`${name}: Twitch live rewind seeks through Twitch from the live edge and back, behind-live in between (duration ${live})`, { timeout: 60_000 }, async t => {
    const page = await (await browsers[name].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await boot(page, live);

    let now = await bar(page);
    assert.deepEqual([now.live, now.behind, now.locked, now.disabled], [true, false, false, 'false'], 'live at the edge, and the timeline works');
    assert.equal(now.speedHidden, true, 'no speed control on a live stream');
    near(now.value, now.edge, 1, 'the playhead is the edge Twitch reports, not the load\'s start offset plus currentTime');

    // A frame step at the edge must not make Twitch reload the live stream.
    await page.keyboard.press(',');
    await page.keyboard.press('.');
    now = await bar(page);
    assert.deepEqual(now.calls, [], 'nothing to do at the edge');

    // During an ad Twitch seeks nowhere, and the bar does not pretend it moved.
    await page.evaluate(() => {
      const label = document.createElement('div');
      label.dataset.aTarget = 'video-ad-label';
      document.querySelector('.video-player')!.append(label);
    });
    await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.deepEqual([now.calls, now.behind], [[], false], 'no seek and no behind-live during an ad');
    near(now.value, now.edge, 1, 'the bar stays at the edge during an ad');
    await page.evaluate(() => document.querySelector('[data-a-target="video-ad-label"]')!.remove());

    // Twitch pauses the live load by resetting it to 0 (duration still unbounded): the bar stays at the edge.
    await page.evaluate(() => {
      (window as unknown as { twitch: Host }).twitch.time = 0;
      document.querySelector('video')!.dispatchEvent(new Event('pause'));
    });
    now = await bar(page);
    assert.deepEqual([now.live, now.behind], [true, false], 'paused at live is still at live');
    near(now.value, now.edge, 1, 'paused at live, the bar does not fall back to where the load began');

    // ArrowLeft from the edge rewinds no nearer than Twitch can play, and the bar shows that target, not edge - 5.
    await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.equal(now.calls.length, 1);
    const [first, firstDuration] = now.calls[0];
    assert.ok(first <= firstDuration - MIN_LIVE_REWIND_SECONDS, `no nearer the edge than the minimum: ${first} vs ${firstDuration}`);
    near(first, firstDuration - MIN_LIVE_REWIND_SECONDS, 1, 'a live-load rewind from the edge goes the minimum distance back');
    near(firstDuration, now.edge, 1, 'with the live duration Twitch reports, not a padded one');
    near(now.value, first, 1, 'the bar shows where the seek goes');
    assert.equal(now.behind, true);
    await land(page);
    await settle(page, true);
    now = await bar(page);
    assert.deepEqual([now.live, now.behind, now.locked], [true, true, false], 'rewound: a live stream behind its edge, not a recording');
    assert.equal(now.speedHidden, true);
    near(now.value, first - 6, 1, 'once the recording plays, the bar follows where Twitch landed');

    // Rewound, a step seeks inside the recording through Twitch, no reload.
    await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.equal(now.calls.length, 1);
    near(now.calls[0][0], first - 11, 0.01, 'five seconds back from where it plays');
    assert.equal(await host(page, 'switches'), 1);

    // Automatic entry ties the rewound recording to the page's channel.
    assert.deepEqual(await page.evaluate(() => {
      const playback = (window as unknown as { TheaterTest: { twitchWatchPlayback: { mainVideo(doc: Document, id: string, purpose: string): Element | null } } })
        .TheaterTest.twitchWatchPlayback;
      return [playback.mainVideo(document, 'live:somechannel', 'entry') !== null, playback.mainVideo(document, 'live:otherchannel', 'entry') !== null];
    }), [true, false], 'a rewound stream is still its channel\'s live video');

    // The LIVE readout goes back to the edge through dvrSeek. The new live load keeps a stale start offset (0.27).
    await page.locator('.theater-time-elapsed').click();
    now = await bar(page);
    assert.equal(now.calls.length, 1);
    assert.equal(now.calls[0][0], now.calls[0][1], 'go live: dvrSeek at the live duration');
    near(now.calls[0][1], now.edge, 1, 'the edge advanced while rewound');
    await land(page);
    await settle(page, false);
    now = await bar(page);
    assert.equal(await host(page, 'startOffset'), 15649.85, 'Twitch has not refreshed the start offset');
    near(now.value, now.edge, 1, 'live again at the edge, whatever the stale offset says');

    // Arrow keys faster than Twitch reloads. The first tears the live load down to 0 before the swap; the others,
    // pressed meanwhile, still rewind from where the first goes, and only the latest runs once the recording plays.
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.equal(now.calls.length, 1, 'one reload');
    const start = now.calls[0][0];
    await land(page);
    await settle(page, true);
    now = await bar(page);
    assert.equal(now.calls.length, 1, 'then the latest target, inside the recording');
    near(now.calls[0][0], start - 10, 1, 'not a return to live');
    assert.equal(await host(page, 'switches'), 3);

    // Pointer seeking from the edge: one reload to the point under the pointer.
    await page.locator('.theater-time-elapsed').click();
    await land(page);
    await settle(page, false);
    await bar(page);
    const box = (await page.locator('.theater-scrubber-container').boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    now = await bar(page);
    near(now.calls[0][0], now.edge / 2, now.edge / 100, 'half way back');
    await land(page);
    await settle(page, true);
    assert.equal(await host(page, 'switches'), 5, 'the release did not reload again');
    near(await host(page, 'time'), now.edge / 2, now.edge / 100, 'playing from the middle');
    assert.deepEqual((await bar(page)).writes, [], 'stream time never lands on currentTime');

    // The element loads another recording before Twitch's props follow: the rewind state is not carried over.
    await page.evaluate(() => {
      Object.assign((window as unknown as { twitch: Host }).twitch, { loaded: '2600000002', duration: 9000, time: 30 });
      for (const type of ['emptied', 'loadstart', 'durationchange', 'playing']) document.querySelector('video')!.dispatchEvent(new Event(type));
    });
    now = await bar(page);
    assert.equal(now.live, false, 'another recording is not this stream behind its edge');
    assert.equal(await page.evaluate(() => document.querySelector('video')!.hasAttribute('data-te-twitch-dvr')), false);

    // The same element then plays a stream without rewind: today's locked live bar, and no seek reaches Twitch.
    await page.evaluate(live => {
      Object.assign((window as unknown as { twitch: Host }).twitch, { dvr: false, loaded: 'channel', duration: live, time: 3 });
      for (const type of ['emptied', 'loadstart', 'durationchange', 'playing']) document.querySelector('video')!.dispatchEvent(new Event(type));
    }, live);
    await page.waitForFunction(() => {
      document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
      return document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-scrubber-live-locked') !== null;
    });
    await page.keyboard.press('ArrowLeft');
    now = await bar(page);
    assert.deepEqual([now.live, now.locked, now.disabled], [true, true, 'true']);
    assert.deepEqual(now.calls, []);
    assert.deepEqual(now.writes, []);

    // A cold page: Twitch mounts the rewind props after the load's last media event. Playback's own timeupdates pick
    // them up, without a pause.
    await page.evaluate(() => { (window as unknown as { twitch: Host }).twitch.dvr = true; });
    await page.waitForFunction(() => {
      document.querySelector('video')!.dispatchEvent(new Event('timeupdate'));
      return document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-scrubber-live-locked') === null;
    });
    now = await bar(page);
    assert.deepEqual([now.live, now.behind, now.locked], [true, false, false], 'the rewind timeline appears at the edge');
    near(now.value, now.edge, 1, 'at the edge Twitch reports');
    assert.deepEqual(errors, []);
  });
}
