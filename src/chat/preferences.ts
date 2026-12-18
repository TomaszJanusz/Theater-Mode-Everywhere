import { MEDIA_PROVIDER_IDS, type MediaProviderId } from '../media-features/provider-flags';

import { clampChatWidth } from './geometry';
import type { ChatPreference, ChatTheme } from './types';

// The saved chat preferences, read by pages and by the background that saves them; no DOM.

export const CHAT_PREFERENCES_KEY = 'nativeChatPreferences';

export type ChatPreferences = Partial<Record<MediaProviderId, ChatPreference>>;
export type ChatPreferenceChanges = Partial<Record<MediaProviderId, Partial<ChatPreference>>>;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object';

export function normalizeChatTheme(value: unknown): ChatTheme {
  return value === 'light' || value === 'native' || value === 'dark' ? value : 'native';
}

/** A saved preference, or null when it is unusable. */
export function readChatPreference(value: unknown): ChatPreference | null {
  if (!isRecord(value) || typeof value.visible !== 'boolean' || typeof value.width !== 'number' || !Number.isFinite(value.width)) return null;
  return { visible: value.visible, width: clampChatWidth(value.width), theme: normalizeChatTheme(value.theme) };
}

/** The saved `nativeChatPreferences`; unknown providers and unusable entries are left out. */
export function readChatPreferences(value: unknown): ChatPreferences {
  const saved = isRecord(value) ? value : {};
  const preferences: ChatPreferences = {};
  for (const provider of MEDIA_PROVIDER_IDS) {
    const preference = readChatPreference(saved[provider]);
    if (preference) preferences[provider] = preference;
  }
  return preferences;
}

/** The valid fields of a received change, or null when it has none. */
export function readChatChanges(value: unknown): Partial<ChatPreference> | null {
  if (!isRecord(value)) return null;
  const changes: Partial<ChatPreference> = {};
  if (typeof value.visible === 'boolean') changes.visible = value.visible;
  if (typeof value.width === 'number' && Number.isFinite(value.width)) changes.width = clampChatWidth(value.width);
  const theme = normalizeChatTheme(value.theme);
  if (theme === value.theme) changes.theme = theme;
  return Object.keys(changes).length ? changes : null;
}
