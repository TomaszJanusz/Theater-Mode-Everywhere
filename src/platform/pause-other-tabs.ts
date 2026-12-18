/**
 * Settings → Features → Pause other tabs: when the tab in front of the user starts playing sound, media playing with
 * sound in every other tab pauses. Nothing is resumed. The background owns the decision; pages run no code for it
 * until the moment it acts. What a frame keeps afterwards only listens, and sends at most one message, which the
 * background ignores once the setting is off.
 *
 * The trigger is the browser's own report that a tab became audible, for the active tab of the window the user last
 * focused, which no page can forge and a background tab can never be. That tab must still be audible when judged and
 * show a page with media that started playing with sound and is not a short sound; the others are paused frame by
 * frame. A browser keeps a tab audible for about two seconds after its sound stops, so a start inside that window
 * makes no report: a frame where the feature acted asks once more when long media starts with sound.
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

/**
 * How long a decision waits for a tab's frames. A tab held by a dialog or a paused debugger runs nothing until it is
 * released; the decision goes on without it, and the frame, reached later, does nothing.
 */
export const FRAME_ANSWER_MS = 2_000;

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
  /** `Date.now()` after which the background no longer waits for this frame. */
  until: number;
}

/** Kept per frame, in the isolated world, between injections. */
interface FrameMemory {
  /** Media that already led: until it pauses, ends or changes source, it never leads again. */
  led: WeakSet<HTMLMediaElement>;
  /** Removes the listeners waiting for long media to start. */
  waiting?: AbortController;
}

/**
 * Runs in one frame through `scripting.executeScript`, which sends its source text: it must use only its arguments
 * and page and extension globals (`verify:bundles` checks the packaged copy). Media plays with sound when it is not
 * paused, not muted, its volume is above zero, Firefox does not report it without an audio track, and its source is
 * not a `MediaStream`: a call or a capture is live, and pausing it would cut a conversation the page offers no button
 * to restore.
 * Open shadow roots are searched too; closed ones are not, as reaching them (`chrome.dom.openOrClosedShadowRoot`)
 * multiplies the cost of the walk several times over.
 *
 * `leads` answers whether this visible frame has such media of at least `minSeconds` (or of unknown or endless length)
 * that did not lead before; a quiet passage makes the tab audible again without anything new starting. `pause` pauses
 * each such element except the one in picture-in-picture, and answers how many it paused. As with the player's own
 * button, the registered providers' play/pause gets only the video in theater mode: a provider acts on that video
 * whatever it is asked about.
 *
 * Where `leads` found no long media, or `pause` paused some, the frame then waits for long media to start with sound
 * while the frame is visible, and asks the background once: the tab may have stayed audible through that start.
 */
// eslint-disable-next-line sonarjs/cognitive-complexity -- executeScript sends this one function's source, so its steps cannot move to helpers, and one function keeps one definition of media playing with sound
export function frameMedia(task: FrameMediaTask, context: FrameMediaContext): boolean | number {
  // Reached after the background stopped waiting: what it decided is no longer this moment's.
  if (Date.now() > context.until || (task === 'leads' && document.visibilityState !== 'visible')) return false;
  // The stream test reads the tag, as a stream from another frame of the page is not this frame's `MediaStream`.
  const sounds = (node: EventTarget | null): node is HTMLMediaElement => node instanceof HTMLMediaElement && !node.paused
    && !node.muted && node.volume > 0 && Object.prototype.toString.call(node.srcObject) !== '[object MediaStream]'
    && (node as HTMLMediaElement & { mozHasAudio?: boolean }).mozHasAudio !== false;
  // A length not known yet, or a live stream's endless one, counts as long.
  const lasts = (media: HTMLMediaElement) => Number.isNaN(media.duration) || media.duration >= context.minSeconds;
  const roots: Array<Document | ShadowRoot> = [document];
  // The loop also visits roots pushed while it runs.
  for (const root of roots) for (const node of root.querySelectorAll('*')) if (node.shadowRoot) roots.push(node.shadowRoot);
  const sounding = roots.flatMap(root => [...root.querySelectorAll('audio, video')]).filter(sounds);
  const memory = (window as unknown as Record<symbol, FrameMemory | undefined>)[Symbol.for(context.memoryKey)] ??= { led: new WeakSet() };
  memory.waiting?.abort();

  let answer: boolean | number;
  if (task === 'leads') {
    const long = sounding.filter(lasts);
    const fresh = long.filter(media => !memory.led.has(media));
    for (const media of fresh) {
      memory.led.add(media);
      const done = new AbortController();
      for (const type of ['pause', 'ended', 'emptied']) {
        media.addEventListener(type, () => { memory.led.delete(media); done.abort(); }, { signal: done.signal });
      }
    }
    if (long.length) return fresh.length > 0;
    answer = false;
  } else {
    const runtime = (window as unknown as Record<symbol, Pick<ProviderRuntimeApi<'isolated'>, 'services'> | undefined>)[Symbol.for(context.runtimeKey)];
    // Each root names its own picture-in-picture element: the document names a shadow root's host instead.
    const others = sounding.filter(media => (media.getRootNode() as Document | ShadowRoot).pictureInPictureElement !== media);
    for (const media of others) {
      let claimed = false;
      // A provider that throws leaves the video to its element: the rest of the frame still pauses.
      try {
        claimed = media instanceof HTMLVideoElement && media.matches(context.theaterVideo)
          && runtime?.services?.hostPlayback?.('pause', media) === true;
      } catch { /* paused below */ }
      if (!claimed) media.pause();
    }
    if (!others.length) return 0;
    answer = others.length;
  }
  // The background judges that start as it judged this moment, so a frame behind, a silent tab or a setting turned off
  // since leads to nothing. Muted, short, live and synthetic starts keep it waiting.
  const waiting = memory.waiting = new AbortController();
  for (const root of roots) {
    root.addEventListener('playing', event => {
      if (!event.isTrusted || document.visibilityState !== 'visible' || !sounds(event.target) || !lasts(event.target)) return;
      waiting.abort();
      chrome.runtime.sendMessage({ action: context.reask }).catch(() => {});
    }, { capture: true, signal: waiting.signal });
  }
  return answer;
}

