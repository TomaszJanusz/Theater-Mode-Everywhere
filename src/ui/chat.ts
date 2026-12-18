import {
  ChatController,
  DEFAULT_CHAT_WIDTH_PX,
  MAX_CHAT_WIDTH_PX,
  MIN_CHAT_WIDTH_PX,
  type ChatState,
  type ChatTheme,
  normalizeChatTheme
} from '../chat';
import {
  mergeChatPreferences,
  readChatPreferences,
  type ChatPreferenceChanges,
  type ChatPreferences
} from '../chat/preferences';
import type { DisposableScope } from '../core/disposable-scope';
import { MEDIA_PROVIDER_IDS, type MediaProviderId } from '../media-features/provider-flags';
import { updateStoredSetting } from '../stored-setting';

import { createChatSeparator } from './chat-separator';
import { queryPlayerUi } from './root';
import type { PlayerChromeContext } from './runtime-context';
import { shortcutAriaKeyshortcuts, shortcutMarkup } from './shortcut-display';
import { shortcutDisplayEnv } from './shortcuts';

export const CHAT_PREFERENCES_STORAGE_KEY = 'nativeChatPreferences';

/** What this page shows per provider: the saved preferences with its unsaved changes on top. Updated in place. */
const preferences: ChatPreferences = {};
/** Fields this page changed and has not saved yet; a value saved elsewhere never replaces them. */
let unsaved: ChatPreferenceChanges = {};
/** The stored map as this page last saw or saved it, for a save that cannot wait for a read. */
let lastStored: unknown;
let controller: ChatController | null = null;
/** Whether the viewer is dragging the chat width, from the mounted separator. */
let draggingWidth = () => false;
const subscribers = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | undefined;

function notify(): void {
  for (const subscriber of subscribers) subscriber();
}

function flushPersist(event?: Event): void {
  if (persistTimer === undefined) return;
  clearTimeout(persistTimer);
  persistTimer = undefined;
  window.removeEventListener('pagehide', flushPersist);
  const changes = unsaved;
  const shown = { ...preferences };
  unsaved = {};
  const merge = (stored: unknown) => mergeChatPreferences(stored, changes, shown);
  // What storage holds once this save lands, so a save while the page is hidden keeps one still in flight.
  lastStored = merge(lastStored);
  try {
    // A hidden page may never see a read come back (`event` is its pagehide): it saves the map as it last saw it.
    if (event) void chrome.storage.sync.set({ [CHAT_PREFERENCES_STORAGE_KEY]: lastStored }).catch(() => {});
    else void updateStoredSetting(CHAT_PREFERENCES_STORAGE_KEY, merge).catch(() => {});
  } catch { /* Native chat remains usable when extension storage is unavailable. */ }
}

function schedulePersist(): void {
  if (persistTimer !== undefined) clearTimeout(persistTimer);
  else window.addEventListener('pagehide', flushPersist);
  persistTimer = setTimeout(flushPersist, 350);
}

function storedTheme(provider: MediaProviderId): ChatTheme {
  return normalizeChatTheme(preferences[provider]?.theme);
}

function displayedTheme(state: ChatState | null): ChatTheme {
  if (state?.theme === 'light' || state?.theme === 'native' || state?.theme === 'dark') return state.theme;
  const provider = state?.surface?.provider;
  return provider ? storedTheme(provider) : 'native';
}

/**
 * Takes the saved preferences, read at load or changed by another page: later chat sessions start from them,
 * and the open one takes their width and theme, except fields this page changed and has not saved yet.
 */
export function hydrateChatPreferences(value: unknown): void {
  lastStored = value;
  const saved = readChatPreferences(value);
  const dragged = draggingWidth() ? controller?.state.surface?.provider : undefined;
  for (const provider of MEDIA_PROVIDER_IDS) {
    const shown = preferences[provider];
    if (provider === dragged && shown) {
      // A drag can outlast the save delay: the width under the pointer is newer than one saved meanwhile.
      unsaved[provider] = { ...unsaved[provider], width: shown.width };
      schedulePersist();
    }
    const entry = saved[provider];
    const own = unsaved[provider];
    if (!entry) {
      if (!own) delete preferences[provider];
      continue;
    }
    const preference = preferences[provider] = { ...entry, ...own };
    controller?.adoptPreference(provider, preference);
  }
}

export function nativeChatState(): ChatState | null {
  return controller?.state ?? null;
}

export function toggleNativeChat(): boolean {
  if (!controller?.state.available) return false;
  controller.toggle();
  return true;
}

export function startNativeChatSession(onLayoutChange: () => void): void {
  stopNativeChatSession();
  controller = new ChatController({
    document,
    href: () => window.location.href,
    initialPreferences: preferences,
    onChange: notify,
    onLayoutChange,
    focusToggle: () => queryPlayerUi<HTMLButtonElement>('.theater-chat-toggle')?.focus(),
    persistPreference: (provider, preference, changed) => {
      preferences[provider] = preference;
      unsaved[provider] = { ...unsaved[provider], [changed]: preference[changed] };
      schedulePersist();
    }
  });
  notify();
}

export function stopNativeChatSession(): void {
  flushPersist();
  controller?.dispose();
  controller = null;
  notify();
}

