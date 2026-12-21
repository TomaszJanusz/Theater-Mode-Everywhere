// First: the registry must see a YouTube document before it loads.
import './test-utils/youtube-node-host';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  clampToWindow,
  displayMediaTime,
  hostLiveHint,
  isAtLiveEdge,
  isVideoAtLiveEdge,
  playbackWindow,
  presentPlaybackWindow,
  ratioToTime,
  seekBy,
  seekToLive,
  seekToMediaTime,
  timeToRatio
} from './playback-window';
import { providerRegistry } from './providers/runtime-registration';
import { youtubeTimeline } from './providers/youtube/timeline';
import { youtubeWatchPlayback } from './providers/youtube/watch-playback';
import { FIREFOX_LIVE_DURATION, LIVE_DURATIONS } from './test-utils/live-duration';
import { releaseYouTubeNodeHost } from './test-utils/youtube-node-host';

releaseYouTubeNodeHost();
// YouTube's live timeline reaches the shared playback window only through its registered hooks.
assert.equal(providerRegistry.register({ id: 'youtube', contractVersion: 1, watchPlayback: youtubeWatchPlayback, timeline: youtubeTimeline }), true);

function fakeVideo(init: {
  duration: number;
  currentTime?: number;
  seekable?: Array<{ start: number; end: number }>;
  paused?: boolean;
}): HTMLVideoElement {
  const ranges = init.seekable || [];
  return {
    duration: init.duration,
    currentTime: init.currentTime || 0,
    paused: init.paused ?? false,
    seekable: {
      length: ranges.length,
      start: (index: number) => ranges[index].start,
      end: (index: number) => ranges[index].end
    }
  } as unknown as HTMLVideoElement;
}

function youtubeLiveVideo(init: {
  duration: number;
  currentTime: number;
  seekable?: Array<{ start: number; end: number }>;
  wall?: { min: number; max: number; now: number };
  liveHead?: boolean;
  seekDisabled?: boolean;
}): HTMLVideoElement & {
  setYoutubeLive: (next: { currentTime?: number; liveHead?: boolean; wall?: { min: number; max: number; now: number } }) => void;
} {
  const state = {
    wall: init.wall ? { ...init.wall } : null as { min: number; max: number; now: number } | null,
    liveHead: Boolean(init.liveHead)
  };
  const bar = {
    getAttribute: (name: string) => {
      if (!state.wall) return null;
      if (name === 'aria-valuemin') return String(state.wall.min);
      if (name === 'aria-valuemax') return String(state.wall.max);
      if (name === 'aria-valuenow') return String(state.wall.now);
      return null;
    }
  };
  // A live stream without DVR: YouTube disables the bar's container.
  const container = { getAttribute: (name: string) => (init.seekDisabled && name === 'aria-disabled' ? 'true' : null) };
  const badge = {
    offsetParent: {},
    classList: {
      contains: (name: string) => state.liveHead && name === 'ytp-live-badge-is-livehead'
    }
  };
  const player = {
    classList: { contains: (name: string) => name === 'ytp-livebadge-color' },
    querySelector: (selector: string) => {
      if (selector.includes('progress-bar-container')) return container;
      if (selector.includes('progress-bar')) return state.wall ? bar : null;
      if (selector.includes('live-badge')) return badge;
      return null;
    },
    getVideoData: () => ({ isLive: true })
  };
  const video = fakeVideo({
    duration: init.duration,
    currentTime: init.currentTime,
    seekable: init.seekable || [{ start: 0, end: init.duration }]
  }) as HTMLVideoElement & {
    setYoutubeLive: (next: { currentTime?: number; liveHead?: boolean; wall?: { min: number; max: number; now: number } }) => void;
  };
  video.closest = () => player;
  video.setYoutubeLive = (next) => {
    if (typeof next.currentTime === 'number') video.currentTime = next.currentTime;
    if (typeof next.liveHead === 'boolean') state.liveHead = next.liveHead;
    if (next.wall) state.wall = { ...next.wall };
  };
  return video;
}

