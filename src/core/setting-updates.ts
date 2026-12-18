import { CHAT_PREFERENCES_KEY, readChatPreference, readChatChanges } from '../chat/preferences';
import type { ChatPreference } from '../chat/types';
import {
  AUDIO_PREF_STORAGE_KEY, resolveAudioPreference, resolveAudioPreferences, upsertAudioPreference
} from '../media-features/audio-preference';
import {
  CAPTION_PREF_STORAGE_KEY, captionPreferenceHost, resolveCaptionLanguagePreference, resolveCaptionPreferenceMap,
  upsertCaptionPreference, type CaptionLanguagePreference
} from '../media-features/caption-preference';
import { CAPTION_STYLE_STORAGE_KEY, DEFAULT_CAPTION_STYLE, resolveCaptionStyle, type CaptionStyle } from '../media-features/caption-style';
import { MEDIA_PROVIDER_IDS, type MediaProviderId } from '../media-features/provider-flags';
import { createSessionId } from '../protocol/frame-messages';

/**
 * Settings that hold a record of fields or a map per service are saved by the background alone. A page's copy of
 * them can be older than storage: another tab may have saved since, and a frozen or back/forward-cached page misses
 * change events. So a page never writes its copy back. It sends only the viewer's change, and the background merges
 * that into what storage holds, one update at a time. A single-value setting needs none of this: a page writes the
 * viewer's new value.
 */
export const SETTING_UPDATE_ACTION = 'update-setting';

/**
 * A page that is leaving cannot send: Chromium drops a message sent on `pagehide` while the background sleeps. It
 * stores the update in `chrome.storage.local` under this prefix instead, which wakes the background; the background
 * applies it like a message and removes it. Only the background writes the settings themselves.
 */
export const LEFT_UPDATE_PREFIX = 'settingUpdate:';

/** One change by the viewer, as a page sends it. */
export type SettingUpdate =
  // `shown` is what the page displays: the base when nothing is saved for the provider yet.
  | { key: typeof CHAT_PREFERENCES_KEY; provider: MediaProviderId; changes: Partial<ChatPreference>; shown: ChatPreference }
  | { key: typeof CAPTION_STYLE_STORAGE_KEY; changes: Partial<CaptionStyle> }
  | { key: typeof CAPTION_PREF_STORAGE_KEY; host: string; preference: CaptionLanguagePreference }
  // Null returns the service to its default.
  | { key: typeof AUDIO_PREF_STORAGE_KEY; host: string; preference: string | null };

/** Sends the viewer's change to the background; settles once it is saved and rejects when it was not. */
export async function sendSettingUpdate(update: SettingUpdate): Promise<void> {
  if (!await chrome.runtime.sendMessage({ action: SETTING_UPDATE_ACTION, update })) throw new Error('Not saved');
}

