import assert from 'node:assert/strict';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

import { MAX_CAPTION_BYTES } from '../platform/media-url-policy';
import { bundleModules } from '../test-utils/player-boot';
import { RECORDED_208 } from '../test-utils/recorded-208-profile';

const bundle = bundleModules(["import './entries/background';"], 'BackgroundTest');
/** The background with a setup step not ready: the registry is the only switch for the install-time setup. */
const partialSetup = bundleModules([
  "import { SETUP_STEPS } from './first-run-setup'; SETUP_STEPS[1].ready = false;", "import './entries/background';"
], 'BackgroundSetupTest');
const CURRENT_VERSION = '2.1.0';
const ignore = { addListener() {} };
/** Start-up surface for tests about other messages: no announcement is stored. */
/** No sleep timer runs: the worker's start-up reconcile finds nothing to fire and clears no alarm it cares about. */
const noSleepTimer = { onAlarm: ignore, async clear() {}, async create() {} };
const quiet = { action: { async setBadgeText() {} }, alarms: noSleepTimer };
const noAnnouncement = { async get() { return {}; } };
const url = 'https://captions.twitch.tv/123/en/caption.vtt';
type Reply = { ok: boolean; body?: string; error?: string };

function broker(fetcher: typeof fetch): () => Promise<Reply> {
  let listener!: (message: { action: string; url: string }, sender: object, reply: (value: Reply) => void) => boolean;
  runInNewContext(bundle, {
    fetch: fetcher, URL, AbortController, TextDecoder, Uint8Array, setTimeout, clearTimeout, console,
    chrome: {
      ...quiet,
      tabs: { onActivated: ignore, onUpdated: ignore }, storage: { onChanged: ignore, local: noAnnouncement, session: noAnnouncement },
      runtime: { getManifest: () => ({ version: CURRENT_VERSION }), onInstalled: ignore, onStartup: ignore, onMessage: { addListener(fn: typeof listener) { listener = fn; } } }
    }
  });
  return () => new Promise(resolve => assert.equal(listener({ action: 'theater-fetch-media', url }, {}, resolve), true));
}

it('background broker bounds lying/missing Content-Length before decoding', async () => {
  for (const length of [null, '1']) {
    let pulled = 0, cancelled = 0;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled++; controller.enqueue(new Uint8Array(MAX_CAPTION_BYTES + 1)); },
      cancel() { cancelled++; }
    }, { highWaterMark: 0 }), { headers: length === null ? {} : { 'content-length': length } });
    Object.defineProperty(response, 'url', { value: url });
    const request = broker(async () => response);
    const result = await request();
    assert.equal(result.ok, false);
    assert.equal(result.error, 'too-large');
    assert.equal(pulled, 1);
    assert.equal(cancelled, 1);
  }
});

it('background broker accepts captions after safe redirects and cancels unsafe redirects', async () => {
  const body = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello';
  const response = new Response(body, { headers: { 'content-type': 'text/vtt' } });
  Object.defineProperty(response, 'url', { value: url + '?redirected=true' });
  const result = await broker(async () => response)();
  assert.equal(result.ok, true);
  assert.equal(result.body, body);
  let cancelled = false;
  const blocked = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  Object.defineProperty(blocked, 'url', { value: 'https://untrusted.example/captions.vtt' });
  const rejected = await broker(async () => blocked)();
  assert.equal(rejected.error, 'redirect-blocked');
  assert.equal(cancelled, true);
});


type Details = { reason: string; previousVersion?: string };
type Listener = (message: unknown, sender: object, reply: (value: unknown) => void) => boolean;

/**
 * The background over an in-memory profile: storage notifies `onChanged` like the browser, the badge records its text.
 * A read of the announcement alone takes its value at once and returns it after `answer`.
 */
