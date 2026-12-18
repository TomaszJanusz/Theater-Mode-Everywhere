import assert from 'node:assert/strict';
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

const html = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
// A call's audio: a live stream, such as a peer connection's, played by an element.
const CALL = '<audio id="call"></audio><script>document.getElementById("call").srcObject = new AudioContext().createMediaStreamDestination().stream;</script>';
// Everything loops, so nothing stops by itself while the test runs.
const PAGES: Record<string, string> = {
  // The first tab: a long track, a short sound such as a notification, and a call.
  'first.test': html(`<audio id="lead" loop src="/long.wav"></audio><audio id="chime" loop src="/short.wav"></audio>${CALL}`),
  // The second tab, with media of every kind the decision tells apart.
  'second.test': html(`<video id="provider" data-theater-everywhere loop src="/long.wav"></video><video id="native" loop src="/long.wav"></video>
    <audio id="music" loop src="/long.wav"></audio><audio id="muted" loop muted src="/long.wav"></audio>
    <audio id="quiet" loop src="/long.wav"></audio><video id="pip" loop src="/long.wav"></video>${CALL}
    <div id="host"></div><iframe src="http://frame.test/"></iframe>
    <script>
      document.getElementById('quiet').volume = 0;
      document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<audio id="shadowed" loop src="/long.wav"></audio>';
      // Picture-in-picture as Chromium reports it; the element keeps playing there.
      Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, get: () => document.getElementById('pip') });
      // The runtime the content script lends. Like YouTube's, the provider acts on the video in theater mode whatever
      // it is asked about, so only that video may be handed to it.
      window.__hooked = [];
      window[Symbol.for(${JSON.stringify(ISOLATED_RUNTIME_KEY)})] = { services: { hostPlayback(action, video) {
        window.__hooked.push(action + ' ' + video.id);
        document.getElementById('provider').pause();
        return true;
      } } };
    </script>`),
  'frame.test': html('<audio id="framed" loop src="/long.wav"></audio>')
};

// Every media element of a frame, open shadow roots included.
const MEDIA = '(() => { const roots = [document], media = []; for (const root of roots) for (const node of root.querySelectorAll("*")) {'
  + ' if (node.shadowRoot) roots.push(node.shadowRoot); if (node instanceof HTMLMediaElement) media.push(node); } return media; })()';

/** Plays the media of every frame, or only those named, and resolves once each is playing. */
const play = (tab: Page, ids?: string[]) => Promise.all(tab.frames().map(frame => frame.evaluate(
  `Promise.all(${MEDIA}.filter(media => ${JSON.stringify(ids ?? null)}?.includes(media.id) ?? true).map(media => media.play()))`)));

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
    if (url.pathname.endsWith('.wav')) return route.fulfill({ contentType: 'audio/wav', body: url.pathname === '/long.wav' ? long : short });
    return route.fulfill({ contentType: 'text/html', body: PAGES[url.hostname] });
  });
}

async function open(context: BrowserContext, host: string): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto(`http://${host}/`);
  return tab;
}

