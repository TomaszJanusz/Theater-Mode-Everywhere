import { createSettingUpdateQueue, readSettingUpdate, SETTING_UPDATE_ACTION } from '../core/setting-updates';

// Bundled into a fixture page, which has no extension background: export it next to the player and call it once the
// page's `chrome` stub is installed (`export { serveSettingUpdates } from './test-utils/setting-update-background';`).

type RuntimeStub = { sendMessage?: (message: unknown) => unknown };

/**
 * Answers the setting updates the page sends as the background does, with the background's own code, saving into the
 * page's `chrome.storage.sync` stub. Other messages go to the stub's `sendMessage`, if it has one.
 */
export function serveSettingUpdates(): void {
  const stub = window.chrome as unknown as { runtime?: RuntimeStub; storage: typeof chrome.storage };
  const runtime: RuntimeStub = stub.runtime ??= {};
  const forward = runtime.sendMessage?.bind(runtime);
  const queue = createSettingUpdateQueue({
    read: async key => (await stub.storage.sync.get(key))[key],
    write: async (key, value) => { await stub.storage.sync.set({ [key]: value }); },
    // A fixture page leaves no entries: it never unloads while the test reads what it saved.
    forget: async () => {}
  });
  runtime.sendMessage = message => {
    const request = message as { action?: unknown; update?: unknown } | null;
    if (request?.action !== SETTING_UPDATE_ACTION) return forward?.(message);
    const update = readSettingUpdate(request.update);
    return update ? queue.apply(update).then(() => true, () => false) : Promise.resolve(false);
  };
}
