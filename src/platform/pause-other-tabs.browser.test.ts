import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import type { BrowserContext, Page } from 'playwright';

import { installChromeStub } from '../test-utils/chrome-stub';
import { sharedEngineBrowsers } from '../test-utils/engine-browsers';
import { testEngines } from '../test-utils/test-engines';

import { createPauseOtherTabs, frameMedia, frameMediaArgs, ISOLATED_RUNTIME_KEY, type FrameMediaTask } from './pause-other-tabs';

const browsers = sharedEngineBrowsers();

/** A 440 Hz tone of `seconds`, 8 kHz mono: browsers report a tab playing silence as not audible. */
function wav(seconds: number): Buffer {
  const samples = 8000 * seconds;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + samples, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24); header.writeUInt32LE(8000, 28); header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write('data', 36); header.writeUInt32LE(samples, 40);
  return Buffer.concat([header, Buffer.from(Array.from({ length: samples }, (_, i) => 128 + Math.round(32 * Math.sin(2 * Math.PI * 440 * i / 8000))))]);
}

/** A two-second video without an audio track. */
const VIDEO = readFileSync(new URL('../../test/fixtures/vod.webm', import.meta.url));

const html = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
// A call's audio: a live stream, such as a peer connection's, played by an element.
const CALL = '<audio id="call"></audio><script>document.getElementById("call").srcObject = new AudioContext().createMediaStreamDestination().stream;</script>';
// Everything loops, so nothing stops by itself while the test runs.
const PAGES: Record<string, string> = {
  // The first tab: a long track, a short sound such as a notification, a muted long track and a call.
  'first.test': html(`<audio id="lead" loop src="/long.wav"></audio><audio id="chime" loop src="/short.wav"></audio>
    <audio id="hushed" loop muted src="/long.wav"></audio>${CALL}`),
  // The second tab, with media of every kind the decision tells apart.
  'second.test': html(`<video id="provider" data-theater-everywhere loop src="/long.wav"></video><video id="native" loop src="/long.wav"></video>
    <audio id="music" loop src="/long.wav"></audio><audio id="muted" loop muted src="/long.wav"></audio>
    <audio id="quiet" loop src="/long.wav"></audio><video id="silent" loop src="/video.webm"></video>${CALL}
    <div id="host"></div><iframe src="http://frame.test/"></iframe><iframe id="relay" srcdoc="<audio id=relayed></audio>"></iframe>
    <script>
      document.getElementById('quiet').volume = 0;
      // An open shadow root, which also holds the video the test puts in picture-in-picture.
      document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<audio id="shadowed" loop src="/long.wav"></audio>'
        + '<video id="pip" loop src="/video.webm"></video>';
      // A call relayed into a frame of the page: its stream comes from this frame's realm.
      addEventListener('load', () => {
        document.getElementById('relay').contentDocument.getElementById('relayed').srcObject = new AudioContext().createMediaStreamDestination().stream;
      });
      // The runtime the content script lends. Like YouTube's, the provider acts on the video in theater mode whatever
      // it is asked about, so only that video may be handed to it.
      window.__hooked = [];
      window[Symbol.for(${JSON.stringify(ISOLATED_RUNTIME_KEY)})] = { services: { hostPlayback(action, video) {
        window.__hooked.push(action + ' ' + video.id);
        document.getElementById('provider').pause();
        return true;
      } } };
    </script>`),
  'frame.test': html('<audio id="framed" loop src="/long.wav"></audio>'),
  'held.test': html('<audio id="held" loop src="/long.wav"></audio>')
};

// Every media element of a frame, open shadow roots included.
const MEDIA = '(() => { const roots = [document], media = []; for (const root of roots) for (const node of root.querySelectorAll("*")) {'
  + ' if (node.shadowRoot) roots.push(node.shadowRoot); if (node instanceof HTMLMediaElement) media.push(node); } return media; })()';

/** Plays the media of every frame, or only those named, and resolves once each is playing. */
const play = (tab: Page, ids?: string[]) => Promise.all(tab.frames().map(frame => frame.evaluate(
  `Promise.all(${MEDIA}.filter(media => ${JSON.stringify(ids ?? null)}?.includes(media.id) ?? true).map(media => media.play()))`)));

