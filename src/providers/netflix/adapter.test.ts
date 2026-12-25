import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';


import { contentTitle } from '../../media-features/content-title';

import { NetflixAdapter, requestNetflixHostCaption } from './adapter';
import { publishedNetflixPayload } from './main';
import {
  NETFLIX_ACK_EVENT,
  NETFLIX_CAPTION_EVENT,
  NETFLIX_SNAPSHOT_ID,
  netflixCaptionAckDetail,
  parseCaptionRequest,
  parseNetflixTextTracks
} from './page';

const rawTracks = [
  {
    trackId: 'T:2:0;1;pl;1;1;0;0;',
    bcp47: 'pl',
    displayName: 'wył.',
    rawTrackType: 'SUBTITLES',
    isForcedNarrative: true,
    isNoneTrack: false
  },
  {
    trackId: 'T:2:1;1;pl;0;0;0;0;',
    bcp47: 'pl',
    displayName: 'polski',
    rawTrackType: 'SUBTITLES',
    isForcedNarrative: false,
    isNoneTrack: false
  },
  {
    trackId: 'T:2:1;1;en;0;0;0;0;',
    bcp47: 'en',
    displayName: 'angielski',
    rawTrackType: 'CLOSEDCAPTIONS',
    isForcedNarrative: false,
    isNoneTrack: false
  }
];

class TestWindow extends EventTarget {
  setTimeout(handler: TimerHandler, timeout?: number): number {
    return globalThis.setTimeout(handler, timeout) as unknown as number;
  }

  clearTimeout(id?: number): void {
    globalThis.clearTimeout(id);
  }
}

function installSnapshot(): void {
  const payload = publishedNetflixPayload({
    videoId: '82779520',
    title: 'Stranger Things',
    tracks: parseNetflixTextTracks(rawTracks)
  });
  const node = { textContent: JSON.stringify(payload) };
  Object.assign(globalThis, {
    document: {
      querySelector: (selector: string) => (selector === `#${NETFLIX_SNAPSHOT_ID}` ? node : null)
    }
  });
}

describe('Netflix title and subtitle', () => {
  const install = (subtitle?: string) => {
    const payload = publishedNetflixPayload({ videoId: '82779520', title: 'Cyberpunk: Edgerunners', subtitle, tracks: [] });
    Object.assign(globalThis, { document: { querySelector: () => ({ textContent: JSON.stringify(payload) }) } });
  };

  it('hands the episode label to the shared title as the subtitle', () => {
    install('O5 · Jawa czy sen?');
    const adapter = new NetflixAdapter();
    assert.deepEqual(contentTitle(adapter.getTitle(), adapter.getSubtitle()), {
      title: 'Cyberpunk: Edgerunners',
      subtitle: 'O5 · Jawa czy sen?'
    });
  });

  it('has no subtitle for a title without an episode, so no separator is drawn', () => {
    install();
    const adapter = new NetflixAdapter();
    assert.equal(adapter.getSubtitle(), null);
    assert.equal(contentTitle(adapter.getTitle(), adapter.getSubtitle())?.subtitle, null);
  });
});

