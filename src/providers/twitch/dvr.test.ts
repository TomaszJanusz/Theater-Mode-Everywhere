import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LIVE_DURATIONS } from '../../test-utils/live-duration';

import {
  decodeTwitchDvrState,
  encodeTwitchDvrState,
  parseLiveDuration,
  parseTwitchDvrContent,
  planTwitchDvrSeek,
  MIN_LIVE_REWIND_SECONDS,
  twitchDvrClock,
  twitchDvrLiveEnd,
  twitchDvrMatchesMedia,
  twitchDvrPhase,
  type TwitchDvrState
} from './dvr';

// Fixture evidence: values a subscriber's twitch.tv session reported on a rewind-capable live stream (2026-12, Amazon
// IVS 1.60), rounded as recorded in the diagnosis. Not observed: a viewer without the subscription, muted segments,
// ads or the stream ending while rewound, Firefox.
const VOD = '2600000001';
const LIVE_CONTENT = { type: 'live', channelLogin: 'SomeChannel', playbackRouteChannelId: '1', dvrVideoID: VOD, isDVRUnavailable: false };
const REWOUND_CONTENT = { type: 'vod', isDVR: true, dvrVideoID: VOD, vodID: VOD, videoOffset: 7887, isDVRUnavailable: false };
// Back at live, Twitch keeps isDVR and the old offset.
const RETURNED_CONTENT = { ...LIVE_CONTENT, isDVR: true, videoOffset: 7887 };
const T0 = 1_765_000_000_000;

const live = (liveEnd: number, sampledAt = T0): TwitchDvrState => ({ dvrVideoId: VOD, phase: 'live', liveEnd, sampledAt });
const rewound = (liveEnd: number, sampledAt = T0): TwitchDvrState => ({ dvrVideoId: VOD, phase: 'rewound', liveEnd, sampledAt });
const INF = Number.POSITIVE_INFINITY;

describe('Twitch live rewind availability', () => {
  it('offers rewind only where Twitch names the recording and allows this viewer to rewind it', () => {
    assert.deepEqual(parseTwitchDvrContent(LIVE_CONTENT), { dvrVideoId: VOD, channel: 'somechannel', rewound: false });
    assert.deepEqual(parseTwitchDvrContent(REWOUND_CONTENT), { dvrVideoId: VOD, channel: null, rewound: true });
    assert.deepEqual(parseTwitchDvrContent(RETURNED_CONTENT), { dvrVideoId: VOD, channel: 'somechannel', rewound: true });
  });

  it('leaves streams without rewind, past broadcasts and changed props live-only', () => {
    for (const content of [
      { type: 'live', channelLogin: 'other' }, // a stream without rewind
      { ...LIVE_CONTENT, isDVRUnavailable: true }, // rewind the viewer may not use
      { ...LIVE_CONTENT, isDVRUnavailable: undefined }, // a field Twitch dropped or renamed
      { ...LIVE_CONTENT, dvrVideoID: 2600000001 },
      { ...LIVE_CONTENT, dvrVideoID: '../x' },
      { type: 'vod', vodID: VOD, dvrVideoID: VOD, isDVRUnavailable: false }, // a recording that is not a rewind
      { ...LIVE_CONTENT, type: 'clip' },
      null, undefined, 'live', [LIVE_CONTENT]
    ]) {
      assert.equal(parseTwitchDvrContent(content), null, JSON.stringify(content));
    }
    assert.equal(parseTwitchDvrContent({ ...LIVE_CONTENT, channelLogin: 'not a login' })?.channel, null);
  });

  it('tells the live load, the recording and a load in between apart from what the player plays', () => {
    const atLive = parseTwitchDvrContent(LIVE_CONTENT)!;
    const back = parseTwitchDvrContent(REWOUND_CONTENT)!;
    assert.equal(twitchDvrPhase(atLive, { video: null, channel: 'somechannel' }), 'live');
    assert.equal(twitchDvrPhase(back, { video: VOD, channel: null }), 'rewound');
    // The previous channel's stream still plays after an in-app channel switch.
    assert.equal(twitchDvrPhase(atLive, { video: null, channel: 'previous' }), null);
    // The swap: the props already say rewound, the player still plays live, or the reverse.
    assert.equal(twitchDvrPhase(atLive, { video: VOD, channel: null }), null);
    assert.equal(twitchDvrPhase(back, { video: '2600000002', channel: null }), null);
    assert.equal(twitchDvrPhase(back, { video: null, channel: null }), null);
  });
});

