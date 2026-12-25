import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';

import type { Page } from 'playwright';

import { sharedEngineBrowsers } from '../../test-utils/engine-browsers';
import { bootPlayer, enterTheater } from '../../test-utils/player-boot';
import { testEngines } from '../../test-utils/test-engines';
import { vodVideoFixture } from '../../test-utils/video-fixtures';

const browsers = sharedEngineBrowsers();
// Track objects recorded on a signed-in watch page. Fixture evidence, not an installed-extension pass.
const recorded = JSON.parse(readFileSync(new URL('../../../test/host-fixtures/netflix-watch-player.json', import.meta.url), 'utf8')) as {
  movieId: string;
  api: { timedTextTrackList: Array<{ trackId: string }> };
};
const OFF = 'T:2:1;1;NONE;0;1;0;0;';
const ENGLISH = 'T:2:1;1;en;0;0;0;0;';
const SPAIN = 'T:2:0;1;es-ES;0;0;0;0;';
const POLISH = 'T:2:0;1;pl;0;0;0;0;';

const watchPage = vodVideoFixture({ title: 'Film', pageTitle: 'Netflix' })
  .replace('<video id="player"', '<div class="watch-video"><div data-uia="player"><div id="session"><video id="player"')
  .replace('</video>', '</video></div><div class="player-timedtext"><div class="player-timedtext-text-container"><span>Native cue</span></div></div></div></div>');

/**
 * Cadmium's session: selection by object identity. `writes` records every selection TME makes,
 * `pick` is Netflix's own menu, and `refuse` ignores a language but still takes Off, as the MAIN world allows.
 */
const fakeNetflix = (selected: string | null) => `(() => {
  const tracks = ${JSON.stringify(recorded.api.timedTextTrackList)};
  const find = id => tracks.find(track => track.trackId === id) ?? null;
  let selected = find(${JSON.stringify(selected)});
  let movieId = ${recorded.movieId};
  let ready = true, refuse = false;
  const writes = [];
  const repaint = () => document.querySelector('[data-uia="player"]').append(document.createElement('i'));
  const session = {
    getMovieId: () => movieId, getElement: () => document.getElementById('session'), isReady: () => ready,
    getTimedTextTrackList: () => tracks, getTimedTextTrack: () => selected,
    setTimedTextTrack(track) { if (!tracks.includes(track)) throw new Error('unknown track'); writes.push(track.trackId); if (!refuse || track.isNoneTrack) selected = track; }
  };
  window.netflix = { appContext: { state: { playerApp: { getAPI: () => ({
    videoPlayer: { getAllPlayerSessionIds: () => ['watch'], getVideoPlayerBySessionId: () => session },
    getVideoMetadataByVideoId: () => ({ getTitle: () => 'Film' })
  }) } } } };
  window.__netflix = { writes, pick(id) { selected = find(id); repaint(); }, play(id, track) { movieId = id; selected = find(track); repaint(); },
    ready(value) { ready = value; repaint(); }, refuse() { refuse = true; } };
})()`;

type Host = { writes: string[]; pick(id: string): void; play(movieId: number, trackId: string): void; ready(value: boolean): void; refuse(): void };
const host = (page: Page, action: (host: Host) => void) => page.evaluate(`(${action})(window.__netflix)`);
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __netflix: Host }).__netflix.writes);
/** Chooses in Netflix's own menu and waits until the MAIN world published it. */
const pickInNetflix = async (page: Page, id: string) => {
  await page.evaluate(id => (window as unknown as { __netflix: Host }).__netflix.pick(id), id);
  await page.waitForFunction(id => JSON.parse(document.getElementById('theater-everywhere-netflix-snapshot')?.textContent || '{}').selectedTrackId === id, id);
};

