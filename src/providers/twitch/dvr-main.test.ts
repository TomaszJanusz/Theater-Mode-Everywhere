import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';

import { LIVE_DURATIONS } from '../../test-utils/live-duration';

import { handleTwitchDvrSeek, publishTwitchDvr } from './dvr-main';

const VOD = '2600000001';

// The MAIN seek hook checks for a media element; node has none.
class FakeVideoElement {}
(globalThis as { HTMLVideoElement?: unknown }).HTMLVideoElement ??= FakeVideoElement;

type Host = {
  content: 'live' | 'rewound';
  loaded: string;
  duration: number;
  time: number;
  /** The seekbar's liveDuration; null while the seekbar is not mounted. */
  edge: number | null;
  offset: number;
  calls: number[][];
  act: boolean;
};

const fiber = (props: object, depth: number) => {
  let node: object = { memoizedProps: props };
  for (let i = 0; i < depth; i += 1) node = { return: node, memoizedProps: {} };
  return node;
};

/** Twitch's player, controls and seekbar as MAIN reaches them (fiber depths as measured); `act: false` ignores dvrSeek. */
function fakeTwitch(): { host: Host; video: HTMLVideoElement } {
  const host: Host = { content: 'live', loaded: 'channel', duration: Infinity, time: 87.31, edge: 15737, offset: 15649.85, calls: [], act: true };
  const video = Object.create((globalThis as unknown as { HTMLVideoElement: { prototype: object } }).HTMLVideoElement.prototype) as HTMLVideoElement;
  const instance = {
    getHTMLVideoElement: () => video,
    getLoadedChannelLogin: () => host.loaded === 'channel' ? 'somechannel' : undefined,
    getPath: () => host.loaded === 'channel'
      ? 'https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8'
      : `https://usher.ttvnw.net/vod/v2/${host.loaded}.m3u8`,
    getStartOffset: () => host.offset
  };
  const playback = {
    dvrSeek(target: number, liveDuration: number) {
      host.calls.push([target, liveDuration]);
      if (host.act && host.loaded === 'channel') host.content = 'rewound';
      return false;
    }
  };
  const content = () => host.content === 'live'
    ? { type: 'live', channelLogin: 'somechannel', dvrVideoID: VOD, isDVRUnavailable: false }
    : { type: 'vod', isDVR: true, dvrVideoID: VOD, isDVRUnavailable: false };
  const controls = { parentElement: null, __reactFiber$t: fiber({ videoPlaybackContext: playback, get playerPublicPropsContext() { return { content: content() }; } }, 9) };
  const seekbar = { parentElement: null, __reactFiber$t: fiber({ get liveDuration() { return host.edge ?? undefined; } }, 11) };
  const player = { querySelector: (selector: string) => selector.includes('player-seekbar') ? seekbar : selector.includes('player-controls') ? controls : null };
  Object.assign(video, {
    dataset: {},
    parentElement: null,
    closest: (selector: string) => selector === '.video-player' ? player : null,
    __reactFiber$t: fiber({ mediaPlayerInstance: instance }, 30)
  });
  Object.defineProperty(video, 'currentTime', { get: () => host.time });
  Object.defineProperty(video, 'duration', { get: () => host.duration });
  return { host, video };
}

const publishedEdge = (video: HTMLVideoElement): number => JSON.parse(video.dataset.teTwitchDvr!)[2] as number;

function clock(t: TestContext): (ms: number) => void {
  t.mock.timers.enable({ apis: ['Date'], now: 1_765_000_000_000 });
  return ms => t.mock.timers.tick(ms);
}