/** Leaves the viewer's change for the background as the page goes (see {@link LEFT_UPDATE_PREFIX}). */
export async function leaveSettingUpdate(update: SettingUpdate): Promise<void> {
  // The time first (13 digits until 2286), so the background applies what pages left in the order they left it.
  await chrome.storage.local.set({ [`${LEFT_UPDATE_PREFIX}${Date.now()}${createSessionId()}`]: update });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether a received style field holds a value of its kind: a finite number (clamped later, as a saved style's is),
 * a boolean, or a color or font that reading keeps. Anything else would silently become the default.
 */
function validStyleField(sent: unknown, read: CaptionStyle[keyof CaptionStyle]): boolean {
  if (typeof sent !== typeof read) return false;
  if (typeof sent === 'number') return Number.isFinite(sent);
  return typeof sent !== 'string' || sent.toLowerCase() === String(read).toLowerCase();
}

/** The fields of a received caption style change, normalized as a saved style is; null if any is invalid. */
function readCaptionStyleChanges(value: unknown): Partial<CaptionStyle> | null {
  if (!isRecord(value)) return null;
  const style = resolveCaptionStyle(value);
  const fields = (Object.keys(DEFAULT_CAPTION_STYLE) as Array<keyof CaptionStyle>).filter(field => Object.hasOwn(value, field));
  if (!fields.length || !fields.every(field => validStyleField(value[field], style[field]))) return null;
  return Object.fromEntries(fields.map(field => [field, style[field]]));
}

/** Keys a map must not take from input: they would reach the object's prototype once read back. */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A received update, or null when it is not one a page sends. A message is untrusted input. */
export function readSettingUpdate(value: unknown): SettingUpdate | null {
  if (!isRecord(value)) return null;
  if (value.key === CHAT_PREFERENCES_KEY) {
    const provider = MEDIA_PROVIDER_IDS.find(id => id === value.provider);
    const changes = readChatChanges(value.changes);
    const shown = readChatPreference(value.shown);
    return provider && changes && shown ? { key: value.key, provider, changes, shown } : null;
  }
  if (value.key === CAPTION_STYLE_STORAGE_KEY) {
    const changes = readCaptionStyleChanges(value.changes);
    return changes ? { key: value.key, changes } : null;
  }
  return readServiceUpdate(value);
}

/** An update to a per-service map: the service's subtitle or audio language. */
function readServiceUpdate(value: Record<string, unknown>): SettingUpdate | null {
  // A host name: at most 253 characters, of the characters `location.hostname` gives.
  const host = typeof value.host === 'string' && value.host.length <= 253 ? captionPreferenceHost(value.host) : '';
  if (!/^[\w.:[\]-]+$/.test(host) || RESERVED_KEYS.has(host)) return null;
  if (value.key === CAPTION_PREF_STORAGE_KEY) {
    const preference = resolveCaptionLanguagePreference(value.preference);
    // A language code or a track label, as a player lists them: short.
    const short = preference && preference.language.length <= 64 && (preference.label?.length ?? 0) <= 200;
    return short ? { key: value.key, host, preference } : null;
  }
  if (value.key !== AUDIO_PREF_STORAGE_KEY) return null;
  const preference = value.preference === null ? null : resolveAudioPreference(value.preference);
  return preference !== null || value.preference === null ? { key: value.key, host, preference } : null;
}

/** `stored` with the update applied: every other field, provider and service keeps what storage holds. */
export function applySettingUpdate(stored: unknown, update: SettingUpdate): unknown {
  switch (update.key) {
    case CHAT_PREFERENCES_KEY: {
      const saved = isRecord(stored) ? stored : {};
      const base = readChatPreference(saved[update.provider]) ?? update.shown;
      return { ...saved, [update.provider]: { ...base, ...update.changes } };
    }
    case CAPTION_STYLE_STORAGE_KEY:
      return { ...resolveCaptionStyle(stored), ...update.changes };
    case CAPTION_PREF_STORAGE_KEY:
      return upsertCaptionPreference(resolveCaptionPreferenceMap(stored), update.host, update.preference);
    case AUDIO_PREF_STORAGE_KEY:
      return upsertAudioPreference(resolveAudioPreferences(stored), update.host, update.preference);
  }
}

/** Whether two stored values hold the same data. Chromium returns objects with their keys sorted, so order is ignored. */
export function sameStoredValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const [a, b] = [left as Record<string, unknown>, right as Record<string, unknown>];
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameStoredValue(a[key], b[key]));
}

/** The part of `chrome.storage.sync` the writer uses; the background passes the real one, tests pass fakes. */
export interface SettingStorage {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}

export interface SettingUpdateQueue {
  apply(update: SettingUpdate): Promise<void>;
}

/**
 * The one writer of these settings. Updates run one after another, so two tabs' updates never interleave their read
 * and write, and one that changes nothing writes nothing: a change costs at most one sync write.
 */
export function createSettingUpdateQueue(storage: SettingStorage): SettingUpdateQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    apply(update) {
      const operation = tail.then(async () => {
        const stored = await storage.read(update.key);
        const next = applySettingUpdate(stored, update);
        if (!sameStoredValue(next, stored)) await storage.write(update.key, next);
      });
      tail = operation.catch(() => {});
      return operation;
    }
  };
}

/**
 * Applies the updates pages left (the entries of `chrome.storage.local` whose keys have {@link LEFT_UPDATE_PREFIX}),
 * oldest first, then removes them, applied or not: the page that left one cannot retry it. An entry is untrusted
 * input, as a message is. Seeing one twice, at start and as a change, applies the same change again, which writes
 * nothing.
 */
export async function applyLeftUpdates(
  entries: Record<string, unknown>, queue: SettingUpdateQueue, remove: (keys: string[]) => Promise<void>
): Promise<void> {
  const keys = Object.keys(entries).filter(key => key.startsWith(LEFT_UPDATE_PREFIX) && entries[key] !== undefined).sort();
  if (!keys.length) return;
  const updates = keys.map(key => readSettingUpdate(entries[key])).filter(update => update !== null);
  const results = await Promise.allSettled(updates.map(update => queue.apply(update)));
  await remove(keys);
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}