describe('Netflix caption request bridge', () => {
  it('rounds the published snapshot through Off with a string ack', async () => {
    installSnapshot();
    const target = new TestWindow();
    const seen: string[] = [];
    target.addEventListener(NETFLIX_CAPTION_EVENT, ((event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      assert.equal(typeof detail, 'string');
      const request = parseCaptionRequest(detail);
      assert.ok(request);
      assert.equal(request?.trackId, null);
      seen.push(request?.requestId || '');
      target.dispatchEvent(new CustomEvent(NETFLIX_ACK_EVENT, {
        detail: netflixCaptionAckDetail({ requestId: request!.requestId, ok: true })
      }));
    }) as EventListener);
    const previous = globalThis.window;
    Object.assign(globalThis, { window: target });
    try {
      const adapter = new NetflixAdapter();
      const tracks = await adapter.listCaptionTracks();
      assert.equal(tracks.find((track) => track.language === 'en')?.kind, 'captions');
      assert.equal(tracks.some((track) => track.label === 'wył.'), false);
      assert.deepEqual(await adapter.activateCaptionTrack(null), { status: 'off', delivery: 'none', cues: [] });
      assert.equal(seen.length, 1);
    } finally {
      Object.assign(globalThis, { window: previous });
    }
  });

  it('fails when MAIN acks that the track was not applied', async () => {
    const target = new TestWindow();
    target.addEventListener(NETFLIX_CAPTION_EVENT, ((event: Event) => {
      const request = parseCaptionRequest((event as CustomEvent<unknown>).detail);
      target.dispatchEvent(new CustomEvent(NETFLIX_ACK_EVENT, {
        detail: netflixCaptionAckDetail({ requestId: request!.requestId, ok: false })
      }));
    }) as EventListener);
    assert.equal(await requestNetflixHostCaption('T:2:1;1;pl;0;0;0;0;', target as unknown as Window, 30), false);
  });

  it('times out, ignores a late ack, and rejects an object detail', async () => {
    const target = new TestWindow();
    let requestId = '';
    target.addEventListener(NETFLIX_CAPTION_EVENT, ((event: Event) => {
      requestId = parseCaptionRequest((event as CustomEvent<unknown>).detail)?.requestId || '';
    }) as EventListener);
    assert.equal(await requestNetflixHostCaption(null, target as unknown as Window, 15), false);
    target.dispatchEvent(new CustomEvent(NETFLIX_ACK_EVENT, {
      detail: netflixCaptionAckDetail({ requestId, ok: true })
    }));
  });

  it('sends Off after captions are withdrawn and does not activate a language', async () => {
    const payload = publishedNetflixPayload({
      videoId: '82779520',
      title: 'Stranger Things',
      captions: false,
      tracks: parseNetflixTextTracks(rawTracks)
    });
    const node = { textContent: JSON.stringify(payload) };
    Object.assign(globalThis, {
      document: {
        querySelector: (selector: string) => (selector === `#${NETFLIX_SNAPSHOT_ID}` ? node : null)
      }
    });
    const target = new TestWindow();
    const requested: Array<string | null> = [];
    target.addEventListener(NETFLIX_CAPTION_EVENT, ((event: Event) => {
      const request = parseCaptionRequest((event as CustomEvent<unknown>).detail);
      assert.ok(request);
      requested.push(request?.trackId ?? null);
      target.dispatchEvent(new CustomEvent(NETFLIX_ACK_EVENT, {
        detail: netflixCaptionAckDetail({ requestId: request!.requestId, ok: true })
      }));
    }) as EventListener);
    const previous = globalThis.window;
    Object.assign(globalThis, { window: target });
    try {
      const adapter = new NetflixAdapter();
      assert.deepEqual(await adapter.listCaptionTracks(), []);
      assert.deepEqual(await adapter.activateCaptionTrack(null), { status: 'off', delivery: 'none', cues: [] });
      assert.deepEqual(
        await adapter.activateCaptionTrack('netflix:T:2:1;1;pl;0;0;0;0;'),
        { status: 'failed', delivery: 'none', cues: [] }
      );
      assert.deepEqual(requested, [null]);
    } finally {
      Object.assign(globalThis, { window: previous });
    }
  });
});