/** Pauses the named media of the top frame and plays it again: it starts anew. */
const restart = (tab: Page, id: string) => tab.evaluate(`(media => { media.pause(); return media.play(); })(document.getElementById(${JSON.stringify(id)}))`);

type MediaStates = Record<string, 'playing' | 'paused'>;

/** Which media of the tab play and which are paused, by id. */
async function states(tab: Page): Promise<MediaStates> {
  const frames = await Promise.all(tab.frames().map(frame => frame.evaluate(
    `Object.fromEntries(${MEDIA}.map(media => [media.id, media.paused ? 'paused' : 'playing']))`) as Promise<MediaStates>));
  return Object.assign({}, ...frames) as MediaStates;
}

/** Serves {@link PAGES} and their media to every tab of the context. */
async function servePages(context: BrowserContext): Promise<void> {
  const long = wav(12), short = wav(2);
  await context.route(/^http:\/\/[a-z]+\.test\//, route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/video.webm') return route.fulfill({ contentType: 'video/webm', body: VIDEO });
    if (url.pathname.endsWith('.wav')) return route.fulfill({ contentType: 'audio/wav', body: url.pathname === '/long.wav' ? long : short });
    return route.fulfill({ contentType: 'text/html', body: PAGES[url.hostname] });
  });
}

async function open(context: BrowserContext, host: string): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto(`http://${host}/`);
  return tab;
}

/** Records what the tab's top frame asks the background through the runtime; {@link reasked} reads it. */
async function recordReasks(tab: Page): Promise<void> {
  await installChromeStub(tab, {});
  await tab.evaluate('window.__reasked = []; chrome.runtime.sendMessage = message => (window.__reasked.push(message.action), Promise.resolve())');
}
const reasked = (tab: Page) => tab.evaluate('window.__reasked.splice(0)');

/** Runs the page code in every frame of the tab, as `scripting.executeScript` injects it. */
function inFrames(tab: Page, task: FrameMediaTask, until: number): Promise<unknown[]> {
  const args = frameMediaArgs(task, until).map(value => JSON.stringify(value)).join(', ');
  // tsx wraps the nested functions in `__name`, which the page lacks; the packaged copy has no such helper.
  return Promise.all(tab.frames().map(frame => frame.evaluate(`(() => { const __name = fn => fn; return (${frameMedia.toString()})(${args}); })()`)));
}

