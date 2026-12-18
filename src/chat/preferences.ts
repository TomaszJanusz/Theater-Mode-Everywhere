import { MEDIA_PROVIDER_IDS, type MediaProviderId } from '../media-features/provider-flags';

import { clampChatWidth } from './geometry';
import { normalizeChatTheme } from './theme';
import type { ChatPreference } from './types';

export type ChatPreferences = Partial<Record<MediaProviderId, ChatPreference>>;
export type ChatPreferenceChanges = Partial<Record<MediaProviderId, Partial<ChatPreference>>>;

function readChatPreference(value: unknown): ChatPreference | null {
  if (!value || typeof value !== 'object') return null;
  const preference = value as Partial<ChatPreference>;
  if (typeof preference.visible !== 'boolean' || typeof preference.width !== 'number' || !Number.isFinite(preference.width)) return null;
  return { visible: preference.visible, width: clampChatWidth(preference.width), theme: normalizeChatTheme(preference.theme) };
}

/** The saved `nativeChatPreferences`; unknown providers and unusable entries are left out. */
export function readChatPreferences(value: unknown): ChatPreferences {
  const saved = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const preferences: ChatPreferences = {};
  for (const provider of MEDIA_PROVIDER_IDS) {
    const preference = readChatPreference(saved[provider]);
    if (preference) preferences[provider] = preference;
  }
  return preferences;
}

/**
 * `stored` with only `changes` applied: every other provider and field keeps what storage holds, so a page
 * that missed another tab's save cannot revert it. A provider without a usable saved entry starts from `shown`,
 * what this page displays, since nothing newer was saved for it.
 */
export function mergeChatPreferences(stored: unknown, changes: ChatPreferenceChanges, shown: ChatPreferences): Record<string, unknown> {
  const next: Record<string, unknown> = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
  for (const provider of MEDIA_PROVIDER_IDS) {
    const fields = changes[provider];
    const base = readChatPreference(next[provider]) ?? shown[provider];
    if (fields && base) next[provider] = { ...base, ...fields };
  }
  return next;
}