describe('playback window', () => {
  it('uses finite duration for VOD', () => {
    const window = playbackWindow(fakeVideo({ duration: 120 }));
    assert.equal(window.live, false);
    assert.equal(window.seekable, true);
    assert.equal(window.start, 0);
    assert.equal(window.end, 120);
    assert.equal(timeToRatio(30, window), 0.25);
    assert.equal(ratioToTime(0.5, window), 60);
  });

  it('treats finite-duration live without host DVR metadata as a seekable live window', () => {
    const video = fakeVideo({
      duration: 50_390,
      currentTime: 46_790,
      seekable: [{ start: 0, end: 50_390 }]
    });
    const vodShaped = playbackWindow(video);
    assert.equal(vodShaped.live, false);

    const live = playbackWindow(video, { live: true });
    assert.equal(live.live, true);
    assert.equal(live.seekable, true);
    assert.equal(live.end, 50_390);
    assert.equal(isAtLiveEdge(46_790, live), false);
    assert.equal(isAtLiveEdge(50_389, live), true);
  });

  it('maps YouTube live DVR from the native progress bar, not media duration', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_790,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_556_402 },
      liveHead: true
    });
    const window = playbackWindow(video);
    assert.equal(window.live, true);
    assert.equal(window.seekable, true);
    assert.ok(Math.abs(window.end - 46_790) < 1);
    assert.ok(Math.abs(window.start - 3_595) < 1);
    assert.equal(isAtLiveEdge(46_790, window), true);
    assert.equal(isVideoAtLiveEdge(video), true);
    assert.ok(timeToRatio(46_790, window) > 0.99);
  });

  it('ignores a stale YouTube progress thumb when the live-head badge is on', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_798,
      wall: { min: 15_514_182, max: 15_557_367, now: 15_544_383 },
      liveHead: true
    });
    const window = playbackWindow(video);
    assert.ok(Math.abs(window.end - 46_798) < 1);
    assert.equal(isAtLiveEdge(46_798, window), true);
    assert.ok(timeToRatio(46_798, window) > 0.99);
  });

  it('keeps the remembered YouTube live offset when the progress thumb is stuck at live', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_790,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_556_402 },
      liveHead: true
    });
    assert.ok(timeToRatio(46_790, playbackWindow(video)) > 0.99);
    video.setYoutubeLive({
      currentTime: 32_577,
      liveHead: false,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_556_402 }
    });
    const window = playbackWindow(video);
    assert.ok(Math.abs(window.end - 46_790) < 1);
    assert.equal(isAtLiveEdge(32_577, window), false);
    assert.ok(window.end - 32_577 > 10_000);
    assert.ok(timeToRatio(32_577, window) < 0.8);
  });

  it('keeps the YouTube live head fixed while rewinding inside DVR', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_610,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_556_222 },
      liveHead: false
    });
    const window = playbackWindow(video);
    assert.ok(Math.abs(window.end - 46_790) < 1);
    assert.equal(isAtLiveEdge(46_610, window), false);
    assert.equal(isVideoAtLiveEdge(video, window), false);
    assert.ok(window.end - 46_610 > 170);
  });

  it('does not remap YouTube live DVR when the native thumb jumps ahead of HTML5', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_790,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_556_402 },
      liveHead: true
    });
    const live = playbackWindow(video);
    const first = ratioToTime(0.4, live);
    video.setYoutubeLive({
      currentTime: first,
      liveHead: false,
      wall: { min: 15_513_207, max: 15_556_402, now: 15_513_207 + (first - live.start) }
    });
    const afterFirst = playbackWindow(video);
    assert.ok(Math.abs(afterFirst.end - live.end) < 1);
    const firstRatio = timeToRatio(first, afterFirst);

    const second = ratioToTime(0.15, afterFirst);
    const secondWall = 15_513_207 + (second - afterFirst.start);
    video.setYoutubeLive({
      currentTime: first,
      liveHead: false,
      wall: { min: 15_513_207, max: 15_556_402, now: secondWall }
    });
    const inFlight = playbackWindow(video);
    assert.ok(Math.abs(inFlight.end - live.end) < 1, 'live head should stay put while HTML5 lags');
    assert.ok(Math.abs(timeToRatio(first, inFlight) - firstRatio) < 0.01);
    assert.ok(timeToRatio(second, inFlight) < firstRatio);
  });

  it('holds the theater time on a YouTube live seek until HTML5 catches up', () => {
    const previousWindow = (globalThis as { window?: unknown }).window;
    const dispatched: unknown[] = [];
    (globalThis as { window?: { dispatchEvent: (event: Event) => boolean } }).window = {
      dispatchEvent: (event: Event) => {
        dispatched.push(event);
        return true;
      }
    };
    try {
      const video = youtubeLiveVideo({
        duration: 50_390,
        currentTime: 46_790,
        wall: { min: 15_513_207, max: 15_556_402, now: 15_556_402 },
        liveHead: true
      });
      playbackWindow(video);
      video.setYoutubeLive({
        currentTime: 32_577,
        liveHead: false,
        wall: { min: 15_513_207, max: 15_556_402, now: 15_542_189 }
      });
      const firstTime = video.currentTime;
      const window = playbackWindow(video);
      const target = ratioToTime(0.2, window);
      seekToMediaTime(video, target);
      assert.equal(video.currentTime, firstTime);
      assert.ok(dispatched.length > 0);
      assert.ok(Math.abs(displayMediaTime(video) - target) < 0.5);
      assert.ok(Math.abs(timeToRatio(displayMediaTime(video), playbackWindow(video)) - 0.2) < 0.02);
      video.currentTime = target;
      assert.ok(Math.abs(displayMediaTime(video) - target) < 0.5);
    } finally {
      if (previousWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = previousWindow;
      }
    }
  });

  it('locks a YouTube live without DVR even though the media reports the stream as seekable', () => {
    const previousWindow = (globalThis as { window?: unknown }).window;
    const dispatched: unknown[] = [];
    (globalThis as { window?: { dispatchEvent: (event: Event) => boolean } }).window = {
      dispatchEvent: (event: Event) => dispatched.push(event) > 0
    };
    try {
      // Recorded on NBC News NOW (B9i_01yEgt0) and a low-latency camera (FNXBYz_iKpY), 2026-11-03.
      for (const recorded of [
        { duration: 5754.556, currentTime: 2163.452, wall: { min: 0, max: 2157, now: 2157 } },
        { duration: 50_400.012, currentTime: 46_826.079, wall: { min: 669_564, max: 712_763, now: 712_763 } }
      ]) {
        const video = youtubeLiveVideo({ ...recorded, liveHead: true, seekDisabled: true });
        const window = playbackWindow(video);
        assert.equal(window.live, true);
        assert.equal(window.seekable, false);
        assert.equal(window.stopsOnPause, true, 'play/pause stops, as YouTube\'s does');
        assert.equal(timeToRatio(recorded.currentTime, window), 1);
        assert.equal(isAtLiveEdge(0, window), true);
        assert.equal(seekBy(video, -5), false);
        seekToMediaTime(video, recorded.currentTime - 600);
        assert.equal(video.currentTime, recorded.currentTime);
        assert.equal(displayMediaTime(video), recorded.currentTime);
        assert.deepEqual(dispatched, [], 'no seek reaches the host');
        // The same stream with DVR keeps its seekable window.
        assert.equal(playbackWindow(youtubeLiveVideo({ ...recorded, liveHead: true })).seekable, true);
      }
    } finally {
      if (previousWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = previousWindow;
      }
    }
  });

  it('treats the YouTube live-head badge as the edge when the progress bar is missing', () => {
    const video = youtubeLiveVideo({
      duration: 50_390,
      currentTime: 46_790,
      liveHead: true
    });
    const window = playbackWindow(video);
    assert.equal(window.end, 46_790);
    assert.equal(isAtLiveEdge(46_790, window), true);
    assert.ok(timeToRatio(46_790, window) > 0.99);
  });

  it('reads YouTube live from the player host, not from finite duration', () => {
    const player = {
      classList: { contains: (name: string) => name === 'ytp-livebadge-color' },
      querySelector: () => null,
      getVideoData: () => ({ isLive: true })
    };
    const video = fakeVideo({ duration: 120, currentTime: 100 });
    (video as HTMLVideoElement & { closest: () => unknown }).closest = () => player;
    assert.equal(hostLiveHint(video), true);
    assert.equal(playbackWindow(video).live, true);
  });

  it('does not treat a YouTube VOD as live because the player has ytp-livebadge-color', () => {
    const player = {
      classList: { contains: (name: string) => name === 'ytp-livebadge-color' },
      querySelector: (selector: string) => selector.includes('live-badge') ? { offsetParent: null } : null,
      getVideoData: () => ({ isLive: false })
    };
    const video = fakeVideo({ duration: 1473, currentTime: 1445 });
    (video as HTMLVideoElement & { closest: () => unknown }).closest = () => player;
    assert.equal(hostLiveHint(video), false);
    assert.equal(playbackWindow(video).live, false);
    assert.equal(playbackWindow(video).end, 1473);
  });

  it('reads YouTube live DVR from the main controls, not the stale miniplayer copy before them', () => {
    // Captured from a queued live stream: the hidden miniplayer controls come
    // first in the player and froze. The isolated world cannot call getVideoData.
    const bar = (max: number, now: number) => ({
      getAttribute: (name: string) => ({ 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(now) })[name] ?? null
    });
    const badge = (visible: boolean, liveHead: boolean) => ({
      offsetParent: visible ? {} : null,
      classList: { contains: (name: string) => liveHead && name === 'ytp-live-badge-is-livehead' }
    });
    const main = { bar: bar(4844, 4821), badge: badge(true, false) };
    const miniplayer = { bar: bar(4819, 4819), badge: badge(false, true) };
    const player = {
      classList: { contains: (name: string) => name === 'ytp-livebadge-color' },
      querySelector: (selector: string) => {
        const controls = selector.startsWith('.ytp-chrome-bottom ') ? main : miniplayer;
        if (selector.endsWith('.ytp-progress-bar')) return controls.bar;
        if (selector.endsWith('.ytp-live-badge')) return controls.badge;
        return null;
      }
    };
    const video = fakeVideo({
      duration: 8384.17,
      currentTime: 4821.98,
      seekable: [{ start: 0, end: 8384.17 }],
      paused: true
    });
    (video as HTMLVideoElement & { closest: () => unknown }).closest = () => player;

    const window = playbackWindow(video);
    assert.equal(window.live, true);
    assert.ok(Math.abs(window.end - 4844.98) < 0.01);
    assert.equal(isVideoAtLiveEdge(video, window), false);
  });

  it('maps live DVR onto the seekable range instead of Infinity', () => {
    const window = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 140,
      seekable: [{ start: 80, end: 200 }]
    }));
    assert.equal(window.live, true);
    assert.equal(window.seekable, true);
    assert.equal(window.start, 80);
    assert.equal(window.end, 200);
    assert.equal(timeToRatio(140, window), 0.5);
    assert.equal(ratioToTime(0, window), 80);
    assert.equal(isAtLiveEdge(199, window), true);
    assert.equal(isAtLiveEdge(150, window), false);
  });

  it('treats empty live media as unseekable', () => {
    for (const duration of LIVE_DURATIONS) {
      const window = playbackWindow(fakeVideo({ duration }));
      assert.equal(window.live, true, `duration ${duration}`);
      assert.equal(window.seekable, false);
      assert.equal(window.stopsOnPause, false, 'only a host that offers no rewind turns pause into stop');
      assert.equal(timeToRatio(0, window), 1);
      assert.equal(isAtLiveEdge(0, window), true);
    }
  });

  it('locks a live stream without rewind the same way in Chromium and Firefox', () => {
    // A live twitch.tv channel, signed out (2026-12): Chromium reports an infinite duration and Twitch's live seekable
    // range, Firefox 155 the microsecond maximum Twitch writes, as the duration and the end of the seekable range.
    for (const [duration, seekableEnd] of [[Infinity, 1_073_741_824], [FIREFOX_LIVE_DURATION, FIREFOX_LIVE_DURATION]]) {
      const video = fakeVideo({ duration, currentTime: 121.9, seekable: [{ start: 0, end: seekableEnd }] });
      const window = playbackWindow(video);
      assert.deepEqual(window, { start: 0, end: 0, duration: 0, seekable: false, live: true, stopsOnPause: false }, `duration ${duration}`);
      assert.equal(seekBy(video, -10), false, 'the arrow keys do not seek within the buffer');
    }
  });

  it('does not present a video with no duration yet as live', () => {
    const unsettled = playbackWindow(fakeVideo({ duration: Number.NaN }));
    assert.equal(unsettled.live, false);
    assert.equal(unsettled.seekable, false);
    const held = presentPlaybackWindow(
      playbackWindow(fakeVideo({ duration: 1009, currentTime: 8 })),
      unsettled
    );
    assert.equal(held.live, false);
    assert.equal(held.end, 1009);
    assert.equal(presentPlaybackWindow(held, playbackWindow(fakeVideo({ duration: 6 }))).end, 6);
  });

  it('ignores bogus live seekable ranges that are not a DVR window', () => {
    const pausedTwitch = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 0,
      seekable: [{ start: 0, end: 1_073_739_612 }]
    }));
    assert.equal(pausedTwitch.live, true);
    assert.equal(pausedTwitch.seekable, false);

    const ptsWindowWhilePaused = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 0,
      seekable: [{ start: 1_073_739_000, end: 1_073_739_120 }]
    }));
    assert.equal(ptsWindowWhilePaused.seekable, false);

    const realDvr = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 190,
      seekable: [{ start: 80, end: 200 }]
    }));
    assert.equal(realDvr.seekable, true);
    assert.equal(timeToRatio(190, realDvr), 110 / 120);
  });

  it('treats Infinity duration with a seekable prefix from 0 as VOD of unknown length', () => {
    const window = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      seekable: [{ start: 0, end: 156 }],
      currentTime: 143
    }));
    assert.equal(window.live, false);
    assert.equal(window.seekable, true);
    assert.equal(window.start, 0);
    assert.equal(window.end, 156);
    assert.ok(Math.abs(timeToRatio(143, window) - 143 / 156) < 0.001);
  });

  it('uses a known host duration instead of the growing MSE prefix', () => {
    const window = playbackWindow(fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      seekable: [{ start: 0, end: 156 }],
      currentTime: 143
    }), { duration: 7080 });
    assert.equal(window.live, false);
    assert.equal(window.end, 7080);
    assert.ok(Math.abs(timeToRatio(143, window) - 143 / 7080) < 0.001);
  });

  it('clamps seeks inside the DVR window', () => {
    const video = fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 190,
      seekable: [{ start: 80, end: 200 }]
    });
    assert.equal(seekBy(video, 20), true);
    assert.equal(video.currentTime, 200);
    assert.equal(seekBy(video, -150), true);
    assert.equal(video.currentTime, 80);
    const live = fakeVideo({ duration: Number.POSITIVE_INFINITY, currentTime: 10 });
    assert.equal(seekBy(live, -5), false);
    seekToMediaTime(live, 3);
    assert.equal(live.currentTime, 10, 'a live stream without a seekable window ignores direct seeks too');
  });

  it('jumps seekable live to the live edge', () => {
    const video = fakeVideo({
      duration: Number.POSITIVE_INFINITY,
      currentTime: 140,
      seekable: [{ start: 80, end: 200 }]
    });
    assert.equal(seekToLive(video), true);
    assert.equal(video.currentTime, 200);
    assert.equal(seekToLive(fakeVideo({ duration: 120, currentTime: 10 })), false);
  });

  it('clamps times onto the window', () => {
    const window = playbackWindow(fakeVideo({ duration: 10 }));
    assert.equal(clampToWindow(-1, window), 0);
    assert.equal(clampToWindow(12, window), 10);
  });
});