describe('Twitch live rewind in MAIN', () => {
  it('keeps the live edge when Twitch resets the live load to 0', t => {
    clock(t);
    const { host, video } = fakeTwitch();
    publishTwitchDvr(video);
    const published = video.dataset.teTwitchDvr;
    // Pausing at live: currentTime 0, duration still infinite, getStartOffset unchanged; the seekbar keeps its value.
    host.time = 0;
    publishTwitchDvr(video);
    assert.equal(video.dataset.teTwitchDvr, published);
  });

  it('runs only the latest seek queued during a reload, and none once the reload has timed out', t => {
    const tick = clock(t);
    const { host, video } = fakeTwitch();
    publishTwitchDvr(video);
    host.act = false; // Twitch takes the request but never switches (refused, or slower than the timeout).
    assert.equal(handleTwitchDvrSeek({ time: 15000 }, video), true);
    assert.equal(handleTwitchDvrSeek({ time: 14000 }, video), true);
    assert.deepEqual(host.calls.map(([target]) => target), [15000], 'the second waits for the first reload');
    tick(9_000);
    // Much later the stream is rewound some other way (Twitch's own controls): the stale seek must not run.
    Object.assign(host, { content: 'rewound', loaded: VOD, duration: 15751.233, time: 9000 });
    publishTwitchDvr(video);
    assert.deepEqual(host.calls.map(([target]) => target), [15000]);
    assert.equal(JSON.parse(video.dataset.teTwitchDvr!)[1], 'rewound');
  });

  it('runs the waiting seek when the reload lands in time', t => {
    const tick = clock(t);
    const { host, video } = fakeTwitch();
    publishTwitchDvr(video);
    handleTwitchDvrSeek({ time: 15000 }, video);
    handleTwitchDvrSeek({ time: 14000 }, video);
    tick(2_000);
    Object.assign(host, { loaded: VOD, duration: 15751.233, time: 14994 });
    publishTwitchDvr(video);
    assert.deepEqual(host.calls.map(([target]) => target), [15000, 14000]);
  });

  it('drops the rewind state when the element plays another recording, and leaves streams without rewind alone', t => {
    clock(t);
    const { host, video } = fakeTwitch();
    publishTwitchDvr(video);
    Object.assign(host, { content: 'rewound', loaded: '2600000002', duration: 9000, time: 30 });
    publishTwitchDvr(video);
    assert.equal(video.dataset.teTwitchDvr, undefined);
    assert.equal(handleTwitchDvrSeek({ time: 10 }, video), false, 'the element fallback seeks a plain recording');
  });

  it('keeps the seekbar edge when the player names the live playlist while the element still plays the recording', t => {
    const tick = clock(t);
    const { host, video } = fakeTwitch();
    // Going live: Twitch's props and player already name the channel, the element still plays the recording (its
    // currentTime is stream time, so offset + currentTime would put the edge hours ahead).
    Object.assign(host, { duration: 15751.233, time: 14994 });
    publishTwitchDvr(video);
    assert.ok(Math.abs(publishedEdge(video) - 15737) < 1);
    tick(1_000);
    Object.assign(host, { duration: Infinity, time: 3.2, edge: 15738 });
    publishTwitchDvr(video);
    assert.ok(Math.abs(publishedEdge(video) - 15737) < 3, 'an over-read must never become the floor');
  });

  it('ignores a previous broadcast\'s start offset once the seekbar has given the edge', t => {
    clock(t);
    const { host, video } = fakeTwitch();
    publishTwitchDvr(video);
    assert.ok(Math.abs(publishedEdge(video) - 15737) < 1);
    host.offset = 40_000;
    publishTwitchDvr(video);
    assert.ok(Math.abs(publishedEdge(video) - 15737) < 1);
  });

  for (const duration of LIVE_DURATIONS) {
    it(`stands in the live load's offset only while the seekbar is missing and the element plays live (duration ${duration})`, t => {
      clock(t);
      const { host, video } = fakeTwitch();
      Object.assign(host, { edge: null, duration: 15751.233, time: 14994 });
      publishTwitchDvr(video);
      assert.equal(video.dataset.teTwitchDvr, undefined, 'a finite element is not the live load');
      Object.assign(host, { duration, time: 87.31 });
      publishTwitchDvr(video);
      assert.ok(Math.abs(publishedEdge(video) - (15649.85 + 87.31)) < 0.01);
    });
  }
});
