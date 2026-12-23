import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { chromium } from 'playwright';

import { bundleModules } from '../test-utils/player-boot';
import { sharedTestBrowser } from '../test-utils/test-browser';
import { skipUnlessEngine } from '../test-utils/test-engines';

const bundle = bundleModules([
  "export { createToolbar } from './ui/toolbar'; export { PlayerSession } from './core/player-session';",
  "export { objectPositionForPicture } from './ui/appearance';"
], 'DockTest');

describe('caption dock frame and cached geometry lifecycle', { skip: skipUnlessEngine('chromium') }, () => {
  const shared = sharedTestBrowser(chromium);

  it('coalesces bursts, measures media once, refreshes changed overlays, and cancels on teardown', async t => {
    const page = await (await shared.newContext(t, { viewport: { width: 900, height: 600 } })).newPage();
    await page.setContent(`<video style="width:900px;height:600px"></video>
      <div class="theater-controls-wrapper" style="width:800px;height:60px"></div>
      <div class="theater-time-slot"><span>0</span></div>
      <div class="theater-scrubber-track"><span></span></div>
      <div class="theater-service-action-host"><span class="theater-service-action-progress"></span></div>
      <div class="theater-caption-overlay visible" style="width:500px;height:40px">
        <span class="theater-caption-overlay-text" style="line-height:20px"><span class="theater-caption-word is-current">Caption</span></span>
      </div>`);
    await page.addScriptTag({ content: 'window.__name = (fn) => fn;' });
    await page.addScriptTag({ content: bundle });
    const report = await page.evaluate(async () => {
      const api = (window as unknown as { DockTest: {
        PlayerSession: new () => { rebind(element: HTMLElement): void; activate(): void };
        createToolbar(ctx: unknown): { updateCaptionDock(immediate?: boolean): void; resetCaptionDock(): void };
      } }).DockTest;
      const video = document.querySelector('video')!;
      const controls = document.querySelector('.theater-controls-wrapper') as HTMLElement & {
        _mediaFeatures: { setCaptionLineLimit(lines: number): void; readHostCaptionLayout(): {
          width: number; height: number; lineHeight: number; rows: number; motionTarget?: HTMLElement
        } | null };
      };
      let layouts = 0;
      let lineLimit = 0;
      let mediaReads = 0;
      let scans = 0;
      const session = new api.PlayerSession();
      session.rebind(video);
      session.activate();
      const originalRect = video.getBoundingClientRect.bind(video);
      video.getBoundingClientRect = () => { mediaReads++; return originalRect(); };
      controls._mediaFeatures = {
        setCaptionLineLimit: (lines: number) => { layouts++; lineLimit = lines; }, readHostCaptionLayout: () => null
      };
      // Drive frame boundaries explicitly; DOM mutation observers remain real.
      const frames = new Map<number, FrameRequestCallback>();
      let nextFrame = 0;
      window.requestAnimationFrame = callback => { frames.set(++nextFrame, callback); return nextFrame; };
      window.cancelAnimationFrame = id => { frames.delete(id); };
      Object.defineProperty(window, 'ResizeObserver', { value: undefined });
      const flush = async () => {
        await Promise.resolve();
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(0);
        await Promise.resolve();
      };
      const toolbar = api.createToolbar({
        session,
        queryPlayerUi: (selector: string) => document.querySelector(selector),
        queryPlayerUiAll: (selector: string) => { scans++; return [...document.querySelectorAll(selector)]; }
      });
      for (let i = 0; i < 25; i++) toolbar.updateCaptionDock();
      const queued = frames.size;
      await flush();
      const initial = { layouts, mediaReads, scans };
      // Drain the initial style mutation before checking stable frames.
      await flush();
      const beforeBurst = { layouts, mediaReads, scans };
      for (let i = 0; i < 25; i++) toolbar.updateCaptionDock();
      await flush();
      const stable = { layouts: layouts - beforeBurst.layouts, mediaReads: mediaReads - beforeBurst.mediaReads,
        scans: scans - beforeBurst.scans, queued: frames.size };
      const beforeTicks = layouts;
      for (let i = 0; i < 50; i++) {
        document.querySelector('.theater-time-slot span')!.textContent = String(i);
        const fill = document.querySelector('.theater-scrubber-track span') as HTMLElement;
        fill.style.width = `${i}%`;
        (document.querySelector('.theater-service-action-progress') as HTMLElement).style.transform = `scaleX(${i / 50})`;
        document.querySelector('.theater-caption-word')!.className = `theater-caption-word is-${i % 2 ? 'past' : 'current'}`;
        await flush();
      }
      const tickMeasurements = layouts - beforeTicks;
      const baseBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const obstacle = document.createElement('div');
      obstacle.className = 'theater-button-tooltip visible';
      obstacle.style.cssText = 'position:fixed;left:200px;top:440px;width:500px;height:80px;opacity:1';
      document.body.appendChild(obstacle);
      await flush();
      const obstacleBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const liftedTransition = (document.querySelector('.theater-caption-overlay') as HTMLElement)
        .style.getPropertyValue('transition');
      const afterInsertion = scans;
      obstacle.classList.remove('visible');
      await flush();
      const hiddenBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const visibilityScans = scans - afterInsertion;
      // This band fits one default-sized row, but not the two-row minimum
      // that previously gated Raised. Row limits and collision lifting stay intact.
      const overlay = document.querySelector('.theater-caption-overlay') as HTMLElement;
      const text = overlay.querySelector('span')!;
      Object.defineProperties(video, {
        videoWidth: { value: 900, configurable: true }, videoHeight: { value: 542, configurable: true }
      });
      overlay.style.height = '50px';
      text.style.lineHeight = '38px';
      controls.style.opacity = '0';
      // The picture layout writes the class together with the position it chose.
      document.documentElement.classList.add('theater-everywhere-picture-top');
      document.documentElement.style.setProperty('--theater-object-position', 'center top');
      await flush();
      await flush();
      const narrowBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const narrowLineLimit = lineLimit;
      obstacle.style.top = '540px';
      obstacle.classList.add('visible');
      await flush();
      const narrowLiftedBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      obstacle.classList.remove('visible');
      overlay.style.height = '126px';
      await flush();
      const narrowMultilineBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      overlay.style.height = '40px';
      text.style.lineHeight = '20px';
      controls.style.removeProperty('opacity');
      Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 720 } });
      await flush();
      await flush();
      const raisedBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const beforeRows = scans;
      overlay.style.height = '80px';
      overlay.querySelector('span')!.textContent = 'Caption with more lines';
      await flush();
      await flush();
      const multilineBottom = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      const restTransition = overlay.style.getPropertyValue('transition');
      const rowChangeScans = scans - beforeRows;
      document.documentElement.classList.add('theater-everywhere-picture-moving');
      await flush();
      const movingTransition = overlay.style.getPropertyValue('transition');
      document.documentElement.classList.remove('theater-everywhere-picture-moving');
      overlay.classList.remove('visible');
      const nativeHost = document.createElement('div');
      nativeHost.style.cssText = 'width:500px;height:40px';
      document.body.append(nativeHost);
      controls._mediaFeatures.readHostCaptionLayout = () => ({
        width: 500, height: nativeHost.offsetHeight, lineHeight: 20,
        rows: Math.round(nativeHost.offsetHeight / 20), motionTarget: nativeHost
      });
      toolbar.updateCaptionDock(true);
      await flush();
      const beforeNativeFrame = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      let nativeBeforePaint = '';
      const nativeObserver = new MutationObserver(() => {
        toolbar.updateCaptionDock(true);
        nativeBeforePaint = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      });
      nativeObserver.observe(nativeHost, { childList: true });
      window.requestAnimationFrame(() => {
        nativeHost.style.height = '120px';
        nativeHost.textContent = 'Native cue changed in its own animation frame';
      });
      await flush();
      const afterNativeFrame = document.documentElement.style.getPropertyValue('--theater-caption-bottom');
      nativeObserver.disconnect();
      const beforeExit = layouts;
      toolbar.updateCaptionDock();
      toolbar.resetCaptionDock();
      await flush();
      obstacle.remove();
      await flush();
      return { queued, initial, stable, tickMeasurements, baseBottom, obstacleBottom, hiddenBottom, visibilityScans,
        narrowBottom, narrowLineLimit, narrowLiftedBottom, narrowMultilineBottom,
        raisedBottom, multilineBottom, lineLimit, liftedTransition, restTransition, movingTransition, rowChangeScans,
        beforeNativeFrame, nativeBeforePaint, afterNativeFrame,
        afterExit: layouts - beforeExit, queuedAfterExit: frames.size };
    });
    assert.equal(report.queued, 1);
    assert.deepEqual(report.initial, { layouts: 1, mediaReads: 1, scans: 1 });
    assert.deepEqual(report.stable, { layouts: 1, mediaReads: 1, scans: 0, queued: 0 });
    assert.equal(report.tickMeasurements, 0);
    assert.ok(Number.parseFloat(report.obstacleBottom) > Number.parseFloat(report.baseBottom), JSON.stringify(report));
    assert.equal(report.hiddenBottom, report.baseBottom);
    assert.equal(report.visibilityScans, 0);
    assert.equal(report.narrowBottom, '8px');
    assert.equal(report.narrowLineLimit, 2);
    assert.equal(report.narrowLiftedBottom, '72px');
    assert.equal(report.narrowMultilineBottom, '8px');
    assert.notEqual(report.multilineBottom, report.raisedBottom);
    assert.equal(report.lineLimit, 3);
    assert.equal(report.rowChangeScans, 0);
    assert.ok(report.liftedTransition.includes('bottom'), report.liftedTransition);
    assert.ok(!report.restTransition.includes('bottom'), report.restTransition);
    assert.ok(report.movingTransition.includes('bottom'), report.movingTransition);
    assert.notEqual(report.nativeBeforePaint, report.beforeNativeFrame);
    assert.equal(report.nativeBeforePaint, report.afterNativeFrame);
    assert.equal(report.afterExit, 0);
    assert.equal(report.queuedAfterExit, 0);
  });

  // A one-row block under a 2.4:1 picture split evenly, and a two-row block under 2.1:1, which leaves
  // only 85.7px halves and so rises until both rows fit below it.
  for (const { videoWidth, captionHeight, expectedBottom } of [
    { videoWidth: 1920 * 1.25, captionHeight: 50, expectedBottom: '31px' },
    { videoWidth: 2100, captionHeight: 88, expectedBottom: '8px' }
  ]) {
    it(`keeps Raised captions in the bar under a ${(videoWidth / 1000).toFixed(1)}:1 picture`, async t => {
      const page = await (await shared.newContext(t, { viewport: { width: 900, height: 600 } })).newPage();
      await page.setContent(`<video style="position:fixed;left:0;top:0;width:900px;height:600px"></video>
        <div class="theater-controls-wrapper" style="width:800px;height:60px;opacity:0"></div>
        <div class="theater-caption-overlay visible" style="width:500px;height:${captionHeight}px">
          <span class="theater-caption-overlay-text" style="line-height:38px">Caption</span>
        </div>`);
      await page.addScriptTag({ content: 'window.__name = (fn) => fn;' });
      await page.addScriptTag({ content: bundle });
      const report = await page.evaluate(width => {
        const api = (window as unknown as { DockTest: {
          PlayerSession: new () => { rebind(element: HTMLElement): void; activate(): void };
          createToolbar(ctx: unknown): { updateCaptionDock(immediate?: boolean): void };
          objectPositionForPicture(fit: string, align: string, frame: object): string;
        } }).DockTest;
        const video = document.querySelector('video')!;
        Object.defineProperties(video, { videoWidth: { value: width }, videoHeight: { value: 1000 } });
        const controls = document.querySelector('.theater-controls-wrapper') as HTMLElement & { _mediaFeatures: unknown };
        controls._mediaFeatures = { setCaptionLineLimit: () => false, readHostCaptionLayout: () => null };
        const session = new api.PlayerSession();
        session.rebind(video);
        session.activate();
        // The picture layout writes the class with the position it chose for this frame.
        const position = api.objectPositionForPicture('contain', 'top',
          { videoWidth: width, videoHeight: 1000, viewportWidth: 900, viewportHeight: 600 });
        const root = document.documentElement;
        root.classList.add('theater-everywhere-picture-top');
        root.style.setProperty('--theater-object-position', position);
        api.createToolbar({
          session,
          queryPlayerUi: (selector: string) => document.querySelector(selector),
          queryPlayerUiAll: (selector: string) => [...document.querySelectorAll(selector)]
        }).updateCaptionDock(true);
        const caption = document.querySelector('.theater-caption-overlay')!.getBoundingClientRect();
        return { position, bottom: root.style.getPropertyValue('--theater-caption-bottom'), captionHeight: caption.height };
      }, videoWidth);
      const pictureHeight = 900 * 1000 / videoWidth;
      const letterbox = 600 - pictureHeight;
      const share = report.position === 'center center' ? 0.5 : Number.parseFloat(report.position.split(' ')[1]!) / 100;
      const pictureBottom = letterbox * share + pictureHeight;
      const captionTop = 600 - Number.parseFloat(report.bottom) - report.captionHeight;
      assert.equal(report.bottom, expectedBottom, JSON.stringify(report));
      // offsetHeight rounds the 87.6px two-row block up, so allow that half pixel.
      assert.ok(captionTop >= pictureBottom - 0.5, `caption top ${captionTop}px overlaps the picture ending at ${pictureBottom}px`);
    });
  }
});