/** What `scripting.executeScript` passes {@link frameMedia} for `task`, answering until `until` (`Date.now()`). */
export const frameMediaArgs = (task: FrameMediaTask, until: number): Parameters<typeof frameMedia> => [task, {
  minSeconds: 10,
  runtimeKey: ISOLATED_RUNTIME_KEY,
  theaterVideo: THEATER_VIDEO_SELECTOR,
  memoryKey: 'theater-everywhere.pause-other-tabs',
  reask: PAUSE_OTHER_TABS_ACTION,
  until
}];

/** The part of `chrome.tabs.Tab` the decision reads. */
export interface TabSnapshot {
  id?: number;
  audible?: boolean;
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
  /** Runs {@link frameMedia} for `task` in every frame of the tab, answering until `until`; the frames' answers. */
  inFrames(tabId: number, task: FrameMediaTask, until: number): Promise<unknown[]>;
}

export interface PauseOtherTabs {
  /**
   * The tab became audible (`tabs.onUpdated`), or long media started with sound in one of its frames where the feature
   * acted ({@link PAUSE_OTHER_TABS_ACTION}). Resolves once the other tabs were asked to pause, or nothing was done.
   */
  tabPlays(tabId: number): Promise<void>;
}

const unmuted = (tab: TabSnapshot) => !tab.mutedInfo?.muted;

/**
 * The background's single owner of the decision. Reports run one after another, so two tabs starting at nearly the
 * same time are judged in the order the browser reported them, each against the front tab of its own moment. A tab's
 * frames get {@link FRAME_ANSWER_MS} to answer, so one tab that cannot run code holds up no other.
 */
export function createPauseOtherTabs(host: PauseOtherTabsHost): PauseOtherTabs {
  let queue: Promise<unknown> = Promise.resolve();
  // A frame asking again may run before the browser reports its tab audible; that report is judged on its own.
  const inFront = async (tabId: number) => {
    const front = await host.frontTab();
    return front?.id === tabId && front.audible === true && unmuted(front);
  };
  const ask = (tabId: number, task: FrameMediaTask) => new Promise<unknown[]>(resolve => {
    const timer = setTimeout(() => resolve([]), FRAME_ANSWER_MS);
    // A tab closed or navigated since it was listed has no frame left to answer.
    host.inFrames(tabId, task, Date.now() + FRAME_ANSWER_MS).then(resolve, () => resolve([])).finally(() => clearTimeout(timer));
  });

  async function decide(tabId: number): Promise<void> {
    if (!await host.enabled() || !await inFront(tabId)) return;
    if (!(await ask(tabId, 'leads')).includes(true)) return;
    // The page answered later: the setting or the tab in front may have changed meanwhile.
    if (!await host.enabled() || !await inFront(tabId)) return;
    const others = (await host.audibleTabs()).filter(tab => tab.id !== undefined && tab.id !== tabId && unmuted(tab));
    await Promise.all(others.map(tab => ask(tab.id!, 'pause')));
  }

  return {
    tabPlays(tabId) {
      const result = queue.then(() => decide(tabId));
      queue = result.catch(() => {});
      return result;
    }
  };
}