function profile(version: string, local: Record<string, unknown> = {}, sync: Record<string, unknown> = {}, code = bundle, answer = async () => {}) {
  const storageListeners: Array<(changes: object, area: string) => void> = [];
  const badge = { text: '', color: '' };
  const badgeWaiters: Array<() => void> = [];
  /** The next badge write, such as the one each worker start makes from storage. */
  const nextBadge = () => new Promise<void>(resolve => { badgeWaiters.push(resolve); });
  const started = nextBadge();
  const opened: string[] = [];
  const handlers: { installed?: (details: Details) => Promise<void>; startup?: () => void; message?: Listener } = {};
  const area = (name: string, data: Record<string, unknown>) => ({
    async get(keys: string | string[] | null) {
      if (keys === null) return { ...data };
      const read = Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]]));
      if (keys === 'pendingUpdate') await answer();
      return read;
    },
    async set(values: Record<string, unknown>) {
      const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { oldValue: data[key], newValue }]));
      Object.assign(data, values);
      for (const listener of storageListeners) listener(changes, name);
    },
    async remove(keys: string | string[]) {
      const changes: Record<string, object> = {};
      for (const key of [keys].flat()) if (key in data) { changes[key] = { oldValue: data[key] }; delete data[key]; }
      if (Object.keys(changes).length) for (const listener of storageListeners) listener(changes, name);
    }
  });
  const localArea = area('local', local);
  runInNewContext(code, {
    console,
    chrome: {
      action: {
        async setBadgeText({ text }: { text: string }) { badge.text = text; badgeWaiters.splice(0).forEach(resolve => resolve()); },
        async setBadgeBackgroundColor({ color }: { color: string }) { badge.color = color; }
      },
      alarms: noSleepTimer,
      tabs: { onActivated: ignore, onUpdated: ignore, async query() { return []; }, async create({ url }: { url: string }) { opened.push(url); } },
      storage: {
        onChanged: { addListener(listener: (changes: object, area: string) => void) { storageListeners.push(listener); } },
        local: localArea, sync: area('sync', sync), session: noAnnouncement
      },
      runtime: {
        id: 'extension', getURL: (file: string) => `chrome-extension://extension/${file}`,
        getManifest: () => ({ version, options_ui: { page: 'options/options.html' } }),
        async openOptionsPage() { opened.push('options'); },
        onInstalled: { addListener(fn: typeof handlers.installed) { handlers.installed = fn; } },
        onStartup: { addListener(fn: typeof handlers.startup) { handlers.startup = fn; } },
        onMessage: { addListener(fn: Listener) { handlers.message = fn; } }
      }
    }
  });
  return {
    local, sync, badge, opened, started,
    // Storage notifies synchronously here, so the badge follows before each handler settles.
    installed: (details: Details) => handlers.installed!(details),
    startup: async () => { const written = nextBadge(); handlers.startup!(); await written; },
    send: (message: object, sender: object = { id: 'extension' }) => new Promise<unknown>(resolve => {
      assert.equal(handlers.message!(message, sender, resolve), true);
    }),
    refuse: (message: object, sender: object) => handlers.message!(message, sender, () => assert.fail('replied')),
    /** The reply to a message, sent at once or later. */
    ask: (message: object, sender: object = { id: 'extension' }) => new Promise<unknown>(resolve => { handlers.message!(message, sender, resolve); }),
    /** A page's write to `chrome.storage.local`, reported to the background as the browser does. */
    leave: (values: Record<string, unknown>) => localArea.set(values)
  };
}

it('announces an update to a newer minor or major version with a NEW badge, and never opens Settings', async () => {
  const update = profile('2.1.0');
  await update.started;
  await update.installed({ reason: 'update', previousVersion: '2.0.8' });
  assert.deepEqual(JSON.parse(JSON.stringify(update.local.pendingUpdate)), { version: '2.1.0', since: '2.0' });
  assert.deepEqual({ ...update.badge }, { text: 'NEW', color: '#facc15' });
  assert.deepEqual(update.opened, []);
  // Patch updates, reloads of the same build and installs stay silent; install still writes the default shortcuts.
  for (const [version, details] of [['2.1.1', { reason: 'update', previousVersion: '2.1.0' }], ['2.1.0', { reason: 'update', previousVersion: '2.1.0' }],
    ['2.1.0', { reason: 'install' }], ['0.26.1231.2359', { reason: 'update', previousVersion: '2.0.8' }]] as const) {
    const silent = profile(version);
    await silent.started;
    await silent.installed(details);
    assert.equal('pendingUpdate' in silent.local, false, `${version} after ${JSON.stringify(details)}`);
    assert.equal(silent.badge.text, '');
    // An install opens the first-run setup instead (covered below), and writes the default shortcuts.
    assert.deepEqual(silent.opened, details.reason === 'install' ? ['chrome-extension://extension/options/options.html#setup'] : []);
    if (details.reason === 'install') assert.equal((silent.sync.shortcuts as { toggle: string }).toggle, 'T');
  }
});