describe('Netflix selected subtitle track', () => {
  const OFF = 'T:2:1;1;NONE;0;1;0;0;';
  const FORCED_OFF = 'T:2:0;1;pl;1;1;0;0;';
  const POLISH = 'T:2:1;1;pl;0;0;0;0;';
  const ENGLISH = 'T:2:1;1;en;0;0;0;0;';
  // Netflix's name for Off in a language OFF_LABEL_RE does not know, on the forced track it selects for Off.
  const FORCED_UNKNOWN = 'T:2:0;1;ro;1;1;0;0;';
  const tracks = parseNetflixTextTracks([{ trackId: OFF, displayName: 'Aucun', isNoneTrack: true }, ...rawTracks,
    { trackId: FORCED_UNKNOWN, bcp47: 'ro', displayName: 'Dezactivate', isForcedNarrative: true }]);

  /** A watch page whose URL, published snapshot and MAIN-world acks the test drives separately. */
  function watchPage(t: TestContext) {
    const node = { textContent: '' };
    const target = Object.assign(new TestWindow(), { location: { pathname: '/watch/1', href: '' } });
    const requests: Array<{ trackId: string | null; videoId?: string }> = [];
    target.addEventListener(NETFLIX_CAPTION_EVENT, ((event: Event) => {
      const { requestId, ...request } = parseCaptionRequest((event as CustomEvent<unknown>).detail)!;
      requests.push(request);
      target.dispatchEvent(new CustomEvent(NETFLIX_ACK_EVENT, { detail: netflixCaptionAckDetail({ requestId, ok: true }) }));
    }) as EventListener);
    const previous = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window: target, document: { querySelector: () => node } });
    t.after(() => Object.assign(globalThis, previous));
    return {
      requests,
      open(videoId: string) { target.location.pathname = `/watch/${videoId}`; },
      publish(videoId: string, selectedTrackId?: string, captions = true) {
        node.textContent = JSON.stringify(publishedNetflixPayload({ videoId, title: 'Film', captions, tracks, selectedTrackId }));
      }
    };
  }

  it('names the listed track Netflix shows, and follows a changed selection', async t => {
    const host = watchPage(t);
    const adapter = new NetflixAdapter();
    host.publish('1', ENGLISH);
    assert.equal(adapter.hostCaptionTrack(), `netflix:${ENGLISH}`);
    assert.ok((await adapter.listCaptionTracks()).some(track => track.id === adapter.hostCaptionTrack()));
    host.publish('1', POLISH);
    assert.equal(adapter.hostCaptionTrack(), `netflix:${POLISH}`);
    host.publish('1', OFF);
    assert.equal(adapter.hostCaptionTrack(), null);
    assert.deepEqual(host.requests, [], 'reading the selection never changes it');
  });

  it('has no track for no selection, an off or forced track, an unlisted track, withdrawn captions or another title', t => {
    const host = watchPage(t);
    const adapter = new NetflixAdapter();
    assert.equal(adapter.hostCaptionTrack(), null, 'nothing published yet');
    for (const selected of [undefined, OFF, FORCED_OFF, FORCED_UNKNOWN, 'T:2:1;1;fr;0;0;0;0;']) {
      host.publish('1', selected);
      assert.equal(adapter.hostCaptionTrack(), null, String(selected));
    }
    host.publish('1', ENGLISH, false);
    assert.equal(adapter.hostCaptionTrack(), null, 'captions withdrawn');
    host.publish('1', ENGLISH);
    host.open('2');
    assert.equal(adapter.hostCaptionTrack(), null, 'the snapshot still describes the previous title');
  });

  it('asks Netflix only for a change, and turns its own subtitles off only for the viewer', async t => {
    const host = watchPage(t);
    const adapter = new NetflixAdapter();
    const show = () => adapter.activateCaptionTrack(`netflix:${ENGLISH}`);
    host.publish('1', ENGLISH);
    assert.deepEqual(await show(), { status: 'active', delivery: 'host', cues: [] });
    host.publish('1', undefined, false);
    assert.equal((await adapter.activateCaptionTrack(null)).status, 'off');
    host.publish('1', ENGLISH);
    await show();
    host.open('2');
    await adapter.activateCaptionTrack(null);
    host.open('1');
    await show();
    host.open('2');
    // The next title lists a track with the same id.
    host.publish('2', ENGLISH);
    await adapter.activateCaptionTrack(null);
    adapter.invalidate();
    await adapter.activateCaptionTrack(null);
    assert.deepEqual(host.requests, [], 'a mirrored track, a withdrawn list, another title and a reset');

    await show();
    await adapter.activateCaptionTrack(null);
    await adapter.activateCaptionTrack(`netflix:${POLISH}`);
    assert.deepEqual(host.requests, [null, POLISH].map(trackId => ({ trackId, videoId: '2' })));
  });
});
