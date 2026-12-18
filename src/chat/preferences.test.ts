import assert from 'node:assert/strict';
import { it } from 'node:test';

import { readChatChanges, readChatPreferences } from './preferences';

it('reads saved entries as before: unusable ones and unknown providers are left out', () => {
  assert.deepEqual(readChatPreferences({
    youtube: { visible: true, width: 9999 },
    twitch: { visible: 'yes', width: 400 },
    future: { visible: true, width: 400 }
  }), { youtube: { visible: true, width: 600, theme: 'native' } });
  assert.deepEqual(readChatPreferences(null), {});
});

it('keeps only the valid fields of a received change', () => {
  assert.deepEqual(readChatChanges({ width: 9999, theme: 'dark', visible: 'no', extra: 1 }), { width: 600, theme: 'dark' });
  assert.deepEqual(readChatChanges({ visible: false }), { visible: false });
  assert.equal(readChatChanges({ theme: 'purple', width: Number.NaN }), null, 'an invalid theme is not read as the default');
  assert.equal(readChatChanges('width'), null);
});