async function open(t: TestContext, engine: 'chromium' | 'firefox', selected: string | null, prepare?: (host: Host) => void): Promise<Page> {
  const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
  await page.route('https://www.netflix.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: watchPage }));
  await page.clock.install();
  await page.goto(`https://www.netflix.com/watch/${recorded.movieId}`);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  await page.evaluate(fakeNetflix(selected));
  if (prepare) await host(page, prepare);
  await bootPlayer(page, { mainWorld: true });
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-theater-everywhere-entry-shortcuts'));
  await enterTheater(page);
  return page;
}

/** Waits for the menu to list the tracks with exactly `checked` checked, and the CC button to agree. */
const menuShows = (page: Page, checked: string) => page.waitForFunction(checked => {
  const root = document.getElementById('theater-everywhere-ui')?.shadowRoot;
  const items = Array.from(root?.querySelectorAll('.theater-cc-menu-item') ?? []);
  const active = items.filter(item => item.classList.contains('active')).map(item => item.textContent?.replace(/[\s✓]+$/, '').trim());
  return items.length > 2 && active.length === 1 && active[0] === checked
    && root?.querySelector('.cc-btn')?.classList.contains('active') === (checked !== 'Off');
}, checked, { timeout: 10_000 });
const overlayCue = (page: Page) => page.evaluate(() => document.getElementById('theater-everywhere-ui')!.shadowRoot!.querySelector('.theater-caption-overlay-text')?.textContent ?? '');
async function choose(page: Page, label: string): Promise<void> {
  await page.mouse.move(320, 240);
  await page.mouse.move(640, 700);
  await page.locator('.cc-btn').click();
  await page.locator('.theater-cc-menu-item').filter({ hasText: label }).first().click();
}
async function leaveTheater(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.locator('.theater-controls-wrapper').waitFor({ state: 'detached' });
  // The theater key ignores presses for 200 ms after a toggle.
  await page.clock.runFor(300);
}

describe('Netflix subtitle selection in the TME menu', () => {
  for (const engine of testEngines()) {
    it(`opens on the track Netflix shows, leaves Netflix drawing it, and follows later choices, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, ENGLISH);
      await menuShows(page, 'angielski');
      assert.deepEqual(await writes(page), [], 'showing Netflix\'s choice writes nothing to Netflix');
      assert.equal(await overlayCue(page), '', 'Netflix draws the cue; TME adds none of its own');

      await choose(page, 'polski');
      await menuShows(page, 'polski');
      await leaveTheater(page);
      assert.deepEqual(await writes(page), [POLISH], 'one write per choice, and leaving theater keeps it');
    });

    it(`reads a choice made in Netflix's own menu on the next entry, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, OFF);
      await menuShows(page, 'Off');
      await leaveTheater(page);
      await pickInNetflix(page, POLISH);
      await enterTheater(page);
      await menuShows(page, 'polski');
      await leaveTheater(page);
      await pickInNetflix(page, OFF);
      await enterTheater(page);
      await menuShows(page, 'Off');
      assert.deepEqual(await writes(page), [], 'both are only shown');
    });

    it(`leaves the subtitles on when Netflix would refuse to select them again, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, ENGLISH, host => host.refuse());
      await menuShows(page, 'angielski');
      assert.deepEqual(await writes(page), []);
    });

    it(`does not turn subtitles off when the list goes away and returns, but does for the viewer's Off, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, ENGLISH);
      await menuShows(page, 'angielski');
      await host(page, host => host.ready(false));
      await page.waitForFunction(() => !document.getElementById('theater-everywhere-ui')?.shadowRoot?.querySelector('.cc-btn')?.classList.contains('active'));
      await host(page, host => host.ready(true));
      await menuShows(page, 'angielski');
      assert.deepEqual(await writes(page), [], 'Netflix kept its own selection throughout');
      await choose(page, 'Off');
      await menuShows(page, 'Off');
      assert.deepEqual(await writes(page), [OFF]);
    });

    it(`follows Netflix's selection when the next titles load in the same video in theater, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, SPAIN);
      await menuShows(page, 'hiszpański (Hiszpania)');
      const nextTitle = (id: number, track: string) => page.evaluate(`(() => {
        history.pushState({}, '', '/watch/${id}');
        for (const type of ['emptied', 'loadstart']) document.querySelector('video').dispatchEvent(new Event(type));
        window.__netflix.play(${id}, '${track}');
      })()`);
      // The list also has Spanish (Latin America), first.
      await nextTitle(80000002, SPAIN);
      await menuShows(page, 'hiszpański (Hiszpania)');
      await nextTitle(80000003, OFF);
      await menuShows(page, 'Off');
      await nextTitle(80000004, ENGLISH);
      await menuShows(page, 'angielski');
      assert.deepEqual(await writes(page), [], 'no title change writes to Netflix, Off included');
    });

    it(`turns the variant Netflix showed back on after Off, writing once per change, in ${engine}`, { timeout: 60_000 }, async t => {
      // The list also has Spanish (Latin America), first.
      const page = await open(t, engine, SPAIN);
      await menuShows(page, 'hiszpański (Hiszpania)');
      await page.keyboard.press('c');
      await menuShows(page, 'Off');
      await page.keyboard.press('c');
      await menuShows(page, 'hiszpański (Hiszpania)');
      assert.deepEqual(await writes(page), [OFF, SPAIN]);

      // Turned back on in Netflix's own menu meanwhile: there is nothing left to change.
      await choose(page, 'Off');
      await menuShows(page, 'Off');
      await pickInNetflix(page, SPAIN);
      await page.keyboard.press('c');
      await menuShows(page, 'hiszpański (Hiszpania)');
      assert.deepEqual(await writes(page), [OFF, SPAIN, OFF]);
    });

    it(`does not show the previous title's track while the next one loads, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, OFF);
      await menuShows(page, 'Off');
      await leaveTheater(page);
      await pickInNetflix(page, POLISH);
      // The address moves first; the session still belongs to the previous title.
      await page.evaluate(() => history.pushState({}, '', '/watch/80000002'));
      await enterTheater(page);
      await host(page, host => host.play(80000002, 'T:2:1;1;en;0;0;0;0;'));
      await menuShows(page, 'angielski');
      assert.deepEqual(await writes(page), [], 'the previous title\'s track is never applied to this one');
    });
  }
});
