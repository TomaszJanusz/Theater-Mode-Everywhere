import { createSettingUpdateQueue, readLeftKey, readSettingUpdate, SETTING_UPDATE_ACTION, settingArea } from '../core/setting-updates';
import { SLEEP_TIMER_ACTION } from '../core/sleep-timer';
import { installPlan, SETUP_HASH, SETUP_STATE_KEY } from '../first-run-setup';
import { ACK_UPDATE_ACTION, isOpenOptionsRequest, type OptionsSection } from '../protocol/options-page';
import { loadLanguageCatalog } from '../platform/locale-catalog';
import { abandonBody, readBoundedBytes } from '../platform/bounded-body';
import { resolveDomainPolicy } from '../platform/domain-policy';
import { createShortcutUpdateQueue, readShortcutUpdate } from '../ui/shortcut-updates';
import { withShortcutDefaults } from '../ui/shortcuts';
import {
  LEGACY_YOUTUBE_EXCLUSION_MIGRATION_KEY,
  removeLegacyYoutubeExclusion
} from '../platform/legacy-youtube-exclusion';
import { isAllowedBrokerFetchUrl, MAX_CAPTION_BYTES } from '../platform/media-url-policy';
import { createPauseOtherTabs, frameMedia, frameMediaArgs, PAUSE_OTHER_TABS_ACTION, type FrameMediaTask } from '../platform/pause-other-tabs';
import { PAUSE_OTHERS_STORAGE_KEY, resolvePauseOtherTabs } from '../platform/pause-other-tabs-settings';
import { createSleepTimerOwner, sleepTimerReply } from '../platform/sleep-timer-owner';
import {
  OBSOLETE_LOCAL_KEYS, OBSOLETE_LOCAL_PREFIX, OBSOLETE_SYNC_KEYS, PENDING_UPDATE_KEY,
  pendingAfterInstall, resolvePendingUpdate
} from '../update-notice';

declare const browser: any;

const isFirefox = typeof browser !== 'undefined' && typeof browser.theme !== 'undefined';

const ICON_ACTIVE: chrome.action.TabIconDetails['path'] = {
  '16':  'icons/icon-16.png',
  '32':  'icons/icon-32.png',
  '48':  'icons/icon-48.png',
  '96':  'icons/icon-96.png',
  '128': 'icons/icon-128.png',
};

const ICON_DISABLED: chrome.action.TabIconDetails['path'] = {
  '16':  'icons/icon-16-disabled.png',
  '32':  'icons/icon-32-disabled.png',
  '48':  'icons/icon-48-disabled.png',
  '96':  'icons/icon-96-disabled.png',
  '128': 'icons/icon-128-disabled.png',
};

async function updateIconForTab(tabId: number, url: string | undefined): Promise<void> {
  if (!url || !url.startsWith('http')) {
    chrome.action.setIcon({ path: ICON_ACTIVE, tabId });
    return;
  }
  try {
    const hostname = new URL(url).hostname;
    const data = await chrome.storage.sync.get({ blacklist: [] as string[] });
    const blacklist = data.blacklist as string[];
    const isBlacklisted = resolveDomainPolicy(hostname, blacklist).effective;
    chrome.action.setIcon({ path: isBlacklisted ? ICON_DISABLED : ICON_ACTIVE, tabId });
  } catch {
    chrome.action.setIcon({ path: ICON_ACTIVE, tabId });
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId);
  updateIconForTab(tabId, tab.url);
});

/** Settings → Features → Pause other tabs. The setting is read only when the front tab starts making sound. */
const otherTabs = createPauseOtherTabs({
  enabled: async () => resolvePauseOtherTabs((await chrome.storage.sync.get(PAUSE_OTHERS_STORAGE_KEY))[PAUSE_OTHERS_STORAGE_KEY]),
  frontTab: async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0],
  audibleTabs: () => chrome.tabs.query({ audible: true }),
  // Immediately: a frame still loading would otherwise hold the pause, and the queue behind it, until it loads.
  inFrames: async (tabId: number, task: FrameMediaTask, until: number) => (await chrome.scripting.executeScript({
    target: { tabId, allFrames: true }, func: frameMedia, args: frameMediaArgs(task, until), injectImmediately: true
  })).map(frame => frame.result)
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    updateIconForTab(tabId, tab.url);
  }
  // A background tab starting to play is never a reason to pause another tab.
  if (changeInfo.audible === true && tab.active) {
    otherTabs.tabPlays(tabId).catch(error => console.error('[Theater Everywhere] Could not pause other tabs:', error));
  }
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local') applyLeft(Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, change.newValue])));
  if (area === 'local' && changes[PENDING_UPDATE_KEY]) {
    announcementChanges++;
    showUpdateBadge(changes[PENDING_UPDATE_KEY].newValue);
  }
  if (!changes.blacklist) return;
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id !== undefined) {
      updateIconForTab(tab.id, tab.url);
    }
  }
});