it('restores the badge from the stored announcement when the worker starts and at browser start-up', async () => {
  const pending = { version: '2.1.0', since: '2.0' };
  const woken = profile('2.1.0', { pendingUpdate: pending });
  await woken.started;
  assert.equal(woken.badge.text, 'NEW');
  // Browsers drop badge text on restart; onStartup applies it again.
  woken.badge.text = '';
  await woken.startup();
  assert.equal(woken.badge.text, 'NEW');
  const idle = profile('2.1.0', { pendingUpdate: { version: 'corrupt' } });
  await idle.startup();
  assert.equal(idle.badge.text, '');
});

it('keeps the badge of a change that arrives before the answer to an older read', async () => {
  const pending = { version: '2.1.0', since: '2.0' };
  const answers: Array<() => void> = [];
  const held = () => new Promise<void>(resolve => { answers.push(resolve); });
  const answerAll = async () => { answers.splice(0).forEach(resolve => resolve()); await new Promise(setImmediate); };

  // Opening Update highlights wakes the background: the removal overtakes the read made at its start.
  const woken = profile('2.1.0', { pendingUpdate: pending }, {}, bundle, held);
  assert.equal(answers.length, 1, 'the start reads the announcement');
  assert.deepEqual({ ...await woken.send({ action: 'acknowledge-update' }) as object }, { ok: true });
  await answerAll();
  assert.equal(woken.badge.text, '');

  // The other way round, and a read made after the change still counts, as at browser start-up.
  const announced = profile('2.1.0', {}, {}, bundle, held);
  await announced.leave({ pendingUpdate: pending });
  await answerAll();
  assert.equal(announced.badge.text, 'NEW');
  announced.badge.text = '';
  const restored = announced.startup();
  await answerAll();
  await restored;
  assert.equal(announced.badge.text, 'NEW');
});

it('clears the announcement and the badge for an acknowledgement from this extension only', async () => {
  const update = profile('2.1.0', { pendingUpdate: { version: '2.1.0', since: '2.0' } });
  await update.started;
  assert.equal(update.refuse({ action: 'acknowledge-update' }, { id: 'foreign' }), false);
  assert.equal(update.refuse({ action: 'acknowledge-update' }, {}), false);
  assert.equal(update.badge.text, 'NEW');
  assert.equal((await update.send({ action: 'acknowledge-update' }) as { ok: boolean }).ok, true);
  assert.equal('pendingUpdate' in update.local, false);
  assert.equal(update.badge.text, '');
});

it('keeps the oldest unacknowledged version across updates, so skipped highlights add up', async () => {
  const update = profile('2.3.0', { pendingUpdate: { version: '2.1.0', since: '2.0' } });
  await update.started;
  await update.installed({ reason: 'update', previousVersion: '2.1.0' });
  assert.deepEqual(JSON.parse(JSON.stringify(update.local.pendingUpdate)), { version: '2.3.0', since: '2.0' });
});

it('removes the NEW badge and automatic prompt storage on update, leaving other keys', async () => {
  const local = {
    newFeaturesSeenThrough: '2.0', newFeaturesSeenItems: [], newFeaturesWindow: {}, newFeaturesHiddenThrough: '2.0',
    whatsNewAcknowledgedId: '2.0', whatsNewAutoOpened: {}, 'migration:bound-whats-new-auto-open:v1': true,
    'whatsNewAutoOpenedRelease:2.0:2.0.0': true, unrelated: 1
  };
  const sync = { highlightNewFeatures: false, blacklist: [] };
  const update = profile('2.0.9', local, sync);
  await update.started;
  await update.installed({ reason: 'update', previousVersion: '2.0.8' });
  assert.deepEqual(Object.keys(update.local), ['unrelated', 'migration:remove-legacy-youtube-exclusion:v1']);
  assert.deepEqual(Object.keys(update.sync), ['blacklist']);
});

