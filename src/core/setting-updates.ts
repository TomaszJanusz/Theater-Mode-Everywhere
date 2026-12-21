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
import { resolveTheaterVolume, THEATER_VOLUME_KEY } from '../ui/theater-volume-settings';

/**
 * Settings that hold a record of fields or a map per service are saved by the background alone. A page's copy of
 * them can be older than storage: another tab may have saved since, and a frozen or back/forward-cached page misses
 * change events. So a page never writes its copy back. It sends only the viewer's change, and the background merges
 * that into what storage holds, one update at a time. A single-value setting needs none of this: a page writes the
 * viewer's new value. The theater volume is the exception: a page saves it once the viewer stops changing it, which
 * can be as the page leaves, and only this path survives that.
 */
export const SETTING_UPDATE_ACTION = 'update-setting';

/** Where a setting is stored: the theater volume belongs to this device's speakers, every other setting syncs. */
export const settingArea = (key: string): 'local' | 'sync' => key === THEATER_VOLUME_KEY ? 'local' : 'sync';

/**
 * A page that is leaving has no reliable way out: Chromium drops a message sent on `pagehide` while the background
 * sleeps, and Firefox drops a `chrome.storage.local` write made then. So it does both under one key: it stores the
 * update in `chrome.storage.local` under this prefix, which wakes the background, and sends it with that key. The
 * background applies each key once and removes the entry. Only the background writes the settings themselves.
 */
export const LEFT_UPDATE_PREFIX = 'settingUpdate:';

/** One change by the viewer, as a page sends it. */
export type SettingUpdate =
  // `shown` is what the page displays: the base when nothing is saved for the provider yet.
  | { key: typeof CHAT_PREFERENCES_KEY; provider: MediaProviderId; changes: Partial<ChatPreference>; shown: ChatPreference }
  | { key: typeof CAPTION_STYLE_STORAGE_KEY; changes: Partial<CaptionStyle> }
  | { key: typeof CAPTION_PREF_STORAGE_KEY; host: string; preference: CaptionLanguagePreference }
  // Null returns the service to its default.
  | { key: typeof AUDIO_PREF_STORAGE_KEY; host: string; preference: string | null }
  | { key: typeof THEATER_VOLUME_KEY; level: number };

/**
 * Sends the viewer's change to the background; settles once it is saved and rejects when it was not. A page that is
 * leaving also stores it (see {@link LEFT_UPDATE_PREFIX}).
 */
export async function sendSettingUpdate(update: SettingUpdate, leaving?: boolean): Promise<void> {
  // The time first (13 digits until 2286), so the background applies what pages left in the order they left it.
  const key = leaving ? `${LEFT_UPDATE_PREFIX}${Date.now()}${createSessionId()}` : undefined;
  if (key) void chrome.storage.local.set({ [key]: update });
  if (!await chrome.runtime.sendMessage({ action: SETTING_UPDATE_ACTION, update, key })) throw new Error('Not saved');
}

/** A change a page saves once the viewer stops making it. */
export interface DeferredSave {
  /** (Re)starts the wait; the first call also arranges to save as the page goes. */
  schedule(): void;
  /** Saves a waiting change now; with `pagehide` as its argument, as a page that is leaving. */
  flush(leaving?: Event): void;
}

/**
 * Calls `save` once `delay` ms pass without another {@link DeferredSave.schedule}, or at once with `pagehide`, so a
 * drag or a held key costs one save and a change made just before leaving is not lost. `save` sends what is waiting
 * with {@link sendSettingUpdate}, passing on whether the page is leaving.
 */
export function deferSave(save: (leaving: boolean) => void, delay: number): DeferredSave {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (leaving?: Event) => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    window.removeEventListener('pagehide', flush);
    save(!!leaving);
  };
  return {
    schedule() {
      if (timer === undefined) window.addEventListener('pagehide', flush);
      else clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush
  };
}

/**
 * The key a leaving page sent its update with: undefined when there is none, null when it is not one a page makes.
 * Checked, as the background removes the `chrome.storage.local` entry it names.
 */
export function readLeftKey(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' && /^settingUpdate:\d{13}[\w.-]{1,64}$/.test(value) ? value : null;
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
  if (value.key === THEATER_VOLUME_KEY) {
    const level = resolveTheaterVolume(value.level);
    return level ? { key: value.key, level } : null;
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
    case THEATER_VOLUME_KEY:
      return update.level;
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

/** The part of extension storage the writer uses; the background passes the real one, tests pass fakes. */
export interface SettingStorage {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  /** Removes an entry a page left in `chrome.storage.local`. */
  forget(key: string): Promise<void>;
}

export interface SettingUpdateQueue {
  /** Applies a page's update; one sent with the key of an entry it left also removes that entry. */
  apply(update: SettingUpdate, key?: string): Promise<void>;
  /** Applies the entries pages left, oldest first, as `chrome.storage.local` holds or reports them. */
  applyLeft(entries: Record<string, unknown> | Promise<Record<string, unknown>>): Promise<void>;
}

/**
 * The one writer of these settings. Updates run one after another, so two tabs' updates never interleave their read
 * and write, and one that changes nothing writes nothing: a change costs at most one write, in its {@link settingArea}.
 *
 * An update a page left has a key, and each key is applied once in the background's lifetime, when its turn comes:
 * the page also sent it, and an entry that wakes the background is seen both at start and as it is stored. A later
 * copy only removes the entry. The entry goes before the next update runs, so if the background stops between the
 * write and the removal, applying it again at the next start finds its change stored and nothing newer to undo.
 */
export function createSettingUpdateQueue(storage: SettingStorage): SettingUpdateQueue {
  const applied = new Set<string>();
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const operation = tail.then(task);
    tail = operation.catch(() => {});
    return operation;
  };
  async function save(update: SettingUpdate | null, key?: string): Promise<void> {
    if (key && applied.has(key)) return storage.forget(key);
    if (key) applied.add(key);
    try {
      if (!update) return;
      const stored = await storage.read(update.key);
      const next = applySettingUpdate(stored, update);
      if (!sameStoredValue(next, stored)) await storage.write(update.key, next);
    } finally {
      // Applied or not: the page that left it cannot send it again, and a later start must not apply it over newer values.
      if (key) await storage.forget(key);
    }
  }
  return {
    apply: (update, key) => enqueue(() => save(update, key)),
    applyLeft: entries => enqueue(async () => {
      const left = await entries;
      const failures: unknown[] = [];
      for (const key of Object.keys(left).filter(key => key.startsWith(LEFT_UPDATE_PREFIX) && left[key] !== undefined).sort()) {
        // An entry is untrusted input, as a message is.
        await save(readSettingUpdate(left[key]), key).catch((error: unknown) => { failures.push(error); });
      }
      if (failures.length) throw failures[0];
    })
  };
}