async function fetchAllowlistedCaption(url: string): Promise<{ ok: boolean; body?: string; contentType?: string; error?: string }> {
  if (!isAllowedBrokerFetchUrl(url)) {
    return { ok: false, error: 'blocked' };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'follow',
      signal: controller.signal
    });
    if (!isAllowedBrokerFetchUrl(response.url)) {
      abandonBody(response.body);
      return { ok: false, error: 'redirect-blocked' };
    }
    if (!response.ok) {
      abandonBody(response.body);
      return { ok: false, error: `http-${response.status}` };
    }
    const buffer = await readBoundedBytes(response, MAX_CAPTION_BYTES, controller.signal);
    if (!buffer) {
      return { ok: false, error: 'too-large' };
    }
    const contentType = response.headers.get('content-type') || '';
    const body = new TextDecoder('utf-8').decode(buffer);
    const looksLikeCaptions = /WEBVTT|#EXTM3U|<transcript|<timedtext|<text |<p\b|"events"\s*:|"tiles"\s*:|"images"\s*:|\[Script Info\]|Dialogue:|"body"\s*:/i.test(body.slice(0, 400));
    if (contentType && !/text|xml|json|vtt|srt|ttml|octet-stream|mpegurl|m3u8/i.test(contentType) && !looksLikeCaptions) {
      return { ok: false, error: 'content-type' };
    }
    return { ok: true, body, contentType };
  } catch {
    return { ok: false, error: 'fetch-failed' };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * The sleep timer is one per profile. Session storage drops it when the browser restarts and keeps it while this
 * worker sleeps; the alarm wakes the worker at the deadline, and every start reconciles both (a restart left an alarm
 * without a timer, or the alarm was missed while the deadline passed).
 */
const SLEEP_TIMER_KEY = 'sleepTimer';
const sleepTimer = createSleepTimerOwner({
  now: () => Date.now(),
  read: async () => (await chrome.storage.session.get(SLEEP_TIMER_KEY))[SLEEP_TIMER_KEY],
  write: timer => timer ? chrome.storage.session.set({ [SLEEP_TIMER_KEY]: timer }) : chrome.storage.session.remove(SLEEP_TIMER_KEY),
  schedule: async when => {
    if (when === null) await chrome.alarms.clear(SLEEP_TIMER_ACTION);
    else await chrome.alarms.create(SLEEP_TIMER_ACTION, { when });
  },
  broadcast: async message => {
    for (const tab of await chrome.tabs.query({})) {
      // Pages without the player (browser pages, discarded tabs) have no receiver.
      if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  }
});
const reconcileSleepTimer = () => sleepTimer.reconcile()
  .catch(error => console.error('[Theater Everywhere] Could not update the sleep timer:', error));
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === SLEEP_TIMER_ACTION) void reconcileSleepTimer();
});
void reconcileSleepTimer();

const settingUpdates = createSettingUpdateQueue({
  read: async key => (await chrome.storage[settingArea(key)].get(key))[key],
  write: async (key, value) => { await chrome.storage[settingArea(key)].set({ [key]: value }); },
  forget: key => chrome.storage.local.remove(key)
});
/** Applies the updates pages left as they went, found at start or as they are stored. */
function applyLeft(entries: Record<string, unknown> | Promise<Record<string, unknown>>): void {
  settingUpdates.applyLeft(entries).catch((error: unknown) => console.error('[Theater Everywhere] Could not save a setting:', error));
}
// First in the queue: what pages left before this start is older than any message that woke the background.
applyLeft(chrome.storage.local.get(null));

const shortcutUpdates = createShortcutUpdateQueue({
  read: async () => withShortcutDefaults((await chrome.storage.sync.get('shortcuts')).shortcuts),
  write: async shortcuts => { await chrome.storage.sync.set({ shortcuts }); }
});

/**
 * The toolbar badge follows the stored announcement, so every writer (an update, opening Update highlights) and
 * every reader agree. Browsers drop badge text on restart; each start of this worker applies it again.
 */
function showUpdateBadge(value: unknown): void {
  const pending = resolvePendingUpdate(value) !== undefined;
  void chrome.action.setBadgeText({ text: pending ? 'NEW' : '' });
  if (!pending) return;
  void chrome.action.setBadgeBackgroundColor({ color: '#facc15' });
  // Dark text keeps NEW legible on yellow; older engines keep their automatic contrast.
  if (chrome.action.setBadgeTextColor) void chrome.action.setBadgeTextColor({ color: '#18181b' });
}