it('opens only the manifest options page for valid requests from this extension', async () => {
  let listener!: (message: unknown, sender: object, reply: (value: unknown) => void) => boolean;
  let opened = 0;
  let fail = false;
  runInNewContext(bundle, {
    console: { error() {} },
    chrome: {
      ...quiet,
      tabs: { onActivated: ignore, onUpdated: ignore }, storage: { onChanged: ignore, local: noAnnouncement, session: noAnnouncement },
      runtime: {
        id: 'extension', getManifest: () => ({ version: CURRENT_VERSION }), onInstalled: ignore, onStartup: ignore,
        onMessage: { addListener(fn: typeof listener) { listener = fn; } },
        async openOptionsPage() { opened++; if (fail) throw new Error('unavailable'); }
      }
    }
  });
  const request = { action: 'open-options-page' };
  for (const sender of [{}, { id: 'foreign' }]) {
    assert.equal(listener(request, sender, () => assert.fail('replied to unknown sender')), false);
  }
  for (const payload of [null, {}, { action: 'other' }, { ...request, url: 'https://evil.test' },
    { ...request, hash: '#unknown' }, { ...request, extra: true }, { ...request, section: 'about:blank' },
    { ...request, section: undefined }, { ...request, section: 'shortcuts', url: 'https://evil.test' }]) {
    assert.equal(listener(payload, { id: 'extension' }, () => assert.fail('replied to invalid payload')), false);
  }
  assert.equal(opened, 0);
  const send = (sender: object) => new Promise<unknown>(resolve => {
    assert.equal(listener(request, sender, resolve), true);
  });
  for (const frameId of [0, 4]) {
    const reply = await send({ id: 'extension', tab: { id: 1 }, frameId, url: 'https://player.test/' });
    assert.equal((reply as { ok: boolean }).ok, true);
  }
  fail = true;
  const reply = await send({ id: 'extension' });
  assert.equal((reply as { ok: boolean }).ok, false);
  assert.equal(opened, 3);
});

it('opens Settings at the Shortcuts tab, reusing an open Settings tab', async () => {
  let listener!: (message: unknown, sender: object, reply: (value: unknown) => void) => boolean;
  const page = 'chrome-extension://extension/options/options.html';
  const tabs = [{ id: 3, windowId: 1, url: 'https://player.test/' }];
  const calls: unknown[] = [];
  runInNewContext(bundle, {
    console: { error() {} },
    chrome: {
      ...quiet,
      tabs: {
        onActivated: ignore, onUpdated: ignore,
        async query() { return tabs; },
        async create(options: object) { calls.push(['create', options]); tabs.push({ id: 9, windowId: 2, url: page }); },
        async update(id: number, options: object) { calls.push(['update', id, options]); }
      },
      windows: { async update(id: number, options: object) { calls.push(['focus', id, options]); } },
      storage: { onChanged: ignore, local: noAnnouncement, session: noAnnouncement },
      runtime: {
        id: 'extension', onInstalled: ignore, onStartup: ignore, getURL: (file: string) => `chrome-extension://extension/${file}`,
        getManifest: () => ({ version: CURRENT_VERSION, options_ui: { page: 'options/options.html' } }),
        onMessage: { addListener(fn: typeof listener) { listener = fn; } },
        async openOptionsPage() { calls.push(['openOptionsPage']); }
      }
    }
  });
  const send = () => new Promise<unknown>(resolve => {
    assert.equal(listener({ action: 'open-options-page', section: 'shortcuts' }, { id: 'extension' }, resolve), true);
  });
  // Values from the bundle's realm compare by shape.
  for (let request = 0; request < 2; request++) assert.equal((await send() as { ok: boolean }).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['create', { url: `${page}#shortcuts` }],
    ['update', 9, { url: `${page}#shortcuts`, active: true }],
    ['focus', 2, { focused: true }]
  ]);
});

