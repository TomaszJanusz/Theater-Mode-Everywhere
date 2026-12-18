let queue: Promise<unknown> = Promise.resolve();

/**
 * Saves a change to an object-valued `chrome.storage.sync` setting: a record of fields (`captionStyle`) or a map
 * per service (`nativeChatPreferences`, `captionPreferenceByHost`).
 *
 * A page's copy of its settings can be older than storage: another tab may have saved since, and a frozen or
 * back/forward-cached page misses change events. Writing that copy back would revert the newer values, so `change`
 * receives the value stored when the write runs and returns it with only the user's change applied. Updates from one
 * page run in order; one that changes nothing writes nothing, so a change never costs more than one sync write.
 * A single-value setting needs none of this: writing the user's new value is already the whole change.
 */
export function updateStoredSetting(key: string, change: (stored: unknown) => unknown): Promise<void> {
  const run = queue.then(async () => {
    const stored: unknown = (await chrome.storage.sync.get(key))[key];
    const next = change(stored);
    if (JSON.stringify(next) !== JSON.stringify(stored)) await chrome.storage.sync.set({ [key]: next });
  });
  queue = run.catch(() => {});
  return run;
}
