import { SHARED_I18N_FALLBACKS } from './i18n-fallbacks';
import { localizedMarkup } from './localized-markup';
import { translateMessage } from './i18n-runtime';

export const FALLBACK_MESSAGES: Record<string, string> = {
  ...SHARED_I18N_FALLBACKS,
  highContrastTitle: "High contrast",
  reduceTransparencyTitle: "Reduce transparency",
  reduceMotionTitle: "Reduce motion",
  appearanceAutoDescription: "Auto follows your system setting.",
  appearanceAuto: "Auto",
  badgeBetaDescription: "Beta, experimental feature",

  languageTitle: "Language",
  languageDescription: "Choose the language for Settings, the popup, and player controls.",
  reportTranslationIssue: "Report a translation issue",
  languageAutomatic: "Automatic (browser language)",
  addExclusion: "Add website exclusion",
  accessibilityTitle: "Accessibility",
  autoTheaterSkipCountdownTitle: "Skip countdown",
  autoTheaterSkipCountdownDescription: "Enter as soon as playback is ready, without the countdown notice.",
  videoActivatorTitle: "Video launcher",
  videoActivatorDescription: "Show a small button on the left edge of a video when you point at it. Click it to enter theater mode. On some services with Rich Theater Experience, the button is built into the service’s interface.",
  extensionName: 'Theater Mode Everywhere — One player to rule them all',
  extensionDescription: 'Watch videos bigger and without distractions on most websites. Press T and the video fills your window.',
  cwsPromoBeforeLabel: 'BEFORE',
  cwsPromoAfterLabel: 'AFTER',
  cwsPromoPlayerUiLabel: 'Player UI',
  cwsPromoShortcutsLabel: 'Shortcuts',
  settingsTitle: 'Settings',
  settingsPageTitle: 'Theater Mode Everywhere - Settings',
  settingsSubtitle: 'Configure website exclusions, appearance, and theater mode keyboard shortcuts.',
  websiteLabel: 'Website',
  systemPage: 'System page',
  noActivePage: 'No active page',
  errorLoading: 'Error loading',
  statusActive: 'Active',
  statusDisabled: 'Disabled',
  statusDisabledByParent: 'Disabled by $1',
  statusInactiveSystem: 'Inactive (system)',
  toggleTheaterModeLower: 'Toggle theater mode',
  createdBy: 'Created by Tomasz Janusz',
  createdByHtml: 'Created by <a href="https://tomaszjanusz.dev" target="_blank" rel="noopener noreferrer">Tomasz Janusz</a>',
  appearanceTitle: 'Appearance',
  appearanceDescription: 'Choose where the picture sits, and the accent for controls, sliders, shortcuts, and highlights.',
  pictureAlignCenterDescription: 'Picture stays in the middle of the screen. Best\u00a0for\u00a016:9\u00a0screens.',
  pictureAlignTopDescription: 'Picture sits at the top, with a black band below for subtitles. Best for 16:10 and 4:3\u00a0screens.',
  pictureAlignSubtitlesOnlyTitle: 'Raised only with subtitles',
  pictureAlignSubtitlesOnlyDescription: 'Use Raised when subtitles are on and Centered when they are off.',
  authorBylineTitle: 'Channel beside the title',
  authorBylineDescription: 'Show who published the video beside its title. When this is off, no service shows the channel; when it is on, each service’s “Show the channel” setting decides.',
  accentColorLabel: 'Accent color',
  accentColorSystem: 'System',
  accentColorTeal: 'Teal',
  accentColorBlue: 'Blue',
  accentColorGreen: 'Green',
  accentColorYellow: 'Yellow',
  accentColorOrange: 'Orange',
  accentColorRed: 'Red',
  accentColorPink: 'Pink',
  accentColorPurple: 'Purple',
  accentColorGray: 'Gray',
  useAccentColor: 'Use $1 as the accent color',
  featuresTitle: 'Features',
  featuresDescription: 'Turn optional theater mode behavior on or off.',
  volumeBoostTitle: 'Volume Boost',
  volumeBoostDescription: 'Amplify volume up to 300% using Web Audio API. A brief loading spinner may appear the first time you enter theater mode while this is enabled.',
  pauseOtherTabsTitle: 'Pause other tabs',
  pauseOtherTabsDescription: 'When video or audio starts playing with sound in the tab you are using, pause what plays with sound in your other tabs and windows, music too, in theater mode or not, even on excluded websites. Calls keep playing. Sound not played by a video or audio element on the page, as in some games, goes unnoticed. Anything paused stays paused until you play it again.',
  richTheaterExperienceTitle: 'Rich Theater Experience (Experimental)',
  richTheaterExperiencePopupDescription: 'Enable richer integrations only for this service.',
  youtubeIntegrationTitle: 'YouTube integration',
  youtubeIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Chapters, Heatmap, Thumbnails. Quick actions: skip ads and next video in the queue. With YouTube Rich Theater Experience and Video launcher enabled, look in the player toolbar, just left of the autoplay switch.",
  vimeoIntegrationTitle: 'Vimeo integration',
  vimeoIntegrationDescription: "Available when provided by the video or player: Title, Chapters, Thumbnails. Quick actions: next showcase video.",
  patreonIntegrationTitle: 'Patreon integration',
  patreonIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Chapters, Thumbnails.",
  twitchIntegrationTitle: 'Twitch integration',
  twitchIntegrationDescription: "Shows the channel or video title, plus VOD subtitle selection, chapter markers and timeline previews when supplied.",
  disneyIntegrationTitle: 'Disney+ integration',
  disneyIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Thumbnails. Quick actions: skip intro, recap or credits and next episode.",
  netflixIntegrationTitle: 'Netflix integration',
  netflixIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Thumbnails. Quick actions: skip intro, recap or credits and next episode.",
  bilibiliIntegrationTitle: 'Bilibili (bilibili.com) integration',
  bilibiliIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Chapters, Heatmap, Thumbnails. Quick actions: native skip confirmations and next video.",
  bilibiliIntlIntegrationTitle: 'Bilibili.tv integration',
  bilibiliIntlIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, intro/outro markers, Thumbnails. Quick actions: skip intro/outro and next episode (episodes only).",
  tencentIntegrationTitle: 'Tencent Video / WeTV integration',
  tencentIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, Thumbnails. Quick actions: next episode through the player.",
  crunchyrollIntegrationTitle: 'Crunchyroll integration',
  crunchyrollIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, intro/credits markers, Thumbnails. Quick actions: skip intro/credits and next episode.",
  iqiyiIntegrationTitle: 'iQIYI integration',
  iqiyiIntegrationDescription: "Shows the series title and episode label, lists and selects the episode's subtitle languages (shown by iQIYI's own player), marks intro and outro, and moves to the previous or next episode. AutoTheater is supported on episode pages. Audio tracks of an episode can be chosen too.",
  soopIntegrationTitle: 'SOOP integration',
  soopIntegrationDescription: "Shows the broadcast or recording title and the streamer, marks chapters from a recording's title history, offers the player's previous/next recording and its next-video countdown, and AutoTheater works on live broadcasts and recordings. SOOP's own chat can be shown beside the video.",
  vikiIntegrationTitle: 'Rakuten Viki integration',
  vikiIntegrationDescription: "Available when provided by the video or player: Title, Subtitles, intro/credits markers, Thumbnails. Quick actions: skip intro and next episode.",
  redditIntegrationTitle: 'Reddit integration',
  redditIntegrationDescription: "Shows the post's title and its captions in theater, and turns the captions on when Reddit's own captions are on.",
  websiteExclusionsTitle: 'Website Exclusions',
  websiteExclusionsDescription: 'Exclude websites where you do not want theater mode to activate automatically.',
  domainInputPlaceholder: 'e.g., youtube.com or paste a URL',
  excludedWebsitesTitle: 'Excluded Websites',
  exclusionsFooterTip: 'Tip: You can also manage exclusions directly by clicking the extension icon in your browser toolbar.',
  invalidDomain: 'Invalid domain or URL format.',
  websiteAlreadyExcluded: 'This website is already excluded.',
  errorSavingSettings: 'Error saving settings.',
  noExclusionsYet: 'No exclusions yet',
  noExclusionsDescription: 'AutoTheater starts theater mode on supported services. Add sites here to keep it off.',
  removeExclusion: 'Remove exclusion',
  errorLoadingSettings: 'Error loading settings.',
  keyboardShortcutsDescription: 'Click any input field and press your desired key combination to configure. Modifiers like Ctrl, Alt, and Shift are supported.',
  cycleSwitchPlayer: 'Switch Video on Page',
  cycleSwitchPlayerDescription: 'Works only when the page has more than one HTML5 video.',
  reportABug: 'Report a Bug',
  privacyThingLabel: 'Privacy Thing',
  privacyThingPopoverTitle: 'Privacy Thing',
  privacyThingPopoverBody: 'Here is my new extension! With Privacy Thing, you decide what any website can see about you: location, language, time zone, and much more. It reduces how you can be tracked from site to site.',
  privacyThingPopoverNote: 'Free and open source.',
  whatsNew: "Update highlights",
  whatsNewDialogTitle: "Update highlights",
  updatePanelTitle: "Updated to $1",
  updateSeeWhatsNew: "See what’s new",
  seekHoldTitle: 'Hold for 2x speed',
  seekHoldDescription: 'Hold the Seek Forward key to play at 2x until you let go. A tap still skips 5 seconds. When this is off, holding the key keeps skipping forward.',
  frameStepBackward004: 'Frame Step Backward',
  frameStepForward004: 'Frame Step Forward',
  pressKeysPlaceholder: 'Press keys...',
  resetToDefaults: 'Reset to defaults',
  searchShortcuts: 'Search shortcuts…',
  shortcutSearchEmpty: 'No shortcuts match',
  shortcutSearchShown: '$1 of $2 shortcuts shown',
  copyrightHtml: '© 2026 <a href="https://tomaszjanusz.dev" target="_blank" rel="noopener noreferrer">Tomasz Janusz</a>. Released under the <a href="#about">MIT license</a>.',
  madeInPoland: 'Made with <span class="heart">❤</span> in 🇵🇱',
  aboutTitle: "About",
  aboutTagline: "One player to rule them all.",
  aboutVersion: "version: $1",
  aboutGreeting: "Hi,",
  aboutLetterOrigin: "Thank you so much for choosing my extension! Theater Mode Everywhere was born out of my frustration with the many different solutions that were all supposed to provide one thing: a comfortable way to watch video. They don't deliver it. Most players on the internet lack features that should be standard.",
  aboutLetterProduct: "That's why I created Theater Mode Everywhere: a universal player that, in my humble opinion, gives you a comfortable way to watch video everywhere, and can handle the non-standard, unique features of many websites.",
  privacyPolicy: "Privacy policy",
  privacyPolicyDescription: "How the extension handles your data. The full policy is written in English.",
  privacyPolicyRead: "Read privacy policy",
  privacyPolicyOpenOnline: "Open online version",
  aboutLetterFreeHtml: "The extension is free and doesn't send any information about you or what you watch to the developer or unrelated third parties. Settings can sync through your browser account, and playback features can contact the service you are watching directly. If something doesn't work right, you can report it on <a href=\"https://github.com/TomaszJanusz/Theater-Mode-Everywhere/issues/new?template=bug_report.yml\" target=\"_blank\" rel=\"noopener noreferrer\">GitHub</a>.",
  aboutLetterStoresHtml: "Theater Mode Everywhere is available on the <a href=\"https://chromewebstore.google.com/detail/theater-mode-everywhere/cncfdfheagoagmoeiaecfpbcljncoepe\" target=\"_blank\" rel=\"noopener noreferrer\">Chrome Web Store</a>, <a href=\"https://addons.mozilla.org/firefox/addon/theater-mode-everywhere/\" target=\"_blank\" rel=\"noopener noreferrer\">Mozilla Add-ons</a> and <a href=\"https://microsoftedge.microsoft.com/addons/detail/daammcppiohibmlfnaafaeaggbmlhlik\" target=\"_blank\" rel=\"noopener noreferrer\">Microsoft Edge Add-ons</a>. I'd be happy if you share your opinion about it.",
  aboutSignoffHtml: 'Happy watching <span class="heart" aria-hidden="true">❤</span>!',
  aboutLegalTitle: "Terms of use • License",
  aboutLicenseNote: "The extension is available under the MIT license.",
  rteDetails: "Details",
  rteSectionTitle: "Rich Theater Experience",
  rteSectionDescription: "Choose service integrations and explore what each adds to theater mode. Features depend on the video and the service.",
  rteAll: "All services",
  rteAllShown: "All shown services",
  rteFilterLabel: "Show services with",
  rteCapabilityTitle: "Titles",
  rteCapabilitySubtitles: "Subtitles",
  rteCapabilityChapters: "Chapters",
  rteCapabilityHeatmap: "Heatmap",
  rteCapabilityThumbnails: "Thumbnails",
  rteCapabilityPlaylists: "Playlists",
  rteCapabilityLauncher: "Video launcher",
  rteNoteLauncher: "Uses the native player toolbar when its launcher slot is available; otherwise uses the video overlay.",
  rteCapabilityQuickActions: "Quick actions",
  rteCapabilityAutoTheater: "AutoTheater",
  rteCapabilityAudio: "Audio tracks",
  rteNoteAudioTracks: "On videos with several audio tracks, such as dubbed versions; not during ads.",
  rteEmpty: "No service has all the selected capabilities.",
  rteClear: "Clear filter",
  rteShown: "$1 of $2 services shown",
  rteNoteYoutube: "Depends on the video; ad skip and queue navigation when available.",
  rteNoteVimeo: "Chapters and previews when provided; next in showcases.",
  rteNotePatreon: "Subtitles, chapters and previews when provided.",
  rteNoteTwitch: "Subtitles, chapters and previews on VODs only.",
  rteNoteDisney: "Subtitles, previews and skip/next when the player provides them.",
  rteNoteNetflix: "Previews once Netflix has loaded them; subtitles and skip/next when available.",
  rteNoteBilibili: "Some subtitles require login; other features depend on the video.",
  rteNoteBilibiliIntl: "Intro/outro markers only; skip/next on episodes, not uploads.",
  rteNoteTencent: "Subtitles and previews when provided; next via the player.",
  rteNoteCrunchyroll: "Intro/credits markers only; burned-in subtitles cannot be turned off.",
  rteNoteIqiyi: "Subtitles, intro/outro markers and previous/next when the episode offers them; no timeline previews.",
  rteNoteSoop: "Chapters, previous/next and the next-video countdown on recordings only; no subtitles or timeline previews.",
  rteNoteViki: "Subtitles and previews when provided; next via the player.",
  rteNoteReddit: "Captions when the video has them.",
  rteSaveError: "Could not save service settings. Please try again.",
};

export function t(messageName: string, substitutions?: string | string[]): string {
  return translateMessage(FALLBACK_MESSAGES, messageName, substitutions);
}

export function localizeDocument(root: ParentNode = document): void {
  applyDocumentLocale(root);

  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
    element.textContent = t(element.dataset.i18n || '');
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((element) => {
    element.replaceChildren(localizedMarkup(t(element.dataset.i18nHtml || ''), element.ownerDocument));
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((element) => {
    element.title = t(element.dataset.i18nTitle || '');
  });

  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((element) => {
    element.placeholder = t(element.dataset.i18nPlaceholder || '');
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((element) => {
    element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel || ''));
  });
}

function applyDocumentLocale(root: ParentNode): void {
  const ownerDocument = root instanceof Document ? root : root.ownerDocument;
  const documentElement = ownerDocument?.documentElement;
  if (!documentElement) {
    return;
  }

  const bidiDir = t('@@bidi_dir');
  documentElement.dir = bidiDir === 'rtl' ? 'rtl' : 'ltr';

  const uiLocale = t('@@ui_locale');
  if (uiLocale && !uiLocale.startsWith('@@')) {
    documentElement.lang = uiLocale.replace('_', '-');
  }
}
