import assert from 'node:assert/strict';
import { beforeEach, it } from 'node:test';

import { updateStoredSetting } from './stored-setting';

/** `chrome.storage.sync` over a plain object; `writes` records every `set`. */
function installSync(initial: Record<string, unknown>) {
  const store = structuredClone(initial);
  const writes: Array<Record<string, unknown>> = [];
  const sync = {
    get: async (key: string) => (key in store ? { [key]: structuredClone(store[key]) } : {}),
    set: async (values: Record<string, unknown>) => {
      writes.push(structuredClone(values));
      Object.assign(store, structuredClone(values));
    }
  };
  (globalThis as { chrome?: unknown }).chrome = { storage: { sync } };
  return { store, writes, sync };
}

const merge = (changes: Record<string, unknown>) => (stored: unknown) => ({ ...(stored as Record<string, unknown> | undefined), ...changes });

beforeEach(() => { delete (globalThis as { chrome?: unknown }).chrome; });

it('applies a change to the value stored when the write runs, not to the page copy', async () => {
  // This page loaded { size: 1, shadow: true }; another tab saved size 2 since.
  const { store } = installSync({ captionStyle: { size: 2, shadow: true } });
  await updateStoredSetting('captionStyle', merge({ shadow: false }));
  assert.deepEqual(store.captionStyle, { size: 2, shadow: false });
});

it('runs one page\'s updates in order, each on the result of the one before', async () => {
  const { store, writes } = installSync({ map: {} });
  await Promise.all([
    updateStoredSetting('map', merge({ a: 1 })),
    updateStoredSetting('map', merge({ b: 2 })),
    updateStoredSetting('map', merge({ a: 3 }))
  ]);
  assert.deepEqual(store.map, { a: 3, b: 2 });
  assert.equal(writes.length, 3);
});

it('writes nothing when the change is already stored', async () => {
  const { writes } = installSync({ map: { a: 1 } });
  await updateStoredSetting('map', merge({ a: 1 }));
  assert.deepEqual(writes, []);
});

it('rejects a failed update and still runs the next one', async () => {
  const { store, sync } = installSync({ map: {} });
  const set = sync.set;
  sync.set = async () => { throw new Error('quota'); };
  await assert.rejects(updateStoredSetting('map', merge({ a: 1 })), /quota/);
  sync.set = set;
  await updateStoredSetting('map', merge({ b: 2 }));
  assert.deepEqual(store.map, { b: 2 });
});

it('rejects without extension storage', async () => {
  await assert.rejects(updateStoredSetting('map', merge({ a: 1 })));
});
