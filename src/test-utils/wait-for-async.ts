import type { Frame, Page } from 'playwright';

let waits = 0;

type AsyncWaits = Record<string, () => boolean>;

/**
 * `waitForFunction` for a condition the page can only read asynchronously, such as `chrome.storage`. Playwright takes
 * the promise an async predicate returns as a pass without awaiting it, so here each poll reads the predicate's last
 * answer and, once that came back false, asks again. A rejected predicate fails the wait.
 * The predicate runs in the page: like any page callback it sees only its own `arg`. It does not outlive a navigation.
 * `arg` travels as JSON, unlike Playwright's: undefined properties are dropped, NaN becomes null and a Date a string.
 */
export async function waitForAsync<Arg = undefined>(
  page: Page | Frame, predicate: (arg: Arg) => Promise<boolean>, arg?: Arg, options?: { timeout?: number }
): Promise<void> {
  const key = `__asyncWait${++waits}`;
  // Set up once and polled by a function: extension pages forbid the eval that each poll of a string would need.
  await page.evaluate(`(() => {
    let met = false, asking = false, failure;
    const key = ${JSON.stringify(key)};
    window[key] = () => {
      if (failure || met) delete window[key];
      if (failure) throw failure;
      if (!met && !asking) {
        asking = true;
        (${predicate.toString()})(${JSON.stringify(arg)}).then(
          answer => { met = answer; asking = false; },
          error => { failure = error instanceof Error ? error : new Error(String(error)); });
      }
      return met;
    };
  })()`);
  await page.waitForFunction(key => (window as unknown as AsyncWaits)[key](), key, options);
}
