import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isBoundedDuration, isUnboundedDuration } from './media-duration';
import { FIREFOX_LIVE_DURATION } from './test-utils/live-duration';

describe('media duration', () => {
  it('reads Infinity and the microsecond maximum Firefox reports as a live stream', () => {
    assert.equal(isUnboundedDuration(Infinity), true);
    assert.equal(isUnboundedDuration(FIREFOX_LIVE_DURATION), true);
    assert.equal(isBoundedDuration(Infinity), false);
    assert.equal(isBoundedDuration(FIREFOX_LIVE_DURATION), false);
  });

  it('keeps real recordings bounded, a day-long stream and longer included', () => {
    for (const seconds of [0, 0.1, 86_400, 100_000, 48 * 3600, 365 * 86_400]) {
      assert.equal(isUnboundedDuration(seconds), false, `${seconds} s`);
      assert.equal(isBoundedDuration(seconds), true, `${seconds} s`);
    }
  });

  it('calls a duration not known yet neither', () => {
    assert.equal(isUnboundedDuration(Number.NaN), false);
    assert.equal(isBoundedDuration(Number.NaN), false);
  });
});
