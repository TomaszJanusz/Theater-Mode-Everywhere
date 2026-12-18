/**
 * Settings → Features → Pause other tabs: when the tab in front of the user starts playing sound, media playing with
 * sound in every other tab pauses. Nothing is resumed. The background owns the decision; pages run no code for it
 * until the moment it acts. What a frame keeps afterwards only listens, and sends at most one message, which the
 * background ignores once the setting is off.
 *
 * The trigger is the browser's own report that a tab became audible, for the active tab of the window the user last
 * focused, which no page can forge and a background tab can never be. That tab must also show a page with media that
 * started playing with sound and is not a short sound; the others are paused frame by frame. A tab stays audible
 * across a short sound followed by a long track, so a frame that played only short sounds asks once more when
 * longer media starts.
 */

import type { ProviderRuntimeApi } from '../providers/provider-api';

import { THEATER_VIDEO_SELECTOR } from './active-video';

/** The message with which a frame asks the background to judge its tab again; see {@link frameMedia}. */
export const PAUSE_OTHER_TABS_ACTION = 'pause-other-tabs';

/**
 * The global under which `exposeProviderRuntime('isolated')` (`providers/provider-api.ts`) lends the content script's
 * runtime. {@link frameMedia} runs in the same isolated world but cannot import, so it receives the name.
 */
export const ISOLATED_RUNTIME_KEY = 'theater-everywhere.provider-runtime.isolated';

/** `leads`: did media start playing with sound in this frame? `pause`: pause it. */
export type FrameMediaTask = 'leads' | 'pause';

/** What {@link frameMedia} needs besides its task; it runs in a page and cannot import. */
export interface FrameMediaContext {
  /** Media shorter than this, such as notification and interface sounds, never leads. */
  minSeconds: number;
  /** The global symbol of the content script's runtime ({@link ISOLATED_RUNTIME_KEY}). */
  runtimeKey: string;
  /** The video in theater mode (`THEATER_VIDEO_SELECTOR`). */
  theaterVideo: string;
  /** The global symbol of this feature's memory in the frame. */
  memoryKey: string;
  /** The message action that asks the background again ({@link PAUSE_OTHER_TABS_ACTION}). */
  reask: string;
}

/** Kept per frame, in the isolated world, between injections. */
interface FrameMemory {
  /** Media that already led: until it pauses, ends or changes source, it never leads again. */
  led: WeakSet<HTMLMediaElement>;
  /** Removes the listeners waiting for the next media to start. */
  waiting?: AbortController;
}

/**
 * Runs in one frame through `scripting.executeScript`, which sends its source text: it must use only its arguments
 * and page and extension globals, with no named inner functions. Media plays with sound when it is not paused, not
 * muted, its volume is above zero and its source is not a `MediaStream`: a call or a capture is live, and pausing it
 * would cut a conversation the page offers no button to restore. Open shadow roots are searched too; closed ones are
 * not, as reaching them (`chrome.dom.openOrClosedShadowRoot`) multiplies the cost of the walk several times over.
 *
 * `leads` answers whether this visible frame has such media of at least `minSeconds` (or of unknown or endless length)
 * that did not lead before; a quiet passage makes the tab audible again without anything new starting. If only shorter
 * media sounds, the frame asks the background again, once, when media that is not shorter starts. `pause` pauses each
 * such element except the one in picture-in-picture, and answers how many it paused. As with the player's own button,
 * the registered providers' play/pause gets only the video in theater mode: a provider acts on that video whatever it
 * is asked about.
 */
// eslint-disable-next-line sonarjs/cognitive-complexity -- executeScript sends this one function's source, so its steps cannot move to helpers, and one function keeps one definition of media playing with sound
export function frameMedia(task: FrameMediaTask, context: FrameMediaContext): boolean | number {
  if (task === 'leads' && document.visibilityState !== 'visible') return false;
  const roots: Array<Document | ShadowRoot> = [document];
  // The loop also visits roots pushed while it runs.
  for (const root of roots) for (const node of root.querySelectorAll('*')) if (node.shadowRoot) roots.push(node.shadowRoot);
  const sounding = roots.flatMap(root => [...root.querySelectorAll<HTMLMediaElement>('audio, video')])
    .filter(media => !media.paused && !media.muted && media.volume > 0 && !(media.srcObject instanceof MediaStream));

  if (task === 'leads') {
    const memory = (window as unknown as Record<symbol, FrameMemory | undefined>)[Symbol.for(context.memoryKey)] ??= { led: new WeakSet() };
    memory.waiting?.abort();
    const long = sounding.filter(media => Number.isNaN(media.duration) || media.duration >= context.minSeconds);
    const fresh = long.filter(media => !memory.led.has(media));
    for (const media of fresh) {
      memory.led.add(media);
      const done = new AbortController();
      for (const type of ['pause', 'ended', 'emptied']) {
        media.addEventListener(type, () => { memory.led.delete(media); done.abort(); }, { signal: done.signal });
      }
    }
    if (long.length || !sounding.length) return fresh.length > 0;
    // Only short sounds: the long track may follow while the tab stays audible. The background judges its start as it
    // judged this one, so a frame behind or a setting turned off since leads to nothing.
    const waiting = memory.waiting = new AbortController();
    for (const root of roots) {
      root.addEventListener('playing', event => {
        if ((event.target as HTMLMediaElement).duration < context.minSeconds) return;
        waiting.abort();
        chrome.runtime.sendMessage({ action: context.reask }).catch(() => {});
      }, { capture: true, signal: waiting.signal });
    }
    return false;
  }

  const runtime = (window as unknown as Record<symbol, Pick<ProviderRuntimeApi<'isolated'>, 'services'> | undefined>)[Symbol.for(context.runtimeKey)];
  const others = sounding.filter(media => media !== document.pictureInPictureElement);
  for (const media of others) {
    let claimed = false;
    // A provider that throws leaves the video to its element: the rest of the frame still pauses.
    try {
      claimed = media instanceof HTMLVideoElement && media.matches(context.theaterVideo)
        && runtime?.services?.hostPlayback?.('pause', media) === true;
    } catch { /* paused below */ }
    if (!claimed) media.pause();
  }
  return others.length;
}

/** What `scripting.executeScript` passes {@link frameMedia} for `task`. */
export const frameMediaArgs = (task: FrameMediaTask): Parameters<typeof frameMedia> => [task, {
  minSeconds: 10,
  runtimeKey: ISOLATED_RUNTIME_KEY,
  theaterVideo: THEATER_VIDEO_SELECTOR,
  memoryKey: 'theater-everywhere.pause-other-tabs',
  reask: PAUSE_OTHER_TABS_ACTION
}];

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
  /**
   * The tab became audible (`tabs.onUpdated`), or one of its frames that played only short sounds started media
   * ({@link PAUSE_OTHER_TABS_ACTION}). Resolves once the other tabs were asked to pause, or nothing was done.
   */
  tabPlays(tabId: number): Promise<void>;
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
    tabPlays(tabId) {
      const result = queue.then(() => decide(tabId));
      queue = result.catch(() => {});
      return result;
    }
  };
}
