import { PAUSE_OTHERS_STORAGE_KEY, resolvePauseOtherTabs } from '../src/platform/pause-other-tabs-settings';
import { BYLINE_STORAGE_KEY, resolveBylineEnabled } from '../src/providers/settings-values';
import { createSvgIcon } from '../src/ui/svg-icon';
import { saveAutoTheaterEnabled } from '../src/ui/auto-theater-settings';
import { setupAppearanceChoices } from './appearance-choices';
import { observeDocumentAppearance } from '../src/appearance-runtime';
import { SPONSORBLOCK_STORAGE_KEY, resolveSponsorBlockMarkers } from '../src/ui/sponsorblock-settings';
import { createCombobox } from './combobox';
import { createChoiceGrid } from './choice-grid';
import { DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, type Language } from '../src/language';
import { languageRuntime, observeLanguageStorage } from '../src/i18n-runtime';
import { AUTO_THEATER_STORAGE_KEY, AUTO_THEATER_SKIP_COUNTDOWN_STORAGE_KEY, resolveAutoEnterTheater, resolveAutoTheaterSkipCountdown } from '../src/ui/auto-theater';
import { VOLUME_BOOST_STORAGE_KEY, resolveVolumeBoostEnabled } from '../src/ui/volume-boost-settings';
/* Options script for Theater Everywhere */
import { accentChoices, languageChoices, PICTURE_ALIGN_COPY, pictureAlignIcon } from './settings-choices';
import { chromeResetStorage, mountSetupActions } from './setup-reset';
import { chromeSetupStorage, routeSetupWizard } from './setup-wizard';
import { createShortcutEditor, SEEK_HOLD_TOGGLE } from './shortcut-editor';
import { setupSettingsTabs } from './tabs';
import licenseText from '../LICENSE?raw';
import { openPrivacyPolicy } from './privacy-policy';
import { KEEP_CONTROLS_VISIBLE_STORAGE_KEY, resolveKeepControlsVisible } from '../src/ui/keep-controls-visible-settings';
import { resolveVideoActivator, VIDEO_ACTIVATOR_STORAGE_KEY } from '../src/ui/video-activator-settings';
import { fetchAndApplyTheme } from '../src/themeHelper';
import {
  ACCENT_COLOR_STORAGE_KEY,
  DEFAULT_ACCENT_COLOR,
  applyAccentColorPreset,
  resolveAccentColorPreset,
  type AccentColorPreset
} from '../src/accentTheme';
import {
  DEFAULT_PICTURE_ALIGN,
  DEFAULT_RAISE_ONLY_WITH_SUBTITLES,
  PICTURE_ALIGN_STORAGE_KEY,
  PICTURE_ALIGNS,
  RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY,
  resolvePictureAlign,
  resolveRaiseOnlyWithSubtitles,
  type PictureAlign
} from '../src/ui/picture-align-settings';
import {
  definePrivacyThingLogo,
  type PrivacyThingLogoElement
} from '@privacy-thing/brand';
import { localizeDocument, t } from '../src/i18n';
import { installedVersion } from '../src/installed-version';
import { openWhatsNewDialog } from '../src/whatsNew';
import { setupRteSettings } from './rte-settings';
import { translationIssueUrl } from '../src/translation-issue';

definePrivacyThingLogo();

function configurePrivacyThingLogo(): void {
  const logo = document.querySelector<PrivacyThingLogoElement>('privacy-thing-logo');
  logo?.configure({
    animateIcon: true,
    animateCursor: true,
    trackPointer: true,
    hoverReaction: 'boop',
    tapReaction: 'jelly',
    timing: {
      pointer: {
        directionDelayMs: 60,
        idleHoldMs: 700,
        transitionMs: 140,
        inactivityTimeoutMs: 3500
      }
    }
  });
}

// Apply browser theme colors immediately
fetchAndApplyTheme();
observeDocumentAppearance();