describe('Twitch live rewind clock', () => {
  it('runs in stream time: the edge on the live load, the recording\'s own clock rewound', () => {
    // At the edge Twitch showed 04:22:17 (seekbar liveDuration 15737) while the live load's currentTime was 87.31.
    assert.equal(twitchDvrClock(live(15737), { currentTime: 87.31, duration: INF }, T0), 15737);
    assert.equal(twitchDvrClock(live(15737), { currentTime: 87.31, duration: INF }, T0 + 30_000), 15767);
    // Twitch resets the live load to 0 when it pauses it and before a rewind's swap; the clock stays at the edge.
    assert.equal(twitchDvrClock(live(15737), { currentTime: 0, duration: INF }, T0 + 2_000), 15739);
    // Rewound: the recording's currentTime is stream time.
    assert.equal(twitchDvrClock(rewound(15902), { currentTime: 7887.97, duration: 15751.233 }, T0), 7887.97);
    assert.equal(twitchDvrClock(rewound(15902), { currentTime: Number.NaN, duration: 15751.233 }, T0), null);
  });

  it('advances the live edge in real time, and stops it past a recording that stopped growing', () => {
    // Rewound to the middle: seekbar liveDuration 15902 (vodLength 15882), the recording growing in 10 s steps.
    const recording = { currentTime: 7909, duration: 15881.233 };
    assert.equal(twitchDvrLiveEnd(rewound(15902), recording, T0), 15902);
    assert.equal(twitchDvrLiveEnd(rewound(15902), recording, T0 + 8_000), 15910);
    // No durationchange for an hour: the edge stops a minute past the recording's end.
    assert.equal(twitchDvrLiveEnd(rewound(15902), recording, T0 + 3_600_000), 15881.233 + 60);
    // A sample further ahead than that still stands; it only stops advancing.
    assert.equal(twitchDvrLiveEnd(rewound(16000), recording, T0 + 60_000), 16000);
    // Never behind the playhead, so the bar never fills past its end.
    assert.equal(twitchDvrLiveEnd(rewound(100), { currentTime: 200, duration: 300 }, T0), 200);
  });

  it('trusts a published state only while the media agrees with its phase', () => {
    // The live load's duration as Chromium and as Firefox report it.
    for (const duration of LIVE_DURATIONS) {
      assert.equal(twitchDvrMatchesMedia(live(15737), duration), true, `duration ${duration}`);
      // A live load the state has not caught up with.
      assert.equal(twitchDvrMatchesMedia(rewound(15902), duration), false, `duration ${duration}`);
    }
    assert.equal(twitchDvrMatchesMedia(live(15737), 15751.233), false);
    assert.equal(twitchDvrMatchesMedia(rewound(15902), 15751.233), true);
    // The swap's empty load.
    assert.equal(twitchDvrMatchesMedia(rewound(15902), Number.NaN), false);
    assert.equal(twitchDvrMatchesMedia(live(15737), Number.NaN), false);
  });

  it('round-trips the published state and rejects anything else on the attribute', () => {
    for (const state of [live(15737), rewound(15902)]) assert.deepEqual(decodeTwitchDvrState(encodeTwitchDvrState(state)), state);
    for (const raw of [
      undefined, '', '{', '{}', '[]',
      JSON.stringify(['x', 'live', 2, T0]),
      JSON.stringify([VOD, 'paused', 2, T0]),
      JSON.stringify([VOD, 'live', 0, T0]),
      JSON.stringify([VOD, 'live', 1e9, T0]),
      JSON.stringify([VOD, 'live', 2, 'now']),
      JSON.stringify([VOD, 'live', 2, T0, 'extra']),
      JSON.stringify([VOD, 'live', 0.5, 2, T0]), // the earlier shape, with a start offset
      `[${'1,'.repeat(200)}1]`
    ]) {
      assert.equal(decodeTwitchDvrState(raw), null, String(raw));
    }
    assert.equal(parseLiveDuration(15902), 15902);
    assert.equal(parseLiveDuration(0), null);
    assert.equal(parseLiveDuration('15902'), null);
  });
});

describe('Twitch live rewind seeks', () => {
  const edge = 15737;

  it('rewinds from the live load no nearer the edge than Twitch can play, with the real live duration', () => {
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: edge / 2 }), { kind: 'rewind', target: edge / 2, liveDuration: edge });
    // ArrowLeft at live: dvrSeek snaps back to live within 15–25 s, and the recording may end 16 s behind the edge.
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: edge - 5 }), { kind: 'rewind', target: edge - MIN_LIVE_REWIND_SECONDS, liveDuration: edge });
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: edge - 29 }), { kind: 'rewind', target: edge - MIN_LIVE_REWIND_SECONDS, liveDuration: edge });
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: -3 }), { kind: 'rewind', target: 0, liveDuration: edge });
    // A stream younger than that has nowhere to rewind to.
    assert.deepEqual(planTwitchDvrSeek('live', 20, { time: 10 }), { kind: 'none' });
  });

  it('never reloads the live stream for a seek that lands at the edge it already plays', () => {
    assert.deepEqual(planTwitchDvrSeek('live', edge, { live: true }), { kind: 'none' });
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: edge - 0.04 }), { kind: 'none' }); // a frame step
    assert.deepEqual(planTwitchDvrSeek('live', edge, { time: edge + 5 }), { kind: 'none' });
  });

  it('goes live from the recording, and seeks inside it otherwise', () => {
    assert.deepEqual(planTwitchDvrSeek('rewound', 15902, { live: true }), { kind: 'live', liveDuration: 15902 });
    assert.deepEqual(planTwitchDvrSeek('rewound', 15902, { time: 15901 }), { kind: 'live', liveDuration: 15902 });
    assert.deepEqual(planTwitchDvrSeek('rewound', 15902, { time: 7909 - 60 }), { kind: 'rewind', target: 7849, liveDuration: 15902 });
    // Near the edge on the recording, Twitch decides, as its own seekbar does: it may return to live.
    assert.deepEqual(planTwitchDvrSeek('rewound', 15902, { time: 15892 }), { kind: 'rewind', target: 15892, liveDuration: 15902 });
  });
});
