import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUDIO_DELAY_NOTICE_MS, noticeableAudioDelay, routedAudioDelay } from './audio-latency';
import { DEFAULT_AUDIO_SETTINGS, writeAudioDataset, type AudioSettings } from './audio-settings';

const ALL: AudioSettings = { voice: 'strong', leveling: 'strong', bass: 'moaaarr', echo: 'strong' };

/** A routed element as the MAIN world leaves it: the graph marker, what its context reports and the levels. */
function media(output: string | undefined, settings: AudioSettings = DEFAULT_AUDIO_SETTINGS, extra: DOMStringMap = {}) {
  const dataset: DOMStringMap = { theaterBoostReady: 'true', ...extra };
  if (output !== undefined) dataset.theaterAudioOutput = output;
  writeAudioDataset(dataset, settings);
  return { dataset };
}

describe('the delay a routed element adds', () => {
  it('knows nothing without a graph, a report, or a usable one', () => {
    assert.equal(routedAudioDelay({ dataset: { theaterAudioOutput: '0.2 48000' } }), null, 'not routed');
    assert.equal(routedAudioDelay(media(undefined, ALL)), null, 'nothing reported yet');
    // A controlled or old context without the properties: undefined + undefined.
    assert.equal(routedAudioDelay(media('NaN undefined', ALL)), null);
    assert.equal(routedAudioDelay(media('0 48000', ALL)), null, 'zero: Firefox before it runs, or a context that hides it');
    assert.equal(routedAudioDelay(media('0.2 0', ALL)), null, 'no sample rate');
    assert.equal(routedAudioDelay(media('-0.1 48000', ALL)), null);
    assert.equal(routedAudioDelay(media('Infinity 48000', ALL)), null);
    assert.equal(routedAudioDelay(media('12 48000', ALL)), null, 'no audio device is that slow');
    assert.equal(routedAudioDelay(media('0.2', ALL)), null);
    assert.equal(routedAudioDelay(media('', ALL)), null);
  });

  it('adds the chain to what the context reports', () => {
    // TME-293, Chromium on a fast output: base 10.7 ms, output 32 ms, every effect 1888 frames at 48 kHz.
    const fast = routedAudioDelay(media('0.042666666666666665 48000', ALL));
    assert.ok(fast !== null && Math.abs(fast - (42.7 + 39.3)) < 0.1, String(fast));
    // Voice alone is a compressor and the limiter, 6 ms each; neutral settings add nothing.
    assert.ok(Math.abs(routedAudioDelay(media('0.1 48000', { ...DEFAULT_AUDIO_SETTINGS, voice: 'light' }))! - 112) < 0.1);
    assert.ok(Math.abs(routedAudioDelay(media('0.1 48000'))! - 100) < 1e-9);
    // Echo reduction is 896 frames at any rate, so a slower context waits longer for it.
    const echo = { ...DEFAULT_AUDIO_SETTINGS, echo: 'light' } as const;
    assert.ok(routedAudioDelay(media('0.1 16000', echo))! - routedAudioDelay(media('0.1 48000', echo))! > 30);
  });

  it('leaves out an echo stage that could not load, since it stays dry', () => {
    const echo = { ...DEFAULT_AUDIO_SETTINGS, echo: 'strong' } as const;
    assert.ok(Math.abs(routedAudioDelay(media('0.05 48000', echo, { theaterEchoUnavailable: 'true' }))! - 56) < 0.1);
  });
});

describe('the audio delay note', () => {
  it('stays away on a fast output, even with every effect on', () => {
    // Chromium's highest fast-output figure in TME-293, and Firefox's.
    assert.equal(noticeableAudioDelay(media('0.042666666666666665 48000', ALL)), null);
    assert.equal(noticeableAudioDelay(media('0.0301875 48000', ALL)), null);
  });

  it('stays away while Chromium has not measured the output yet', () => {
    // Base latency only, with everything on: the largest figure an unmeasured output can give.
    assert.equal(noticeableAudioDelay(media('0.010666666666666666 48000', ALL)), null);
  });

  it('gives the delay of a slow output, rounded to 10 ms', () => {
    // TME-293's slow output, Chromium: base 10.7 + output 128 + voice 12 ms; measured 150.
    assert.equal(noticeableAudioDelay(media('0.13866666666666666 48000', { ...DEFAULT_AUDIO_SETTINGS, voice: 'strong' })), 150);
    // Firefox reports no base latency: output 112 + all four effects 36.8 ms; measured 153.
    assert.equal(noticeableAudioDelay(media('0.112 48000', ALL)), 150);
  });

  it('keeps the note after the effects are off, because the element stays routed', () => {
    assert.equal(noticeableAudioDelay(media('0.13866666666666666 48000', DEFAULT_AUDIO_SETTINGS)), 140);
  });

  it('starts at the threshold', () => {
    const at = AUDIO_DELAY_NOTICE_MS / 1000;
    assert.equal(noticeableAudioDelay(media(`${at} 48000`)), AUDIO_DELAY_NOTICE_MS);
    assert.equal(noticeableAudioDelay(media(`${at - 0.0005} 48000`)), null);
  });
});