it('opens one Settings tab for rapid clicks and falls back to a new tab when the open one is gone', async () => {
  let listener!: (message: unknown, sender: object, reply: (value: unknown) => void) => boolean;
  const page = 'chrome-extension://extension/options/options.html';
  const tabs: Array<{ id: number; windowId: number; url: string }> = [];
  const calls: unknown[] = [];
  let closedSincePing = false;
  runInNewContext(bundle, {
    console: { error() {} },
    chrome: {
      ...quiet,
      tabs: {
        onActivated: ignore, onUpdated: ignore,
        async query() { await Promise.resolve(); return tabs.slice(); },
        async create(options: object) { await Promise.resolve(); calls.push(['create', options]); tabs.push({ id: tabs.length + 1, windowId: 1, url: page }); },
        async update(id: number, options: object) { calls.push(['update', id, options]); if (closedSincePing) throw new Error('No tab with id'); }
      },
      windows: { async update(id: number, options: object) { calls.push(['focus', id, options]); } },
      storage: { onChanged: ignore, local: noAnnouncement, session: noAnnouncement },
      runtime: {
        id: 'extension', onInstalled: ignore, onStartup: ignore, getURL: (file: string) => `chrome-extension://extension/${file}`,
        getManifest: () => ({ version: CURRENT_VERSION, options_ui: { page: 'options/options.html' } }),
        onMessage: { addListener(fn: typeof listener) { listener = fn; } }
      }
    }
  });
  const send = () => new Promise<{ ok: boolean }>(resolve => {
    assert.equal(listener({ action: 'open-options-page', section: 'shortcuts' }, { id: 'extension' }, resolve as (value: unknown) => void), true);
  });
  // Two clicks before the first request finishes still open a single tab.
  const replies = await Promise.all([send(), send()]);
  assert.deepEqual(replies.map(reply => reply.ok), [true, true]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)).map((call: unknown[]) => call[0]), ['create', 'update', 'focus']);
  // The tab the query found closes before it is updated: the click still lands on a fresh Settings tab.
  calls.length = 0;
  closedSincePing = true;
  assert.equal((await send()).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)).map((call: unknown[]) => call[0]), ['update', 'create']);
});

const SETUP_URL = 'chrome-extension://extension/options/options.html#setup';
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

it('on a fresh install opens one Settings tab at the setup and starts AutoTheater off', async () => {
  const fresh = profile('2.1.0');
  await fresh.started;
  await fresh.installed({ reason: 'install' });
  assert.deepEqual(fresh.opened, [SETUP_URL]);
  assert.deepEqual(plain(fresh.sync), {
    shortcuts: { toggle: 'T', exit: 'Escape', seekBack: 'ArrowLeft', seekForward: 'ArrowRight' }, blacklist: [], autoEnterTheater: false
  });
  assert.deepEqual(plain(fresh.local.firstRunSetup), { status: 'pending', version: '2.1.0' });
  // A reinstall over surviving local state (a Firefox temporary add-on on reload) does not ask again.
  fresh.opened.length = 0;
  await fresh.installed({ reason: 'install' });
  assert.deepEqual(fresh.opened, []);
});

it('never opens the setup for a synced profile or an update, and leaves their AutoTheater alone', async () => {
  const synced = profile('2.1.0', {}, { blacklist: ['example.com'], language: 'pl' });
  await synced.started;
  await synced.installed({ reason: 'install' });
  assert.deepEqual(synced.opened, []);
  assert.equal('autoEnterTheater' in synced.sync, false);
  assert.deepEqual(plain(synced.local.firstRunSetup), { status: 'profile', version: '2.1.0' });
  const update = profile('2.1.0', {}, { blacklist: [] });
  await update.started;
  await update.installed({ reason: 'update', previousVersion: '2.0.8' });
  assert.deepEqual(update.opened, []);
  assert.equal('autoEnterTheater' in update.sync, false);
  assert.equal('firstRunSetup' in update.local, false);
});

it('treats a default-only 2.0.8 profile reaching the install path as an existing profile', async () => {
  // A Chromium relaunch or reinstall over the same profile reports `install`, not `update`.
  for (const [name, recorded] of Object.entries(RECORDED_208)) {
    const existing = profile('2.1.0', plain(recorded.local), plain(recorded.sync));
    await existing.started;
    await existing.installed({ reason: 'install' });
    assert.deepEqual(existing.opened, [], name);
    assert.equal('autoEnterTheater' in existing.sync, false, name);
    assert.deepEqual(plain(existing.local.firstRunSetup), { status: 'profile', version: '2.1.0' }, name);
    assert.equal(existing.sync.shortcuts !== undefined && existing.sync.blacklist !== undefined, true, name);
  }
});