let announcementChanges = 0;
/** A read can answer after the event of a newer change, as when opening Update highlights woke this worker; the change wins. */
async function restoreUpdateBadge(): Promise<void> {
  const before = announcementChanges;
  const stored = await chrome.storage.local.get(PENDING_UPDATE_KEY);
  if (announcementChanges === before) showUpdateBadge(stored[PENDING_UPDATE_KEY]);
}

// The background is the announcement's only writer; one queue keeps an update and an acknowledgement apart.
let updateNotices: Promise<unknown> = Promise.resolve();
function updateNotice(operation: () => Promise<void>): Promise<void> {
  const result = updateNotices.then(operation);
  updateNotices = result.catch(() => {});
  return result;
}

async function announceUpdate(details: chrome.runtime.InstalledDetails): Promise<void> {
  const stored = await chrome.storage.local.get(PENDING_UPDATE_KEY);
  const pending = pendingAfterInstall(details, chrome.runtime.getManifest().version,
    resolvePendingUpdate(stored[PENDING_UPDATE_KEY]));
  if (pending) await chrome.storage.local.set({ [PENDING_UPDATE_KEY]: pending });
}

/** Removes what the NEW badges and the automatic Settings prompt left behind; a no-op once they are gone. */
async function removeObsoleteHighlights(): Promise<void> {
  const local = Object.keys(await chrome.storage.local.get(null))
    .filter(key => OBSOLETE_LOCAL_KEYS.includes(key) || key.startsWith(OBSOLETE_LOCAL_PREFIX));
  if (local.length) await chrome.storage.local.remove(local);
  const sync = Object.keys(await chrome.storage.sync.get(OBSOLETE_SYNC_KEYS));
  if (sync.length) await chrome.storage.sync.remove(sync);
}

/**
 * Settings, optionally at one tab. An open Settings tab is reused and moved to the section (the page follows
 * `hashchange` without reloading); `openOptionsPage` cannot take a hash, so a section otherwise opens a new tab.
 * Requests run one after another so two quick clicks cannot both find no tab and open two.
 */
let optionsRequests: Promise<unknown> = Promise.resolve();
function openOptionsPage(section?: OptionsSection | typeof SETUP_HASH): Promise<void> {
  const request = optionsRequests.then(() => openOptionsPageNow(section));
  optionsRequests = request.catch(() => {});
  return request;
}

async function openOptionsPageNow(section?: OptionsSection | typeof SETUP_HASH): Promise<void> {
  const file = chrome.runtime.getManifest().options_ui?.page;
  if (!section || !file) return chrome.runtime.openOptionsPage();
  const page = chrome.runtime.getURL(file);
  const url = `${page}#${section}`;
  const open = (await chrome.tabs.query({})).find(tab => tab.url?.split('#')[0] === page);
  if (open?.id !== undefined) {
    try {
      await chrome.tabs.update(open.id, { url, active: true });
      await chrome.windows.update(open.windowId, { focused: true });
      return;
    } catch {
      // The tab or its window closed since the query: open a fresh one instead of failing the click.
    }
  }
  await chrome.tabs.create({ url });
}

