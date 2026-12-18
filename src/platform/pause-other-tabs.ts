/**
 * Settings → Features → Pause other tabs: when the tab in front of the user starts playing sound, media playing with
 * sound in every other tab pauses. Nothing is resumed. The background owns the decision; pages run no code for it
 * until the moment it acts, so the setting off costs them nothing.
 *
 * The trigger is the browser's own report that a tab became audible, for the active tab of the window the user last
 * focused, which no page can forge and a background tab can never be. That tab must also show a page with media
 * playing with sound that is not a short sound; the others are paused frame by frame.
 */

import { THEATER_VIDEO_SELECTOR } from './active-video';

/** Media shorter than this, such as notification and interface sounds, never pauses other tabs. */
const SHORT_SOUND_SECONDS = 10;

/**
 * The global under which `exposeProviderRuntime('isolated')` (`providers/provider-api.ts`) lends the content script's
 * runtime. {@link frameMedia} runs in the same isolated world but cannot import, so it receives the name.
 */
export const ISOLATED_RUNTIME_KEY = 'theater-everywhere.provider-runtime.isolated';

/** `leads`: does this frame show media playing with sound? `pause`: pause it. */
export type FrameMediaTask = 'leads' | 'pause';

type IsolatedRuntime = { services?: { hostPlayback?(action: 'pause', video: HTMLVideoElement): boolean } };

/**
 * Runs in one frame through `scripting.executeScript`, which sends its source text: it must use only its arguments
 * and page globals. Media plays with sound when it is not paused, not muted and its volume is above zero; open shadow
 * roots are searched too. `leads` answers whether this visible page has such media of at least `minSeconds` (or of
 * unknown or endless length). `pause` pauses each such element except the one in picture-in-picture, and answers how
 * many it paused. As with the player's own button, the registered providers' play/pause gets only the video in theater
 * mode (`theaterVideo`): a provider acts on that video whatever it is asked about.
 */
export function frameMedia(task: FrameMediaTask, minSeconds: number, runtimeKey: string, theaterVideo: string): boolean | number {
  if (task === 'leads' && document.visibilityState !== 'visible') return false;
  const roots: Array<Document | ShadowRoot> = [document];
  // The loop also visits roots pushed while it runs.
  for (const root of roots) for (const node of root.querySelectorAll('*')) if (node.shadowRoot) roots.push(node.shadowRoot);
  const sounding = roots.flatMap(root => [...root.querySelectorAll<HTMLMediaElement>('audio, video')])
    .filter(media => !media.paused && !media.muted && media.volume > 0);
  if (task === 'leads') return sounding.some(media => Number.isNaN(media.duration) || media.duration >= minSeconds);
  const runtime = (window as unknown as Record<symbol, IsolatedRuntime | undefined>)[Symbol.for(runtimeKey)];
  const others = sounding.filter(media => media !== document.pictureInPictureElement);
  for (const media of others) {
    const claimed = media instanceof HTMLVideoElement && media.matches(theaterVideo) && runtime?.services?.hostPlayback?.('pause', media);
    if (!claimed) media.pause();
  }
  return others.length;
}

/** What `scripting.executeScript` passes {@link frameMedia} for `task`. */
export const frameMediaArgs = (task: FrameMediaTask): Parameters<typeof frameMedia> =>
  [task, SHORT_SOUND_SECONDS, ISOLATED_RUNTIME_KEY, THEATER_VIDEO_SELECTOR];

/** The part of `chrome.tabs.Tab` the decision reads. */
export interface TabSnapshot {
  id?: number;
  mutedInfo?: { muted: boolean };
}

/** What the decision needs from the browser; the background passes the real APIs, tests pass fakes. */
export interface PauseOtherTabsHost {
  /** The saved setting. */
  enabled(): Promise<boolean>;
  /** The active tab of the window the user last focused. */
  frontTab(): Promise<TabSnapshot | undefined>;
  /** The tabs the browser reports as playing sound. */
  audibleTabs(): Promise<TabSnapshot[]>;
  /** Runs {@link frameMedia} for `task` in every frame of the tab; the answers of the frames that ran it. */
  inFrames(tabId: number, task: FrameMediaTask): Promise<unknown[]>;
}

export interface PauseOtherTabs {
  /** A tab became audible (`tabs.onUpdated`). Resolves once the other tabs were asked to pause, or nothing was done. */
  tabAudible(tabId: number): Promise<void>;
}

const heard = (tab: TabSnapshot | undefined) => !tab?.mutedInfo?.muted;

/**
 * The background's single owner of the decision. Reports run one after another, so two tabs starting at nearly the
 * same time are judged in the order the browser reported them, each against the front tab of its own moment.
 */
export function createPauseOtherTabs(host: PauseOtherTabsHost): PauseOtherTabs {
  let queue: Promise<unknown> = Promise.resolve();
  const inFront = async (tabId: number) => {
    const front = await host.frontTab();
    return front?.id === tabId && heard(front);
  };

  async function decide(tabId: number): Promise<void> {
    if (!await host.enabled() || !await inFront(tabId)) return;
    const answers = await host.inFrames(tabId, 'leads').catch((): unknown[] => []);
    if (!answers.includes(true)) return;
    // The page answered later: the setting or the tab in front may have changed meanwhile.
    if (!await host.enabled() || !await inFront(tabId)) return;
    const others = (await host.audibleTabs()).filter(tab => tab.id !== undefined && tab.id !== tabId && heard(tab));
    // A tab closed or navigated since the query has no frame left to answer; the others still pause.
    await Promise.all(others.map(tab => host.inFrames(tab.id!, 'pause').catch(() => [])));
  }

  return {
    tabAudible(tabId) {
      const result = queue.then(() => decide(tabId));
      queue = result.catch(() => {});
      return result;
    }
  };
}
