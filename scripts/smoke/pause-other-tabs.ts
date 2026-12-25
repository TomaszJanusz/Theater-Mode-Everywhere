import { ISOLATED_RUNTIME_KEY } from '../../src/platform/pause-other-tabs';
import { PAUSE_OTHERS_STORAGE_KEY } from '../../src/platform/pause-other-tabs-settings';

import { extensionWorker, fail, timeScenario, type BrowserContext, type Page } from './helpers';

// Page code as text: serialized functions would carry tsx's `__name` helper, which pages lack. Tones, because a
// browser reports a tab playing silence as not audible; `tone(seconds)` is a 440 Hz WAV of that length.
const SOUNDS = `
  window.tone = seconds => {
    const rate = 8000, samples = rate * seconds, bytes = new Uint8Array(44 + samples), view = new DataView(bytes.buffer);
    [...'RIFF'].forEach((c, i) => { bytes[i] = c.charCodeAt(0); });
    [...'WAVEfmt '].forEach((c, i) => { bytes[8 + i] = c.charCodeAt(0); });
    [...'data'].forEach((c, i) => { bytes[36 + i] = c.charCodeAt(0); });
    view.setUint32(4, 36 + samples, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
    view.setUint32(40, samples, true);
    for (let i = 0; i < samples; i++) bytes[44 + i] = 128 + Math.round(32 * Math.sin(2 * Math.PI * 440 * i / rate));
    return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  };
  window.sound = (id, seconds) => {
    const audio = document.createElement('audio');
    audio.id = id;
    audio.src = window.tone(seconds);
    document.body.append(audio);
    return audio;
  };
  // Records the outcome instead of returning the promise: without an audio server these never settle in Firefox.
  window.reportSound = starts => {
    Promise.all(starts).then(() => 'started', String).then(outcome => { document.documentElement.dataset.smokeSound = outcome; });
  };`;

// The tab behind: music and a call.
const BEHIND = `${SOUNDS}
  const music = window.sound('music', 30);
  const call = document.createElement('audio');
  const audioContext = new AudioContext(), oscillator = audioContext.createOscillator(), stream = audioContext.createMediaStreamDestination();
  oscillator.connect(stream);
  oscillator.start();
  call.id = 'call';
  call.srcObject = stream.stream;
  document.body.append(call);
  music.loop = true;
  window.reportSound([audioContext.resume(), music.play(), call.play()])`;

// The tab in front: a 4 s sound starts it, and a long track follows as the sound ends, with no silence between.
const FRONT = `${SOUNDS}
  const chime = window.sound('chime', 4), lead = window.sound('lead', 30);
  lead.loop = true;
  chime.addEventListener('ended', () => lead.play(), { once: true });
  window.reportSound([chime.play()])`;

async function startSound(page: Page, source: string, tab: string): Promise<void> {
  await page.evaluate(source);
  const outcome = await page.waitForFunction('document.documentElement.dataset.smokeSound', undefined, { timeout: 15_000 })
    .catch(() => fail(`No audio output: the sound in the tab ${tab} did not start within 15 s. Check that the audio server (PulseAudio in CI) is running.`));
  const value = await outcome.jsonValue();
  if (value !== 'started') fail(`The sound in the tab ${tab} could not start: ${value}`);
}

type Signals = { pauseSmoke?: Array<(tabId: number, info: chrome.tabs.TabChangeInfo) => void> };

/**
 * Pause other tabs on the installed extension: the browser's own audible report, the injection into every tab, the
 * provider hook the injected function calls, and a frame asking again through the runtime. The tab behind plays first;
 * the tab in front starts with a short sound, which pauses nothing, and a long track follows while the tab stays
 * audible, so the music behind pauses only once the frame asks again. The call keeps playing. Every wait is bounded
 * and names its step.
 */
export async function assertPauseOtherTabs(context: BrowserContext, origin: string): Promise<void> {
  await timeScenario('assertPauseOtherTabs', { syncWrites: 2 }, async () => {
    const background = await extensionWorker(context);
    const tabs: Page[] = [];
    try {
      await background.evaluate(key => chrome.storage.sync.set({ [key]: true }), PAUSE_OTHERS_STORAGE_KEY);
      // Marks each tab the browser reports audible, with whether the isolated world it runs in lends the provider
      // hook that `frameMedia` calls for a video in theater mode. Anonymous callbacks: see closeInstallSetup.
      await background.evaluate(runtimeKey => {
        const signals = globalThis as unknown as Signals;
        // In an array: a function under a property name would be named through tsx's `__name`.
        const mark = [(key: string) => {
          const runtime = (globalThis as unknown as Record<symbol, { services?: { hostPlayback?: unknown } } | undefined>)[Symbol.for(key)];
          document.documentElement.dataset.smokeAudible = typeof runtime?.services?.hostPlayback;
        }];
        signals.pauseSmoke = [(tabId, info) => {
          if (info.audible === true) void chrome.scripting.executeScript({ target: { tabId }, func: mark[0], args: [runtimeKey] });
        }];
        chrome.tabs.onUpdated.addListener(signals.pauseSmoke[0]);
      }, ISOLATED_RUNTIME_KEY);

      const behind = await context.newPage();
      tabs.push(behind);
      await behind.goto(`${origin}/behind`, { waitUntil: 'domcontentloaded' });
      await startSound(behind, BEHIND, 'behind');
      const hook = await behind.waitForFunction('document.documentElement.dataset.smokeAudible', undefined, { timeout: 20_000 })
        .catch(() => fail('The browser never reported the tab behind as playing sound.'));
      if (await hook.jsonValue() !== 'function') fail('The content script lends no hostPlayback: a video in theater mode would not pause through its provider.');

      const front = await context.newPage();
      tabs.push(front);
      await front.goto(`${origin}/front`, { waitUntil: 'domcontentloaded' });
      await startSound(front, FRONT, 'in front');
      // Two seconds into the 4 s sound the browser has long reported the tab audible, and the track is two seconds away.
      await front.waitForFunction('document.getElementById("chime").currentTime > 2', undefined, { timeout: 20_000 })
        .catch(() => fail('The short sound in front never played.'));
      if (await behind.evaluate('document.getElementById("music").paused')) fail('A sound shorter than 10 seconds paused the music behind.');
      await behind.waitForFunction('document.getElementById("music").paused', undefined, { timeout: 30_000 })
        .catch(() => fail('Music in the tab behind kept playing after the long track started in front.'));
      if (await behind.evaluate('document.getElementById("call").paused')) fail('Pause other tabs paused a call.');
      if (await front.evaluate('document.getElementById("lead").paused')) fail('Pause other tabs paused the tab in front.');
    } finally {
      await background.evaluate(key => {
        const signals = globalThis as unknown as Signals;
        for (const listener of signals.pauseSmoke ?? []) chrome.tabs.onUpdated.removeListener(listener);
        delete signals.pauseSmoke;
        return chrome.storage.sync.remove(key);
      }, PAUSE_OTHERS_STORAGE_KEY);
      await Promise.all(tabs.map(tab => tab.close()));
    }
  });
}
