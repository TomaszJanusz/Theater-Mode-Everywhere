import assert from 'node:assert/strict';
import { it, mock } from 'node:test';

import { exposeProviderRuntime, providerRuntime } from '../providers/provider-api';

import {
  createPauseOtherTabs, FRAME_ANSWER_MS, ISOLATED_RUNTIME_KEY, type FrameMediaTask, type PauseOtherTabsHost, type TabSnapshot
} from './pause-other-tabs';
import { PAUSE_OTHERS_STORAGE_KEY, resolvePauseOtherTabs } from './pause-other-tabs-settings';

/** A browser profile the test arranges: the saved setting, the tab in front, the tabs playing sound and each page. */
function browser(initial: { enabled?: unknown; front?: number; audible?: TabSnapshot[] } = {}) {
  const state = {
    stored: { [PAUSE_OTHERS_STORAGE_KEY]: initial.enabled } as Record<string, unknown>,
    front: initial.front as number | undefined,
    mutedFront: false,
    /** The browser no longer reports the front tab audible, as when a frame asks again from a silent tab. */
    silentFront: false,
    audible: initial.audible ?? [],
    /** What each tab's frames answer `leads`; a missing tab has no frame that can run it. */
    leads: new Map<number, unknown[]>(),
    closed: new Set<number>(),
    /** Tabs that run no code, as under an open dialog: their frames never answer. */
    held: new Set<number>(),
    /** The `until` of each page call, in order. */
    untils: [] as number[],
    failAudible: false,
    calls: [] as string[],
    /** Runs while a frame of the tab answers, as a page or the user would act meanwhile. */
    whileAnswering: undefined as (() => void) | undefined
  };
  const host: PauseOtherTabsHost = {
    async enabled() { state.calls.push('enabled'); return resolvePauseOtherTabs(state.stored[PAUSE_OTHERS_STORAGE_KEY]); },
    async frontTab() {
      state.calls.push('front');
      return state.front === undefined ? undefined : { id: state.front, audible: !state.silentFront, mutedInfo: { muted: state.mutedFront } };
    },
    async audibleTabs() {
      state.calls.push('audible');
      if (state.failAudible) throw new Error('query failed');
      return state.audible;
    },
    async inFrames(tabId: number, task: FrameMediaTask, until: number) {
      state.calls.push(`${task} ${tabId}`);
      state.untils.push(until);
      state.whileAnswering?.();
      if (state.closed.has(tabId)) throw new Error(`No tab with id: ${tabId}.`);
      if (state.held.has(tabId)) return new Promise<unknown[]>(() => {});
      return task === 'leads' ? state.leads.get(tabId) ?? [] : [1];
    }
  };
  return { state, owner: createPauseOtherTabs(host) };
}

const paused = (calls: string[]) => calls.filter(call => call.startsWith('pause ')).map(call => Number(call.slice(6)));
const pageWork = (calls: string[]) => calls.filter(call => /^(leads|pause) /.test(call));

it('is off by default and while off asks no page anything', async () => {
  assert.equal(resolvePauseOtherTabs(undefined), false);
  assert.equal(resolvePauseOtherTabs('true'), false);
  assert.equal(resolvePauseOtherTabs(true), true);
  const { state, owner } = browser({ front: 1, audible: [{ id: 1 }, { id: 2 }] });
  state.leads.set(1, [true]);
  await owner.tabPlays(1);
  assert.deepEqual(state.calls, ['enabled'], 'off: the setting is the only thing read');
  state.stored[PAUSE_OTHERS_STORAGE_KEY] = false;
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls), []);
});

it('the front tab starting to play pauses every other tab playing sound, never itself or a muted tab', async () => {
  const { state, owner } = browser({
    enabled: true, front: 1,
    audible: [{ id: 1 }, { id: 2 }, { id: 3, mutedInfo: { muted: true } }, { id: 4, mutedInfo: { muted: false } }, {}]
  });
  // A page answers per frame: an iframe that plays is enough.
  state.leads.set(1, [false, true]);
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls), ['leads 1', 'pause 2', 'pause 4']);
});

it('a background tab starting to play, by itself or in an unfocused window, pauses nothing', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }] });
  state.leads.set(2, [true]);
  await owner.tabPlays(2);
  assert.deepEqual(pageWork(state.calls), [], 'the tab in front keeps playing');
  // No window was focused yet, or the focused one has no tab.
  state.front = undefined;
  await owner.tabPlays(2);
  assert.deepEqual(pageWork(state.calls), []);
});

