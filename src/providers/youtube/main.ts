import { providerRuntime } from '../provider-api';

import { youtubeChat } from './chat';
import { youtubeEvents } from './events';
import { youtubeHarvest } from './harvest';
import { installYoutubePlayback, youtubeHostPlayback } from './playback-main';
import { fetchTimedtextWithPot, handleYoutubeMediaSeek, installYoutubeMain, isAllowedTimedtextUrl, probeYoutube } from './player-main';
import { installYouTubeQuality } from './quality-main';
import { installYoutubeVolume } from './volume-main';
import { youtubeWatchPlayback } from './watch-playback';

const api = providerRuntime('main');
const services = api?.services;
if (services) api?.register({
  id: 'youtube', contractVersion: 1, watchPlayback: youtubeWatchPlayback, events: youtubeEvents,
  // MAIN's entry shortcut capture must recognize keys typed in the chat; the palette stays isolated.
  chat: youtubeChat,
  harvest: youtubeHarvest,
  // Timedtext needs the page's proof-of-origin token, which only YouTube's own player can mint.
  pageFetch: url => isAllowedTimedtextUrl(url) ? fetchTimedtextWithPot(url) : null,
  seek: handleYoutubeMediaSeek,
  hostPlayback: youtubeHostPlayback,
  probe: probeYoutube,
  install() {
    installYoutubePlayback();
    installYouTubeQuality();
    installYoutubeVolume();
    installYoutubeMain(services.fetchPageMedia);
  }
});
