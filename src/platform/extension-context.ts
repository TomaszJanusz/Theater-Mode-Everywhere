/** Read as the script starts, when a content script always has its extension. Fixture pages have none. */
const startedWith = globalThis.chrome?.runtime?.id;

/**
 * Whether the extension was updated, reloaded or turned off under this content script. Chromium leaves the old script
 * running in the open page: `runtime.id` goes, and messages, storage and `i18n` throw until the page is reloaded.
 * Firefox destroys the old script and injects the new one, so this stays false there.
 */
export const isExtensionContextLost = (): boolean => !!startedWith && !globalThis.chrome?.runtime?.id;