describe('pause other tabs', () => {
  for (const engine of testEngines()) {
    it(`the tab in front starting to play pauses media with sound in the others, and nothing resumes, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await browsers[engine].newContext(t);
      await servePages(context);
      const first = await open(context, 'first.test');
      const second = await open(context, 'second.test');
      for (const tab of [first, second]) await recordReasks(tab);
      await play(second);
      // Firefox offers pages no picture-in-picture; there the video has no sound to pause anyway.
      if (engine === 'chromium') await second.evaluate('document.getElementById("host").shadowRoot.getElementById("pip").requestPictureInPicture().then(() => {})');
      await play(first, ['chime']);

      // The production decision over the two pages as tabs 1 and 2.
      const tabs = new Map([[1, first], [2, second]]);
      let enabled = false, inFront = 1, audibleFront = true;
      const asked: string[] = [];
      const otherTabs = createPauseOtherTabs({
        enabled: async () => enabled,
        frontTab: async () => ({ id: inFront, audible: audibleFront }),
        audibleTabs: async () => [...tabs.keys()].map(id => ({ id })),
        inFrames: (tabId: number, task: FrameMediaTask, until: number) => {
          asked.push(`${task} ${tabId}`);
          return inFrames(tabs.get(tabId)!, task, until);
        }
      });
      const allPlaying: MediaStates = {
        provider: 'playing', native: 'playing', music: 'playing', muted: 'playing', quiet: 'playing', silent: 'playing',
        call: 'playing', shadowed: 'playing', pip: 'playing', framed: 'playing', relayed: 'playing'
      };

      // Off: the tab in front starting asks no page anything.
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), []);
      enabled = true;
      // The tab behind starting to play pauses nothing.
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), []);
      // The short sound alone leads nothing, and the frame waits for long media to start.
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1']);
      assert.deepEqual(await states(second), allPlaying);

      // A page's own event, a muted long track, a call and the short sound again start nothing; nor does the long
      // track while the page is hidden.
      await first.evaluate('document.body.dispatchEvent(new Event("playing"))');
      await play(first, ['hushed', 'call']);
      await restart(first, 'chime');
      await first.evaluate('Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })');
      await play(first, ['lead']);
      await first.evaluate('delete document.visibilityState; document.getElementById("lead").pause()');
      assert.deepEqual(await reasked(first), []);
      // The long track starts while the browser reports the tab silent, as after a silent video: the frame asks, and
      // the background, judging the silent tab, asks no page anything.
      audibleFront = false;
      await play(first, ['lead']);
      assert.deepEqual(await reasked(first), ['pause-other-tabs']);
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), []);
      // It asked once.
      await restart(first, 'lead');
      assert.deepEqual(await reasked(first), []);

      // The browser reports the sound: media with sound in the other tab pauses, in a shadow root and a frame too.
      // Muted, silent, picture-in-picture and call media keep playing; the video in theater mode pauses through its
      // provider. Chromium does not tell a video without an audio track; Firefox does.
      audibleFront = true;
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'pause 2']);
      const pausedBehind: MediaStates = {
        ...allPlaying, provider: 'paused', native: 'paused', music: 'paused', shadowed: 'paused', framed: 'paused',
        silent: engine === 'firefox' ? 'playing' : 'paused'
      };
      assert.deepEqual(await states(second), pausedBehind);
      assert.deepEqual(await second.evaluate('window.__hooked'), ['pause provider']);
      assert.deepEqual(await states(first), { lead: 'playing', chime: 'playing', hushed: 'playing', call: 'playing' });

      // The user plays the music behind again in its own window: the frame asks, but the tab is not in front. A quiet
      // passage in the track in front makes that tab audible again, and the track that already led pauses nothing.
      await play(second, ['music']);
      assert.deepEqual(await reasked(second), ['pause-other-tabs']);
      await otherTabs.tabPlays(2);
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1']);
      assert.equal((await states(second)).music, 'playing');

      // Restarted, it leads again.
      await restart(first, 'lead');
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'pause 2']);
      assert.equal((await states(second)).music, 'paused');

      // The user returns to the second tab and plays the music within the seconds the browser still reports the tab
      // audible, so it reports no new start: the frame paused before asks. The first tab pauses, except its call and
      // muted track, and what the second tab paused before stays paused.
      inFront = 2;
      await play(second, ['music']);
      assert.deepEqual(await reasked(second), ['pause-other-tabs']);
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), ['leads 2', 'pause 1']);
      assert.deepEqual(await states(first), { lead: 'paused', chime: 'paused', hushed: 'playing', call: 'playing' });
      assert.equal((await states(second)).provider, 'paused', 'still paused: nothing resumes');

      // Turned off, a start pauses nothing: both tabs play.
      enabled = false;
      await play(first, ['lead']);
      await otherTabs.tabPlays(1);
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), []);
      assert.equal((await states(first)).lead, 'playing');
      assert.equal((await states(second)).music, 'playing');
    });

    it(`a tab held by a dialog holds up no decision, and pauses nothing once released, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await browsers[engine].newContext(t);
      await servePages(context);
      const first = await open(context, 'first.test');
      const second = await open(context, 'second.test');
      const held = await open(context, 'held.test');
      await play(second, ['music']);
      await play(held);
      await play(first, ['lead']);
      // An alert left open keeps the tab from running any code, as a paused debugger would.
      const shown = held.waitForEvent('dialog');
      const alerting = held.evaluate('alert("held")');
      const dialog = await shown;

      const tabs = new Map([[1, first], [2, second], [3, held]]);
      const answers: Array<Promise<unknown[]>> = [];
      const otherTabs = createPauseOtherTabs({
        enabled: async () => true,
        frontTab: async () => ({ id: 1, audible: true }),
        audibleTabs: async () => [{ id: 2 }, { id: 3 }],
        inFrames: (tabId: number, task: FrameMediaTask, until: number) => {
          const answer = inFrames(tabs.get(tabId)!, task, until);
          answers.push(answer);
          return answer;
        }
      });
      await otherTabs.tabPlays(1);
      assert.equal((await states(second)).music, 'paused');
      // Released, the held tab runs what it was sent after the decision stopped waiting for it: it pauses nothing.
      await dialog.dismiss();
      await alerting;
      assert.equal(answers.length, 3);
      assert.deepEqual(await answers[2], [false]);
      assert.equal((await states(held)).held, 'playing');
    });
  }
});
