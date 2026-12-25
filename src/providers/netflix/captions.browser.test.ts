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
const POLISH = 'T:2:0;1;pl;0;0;0;0;';

const watchPage = vodVideoFixture({ title: 'Film', pageTitle: 'Netflix' })
  .replace('<video id="player"', '<div class="watch-video"><div data-uia="player"><div id="session"><video id="player"')
  .replace('</video>', '</video></div><div class="player-timedtext"><div class="player-timedtext-text-container"><span>Native cue</span></div></div></div></div>');

/** Cadmium's session: selection by object identity. `pick` is Netflix's own menu, which repaints when a track is chosen. */
const fakeNetflix = (selected: string | null) => `(() => {
  const tracks = ${JSON.stringify(recorded.api.timedTextTrackList)};
  const find = id => tracks.find(track => track.trackId === id) ?? null;
  let selected = find(${JSON.stringify(selected)});
  let movieId = ${recorded.movieId};
  const writes = [];
  const repaint = () => document.querySelector('[data-uia="player"]').append(document.createElement('i'));
  const session = {
    getMovieId: () => movieId, getElement: () => document.getElementById('session'), isReady: () => true,
    getTimedTextTrackList: () => tracks, getTimedTextTrack: () => selected,
    setTimedTextTrack(track) { if (!tracks.includes(track)) throw new Error('unknown track'); selected = track; writes.push(track.trackId); }
  };
  window.netflix = { appContext: { state: { playerApp: { getAPI: () => ({
    videoPlayer: { getAllPlayerSessionIds: () => ['watch'], getVideoPlayerBySessionId: () => session },
    getVideoMetadataByVideoId: () => ({ getTitle: () => 'Film' })
  }) } } } };
  window.__netflix = { writes, pick(id) { selected = find(id); repaint(); }, play(id, track) { movieId = id; selected = find(track); repaint(); } };
})()`;

type Host = { writes: string[]; pick(id: string): void; play(movieId: number, trackId: string): void };
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __netflix: Host }).__netflix.writes);
/** Chooses in Netflix's own menu and waits until the MAIN world published it. */
const pickInNetflix = async (page: Page, id: string) => {
  await page.evaluate(id => (window as unknown as { __netflix: Host }).__netflix.pick(id), id);
  await page.waitForFunction(id => JSON.parse(document.getElementById('theater-everywhere-netflix-snapshot')?.textContent || '{}').selectedTrackId === id, id);
};

async function open(t: TestContext, engine: 'chromium' | 'firefox', selected: string | null): Promise<Page> {
  const page = await (await browsers[engine].newContext(t, { viewport: { width: 1280, height: 720 } })).newPage();
  await page.route('https://www.netflix.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: watchPage }));
  await page.clock.install();
  await page.goto(`https://www.netflix.com/watch/${recorded.movieId}`);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  await page.evaluate(fakeNetflix(selected));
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
      assert.deepEqual((await writes(page)).filter(id => id !== ENGLISH), [], 'opening the menu never changes Netflix\'s choice');
      assert.equal(await overlayCue(page), '', 'Netflix draws the cue; TME adds none of its own');

      await page.mouse.move(320, 240);
      await page.mouse.move(640, 700);
      await page.locator('.cc-btn').click();
      await page.locator('.theater-cc-menu-item').filter({ hasText: 'polski' }).first().click();
      await menuShows(page, 'polski');
      assert.equal((await writes(page)).at(-1), POLISH);
      await leaveTheater(page);
      assert.equal((await writes(page)).at(-1), POLISH, 'leaving theater keeps the choice');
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
      assert.deepEqual((await writes(page)).filter(id => id !== POLISH), [], 'Off is only shown, never written');
    });

    it(`does not show the previous title's track while the next one loads, in ${engine}`, { timeout: 60_000 }, async t => {
      const page = await open(t, engine, OFF);
      await menuShows(page, 'Off');
      await leaveTheater(page);
      await pickInNetflix(page, POLISH);
      // The address moves first; the session still belongs to the previous title.
      await page.evaluate(() => history.pushState({}, '', '/watch/80000002'));
      await enterTheater(page);
      await page.evaluate(() => { (window as unknown as { __netflix: Host }).__netflix.play(80000002, 'T:2:1;1;en;0;0;0;0;'); });
      await menuShows(page, 'angielski');
      assert.deepEqual((await writes(page)).filter(id => id !== ENGLISH), [], 'the previous title\'s track is never applied to this one');
    });
  }
});
