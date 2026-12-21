import type { BrowserContext, Page } from 'playwright';

import { createSettingUpdateQueue, readSettingUpdate, SETTING_UPDATE_ACTION, settingArea } from '../core/setting-updates';

// The page-level stub in chrome-stub.ts is per page. A test that needs several pages of one
// context to share `chrome.storage.sync` (another tab observing a save) installs this instead:
// `saved` lives in the test, every page reads it through a binding, and a write is broadcast to
// the context's other pages as `onChanged`. Setting updates go to the background's own code here,
// in the test, as they leave the page. Surface: what the player and options page touch.

type Saved = Record<string, unknown>;
type Area = 'sync' | 'local';

export interface ContextChromeStubOptions {
  /** Pages that miss change events while this returns true, as a frozen or back/forward-cached tab does. */
  missesEvents?: (page: Page) => boolean;
  /** Runs after each write reached `saved`, so a test can wait for a stored value without polling. */
  onWrite?: (values: Saved, area: Area) => void;
  /** A read returns what `saved` held when it started, once this settles: changes can arrive while it is in flight. */
  holdRead?: (page: Page) => Promise<void> | undefined;
  /** `chrome.storage.local`, shared as `saved` is; without it, `storage.local` is empty and ignored. */
  local?: Saved;
}

/** Context-wide `chrome` for every page opened afterwards; `saved` is `storage.sync`. */
export async function installContextChromeStub(context: BrowserContext, saved: Saved, options: ContextChromeStubOptions = {}): Promise<void> {
  const stores = { sync: saved, local: options.local ?? {} };
  const write = async (values: Saved, area: Area = 'sync') => {
    const store = stores[area];
    const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { oldValue: store[key], newValue }]));
    Object.assign(store, values);
    options.onWrite?.(values, area);
    const listening = context.pages().filter(page => !options.missesEvents?.(page) && !page.isClosed());
    await Promise.all(listening.map(page => page.evaluate(detail => {
      window.dispatchEvent(new CustomEvent('fixture-storage', { detail }));
    }, { changes, area }).catch(() => {})));
  };
  const settingUpdates = createSettingUpdateQueue({
    read: async key => stores[settingArea(key)][key],
    write: (key, value) => write({ [key]: value }, settingArea(key)),
    forget: async () => {}
  });
  await context.exposeBinding('readSettings', async (source, area: Area = 'sync') => {
    const snapshot = { ...stores[area] };
    await options.holdRead?.(source.page);
    return snapshot;
  });
  await context.exposeBinding('writeSettings', (_source, values: Saved, area?: Area) => write(values, area));
  await context.exposeBinding('sendToBackground', async (_source, message: { action?: unknown; update?: unknown } | null) => {
    const update = message?.action === SETTING_UPDATE_ACTION ? readSettingUpdate(message.update) : null;
    return update ? settingUpdates.apply(update).then(() => true, () => false) : {};
  });
  await context.addInitScript({ content: `window.__name = fn => fn;
    const listeners = new Set();
    window.addEventListener('fixture-storage', event => listeners.forEach(fn => fn(event.detail.changes, event.detail.area)));
    const sync = { get: async (_keys, cb) => { const data = await window.readSettings(); cb?.(data); return data; },
      set: values => window.writeSettings(values) };
    window.chrome = { runtime: { getURL: file => file, sendMessage: message => window.sendToBackground(message), onMessage: { addListener() {} }, getManifest: () => ({ version: '2.0.0' }) },
      storage: { sync, local: ${options.local
    ? "{ get: async () => window.readSettings('local'), set: values => window.writeSettings(values, 'local') }"
    : '{ get: async () => ({}), set: async () => {} }'},
        onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } },
      tabs: { query: async () => [] } };` });
}