it('keeps the plain install while a setup step is not ready', async () => {
  const fresh = profile('2.1.0', {}, {}, partialSetup);
  await fresh.started;
  await fresh.installed({ reason: 'install' });
  assert.deepEqual(fresh.opened, []);
  assert.deepEqual(Object.keys(fresh.sync).sort(), ['blacklist', 'shortcuts']);
  assert.equal('firstRunSetup' in fresh.local, false);
});

it('keeps the sleep timer in session storage, wakes by alarm and tells every tab, for this extension only', async () => {
  let listener!: (message: unknown, sender: object, reply: (value: unknown) => void) => boolean;
  let onAlarm!: (alarm: { name: string }) => void;
  const session: Record<string, unknown> = {};
  const alarms: Record<string, number> = {};
  const sent: Array<[number, unknown]> = [];
  let now = 1_000_000;
  let alarmFails = false;
  runInNewContext(bundle, {
    console: { error() {} },
    Date: { now: () => now },
    chrome: {
      ...quiet,
      alarms: {
        onAlarm: { addListener(fn: typeof onAlarm) { onAlarm = fn; } },
        async create(name: string, { when }: { when: number }) {
          if (alarmFails) throw new Error('alarm refused');
          alarms[name] = when;
        },
        async clear(name: string) { delete alarms[name]; }
      },
      tabs: {
        onActivated: ignore, onUpdated: ignore,
        async query() { return [{ id: 1 }, { id: 2 }, {}]; },
        async sendMessage(id: number, message: unknown) {
          if (id === 2) throw new Error('Receiving end does not exist');
          sent.push([id, JSON.parse(JSON.stringify(message))]);
        }
      },
      storage: {
        onChanged: ignore, local: noAnnouncement,
        session: {
          async get(key: string) { return key in session ? { [key]: session[key] } : {}; },
          async set(values: object) { Object.assign(session, values); },
          async remove(key: string) { delete session[key]; }
        }
      },
      runtime: {
        id: 'extension', getManifest: () => ({ version: CURRENT_VERSION }), onInstalled: ignore, onStartup: ignore,
        onMessage: { addListener(fn: typeof listener) { listener = fn; } }
      }
    }
  });
  // Values from the bundle's realm compare by shape.
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
  const send = (message: object, sender = { id: 'extension' }) => new Promise<unknown>((resolve, reject) => {
    if (!listener(message, sender, value => resolve(plain(value)))) reject(new Error('not handled'));
  });
  await assert.rejects(send({ action: 'sleep-timer', minutes: 30 }, { id: 'foreign' }));
  const timer = { minutes: 30, deadline: now + 30 * 60_000 };
  // Every answer names the timer it leaves, so a caller can tell a failure from a timer turned off.
  assert.deepEqual(await send({ action: 'sleep-timer', minutes: 30 }), { timer });
  assert.deepEqual(plain(session), { sleepTimer: timer });
  assert.deepEqual(alarms, { 'sleep-timer': timer.deadline });
  // Tab 2 has no player and refuses; tab 1 still hears it.
  assert.deepEqual(sent, [[1, { action: 'sleep-timer', timer }]]);

  now = timer.deadline;
  onAlarm({ name: 'other' });
  onAlarm({ name: 'sleep-timer' });
  // The reconcile runs on the owner's queue; a read after it settles behind it.
  assert.deepEqual(await send({ action: 'sleep-timer' }), { timer: null });
  assert.deepEqual(sent.at(-1), [1, { action: 'sleep-timer', timer: null, fired: true }]);
  assert.equal(sent.length, 2);
  assert.deepEqual(session, {});
  assert.deepEqual(alarms, {});

  // The cycle shortcut steps up from the time left: with no timer it starts 15 minutes.
  const cycled = { minutes: 15, deadline: now + 15 * 60_000 };
  assert.deepEqual(await send({ action: 'sleep-timer', cycle: true }), { timer: cycled });
  assert.deepEqual(plain(session), { sleepTimer: cycled });
  assert.deepEqual(alarms, { 'sleep-timer': cycled.deadline });
  assert.deepEqual(sent.at(-1), [1, { action: 'sleep-timer', timer: cycled }]);

  // The next timer is written but its wake-up is refused: the answer is a failure, never "no timer".
  alarmFails = true;
  assert.deepEqual(await send({ action: 'sleep-timer', cycle: true }), { failed: true });
  assert.equal((plain(session) as { sleepTimer: { minutes: number } }).sleepTimer.minutes, 30, 'the write itself went through');
  assert.equal(sent.length, 3, 'no tab was told of a timer whose wake-up failed');
});

