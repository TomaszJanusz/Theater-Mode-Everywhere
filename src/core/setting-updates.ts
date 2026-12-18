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

/**
 * Settings that hold a record of fields or a map per service are saved by the background alone. A page's copy of
 * them can be older than storage: another tab may have saved since, and a frozen or back/forward-cached page misses
 * change events. So a page never writes its copy back. It sends only the viewer's change, and the background merges
 * that into what storage holds, one update at a time. The message leaves at once, so a change made as the page
 * unloads is still saved. A single-value setting needs none of this: a page writes the viewer's new value.
 */
export const SETTING_UPDATE_ACTION = 'update-setting';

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The fields of a received caption style change, normalized as a saved style is. */
function readCaptionStyleChanges(value: unknown): Partial<CaptionStyle> | null {
  if (!isRecord(value)) return null;
  const style = resolveCaptionStyle(value);
  const fields = (Object.keys(DEFAULT_CAPTION_STYLE) as Array<keyof CaptionStyle>).filter(field => Object.hasOwn(value, field));
  return fields.length ? Object.fromEntries(fields.map(field => [field, style[field]])) : null;
}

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
  const host = typeof value.host === 'string' ? captionPreferenceHost(value.host) : '';
  if (!host) return null;
  if (value.key === CAPTION_PREF_STORAGE_KEY) {
    const preference = resolveCaptionLanguagePreference(value.preference);
    return preference ? { key: value.key, host, preference } : null;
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

/** The part of `chrome.storage.sync` the writer uses; the background passes the real one, tests pass fakes. */
export interface SettingStorage {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}

/**
 * The one writer of these settings. Updates run one after another, so two tabs' updates never interleave their read
 * and write, and one that changes nothing writes nothing: a change costs at most one sync write.
 */
export function createSettingUpdateQueue(storage: SettingStorage): { apply(update: SettingUpdate): Promise<void> } {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    apply(update) {
      const operation = tail.then(async () => {
        const stored = await storage.read(update.key);
        const next = applySettingUpdate(stored, update);
        if (JSON.stringify(next) !== JSON.stringify(stored)) await storage.write(update.key, next);
      });
      tail = operation.catch(() => {});
      return operation;
    }
  };
}
