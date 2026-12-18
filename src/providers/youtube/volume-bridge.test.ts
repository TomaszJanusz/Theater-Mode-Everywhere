import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  parseVolumeChange, parseVolumeState, toYoutubeVolume, YOUTUBE_VOLUME_REQUEST, YOUTUBE_VOLUME_STATE, youtubeHostVolume
} from './volume-bridge';
import { applyYoutubeVolume, type YoutubeVolumePlayer } from './volume-main';

/** YouTube's player as measured on 2026-12-18: whole percentages, mute kept by setVolume and level kept by mute. */
function youtubePlayer(init: { volume: number; muted?: boolean; adopt?: boolean }) {
  const player = {
    volume: init.volume, muted: init.muted ?? false, calls: [] as string[],
    getVolume: () => player.volume,
    isMuted: () => player.muted,
    setVolume(volume: number) {
      player.calls.push(`setVolume(${volume})`);
      if (init.adopt !== false) player.volume = Math.round(volume);
    },
    mute() { player.calls.push('mute()'); player.muted = true; },
    unMute() { player.calls.push('unMute()'); player.muted = false; }
  };
  return player satisfies YoutubeVolumePlayer;
}

/** The theater's video with MAIN's half answering for `player`, or nothing when there is no MAIN half. */
function bridgedVideo(player: ReturnType<typeof youtubePlayer> | null, reply?: (detail: string) => string) {
  const video = Object.assign(new EventTarget(), { volume: 0.5, muted: false }) as EventTarget & { volume: number; muted: boolean };
  if (player) {
    video.addEventListener(YOUTUBE_VOLUME_REQUEST, event => {
      const change = parseVolumeChange((event as CustomEvent<unknown>).detail);
      const state = change && applyYoutubeVolume(player, change);
      const detail = JSON.stringify(state);
      if (state) video.dispatchEvent(new CustomEvent(YOUTUBE_VOLUME_STATE, { detail: reply ? reply(detail) : detail }));
    });
  }
  return { video, target: youtubeHostVolume(video as unknown as HTMLVideoElement) };
}

describe('YouTube volume mapping', () => {
  it('turns the theater fraction into the whole percentage YouTube keeps', () => {
    assert.equal(toYoutubeVolume(0.6), 60);
    assert.equal(toYoutubeVolume(0.1 + 0.2 + 0.25), 55, 'float steps land on the percentage');
    assert.equal(toYoutubeVolume(0.29), 29, 'a fraction just under the percentage rounds to it');
    assert.equal(toYoutubeVolume(1.25), 100, 'boost stays the extension\'s gain');
    assert.equal(toYoutubeVolume(-0.05), 0);
  });

  it('accepts only a well-formed player state or change', () => {
    assert.deepEqual(parseVolumeState('{"volume":60,"muted":false}'), { volume: 60, muted: false });
    for (const forged of ['{"volume":160,"muted":false}', '{"volume":"60","muted":false}', '{"volume":60}', '[60,false]', 'x',
      `{"volume":60,"muted":false,"pad":"${'x'.repeat(100)}"}`, 60, null]) {
      assert.equal(parseVolumeState(forged), null, String(forged));
    }
    assert.deepEqual(parseVolumeChange('{}'), { volume: undefined, muted: undefined });
    assert.deepEqual(parseVolumeChange('{"volume":0.35}'), { volume: 0.35, muted: undefined });
    assert.deepEqual(parseVolumeChange('{"muted":true}'), { volume: undefined, muted: true });
    for (const forged of ['{"volume":1.5}', '{"volume":-1}', '{"muted":"yes"}', '"{}"', {}]) {
      assert.equal(parseVolumeChange(forged), null, JSON.stringify(forged));
    }
  });

  it('changes YouTube\'s player the way its own controls do', () => {
    const player = youtubePlayer({ volume: 60 });
    assert.deepEqual(applyYoutubeVolume(player, { volume: 1 }), { volume: 100, muted: false });
    assert.deepEqual(applyYoutubeVolume(player, { muted: true }), { volume: 100, muted: true });
    assert.deepEqual(applyYoutubeVolume(player, { volume: 0.4 }), { volume: 40, muted: true }, 'a level keeps the mute');
    assert.deepEqual(applyYoutubeVolume(player, { muted: false }), { volume: 40, muted: false });
    assert.deepEqual(applyYoutubeVolume(player, {}), { volume: 40, muted: false }, 'an empty change only reads');
    assert.deepEqual(player.calls, ['setVolume(100)', 'mute()', 'setVolume(40)', 'unMute()']);
    assert.equal(applyYoutubeVolume({ ...player, getVolume: () => 101 }, {}), null, 'a level out of range is not YouTube\'s');
  });
});

describe('YouTube volume target', () => {
  it('reads and writes the player\'s level, not the element\'s', () => {
    const player = youtubePlayer({ volume: 60 });
    const { video, target } = bridgedVideo(player);
    video.volume = 0.16; // An ad: YouTube scales the element below the level it reports.
    assert.equal(target.volume, 0.6);
    target.volume = 1;
    assert.equal(player.volume, 100);
    target.muted = true;
    assert.equal(target.muted, true);
    assert.equal(player.muted, true);
    assert.equal(video.volume, 0.16, 'the element is YouTube\'s to set');
    assert.equal(video.muted, false);
  });

  it('is the element itself without MAIN\'s half or a valid answer', () => {
    const { video, target } = bridgedVideo(null);
    target.volume = 0.8;
    target.muted = true;
    assert.deepEqual([video.volume, video.muted, target.volume, target.muted], [0.8, true, 0.8, true]);
    const forged = bridgedVideo(youtubePlayer({ volume: 60 }), () => '{"volume":"loud"}');
    forged.video.volume = 0.3;
    assert.equal(forged.target.volume, 0.3, 'a forged answer reads as none');
  });

  it('leaves the element to the theater once the player ignores a change', () => {
    const player = youtubePlayer({ volume: 60, adopt: false });
    const { video, target } = bridgedVideo(player);
    target.volume = 0.65;
    assert.equal(video.volume, 0.65);
    target.volume = 0.7;
    assert.equal(target.volume, 0.7, 'reads follow the element from then on');
    assert.deepEqual(player.calls, ['setVolume(65)'], 'the player is not asked again');
  });

  it('leaves the mute to the element once the player ignores it', () => {
    const player = youtubePlayer({ volume: 60 });
    player.mute = () => { player.calls.push('mute()'); };
    const { video, target } = bridgedVideo(player);
    target.muted = true;
    assert.deepEqual([video.muted, player.muted, target.muted], [true, false, true], 'the element mutes instead');
    target.volume = 0.7;
    assert.equal(video.volume, 0.7);
    assert.deepEqual(player.calls, ['mute()'], 'the player is not asked again');
  });
});