it('pauses other tabs only for the tab in front starting to play, and only with the setting on', async () => {
  type TabUpdate = (tabId: number, changeInfo: object, tab: object) => void;
  type Message = (message: unknown, sender: object, reply: () => void) => boolean;
  type Injection = { target: object; func: unknown; args: [string, { until: number }]; injectImmediately?: boolean };
  let updated!: TabUpdate, message!: Message;
  const sync: Record<string, unknown> = {};
  const reads: string[] = [];
  const injected: string[] = [];
  const pauses: Array<() => void> = [];
  let readSetting!: () => void;
  const paused = () => new Promise<void>(resolve => { pauses.push(resolve); });
  const settingRead = new Promise<void>(resolve => { readSetting = resolve; });
  runInNewContext(bundle, {
    console, setTimeout, clearTimeout,
    chrome: {
      ...quiet,
      tabs: {
        onActivated: ignore, onUpdated: { addListener(fn: TabUpdate) { updated = fn; } },
        async query(info: object) {
          reads.push(`query ${JSON.stringify(info)}`);
          return 'audible' in info ? [{ id: 1 }, { id: 2 }, { id: 3, mutedInfo: { muted: true } }] : [{ id: 1, audible: true }];
        }
      },
      scripting: {
        async executeScript({ target, func, args: [task, { until, ...page }], injectImmediately }: Injection) {
          assert.equal(typeof func, 'function');
          // Each tab's frames get two seconds to answer, after which they do nothing.
          assert.ok(until > Date.now() && until <= Date.now() + 2_000, `answering until ${until}`);
          injected.push(JSON.stringify({ target, args: [task, page], injectImmediately }));
          if (task === 'pause') pauses.shift()?.();
          return [{ frameId: 0, result: task === 'leads' ? true : 1 }];
        }
      },
      storage: {
        onChanged: ignore, local: noAnnouncement, session: noAnnouncement,
        sync: {
          async get(key: string) {
            reads.push(`sync ${key}`);
            const stored = key in sync ? { [key]: sync[key] } : {};
            readSetting();
            return stored;
          }
        }
      },
      runtime: {
        id: 'self', getManifest: () => ({ version: CURRENT_VERSION }), onInstalled: ignore, onStartup: ignore,
        onMessage: { addListener(fn: Message) { message = fn; } }
      }
    }
  });
  // A background tab starting, and the front tab stopping, read nothing at all.
  updated(2, { audible: true }, { active: false });
  updated(1, { audible: false }, { active: true });
  assert.deepEqual(reads, []);
  // Off by default: the front tab starting reads the setting and nothing else.
  updated(1, { audible: true }, { active: true });
  await settingRead;
  // On, without a reload: reports run in order, so the pause below comes from this second one.
  sync.pauseOtherTabs = true;
  let pausedOnce = paused();
  updated(1, { audible: true }, { active: true });
  await pausedOnce;
  const front = 'query {"active":true,"lastFocusedWindow":true}';
  const judged = ['sync pauseOtherTabs', front, 'sync pauseOtherTabs', front, 'query {"audible":true}'];
  assert.deepEqual(reads.splice(0), ['sync pauseOtherTabs', ...judged]);
  // Every frame of the front tab is asked first, without waiting for a frame to load; then the other audible tab that
  // is not muted.
  const page = {
    minSeconds: 10, runtimeKey: 'theater-everywhere.provider-runtime.isolated',
    theaterVideo: '.theater-everywhere-video-active, [data-theater-everywhere]',
    memoryKey: 'theater-everywhere.pause-other-tabs', reask: 'pause-other-tabs'
  };
  const asked = [
    { target: { tabId: 1, allFrames: true }, args: ['leads', page], injectImmediately: true },
    { target: { tabId: 2, allFrames: true }, args: ['pause', page], injectImmediately: true }
  ];
  assert.deepEqual(injected.splice(0).map(text => JSON.parse(text) as unknown), asked);

  // A frame asking again is judged like an audible report, but only from this extension and from a tab: another
  // extension, and an extension page with no tab, are ignored before anything is read.
  const reask = { action: 'pause-other-tabs' };
  pausedOnce = paused();
  assert.equal(message(reask, { id: 'other', tab: { id: 1 } }, () => {}), false);
  assert.equal(message(reask, { id: 'self' }, () => {}), false);
  assert.deepEqual(reads, []);
  assert.equal(message(reask, { id: 'self', tab: { id: 1 }, frameId: 3 }, () => {}), false);
  await pausedOnce;
  assert.deepEqual(reads, judged);
  assert.deepEqual(injected.map(text => JSON.parse(text) as unknown), asked);
});