it('a muted front tab, a hidden page, a short sound or no page answer pauses nothing', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }] });
  state.mutedFront = true;
  state.leads.set(1, [true]);
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls), [], 'the user muted the tab in front');
  state.mutedFront = false;
  // `frameMedia` answers false for a hidden page and for sounds shorter than its `minSeconds`.
  state.leads.set(1, [false, false]);
  await owner.tabPlays(1);
  // Pages the extension cannot run in (browser pages, other extensions' pages) give no answers.
  state.leads.set(1, []);
  await owner.tabPlays(1);
  state.closed.add(1);
  await owner.tabPlays(1);
  assert.deepEqual(paused(state.calls), []);
});

it('a front tab the browser no longer reports audible pauses nothing', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 2 }] });
  state.leads.set(1, [true]);
  // A frame asks again when long media starts; a silent video in a tab that played a chime earlier makes no sound.
  state.silentFront = true;
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls), []);
  // Sound follows: the browser's report is judged as usual.
  state.silentFront = false;
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls), ['leads 1', 'pause 2']);
});

it('a tab that cannot run code holds up neither the other tabs nor the next report', async t => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  t.after(() => mock.timers.reset());
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  state.leads.set(1, [true]);
  state.held.add(2);
  let asked!: () => void;
  const thirdAsked = new Promise<void>(resolve => { asked = resolve; });
  state.whileAnswering = () => { if (state.calls.at(-1) === 'pause 3') asked(); };
  const judged = owner.tabPlays(1);
  await thirdAsked;
  // Tab 3 was asked beside the held tab 2; the decision ends once tab 2's time is up.
  mock.timers.tick(FRAME_ANSWER_MS);
  await judged;
  assert.deepEqual(pageWork(state.calls), ['leads 1', 'pause 2', 'pause 3']);
  // Each frame gets the same deadline, so tab 2, reached later, does nothing.
  assert.deepEqual(state.untils, [1_000 + FRAME_ANSWER_MS, 1_000 + FRAME_ANSWER_MS, 1_000 + FRAME_ANSWER_MS]);
  // A held tab in front answers nothing either, and the next report still runs.
  state.held.add(1);
  const held = owner.tabPlays(1);
  state.whileAnswering = () => { mock.timers.tick(FRAME_ANSWER_MS); };
  await held;
  state.held.clear();
  state.whileAnswering = undefined;
  await owner.tabPlays(1);
  assert.deepEqual(pageWork(state.calls).slice(3), ['leads 1', 'leads 1', 'pause 2', 'pause 3']);
});

it('only a frame answering exactly true counts', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }] });
  for (const answer of ['true', 1, {}, [true], null, undefined]) {
    state.leads.set(1, [answer]);
    await owner.tabPlays(1);
  }
  assert.deepEqual(paused(state.calls), []);
});

it('a setting turned off or a tab switch while the page answered stops the pause', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }] });
  state.leads.set(1, [true]);
  state.whileAnswering = () => { state.stored[PAUSE_OTHERS_STORAGE_KEY] = false; };
  await owner.tabPlays(1);
  assert.deepEqual(paused(state.calls), []);
  state.stored[PAUSE_OTHERS_STORAGE_KEY] = true;
  state.whileAnswering = () => { state.front = 2; };
  await owner.tabPlays(1);
  assert.deepEqual(paused(state.calls), [], 'the user moved to tab 2 before tab 1 answered');
});

it('a tab closed since the browser listed it does not stop the others', async () => {
  const { state, owner } = browser({ enabled: true, front: 1, audible: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  state.leads.set(1, [true]);
  state.closed.add(2);
  await owner.tabPlays(1);
  assert.deepEqual(paused(state.calls), [2, 3]);
});

it('reports are judged one after another, each against the tab in front at its turn', async () => {
  const { state, owner } = browser({ enabled: true, front: 2, audible: [{ id: 1 }, { id: 2 }] });
  state.leads.set(1, [true]);
  state.leads.set(2, [true]);
  // Tab 1 was in front when it started; the user moved to tab 2, which started too, before tab 1's turn.
  const first = owner.tabPlays(1);
  const second = owner.tabPlays(2);
  await Promise.all([first, second]);
  assert.deepEqual(pageWork(state.calls), ['leads 2', 'pause 1']);
  // A failing browser query ends that report only; the next one is judged as usual.
  state.front = 1;
  state.failAudible = true;
  await assert.rejects(owner.tabPlays(1), /query failed/);
  state.failAudible = false;
  await owner.tabPlays(1);
  assert.deepEqual(paused(state.calls), [1, 2]);
});

it('names the global the content script lends its runtime under', () => {
  const page = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in page;
  page.window ??= globalThis;
  try {
    const api = { contractVersion: 1 as const, register: () => false, start() {} };
    assert.equal(exposeProviderRuntime('isolated', api), true);
    assert.equal(providerRuntime('isolated'), api);
    assert.equal((globalThis as unknown as Record<symbol, unknown>)[Symbol.for(ISOLATED_RUNTIME_KEY)], api);
  } finally {
    if (!hadWindow) delete page.window;
  }
});