function safeGetStorage(keys: string | string[]): Promise<any> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      console.warn('[Theater Everywhere] Storage request timed out, using fallback.');
      resolve({});
    }, 800);

    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
        chrome.storage.sync.get(keys, (result) => {
          clearTimeout(timeout);
          if (chrome.runtime.lastError) {
            console.warn('[Theater Everywhere] chrome.runtime.lastError inside safeGetStorage:', chrome.runtime.lastError);
            resolve({});
          } else {
            resolve(result || {});
          }
        });
      } else {
        clearTimeout(timeout);
        resolve({});
      }
    } catch (e) {
      clearTimeout(timeout);
      console.error('[Theater Everywhere] Exception in safeGetStorage:', e);
      resolve({});
    }
  });
}

const FEATURE_TOGGLES = [
  { id: 'sponsorblock-toggle', key: SPONSORBLOCK_STORAGE_KEY, resolve: resolveSponsorBlockMarkers },
  { id: 'auto-enter-theater-toggle', key: AUTO_THEATER_STORAGE_KEY, resolve: resolveAutoEnterTheater },
  { id: 'auto-theater-skip-countdown-toggle', key: AUTO_THEATER_SKIP_COUNTDOWN_STORAGE_KEY, resolve: resolveAutoTheaterSkipCountdown },
  { id: 'video-activator-toggle', key: VIDEO_ACTIVATOR_STORAGE_KEY, resolve: resolveVideoActivator },
  { id: 'keep-controls-visible-toggle', key: KEEP_CONTROLS_VISIBLE_STORAGE_KEY, resolve: resolveKeepControlsVisible },
  { id: 'author-byline-toggle', key: BYLINE_STORAGE_KEY, resolve: resolveBylineEnabled },
  { id: 'volume-boost-toggle', key: VOLUME_BOOST_STORAGE_KEY, resolve: resolveVolumeBoostEnabled },
  { id: 'pause-other-tabs-toggle', key: PAUSE_OTHERS_STORAGE_KEY, resolve: resolvePauseOtherTabs },
  SEEK_HOLD_TOGGLE
] as const;

