import assert from 'node:assert/strict';
import { it } from 'node:test';

import { PROVIDER_CATALOG } from '../providers/catalog';
import { descriptorHomeUrl } from '../providers/descriptor-hosts';

import { serviceHomeUrl } from './service-home';

it('resolves declared homes using descriptor admission, including terminal dots and exact hosts', () => {
  const catalog = [{ hosts: [{ domain: 'example.com', includeSubdomains: true }], home: 'https://www.example.com/' },
    { hosts: [{ domain: 'clip.test', includeSubdomains: false }], home: 'https://clip.test/home' }];
  for (const host of ['example.com', 'embed.example.com', 'EMBED.EXAMPLE.COM.']) assert.equal(descriptorHomeUrl(catalog, host), 'https://www.example.com/');
  assert.equal(descriptorHomeUrl(catalog, 'clip.test.'), 'https://clip.test/home');
  for (const host of ['www.clip.test', 'example.com.evil.test', 'notexample.com']) assert.equal(descriptorHomeUrl(catalog, host), null);
  assert.equal(descriptorHomeUrl([{ hosts: catalog[0].hosts }], 'example.com'), null);
});

it('preserves legacy destinations and generic origin fallback without a declaration', () => {
  assert.equal(serviceHomeUrl('https://player.twitch.tv/?video=123'), 'https://www.twitch.tv/');
  assert.equal(serviceHomeUrl('https://www.youtube.com/watch?v=123'), 'https://www.youtube.com/');
  assert.equal(serviceHomeUrl('https://player.example.test:8443/video'), 'https://player.example.test:8443/');
  assert.equal(serviceHomeUrl('https://vimeo.com.evil.test/'), 'https://vimeo.com.evil.test/');
  for (const url of ['about:blank', 'file:///tmp/video', 'not a url']) assert.equal(serviceHomeUrl(url), null);
});

it('uses the declared Viki home before origin fallback, even without runtime registration', () => {
  for (const host of ['viki.com', 'www.viki.com', 'embed.viki.com', 'www.viki.com.']) {
    assert.equal(serviceHomeUrl(`https://${host}/videos/123v`), 'https://www.viki.com/');
  }
  assert.equal(serviceHomeUrl('https://viki.com.evil.test/videos/123v'), 'https://viki.com.evil.test/');
});

it('takes the YouTube, Vimeo and Patreon homes from their descriptors on every declared host', () => {
  for (const [id, home, hosts] of [
    ['youtube', 'https://www.youtube.com/', ['www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com', 'youtu.be']],
    ['vimeo', 'https://vimeo.com/', ['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']],
    ['patreon', 'https://www.patreon.com/', ['patreon.com', 'www.patreon.com', 'creator.patreon.com']],
  ] as const) {
    const declared = PROVIDER_CATALOG.filter(item => item.id === id);
    for (const host of hosts) {
      assert.equal(descriptorHomeUrl(declared, host), home, host);
      assert.equal(serviceHomeUrl(`https://${host}/item/1`), home, host);
    }
  }
  assert.equal(serviceHomeUrl('https://www.youtu.be/abc'), 'https://www.youtu.be/');
  assert.equal(serviceHomeUrl('https://patreon.com.evil.test/posts/1'), 'https://patreon.com.evil.test/');
});
