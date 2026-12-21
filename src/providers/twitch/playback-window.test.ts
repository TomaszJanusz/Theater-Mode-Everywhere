import assert from 'node:assert/strict';
import { before, describe, it, type TestContext } from 'node:test';

import type * as PlaybackWindow from '../../playback-window';
import { LIVE_DURATIONS } from '../../test-utils/live-duration';

import { encodeTwitchDvrState, MIN_LIVE_REWIND_SECONDS, type TwitchDvrState } from './dvr';
import { twitchTimeline } from './timeline';

let displayMediaTime: typeof PlaybackWindow.displayMediaTime;
let seekToLive: typeof PlaybackWindow.seekToLive;
let seekToMediaTime: typeof PlaybackWindow.seekToMediaTime;

// The registry belongs to its document's host, read when its module loads: load the shared playback window on a
// Twitch host, where Twitch's isolated entry registers its timeline.
before(async () => {
  const scope = globalThis as { window?: unknown };
  scope.window = { location: { hostname: 'www.twitch.tv' } };
  const { providerRegistry } = await import('../runtime-registration');
  ({ displayMediaTime, seekToLive, seekToMediaTime } = await import('../../playback-window'));
  delete scope.window;
  assert.equal(providerRegistry.register({ id: 'twitch', contractVersion: 1, timeline: twitchTimeline }), true);
});

const NOW = 1_765_000_000_000;

/** A video carrying the state MAIN publishes; fixture values, not a recorded stream. */
function twitchVideo(state: Omit<TwitchDvrState, 'sampledAt'>, media: { duration: number; currentTime: number; ad?: boolean }): HTMLVideoElement {
  const adLabel = {};
  const player = { querySelector: (selector: string) => media.ad && selector.includes('video-ad-label') ? adLabel : null };
  return {
    duration: media.duration,
    currentTime: media.currentTime,
    paused: false,
    seekable: { length: 0, start: () => 0, end: () => 0 },
    dataset: { teTwitchDvr: encodeTwitchDvrState({ ...state, sampledAt: NOW }) },
    closest: (selector: string) => selector === '.video-player' ? player : null
  } as unknown as HTMLVideoElement;
}

/** Captures the theater's seek requests to MAIN and fixes the clock at the sample. */
function host(t: TestContext): Array<{ live?: boolean; time?: number }> {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const sent: Array<{ live?: boolean; time?: number }> = [];
  const scope = globalThis as { window?: unknown };
  scope.window = { dispatchEvent: (event: CustomEvent<string>) => sent.push(JSON.parse(event.detail)) > 0 };
  t.after(() => { delete scope.window; });
  return sent;
}

describe('Twitch live rewind through the shared playback window', () => {
  for (const duration of LIVE_DURATIONS) {
    it(`shows where a rewind from the live edge goes, not the nearer time asked for (duration ${duration})`, t => {
      const sent = host(t);
      const video = twitchVideo({ dvrVideoId: '2600000001', phase: 'live', liveEnd: 15_737 }, { duration, currentTime: 87 });
      seekToMediaTime(video, 15_732);
      assert.deepEqual(sent.map(detail => detail.time), [15_737 - MIN_LIVE_REWIND_SECONDS]);
      assert.equal(displayMediaTime(video), 15_737 - MIN_LIVE_REWIND_SECONDS);
    });
  }

  it('keeps a stream too young to rewind at its edge instead of showing a seek nobody sends', t => {
    const sent = host(t);
    const video = twitchVideo({ dvrVideoId: '2600000001', phase: 'live', liveEnd: 20 }, { duration: Infinity, currentTime: 20 });
    seekToMediaTime(video, 15);
    assert.deepEqual(sent.map(detail => detail.time), [20]);
    assert.equal(displayMediaTime(video), 20);
  });

  it('keeps a rewound stream where it plays when LIVE is clicked during an ad', t => {
    const sent = host(t);
    const video = twitchVideo({ dvrVideoId: '2600000001', phase: 'rewound', liveEnd: 15_737 }, { duration: 15_751, currentTime: 9_000, ad: true });
    assert.equal(seekToLive(video), true);
    assert.deepEqual(sent, [{ time: 9_000 }]);
    assert.equal(displayMediaTime(video), 9_000);
  });

  it('shows the live edge when LIVE is clicked on a rewound stream', t => {
    const sent = host(t);
    const video = twitchVideo({ dvrVideoId: '2600000001', phase: 'rewound', liveEnd: 15_737 }, { duration: 15_751, currentTime: 9_000 });
    assert.equal(seekToLive(video), true);
    assert.equal(sent[0]?.live, true);
    assert.ok(Math.abs(displayMediaTime(video) - 15_737) < 1);
  });
});
