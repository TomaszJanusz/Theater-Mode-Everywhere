import assert from 'node:assert/strict';
import { it } from 'node:test';

import { mergeChatPreferences, readChatPreferences } from './preferences';

it('applies only the changed field and keeps every other provider and field as stored', () => {
  const stored = {
    youtube: { visible: true, width: 400, theme: 'dark' },
    twitch: { visible: false, width: 500, theme: 'light' }
  };
  // This page still shows the older YouTube width and theme; it only hid the chat.
  const shown = { youtube: { visible: true, width: 340, theme: 'native' as const } };
  assert.deepEqual(mergeChatPreferences(stored, { youtube: { visible: false } }, shown), {
    youtube: { visible: false, width: 400, theme: 'dark' },
    twitch: { visible: false, width: 500, theme: 'light' }
  });
});

it('starts a provider without a usable saved entry from what the page shows', () => {
  const shown = { twitch: { visible: true, width: 420, theme: 'native' as const } };
  assert.deepEqual(mergeChatPreferences(undefined, { twitch: { width: 420 } }, shown), { twitch: { visible: true, width: 420, theme: 'native' } });
  assert.deepEqual(
    mergeChatPreferences({ twitch: { width: 'wide' }, future: { kept: true } }, { twitch: { theme: 'dark' } }, shown),
    { twitch: { visible: true, width: 420, theme: 'dark' }, future: { kept: true } },
    'an unusable entry is replaced, and a key this version does not know survives'
  );
});

it('reads saved entries as before: unusable ones and unknown providers are left out', () => {
  assert.deepEqual(readChatPreferences({
    youtube: { visible: true, width: 9999 },
    twitch: { visible: 'yes', width: 400 },
    future: { visible: true, width: 400 }
  }), { youtube: { visible: true, width: 600, theme: 'native' } });
  assert.deepEqual(readChatPreferences(null), {});
});