async function init() {
  const stopLanguageStorage = observeLanguageStorage();
  window.addEventListener('unload', stopLanguageStorage, { once: true });
  const languageRevision = languageRuntime.revision;
  const initialSettings = await safeGetStorage(['blacklist', LANGUAGE_STORAGE_KEY]);
  await languageRuntime.set(initialSettings[LANGUAGE_STORAGE_KEY], languageRevision);
  localizeDocument();
  const stopAppearanceChoices = setupAppearanceChoices();
  window.addEventListener('unload', stopAppearanceChoices, { once: true });
  setupSettingsTabs(document.getElementById('settings-tabs') as HTMLElement);
  const setup = routeSetupWizard(document.getElementById('setup-wizard')!,
    ['.privacy-thing-card', '#settings-tabs', '.settings-stack'].map(selector => document.querySelector<HTMLElement>(selector)!), {
      storage: chromeSetupStorage(),
      version: installedVersion(),
      notify: () => notifyAllTabs()
    });
  window.addEventListener('unload', () => setup.dispose(), { once: true });
  const disposeSetupActions = mountSetupActions(document.getElementById('setup-actions')!, {
    storage: chromeResetStorage(),
    start: initial => setup.start(initial),
    notify: () => notifyAllTabs()
  });
  window.addEventListener('unload', disposeSetupActions, { once: true });
  document.getElementById('license-text')!.textContent = licenseText.trim();
  document.getElementById('privacy-policy-btn')!.addEventListener('click', openPrivacyPolicy);
  const renderVersion = () => { document.getElementById('about-version')!.textContent = t('aboutVersion', installedVersion()); };
  renderVersion();
  const renderTranslationIssueLink = () => {
    const locale = languageRuntime.language === DEFAULT_LANGUAGE ? t('@@ui_locale') : languageRuntime.language;
    (document.getElementById('translation-issue-link') as HTMLAnchorElement).href = translationIssueUrl(locale, installedVersion());
  };
  renderTranslationIssueLink();
  configurePrivacyThingLogo();
  let raiseOnlyWithSubtitles = DEFAULT_RAISE_ONLY_WITH_SUBTITLES;

  const form = document.getElementById('add-domain-form') as HTMLFormElement;
  const input = document.getElementById('domain-input') as HTMLInputElement;
  const validationMsg = document.getElementById('validation-msg') as HTMLElement;
  const container = document.getElementById('blacklist-container') as HTMLElement;
  const countBadge = document.getElementById('blacklist-count') as HTMLElement;

  const shortcutEditor = createShortcutEditor(notifyAllTabs);
  const accentGrid = createChoiceGrid(document.getElementById('accent-color-grid')!, accentChoices(), preset => { void saveAccentColor(preset); });
  const languageMenu = createCombobox<Language>(document.getElementById('language-combobox') as HTMLButtonElement, languageChoices(), async language => {
    // Same promise form as every other settings write here; try/catch also covers a synchronous throw.
    try {
      await chrome.storage.sync.set({ [LANGUAGE_STORAGE_KEY]: language });
    } catch (error) {
      languageMenu.render(languageRuntime.language);
      console.error('Error saving language:', error);
    }
  });
  languageMenu.render(languageRuntime.language);
  window.addEventListener('unload', () => languageMenu.destroy(), { once: true });
  const stopLanguageRendering = languageRuntime.subscribe(() => {
    localizeDocument();
    renderVersion();
    renderTranslationIssueLink();
    languageMenu.render(languageRuntime.language);
    accentGrid.render();
    renderPictureAlignOptions(selectedPictureAlign());
    shortcutEditor.localize();
    localizeBlacklist();
  });
  window.addEventListener('unload', stopLanguageRendering, { once: true });
  await loadAndRenderBlacklist(initialSettings);
  await shortcutEditor.initialize();

  const disposeRte = await setupRteSettings(notifyAllTabs);
  window.addEventListener('unload', disposeRte, { once: true });

  // Load and bind features toggles. Changes are followed before the first read, which leaves a newer change alone.
  const changedFeatures = observeFeatureToggles();
  await loadAndRenderFeatures(changedFeatures);
  setupFeatureListeners();
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;
      if (changes.shortcuts) shortcutEditor.applyStored(changes.shortcuts.newValue);
      // Another page, another device or a reset can change these while Settings is open.
      if (changes.blacklist) void loadAndRenderBlacklist({ blacklist: changes.blacklist.newValue });
      if (changes[ACCENT_COLOR_STORAGE_KEY]) {
        const preset = resolveAccentColorPreset(changes[ACCENT_COLOR_STORAGE_KEY].newValue);
        applyAccentColorPreset(document.documentElement, preset);
        accentGrid.render(preset);
      }
      if (changes[RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY]) {
        raiseOnlyWithSubtitles = resolveRaiseOnlyWithSubtitles(changes[RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY].newValue);
      }
      if (changes[PICTURE_ALIGN_STORAGE_KEY] || changes[RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY]) {
        const align = changes[PICTURE_ALIGN_STORAGE_KEY]
          ? resolvePictureAlign(changes[PICTURE_ALIGN_STORAGE_KEY].newValue)
          : selectedPictureAlign();
        renderPictureAlignOptions(align);
      }
    });
  }

  // Load and bind appearance controls
  accentGrid.render(DEFAULT_ACCENT_COLOR);
  renderPictureAlignOptions(DEFAULT_PICTURE_ALIGN);
  await loadAndRenderAppearance();

  // Handle Form Submit
  form.addEventListener('submit', async (e: Event) => {
    e.preventDefault();
    setValidation();
    input.removeAttribute('aria-invalid');

    const inputValue = input.value;
    const domain = cleanDomain(inputValue);

    if (!domain) {
      setValidation('invalidDomain');
      input.setAttribute('aria-invalid', 'true');
      return;
    }

    try {
      const data = await safeGetStorage('blacklist');
      const blacklist = (data.blacklist || []) as string[];

      if (blacklist.includes(domain)) {
        setValidation('websiteAlreadyExcluded');
        input.setAttribute('aria-invalid', 'true');
        return;
      }

      blacklist.push(domain);
      await chrome.storage.sync.set({ blacklist });

      input.value = '';
      await loadAndRenderBlacklist();
      await notifyAllTabs();
    } catch (err) {
      console.error('Error adding domain:', err);
      setValidation('errorSavingSettings');
    }
  });

  // Load and render domains list
  async function loadAndRenderBlacklist(initialData?: Record<string, unknown>) {
    try {
      const data = initialData ?? await safeGetStorage('blacklist');
      let blacklist = (data.blacklist || []) as string[];
      
      // Normalize blacklist: strip www. and remove duplicates
      let normalized = false;
      const cleanedBlacklist = Array.from(new Set(blacklist.map(d => {
        const cleaned = d.toLowerCase().trim();
        if (cleaned.startsWith('www.')) {
          normalized = true;
          return cleaned.substring(4);
        }
        return cleaned;
      })));

      if (normalized || cleanedBlacklist.length !== blacklist.length) {
        await chrome.storage.sync.set({ blacklist: cleanedBlacklist });
        blacklist = cleanedBlacklist;
      }

      // Sort alphabetically
      blacklist.sort();

      countBadge.textContent = String(blacklist.length);
      container.replaceChildren();
      localizeBlacklist();

      if (blacklist.length === 0) {
        // Render empty state
        const emptyState = document.createElement('div');
        emptyState.className = 'empty-state';
        emptyState.setAttribute('role', 'listitem');
        emptyState.append(createSvgIcon(`
          <svg aria-hidden="true" class="empty-state-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
        `));
        const emptyTitle = document.createElement('h3');
        emptyTitle.dataset.i18n = 'noExclusionsYet';
        emptyTitle.textContent = t('noExclusionsYet');
        const emptyDescription = document.createElement('p');
        emptyDescription.dataset.i18n = 'noExclusionsDescription';
        emptyDescription.textContent = t('noExclusionsDescription');
        emptyState.appendChild(emptyTitle);
        emptyState.appendChild(emptyDescription);
        container.appendChild(emptyState);
        return;
      }

      // Render items as a list of compact rows
      blacklist.forEach(domain => {
        const item = document.createElement('div');
        item.className = 'exclusion-list-item';
        item.setAttribute('role', 'listitem');

        const domainSpan = document.createElement('span');
        domainSpan.className = 'domain-name';
        domainSpan.textContent = domain;

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'delete-list-btn';
        deleteBtn.dataset.i18nTitle = 'removeExclusion';
        deleteBtn.title = t('removeExclusion');
        deleteBtn.setAttribute('aria-label', `${t('removeExclusion')}: ${domain}`);
        deleteBtn.append(createSvgIcon(`
          <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        `));
        deleteBtn.addEventListener('click', () => removeDomain(domain));

        item.appendChild(domainSpan);
        item.appendChild(deleteBtn);
        container.appendChild(item);
      });

    } catch (err) {
      console.error('Error loading exclusion list:', err);
      const errorEl = document.createElement('div');
      errorEl.style.padding = '20px';
      errorEl.style.color = 'var(--danger-color)';
      errorEl.dataset.i18n = 'errorLoadingSettings';
      errorEl.textContent = t('errorLoadingSettings');
      container.replaceChildren(errorEl);
    }
  }

  function localizeBlacklist(): void {
    countBadge.setAttribute('aria-label', `${t('excludedWebsitesTitle')}: ${countBadge.textContent}`);
    container.querySelectorAll<HTMLElement>('.exclusion-list-item').forEach(item => {
      item.querySelector('button')?.setAttribute('aria-label', `${t('removeExclusion')}: ${item.querySelector('.domain-name')?.textContent}`);
    });
  }

  function setValidation(key = ''): void {
    validationMsg.dataset.i18n = key;
    validationMsg.textContent = key ? t(key) : '';
  }

  // Remove domain from storage
  async function removeDomain(domain: string) {
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
    const index = buttons.findIndex(button => button === document.activeElement);
    try {
      const data = await safeGetStorage('blacklist');
      let blacklist = (data.blacklist || []) as string[];
      
      blacklist = blacklist.filter(d => d !== domain);
      await chrome.storage.sync.set({ blacklist });
      
      await loadAndRenderBlacklist();
      if (index >= 0 && !container.closest('[hidden]')
          && (document.activeElement === document.body || document.activeElement === buttons[index])) {
        const remaining = container.querySelectorAll<HTMLButtonElement>('button');
        (remaining[Math.min(index, remaining.length - 1)] ?? input).focus();
      }
      await notifyAllTabs();
    } catch (err) {
      setValidation('errorSavingSettings');
      console.error('Error removing domain:', err);
    }
  }

  // Clean and validate domain input (resolves urls into hostnames)
  function cleanDomain(inputVal: string) {
    let str = inputVal.trim().toLowerCase();
    if (!str) return null;

    // Check if it looks like a URL with protocol, otherwise prepend http:// to parse
    if (!/^https?:\/\//i.test(str)) {
      str = 'http://' + str;
    }

    try {
      const url = new URL(str);
      let host = url.hostname;
      
      // Basic domain check: must have at least one dot, and length > 3
      if (host && host.includes('.') && host.length > 3) {
        if (host.startsWith('www.')) {
          host = host.substring(4);
        }
        return host;
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // Notify all open tabs to reload their status dynamically
  async function notifyAllTabs() {
    try {
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.id && tab.url && tab.url.startsWith('http')) {
          try {
            await chrome.tabs.sendMessage(tab.id, { action: 'statusChanged' });
          } catch (e) {
            // Ignore tabs without content script loaded
          }
        }
      }
    } catch (err) {
      console.error('Error notifying tabs:', err);
    }
  }

  async function loadAndRenderAppearance() {
    try {
      const data = await safeGetStorage([
        ACCENT_COLOR_STORAGE_KEY,
        PICTURE_ALIGN_STORAGE_KEY,
        RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY
      ]);
      const selectedPreset = resolveAccentColorPreset(data[ACCENT_COLOR_STORAGE_KEY]);
      applyAccentColorPreset(document.documentElement, selectedPreset);
      accentGrid.render(selectedPreset);
      raiseOnlyWithSubtitles = resolveRaiseOnlyWithSubtitles(data[RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY]);
      renderPictureAlignOptions(resolvePictureAlign(data[PICTURE_ALIGN_STORAGE_KEY]));
    } catch (err) {
      console.error('Error loading appearance settings:', err);
      applyAccentColorPreset(document.documentElement, DEFAULT_ACCENT_COLOR);
      accentGrid.render(DEFAULT_ACCENT_COLOR);
      renderPictureAlignOptions(DEFAULT_PICTURE_ALIGN);
    }
  }

  function pictureAlignButtons(grid: HTMLElement): HTMLButtonElement[] {
    return Array.from(grid.querySelectorAll<HTMLButtonElement>('.picture-align-btn'));
  }

  function syncPictureAlignButtons(grid: HTMLElement, selected: PictureAlign): boolean {
    const buttons = pictureAlignButtons(grid);
    if (buttons.length !== PICTURE_ALIGNS.length) return false;
    for (const button of buttons) {
      const align = button.dataset.pictureAlign === 'top' ? 'top' : 'center';
      const on = align === selected;
      button.setAttribute('aria-checked', on ? 'true' : 'false');
      button.classList.toggle('selected', on);
      button.tabIndex = on ? 0 : -1;
      const name = button.querySelector('.picture-align-name');
      const description = button.querySelector('.picture-align-desc');
      if (name) name.textContent = t(PICTURE_ALIGN_COPY[align].name);
      if (description) description.textContent = t(PICTURE_ALIGN_COPY[align].description);
    }
    // Keep roving focus on the selected radio when the player changes this preference.
    const focused = buttons.find((button) => button === document.activeElement);
    if (focused?.getAttribute('aria-checked') === 'false') {
      buttons.find((button) => button.getAttribute('aria-checked') === 'true')?.focus();
    }
    return true;
  }

  function bindPictureAlignKeys(grid: HTMLElement): void {
    if (grid.dataset.keysBound === 'true') return;
    grid.dataset.keysBound = 'true';
    grid.addEventListener('keydown', (event) => {
      const buttons = pictureAlignButtons(grid);
      const index = buttons.findIndex((button) => button === document.activeElement);
      if (index < 0) return;
      let next = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === ' ' || event.key === 'Enter') next = index;
      else return;
      event.preventDefault();
      const align = buttons[next].dataset.pictureAlign === 'top' ? 'top' : 'center';
      buttons[next].focus();
      void savePictureAlign(align);
    });
  }

  function selectedPictureAlign(): PictureAlign {
    const selected = document.querySelector<HTMLButtonElement>('[data-picture-align][aria-checked="true"]');
    return selected?.dataset.pictureAlign === 'top' ? 'top' : 'center';
  }

  function syncRaisedSubtitlesControl(align: PictureAlign): void {
    const row = document.getElementById('picture-align-subtitles-row');
    const toggle = document.getElementById('picture-align-subtitles-toggle') as HTMLInputElement | null;
    if (!row || !toggle) return;
    const enabled = align === 'top';
    toggle.checked = raiseOnlyWithSubtitles;
    if (!enabled && document.activeElement === toggle) {
      document.querySelector<HTMLButtonElement>('[data-picture-align="center"]')?.focus();
    }
    toggle.disabled = !enabled;
    row.classList.toggle('is-disabled', !enabled);
  }

  function bindRaiseOnlyWithSubtitles(): void {
    const toggle = document.getElementById('picture-align-subtitles-toggle') as HTMLInputElement | null;
    if (!toggle || toggle.dataset.bound === 'true') return;
    toggle.dataset.bound = 'true';
    toggle.addEventListener('change', () => {
      if (toggle.disabled) return;
      void saveRaiseOnlyWithSubtitles(toggle.checked);
    });
  }

  function renderPictureAlignOptions(selected: PictureAlign) {
    const grid = document.getElementById('picture-align-grid') as HTMLElement | null;
    if (!grid) return;
    bindPictureAlignKeys(grid);
    bindRaiseOnlyWithSubtitles();
    syncRaisedSubtitlesControl(selected);
    if (syncPictureAlignButtons(grid, selected)) return;

    const subtitlesRow = document.getElementById('picture-align-subtitles-row');
    subtitlesRow?.remove();
    grid.textContent = '';

    PICTURE_ALIGNS.forEach(align => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'picture-align-btn';
      button.dataset.pictureAlign = align;
      button.setAttribute('role', 'radio');
      button.tabIndex = align === selected ? 0 : -1;
      const name = document.createElement('span');
      name.className = 'picture-align-name';
      name.textContent = t(PICTURE_ALIGN_COPY[align].name);
      const description = document.createElement('span');
      description.className = 'picture-align-desc';
      description.textContent = t(PICTURE_ALIGN_COPY[align].description);
      const copy = document.createElement('span');
      copy.className = 'picture-align-copy';
      copy.append(name, description);
      button.setAttribute('aria-checked', align === selected ? 'true' : 'false');
      if (align === selected) button.classList.add('selected');
      button.append(pictureAlignIcon(document, align), copy);
      button.addEventListener('click', () => {
        void savePictureAlign(align);
      });
      if (align === 'top') mountRaisedCard(grid, button, subtitlesRow);
      else grid.appendChild(button);
    });
  }

  function mountRaisedCard(grid: HTMLElement, button: HTMLButtonElement, row: HTMLElement | null): void {
    if (!row) {
      grid.appendChild(button);
      return;
    }
    const card = document.createElement('div');
    card.className = 'picture-align-card';
    card.append(button, row);
    grid.appendChild(card);
  }

  async function savePictureAlign(align: PictureAlign) {
    try {
      renderPictureAlignOptions(align);

      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
        return;
      }

      await chrome.storage.sync.set({ [PICTURE_ALIGN_STORAGE_KEY]: align });
    } catch (err) {
      console.error('Error saving picture alignment:', err);
    }
  }

  async function saveRaiseOnlyWithSubtitles(enabled: boolean) {
    raiseOnlyWithSubtitles = enabled;
    syncRaisedSubtitlesControl(selectedPictureAlign());
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
        return;
      }

      await chrome.storage.sync.set({ [RAISE_ONLY_WITH_SUBTITLES_STORAGE_KEY]: enabled });
    } catch (err) {
      console.error('Error saving raised subtitles setting:', err);
    }
  }

  async function saveAccentColor(preset: AccentColorPreset) {
    try {
      applyAccentColorPreset(document.documentElement, preset);
      accentGrid.render(preset);

      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
        return;
      }

      await chrome.storage.sync.set({ [ACCENT_COLOR_STORAGE_KEY]: preset });
      await notifyAllTabs();
    } catch (err) {
      console.error('Error saving accent color setting:', err);
    }
  }

  // Removed internal declarations (moved to top of file)

  // --- Features ---
  /** Renders every saved toggle change, from another page, another device or a reset; returns the keys it saw. */
  function observeFeatureToggles(): ReadonlySet<string> {
    const changed = new Set<string>();
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return changed;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;
      for (const feature of FEATURE_TOGGLES) {
        if (!changes[feature.key]) continue;
        changed.add(feature.key);
        const toggle = document.getElementById(feature.id) as HTMLInputElement | null;
        if (toggle) toggle.checked = feature.resolve(changes[feature.key].newValue);
      }
    });
    return changed;
  }

  async function loadAndRenderFeatures(changed: ReadonlySet<string>) {
    try {
      const data = await safeGetStorage(FEATURE_TOGGLES.map((item) => item.key));
      for (const item of FEATURE_TOGGLES) {
        const toggle = document.getElementById(item.id) as HTMLInputElement | null;
        // A change seen while the snapshot was read is newer than it.
        if (!toggle || changed.has(item.key)) continue;
        toggle.checked = item.resolve(data[item.key]);
      }

    } catch (err) {
      console.error('Error loading feature settings:', err);
    }
  }

  function setupWhatsNew(): void {
    document.getElementById('whats-new-btn')?.addEventListener('click', () => { void openWhatsNewDialog(); });
    // The popup and the player menu land on `#whats-new` (OPTIONS_SECTIONS); a reused Settings tab gets a hashchange.
    // Returning the hash to the shown tab keeps a reload there and lets the next request change the hash again.
    const openFromHash = () => {
      if (location.hash !== '#whats-new') return;
      const tab = document.querySelector('#settings-tabs [role="tab"][aria-selected="true"]')?.getAttribute('aria-controls');
      history.replaceState(null, '', tab ? `#${tab}` : location.pathname + location.search);
      void openWhatsNewDialog();
    };
    window.addEventListener('hashchange', openFromHash);
    openFromHash();
  }

  function setupFeatureListeners() {
    for (const item of FEATURE_TOGGLES) {
      const toggle = document.getElementById(item.id) as HTMLInputElement | null;
      if (!toggle) continue;
      toggle.addEventListener('change', async () => {
        try {
          if (item.key === AUTO_THEATER_STORAGE_KEY) await saveAutoTheaterEnabled(toggle.checked);
          else await chrome.storage.sync.set({ [item.key]: toggle.checked });
          await notifyAllTabs();
        } catch (err) {
          console.error('Error saving feature setting:', err);
        }
      });
    }


  }

  setupWhatsNew();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
