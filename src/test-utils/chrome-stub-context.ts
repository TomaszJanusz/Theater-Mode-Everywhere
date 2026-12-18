import type { BrowserContext, Page } from 'playwright';

import { createSettingUpdateQueue, readSettingUpdate, SETTING_UPDATE_ACTION } from '../core/setting-updates';

// The page-level stub in chrome-stub.ts is per page. A test that needs several pages of one
// context to share `chrome.storage.sync` (another tab observing a save) installs this instead:
// `saved` lives in the test, every page reads it through a binding, and a write is broadcast to
// the context's other pages as `onChanged`. Setting updates go to the background's own code here,
// in the test, as they leave the page. Surface: what the player and options page touch.

type Saved = Record<string, unknown>;

export interface ContextChromeStubOptions {
  /** Pages that miss change events while this returns true, as a frozen or back/forward-cached tab does. */
  missesEvents?: (page: Page) => boolean;
  /** Runs after each write reached `saved`, so a test can wait for a stored value without polling. */
  onWrite?: () => void;
  /** A read returns what `saved` held when it started, once this settles: changes can arrive while it is in flight. */
  holdRead?: (page: Page) => Promise<void> | undefined;
}

/** Context-wide `chrome` for every page opened afterwards; `storage.local` is empty and ignored. */
export async function installContextChromeStub(context: BrowserContext, saved: Saved, options: ContextChromeStubOptions = {}): Promise<void> {
  const write = async (values: Saved) => {
    const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { oldValue: saved[key], newValue }]));
    Object.assign(saved, values);
    options.onWrite?.();
    const listening = context.pages().filter(page => !options.missesEvents?.(page) && !page.isClosed());
    await Promise.all(listening.map(page => page.evaluate(changes => {
      window.dispatchEvent(new CustomEvent('fixture-storage', { detail: changes }));
    }, changes).catch(() => {})));
  };
  const settingUpdates = createSettingUpdateQueue({ read: async key => saved[key], write: (key, value) => write({ [key]: value }), forget: async () => {} });
  await context.exposeBinding('readSettings', async source => {
    const snapshot = { ...saved };
    await options.holdRead?.(source.page);
    return snapshot;
  });
  await context.exposeBinding('writeSettings', (_source, values: Saved) => write(values));
  await context.exposeBinding('sendToBackground', async (_source, message: { action?: unknown; update?: unknown } | null) => {
    const update = message?.action === SETTING_UPDATE_ACTION ? readSettingUpdate(message.update) : null;
    return update ? settingUpdates.apply(update).then(() => true, () => false) : {};
  });
  await context.addInitScript({ content: `window.__name = fn => fn;
    const listeners = new Set();
    window.addEventListener('fixture-storage', event => listeners.forEach(fn => fn(event.detail, 'sync')));
    const sync = { get: async (_keys, cb) => { const data = await window.readSettings(); cb?.(data); return data; },
      set: values => window.writeSettings(values) };
    window.chrome = { runtime: { getURL: file => file, sendMessage: message => window.sendToBackground(message), onMessage: { addListener() {} }, getManifest: () => ({ version: '2.0.0' }) },
      storage: { sync, local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } },
      tabs: { query: async () => [] } };` });
}