chrome.runtime.onMessage.addListener((message: any, _sender: chrome.runtime.MessageSender, sendResponse: any) => {
  if (message?.action === ACK_UPDATE_ACTION) {
    if (_sender.id !== chrome.runtime.id) return false;
    updateNotice(() => chrome.storage.local.remove(PENDING_UPDATE_KEY))
      .then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => {
        console.error('[Theater Everywhere] Could not acknowledge the update:', error);
        sendResponse({ ok: false });
      });
    return true;
  }
  if (message?.action === SLEEP_TIMER_ACTION) {
    if (_sender.id !== chrome.runtime.id) return false;
    void sleepTimerReply(message.cycle === true ? sleepTimer.cycle() : sleepTimer.request(message.minutes),
      error => console.error('[Theater Everywhere] Could not update the sleep timer:', error)).then(sendResponse);
    return true;
  }
  if (message?.action === PAUSE_OTHER_TABS_ACTION) {
    // Sent by `frameMedia`, which runs only in this extension's isolated world, when long media starts with sound where
    // it acted. The tab is judged afresh as on an audible report, so a page can at most have the background look again.
    const tabId = _sender.tab?.id;
    if (_sender.id === chrome.runtime.id && tabId !== undefined) {
      otherTabs.tabPlays(tabId).catch(error => console.error('[Theater Everywhere] Could not pause other tabs:', error));
    }
    return false;
  }
  if (message?.action === 'get-language-catalog') {
    loadLanguageCatalog(message.locale).then(sendResponse).catch(() => sendResponse(null));
    return true;
  }
  if (message?.action === SETTING_UPDATE_ACTION) {
    const update = readSettingUpdate(message.update);
    const key = readLeftKey(message.key);
    if (_sender.id !== chrome.runtime.id || !update || key === null) {
      sendResponse(false);
      return false;
    }
    settingUpdates.apply(update, key).then(() => sendResponse(true), (error: unknown) => {
      console.error('[Theater Everywhere] Could not save a setting:', error);
      sendResponse(false);
    });
    return true;
  }
  if (message?.action === 'update-shortcuts') {
    const request = readShortcutUpdate(message.request);
    const optionsUrl = chrome.runtime.getURL('options/options.html');
    if (_sender.url?.split(/[?#]/)[0] !== optionsUrl || !request) {
      sendResponse({ status: 'error' });
      return false;
    }
    shortcutUpdates.apply(request).then(sendResponse).catch(error => {
      console.error('[Theater Everywhere] Shortcut update failed:', error);
      sendResponse({ status: 'error' });
    });
    return true;
  }
  if (message && message.action === 'theater-fetch-media') {
    fetchAllowlistedCaption(String(message.url || '')).then(sendResponse);
    return true;
  }
  if (message && message.action === 'open-options-page') {
    if (_sender.id !== chrome.runtime.id || !isOpenOptionsRequest(message)) return false;
    openOptionsPage(message.section)
      .then(() => sendResponse({ ok: true }))
      .catch((error: unknown) => {
        console.error('[Theater Everywhere] Error opening options page:', error);
        sendResponse({ ok: false });
      });
    return true;
  }
  if (message && message.action === 'getBrowserTheme') {
    if (isFirefox) {
      browser.theme.getCurrent()
        .then((theme: any) => { sendResponse({ theme }); })
        .catch((error: any) => {
          console.error('[Theater Everywhere] Error fetching theme:', error);
          sendResponse({ theme: null });
        });
      return true;
    } else {
      sendResponse({ theme: null });
    }
  }
  return false;
});

async function migrateLegacyYoutubeExclusion(): Promise<void> {
  const local = await chrome.storage.local.get(LEGACY_YOUTUBE_EXCLUSION_MIGRATION_KEY);
  if (local[LEGACY_YOUTUBE_EXCLUSION_MIGRATION_KEY]) return;

  const sync = await chrome.storage.sync.get({ blacklist: [] as string[] });
  const blacklist = Array.isArray(sync.blacklist) ? sync.blacklist : [];
  const migrated = removeLegacyYoutubeExclusion(blacklist);
  if (migrated.length !== blacklist.length) {
    await chrome.storage.sync.set({ blacklist: migrated });
  }
  await chrome.storage.local.set({ [LEGACY_YOUTUBE_EXCLUSION_MIGRATION_KEY]: true });
}

/**
 * Install defaults, and the first-run setup for a fresh profile. Storage is read before anything is written:
 * the install's own defaults must not look like a synced profile.
 */
async function initializeInstall(): Promise<void> {
  const [sync, local] = await Promise.all([chrome.storage.sync.get(null), chrome.storage.local.get(null)]);
  const plan = installPlan(sync, local, chrome.runtime.getManifest().version);
  if (Object.keys(plan.sync).length) await chrome.storage.sync.set(plan.sync);
  if (plan.state) await chrome.storage.local.set({ [SETUP_STATE_KEY]: plan.state });
  if (plan.openSetup) await openOptionsPage(SETUP_HASH);
}

restoreUpdateBadge().catch(error => console.error('[Theater Everywhere] Could not restore the update badge:', error));
chrome.runtime.onStartup.addListener(() => {
  restoreUpdateBadge().catch(error => console.error('[Theater Everywhere] Could not restore the update badge:', error));
});

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'update') {
    try {
      await updateNotice(() => announceUpdate(details));
    } catch (err) {
      console.error('[Theater Everywhere] Error announcing the update:', err);
    }
    try {
      await removeObsoleteHighlights();
    } catch (err) {
      console.error('[Theater Everywhere] Error removing obsolete feature highlights:', err);
    }
    try {
      await migrateLegacyYoutubeExclusion();
    } catch (err) {
      console.error('[Theater Everywhere] Error migrating legacy YouTube exclusion:', err);
    }

    return;
  }

  if (details.reason === 'install') {
    try {
      await initializeInstall();
    } catch (err) {
      console.error('[Theater Everywhere] Error initializing defaults:', err);
    }
  }
});