const SHOWN = { visible: true, width: 340, theme: 'native' };
const chatUpdate = (changes: object) => ({ key: 'nativeChatPreferences', provider: 'youtube', changes, shown: SHOWN });
const LEFT_KEY = 'settingUpdate:1734500000001c0ffee00-1111-4222-8333-444455556666';
const savedChat = (background: ReturnType<typeof profile>) => plain(background.sync.nativeChatPreferences);
/** Answered once every update queued before it has run. */
const settled = (background: ReturnType<typeof profile>) =>
  background.ask({ action: 'update-setting', update: { key: 'captionStyle', changes: { fontScale: 2 } } });

it('applies an update a page left before the background started, ahead of the message that woke it', async () => {
  const background = profile(CURRENT_VERSION, { [LEFT_KEY]: chatUpdate({ width: 400 }) }, { nativeChatPreferences: { youtube: SHOWN } });
  assert.equal(await background.ask({ action: 'update-setting', update: chatUpdate({ width: 500 }) }), true);
  assert.deepEqual(savedChat(background), { youtube: { ...SHOWN, width: 500 } });
  assert.equal(LEFT_KEY in background.local, false);
});

it('applies an update a page leaves while the background runs', async () => {
  const background = profile(CURRENT_VERSION, {}, { nativeChatPreferences: { youtube: SHOWN } });
  await background.leave({ [LEFT_KEY]: chatUpdate({ width: 400 }) });
  assert.equal(await settled(background), true);
  assert.deepEqual(savedChat(background), { youtube: { ...SHOWN, width: 400 } });
  assert.equal(LEFT_KEY in background.local, false);
});

it('applies a leaving page\'s update once, so a change sent between its copies stays', async () => {
  const entry = chatUpdate({ width: 400 });
  // The entry that woke the background is found at start and then reported stored; or the page's message comes first.
  for (const copies of ['found at start, then reported stored', 'sent, then stored']) {
    const found = copies.startsWith('found');
    const background = profile(CURRENT_VERSION, found ? { [LEFT_KEY]: entry } : {}, { nativeChatPreferences: { youtube: SHOWN } });
    if (!found) assert.equal(await background.ask({ action: 'update-setting', update: entry, key: LEFT_KEY }), true);
    assert.equal(await background.ask({ action: 'update-setting', update: chatUpdate({ width: 500 }) }), true);
    await background.leave({ [LEFT_KEY]: entry });
    assert.equal(await settled(background), true);
    assert.deepEqual(savedChat(background), { youtube: { ...SHOWN, width: 500 } }, copies);
    assert.equal(LEFT_KEY in background.local, false, copies);
  }
});

it('refuses a setting update sent with a key a leaving page does not make', async () => {
  const background = profile(CURRENT_VERSION, { unrelated: 1 }, { nativeChatPreferences: { youtube: SHOWN } });
  assert.equal(await background.ask({ action: 'update-setting', update: chatUpdate({ visible: false }), key: 'unrelated' }), false);
  assert.equal(await settled(background), true);
  assert.deepEqual(savedChat(background), { youtube: SHOWN });
  assert.equal(background.local.unrelated, 1);
});
