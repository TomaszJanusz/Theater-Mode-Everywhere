import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sharedEngineBrowsers } from './engine-browsers';
import { testEngines } from './test-engines';
import { waitForAsync } from './wait-for-async';

const browsers = sharedEngineBrowsers();
type Probe = { value: number; reads: number };

for (const engine of testEngines()) describe(`${engine} waitForAsync`, () => {
  it('waits for the awaited value, not for the promise', async t => {
    const page = await (await browsers[engine].newContext(t)).newPage();
    // Extension pages forbid eval, and the smoke waits on them.
    await page.route('https://csp.test/', route => route.fulfill({ contentType: 'text/html', body: '', headers: { 'content-security-policy': "script-src 'self'" } }));
    await page.goto('https://csp.test/');
    await page.evaluate(() => { Object.assign(window, { value: 0, reads: 0 }); });
    let settled = false;
    const wait = waitForAsync(page, async expected => {
      const probe = window as unknown as Probe;
      probe.reads += 1;
      return probe.value === expected;
    }, 7).then(() => { settled = true; });
    await page.waitForFunction(() => (window as unknown as Probe).reads >= 3);
    assert.equal(settled, false, 'false answers keep it waiting');
    await page.evaluate(() => { (window as unknown as Probe).value = 7; });
    await wait;
    assert.deepEqual(await page.evaluate(() => Object.keys(window).filter(key => key.startsWith('__asyncWait'))), [], 'nothing stays in the page');
  });

  it('times out while the condition never holds and passes on a rejection', async t => {
    const page = await (await browsers[engine].newContext(t)).newPage();
    await assert.rejects(waitForAsync(page, async () => false, undefined, { timeout: 200 }), /Timeout 200ms exceeded/);
    await assert.rejects(waitForAsync(page, async () => { throw new Error('storage is gone'); }), /storage is gone/);
  });
});
