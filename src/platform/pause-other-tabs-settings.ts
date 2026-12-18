/** Settings → Features → Pause other tabs. Off unless the stored value is exactly `true`. */
export const PAUSE_OTHERS_STORAGE_KEY = 'pauseOtherTabs';
export const DEFAULT_PAUSE_OTHER_TABS = false;

export function resolvePauseOtherTabs(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULT_PAUSE_OTHER_TABS;
}