export function mountNativeChatControls(
  ctx: PlayerChromeContext,
  scope: DisposableScope,
  toolbar: HTMLElement,
  settingsPanel: HTMLElement,
  tooltip: (button: HTMLButtonElement, text: () => string) => void
): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'theater-control-btn theater-chat-toggle';
  ctx.actions.setIcon(button, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>');
  const label = () => ctx.t(nativeChatState()?.visible ? 'hideNativeChat' : 'showNativeChat');
  tooltip(button, () => {
    const shortcut = ctx.ui().shortcuts.toggleChat;
    return shortcut ? `${label()} ${shortcutMarkup(shortcut, shortcutDisplayEnv())}` : label();
  });
  scope.listen(button, 'click', () => {
    controller?.toggle();
    ctx.actions.showToolbar();
  });
  toolbar.append(button);

  const chatSection = settingsPanel.querySelector<HTMLElement>('[data-settings-section="chat"]');
  const chatSeparator = chatSection?.nextElementSibling instanceof HTMLElement
    && chatSection.nextElementSibling.classList.contains('theater-settings-separator')
    ? chatSection.nextElementSibling
    : null;
  const chatMount = chatSection?.querySelector('.theater-settings-section-body') ?? settingsPanel.querySelector('.theater-settings-body');

  const separator = createChatSeparator({
    scope,
    label: ctx.t('nativeChatResize'),
    min: MIN_CHAT_WIDTH_PX,
    max: MAX_CHAT_WIDTH_PX,
    defaultWidth: DEFAULT_CHAT_WIDTH_PX,
    setWidth: width => controller?.setWidth(width)
  });
  ctx.mountPlayerUi(separator.element);
  draggingWidth = separator.dragging;
  scope.add(() => {
    separator.element.remove();
    if (draggingWidth === separator.dragging) draggingWidth = () => false;
  });
  // The player UI's idle state, as the header HUD follows it: the separator fades with the bar.
  const syncChromeVisibility = () => separator.setChromeVisible(ctx.ui().toolbarVisible);
  scope.add(ctx.uiStore.subscribe(syncChromeVisibility));
  syncChromeVisibility();

  const themeRow = document.createElement('label');
  themeRow.className = 'theater-settings-row theater-chat-theme-row';
  const themeIcon = document.createElement('span');
  themeIcon.className = 'theater-settings-icon';
  ctx.actions.setIcon(themeIcon, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 0 0 20z"/></svg>');
  const themeLabel = document.createElement('span');
  themeLabel.className = 'theater-settings-label';
  themeLabel.textContent = ctx.t('nativeChatTheme');
  const themeSelect = document.createElement('select');
  themeSelect.className = 'theater-chat-theme-select';
  themeSelect.setAttribute('aria-label', ctx.t('nativeChatTheme'));
  for (const [value, messageName] of [
    ['light', 'nativeChatThemeLight'],
    ['native', 'nativeChatThemeNative'],
    ['dark', 'nativeChatThemeDark']
  ] as const) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = ctx.t(messageName);
    themeSelect.append(option);
  }
  const themeHint = document.createElement('span');
  themeHint.className = 'theater-chat-theme-hint';
  themeHint.id = 'theater-chat-theme-hint';
  themeHint.textContent = ctx.t('nativeChatThemeUnavailable');
  const themeControl = document.createElement('span');
  themeControl.className = 'theater-chat-theme-control';
  const themeArrow = document.createElement('span');
  themeArrow.className = 'theater-chat-theme-arrow';
  themeArrow.setAttribute('aria-hidden', 'true');
  ctx.actions.setIcon(themeArrow, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m3 4.5 3 3 3-3"/></svg>');
  themeControl.append(themeSelect, themeArrow);
  themeRow.append(themeIcon, themeLabel, themeControl, themeHint);
  chatMount?.append(themeRow);
  scope.listen(themeSelect, 'change', () => controller?.setTheme(normalizeChatTheme(themeSelect.value)));

  const update = () => {
    const state = nativeChatState();
    const available = Boolean(state?.available);
    button.hidden = !available;
    button.setAttribute('aria-expanded', String(Boolean(state?.visible)));
    button.setAttribute('aria-label', label());
    const shortcut = ctx.ui().shortcuts.toggleChat;
    if (shortcut) button.setAttribute('aria-keyshortcuts', shortcutAriaKeyshortcuts(shortcut));
    else button.removeAttribute('aria-keyshortcuts');
    button.classList.toggle('active', Boolean(state?.visible));
    if (chatSection) chatSection.hidden = !available;
    if (chatSeparator) chatSeparator.hidden = !available;
    separator.update({ shown: Boolean(state?.visible) && state?.dock === 'right', width: state?.width ?? DEFAULT_CHAT_WIDTH_PX });
    themeRow.hidden = !state?.available;
    const themeUnavailable = state?.themeStatus === 'unavailable';
    themeSelect.disabled = !state?.available;
    themeHint.hidden = !themeUnavailable;
    if (themeUnavailable) themeSelect.setAttribute('aria-describedby', themeHint.id);
    else themeSelect.removeAttribute('aria-describedby');
    const theme = displayedTheme(state);
    if (themeSelect.value !== theme) themeSelect.value = theme;
  };
  subscribers.add(update);
  scope.add(() => subscribers.delete(update));
  update();
}