describe('pause other tabs', () => {
  for (const engine of testEngines()) {
    it(`the tab in front starting to play pauses media with sound in the others, and nothing resumes, in ${engine}`, { timeout: 60_000 }, async t => {
      const context = await browsers[engine].newContext(t);
      await servePages(context);
      const first = await open(context, 'first.test');
      const second = await open(context, 'second.test');
      // The first tab's frame asks the background again through the runtime; the test records it and answers below.
      await installChromeStub(first, {});
      await first.evaluate('window.__reasked = []; chrome.runtime.sendMessage = message => (window.__reasked.push(message.action), Promise.resolve())');
      await play(second);
      await play(first, ['chime']);

      // The production decision over the two pages as tabs 1 and 2; the page code runs in every frame, as injected.
      const tabs = new Map([[1, first], [2, second]]);
      let enabled = false, inFront = 1;
      const asked: string[] = [];
      const otherTabs = createPauseOtherTabs({
        enabled: async () => enabled,
        frontTab: async () => ({ id: inFront }),
        audibleTabs: async () => [...tabs.keys()].map(id => ({ id })),
        inFrames: (tabId: number, task: FrameMediaTask) => {
          asked.push(`${task} ${tabId}`);
          const args = frameMediaArgs(task).map(value => JSON.stringify(value)).join(', ');
          return Promise.all(tabs.get(tabId)!.frames().map(frame => frame.evaluate(`(${frameMedia.toString()})(${args})`)));
        }
      });
      const reasked = () => first.evaluate('window.__reasked.splice(0)');
      const allPlaying: MediaStates = {
        provider: 'playing', native: 'playing', music: 'playing', muted: 'playing', quiet: 'playing', pip: 'playing',
        call: 'playing', shadowed: 'playing', framed: 'playing'
      };

      // Off: the tab in front starting asks no page anything.
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), []);
      enabled = true;
      // The tab behind starting to play pauses nothing.
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), []);
      // The tab in front plays a call, then a long track while hidden, then muted: none of them leads.
      await first.evaluate('document.getElementById("chime").pause()');
      await play(first, ['call']);
      await otherTabs.tabPlays(1);
      await play(first, ['lead']);
      await first.evaluate('Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })');
      await otherTabs.tabPlays(1);
      await first.evaluate('delete document.visibilityState; document.getElementById("lead").muted = true');
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'leads 1', 'leads 1']);
      assert.deepEqual(await states(second), allPlaying);

      // The long track with sound: media with sound in the other tab pauses, in a shadow root and a frame too; muted,
      // silent, picture-in-picture and call media keep playing. The video in theater mode pauses through its provider.
      await first.evaluate('document.getElementById("lead").muted = false');
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'pause 2']);
      const pausedBehind = { ...allPlaying, provider: 'paused', native: 'paused', music: 'paused', shadowed: 'paused', framed: 'paused' } as const;
      assert.deepEqual(await states(second), pausedBehind);
      assert.deepEqual(await second.evaluate('window.__hooked'), ['pause provider']);
      assert.deepEqual(await states(first), { lead: 'playing', chime: 'paused', call: 'playing' });

      // The user plays the music behind again; a quiet passage in the same track makes the first tab audible again,
      // and the track that already led pauses nothing.
      await play(second, ['music']);
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1']);
      assert.equal((await states(second)).music, 'playing');

      // Restarted, it leads again. Then a short sound alone starts the tab, and the long track follows while the tab
      // is still audible: the frame asks once more when the track starts, and the music behind pauses.
      await first.evaluate('document.getElementById("lead").pause()');
      await play(first, ['lead']);
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'pause 2']);
      await play(second, ['music']);
      await first.evaluate('document.getElementById("lead").pause()');
      await play(first, ['chime']);
      await otherTabs.tabPlays(1);
      // Another short sound starting asks nothing; the long track does.
      await first.evaluate('document.getElementById("chime").pause()');
      await play(first, ['chime']);
      assert.deepEqual(await reasked(), []);
      await play(first, ['lead']);
      assert.deepEqual(await reasked(), ['pause-other-tabs']);
      await otherTabs.tabPlays(1);
      assert.deepEqual(asked.splice(0), ['leads 1', 'leads 1', 'pause 2']);
      assert.deepEqual(await states(second), pausedBehind);
      // It asked once: the track starting again asks nothing.
      await first.evaluate('document.getElementById("lead").pause()');
      await play(first, ['lead']);
      assert.deepEqual(await reasked(), []);

      // The first tab stopping resumes nothing. The user brings the second tab forward and plays: now the first pauses,
      // except its call.
      await first.evaluate('document.getElementById("lead").pause()');
      inFront = 2;
      await play(second, ['music']);
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), ['leads 2', 'pause 1']);
      assert.deepEqual(await states(first), { lead: 'paused', chime: 'paused', call: 'playing' });
      assert.equal((await states(second)).provider, 'paused', 'still paused: nothing resumes');

      // Turned off, a start in front pauses nothing: both tabs play.
      enabled = false;
      await play(first, ['lead']);
      await play(second, ['provider']);
      await otherTabs.tabPlays(2);
      assert.deepEqual(asked.splice(0), []);
      assert.equal((await states(first)).lead, 'playing');
    });
  }
});
