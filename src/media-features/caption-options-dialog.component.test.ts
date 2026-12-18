import { afterEach, expect, test } from 'vitest';

import { t } from '../ui/messages';
import { queryPlayerUi } from '../ui/root';

import { openCaptionOptionsDialog } from './caption-options-dialog';
import { DEFAULT_CAPTION_STYLE, type CaptionStyle } from './caption-style';

let abort: AbortController | undefined;
afterEach(() => { abort?.abort(); abort = undefined; });

/** Opens the dialog on the default style; `calls` records what it reports, `closed` settles when it closes. */
function open() {
  abort = new AbortController();
  const calls: Array<{ changes: Partial<CaptionStyle>; save: boolean }> = [];
  const closed = openCaptionOptionsDialog({
    t, style: { ...DEFAULT_CAPTION_STYLE }, signal: abort.signal, onChange: (changes, save) => calls.push({ changes, save })
  });
  return { calls, closed };
}

/** Moves a slider as a drag does: `input` for each step, `change` only on release. */
function drag(input: HTMLInputElement, steps: string[], release: boolean): void {
  for (const step of steps) {
    input.value = step;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (release) input.dispatchEvent(new Event('change', { bubbles: true }));
}

test('a subtitle slider shows each step and is saved once, when released', () => {
  const { calls } = open();
  drag(queryPlayerUi<HTMLInputElement>('.theater-caption-size-row input[type="range"]')!, ['1', '2', '3'], true);
  expect(calls.filter(call => !call.save).map(call => call.changes.fontScale)).toEqual([1, 1.5, 2]);
  expect(calls.filter(call => call.save)).toEqual([{ changes: { fontScale: 2 }, save: true }]);
});

test('a subtitle slider still held when the dialog closes is saved then', async () => {
  const { calls, closed } = open();
  drag(queryPlayerUi<HTMLInputElement>('.theater-caption-opacity-control input')!, ['0.6', '0.5'], false);
  expect(calls.some(call => call.save)).toBe(false);
  queryPlayerUi<HTMLButtonElement>('.theater-caption-options-dialog .te-dialog-btn-primary')!.click();
  await closed;
  expect(calls.filter(call => call.save)).toEqual([{ changes: { textOpacity: 0.5 }, save: true }]);
});
