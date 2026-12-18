# Player and provider boundaries

The enforced import rules live in [dependency-cruiser](../config/dependency-cruiser.cjs).

The player owns the interface and the behavior of its features. Providers translate host services into those features: read host data, observe changes, validate identity and availability, and execute host interactions. Adding a service must not add its selectors or timing rules to a player component.

## Contextual actions

`core/service-actions.ts` defines `ServiceActionSource`: `read()` supplies current actions with an opaque ID, a label, and optional progress in `[0, 1]`; `activate(id)` revalidates the action before executing it. Optional `subscribe(onChange)` reports availability or structural changes, and `readProgress(id)` reads only the cached action's native progress (`null` invalidates its identity, `undefined` means no progress). Subscribed sources own their observers and visible-document fallback, and return idempotent cleanup; the UI supplies the fallback only for legacy sources without a subscription. Discovery is coalesced after relevant mutations/events, with a fallback no faster than 1 Hz in visible documents; hidden documents stop it. A provider that knows when mutations cannot reveal a change may pass `needsFallback` to `observeProviderDom` and have the timer armed only then: YouTube's skip-ad source needs it only while the player has `ad-showing`. The CTA animation reads only progress for visible, current actions and stops while menus or the document hide it. The shared component in `ui/service-actions.ts` renders multiple actions, handles focus and activation, clears open menus, and follows the player chrome's placement lifecycle.

The provider owns action availability, expiry, stale-click rejection, and any countdown. The player displays the supplied progress and never starts or restarts the host timer. A source whose host offers its own next step after the end (a next episode, an up-next or end card, a countdown) implements `hostEndsPlayback()`, true only while that step is live; the ended curtain yields to it, so its Replay never competes with the host, and covers the last frame when the host offers none (a finale, a closed card, a cancelled countdown). The curtain reads it when its grace delay ends and watches the source only while the media has ended (Netflix, Disney+, Crunchyroll and Bilibili.tv implement it). Netflix's intro and postplay actions implement this contract in `providers/netflix/service-actions.ts`. Another service implements the same source and supplies it as `ProviderHooks.serviceActions` (SOOP: `providers/soop/service-actions.ts`) without changing the CTA component.

Persistent previous/next controls belong to playlist navigation, not contextual actions. Netflix's toolbar next-episode control uses the same `PlaylistAction` / `PlaylistNavState` contract and player controls as YouTube playlist navigation. Host selectors and preview rules live in the provider (its `navigation` hook) or, for legacy and generic players, in `providers/navigation/`; `playlist-nav.ts` owns the shared state and preview validation. One `PlaylistNavState` snapshot supplies both buttons, labels, previews and the existing iframe availability message. Provider-selected DOM surfaces (including open shadow roots) trigger coalesced refreshes; the active session keeps a visible-document fallback at most once per second for model-only changes. Activation still reads and revalidates the live target. The existing iframe navigation protocol is unchanged.

The bar's playlist toggle comes from `ProviderHooks.playlistPanel(element, bar)` (`core/playlist-panel.ts`). The player lends `PlaylistPanelBar`: the controls' scope and its own icon, tooltip and menu-shell helpers, and gets back a `PlaylistPanelControl`, which it places right after Previous/Next, re-syncs on each playlist-navigation refresh (`syncAvailability`, a few DOM lookups), closes with its other menus and drives from the Toggle playlist shortcut (`toggle`, the toggle's keyboard activation; the key is consumed only while the toggle is shown, so elsewhere it stays the page's). The toggle and its list are one shared view, `mountPlaylistPanel` in `providers/playlist-panel-view.ts`, bundled with the providers like the end-screen view so it stays out of the shared scripts: a `.theater-control-btn` in the subtitle menu's anchored list shell, whose slot geometry, icon and notch every `.theater-menu-anchored` menu shares and which opens towards the bar's end from the left section. A provider supplies a `PlaylistPanelSource`: `available()` and `mount(panel, scope, close)` for each opening, whose scope ends when the panel closes, the controls are torn down or the list goes away, so host data is read and observed only in between. The view renders a snapshot (`PlaylistPanelSnapshot`: title, owner, total or none for endless lists, items with an opaque key, position, title, byline, duration, thumbnail, current and playable) and calls an `activate(key)` that revalidates the key against the live host list before navigating. A snapshot that crosses worlds goes through `parsePlaylistSnapshot`. YouTube reads its watch page's own `ytd-playlist-panel-renderer` model in MAIN (`providers/youtube/playlist-host.ts`, shared with queue navigation) and navigates with the row's link or the panel's endpoint, so YouTube keeps the list.

## Captions

Shared caption rendering and dock calculations stay in `media-features/` and `ui/toolbar.ts`. Native caption providers expose `HostCaptionLayout` geometry and an optional motion target through the composite adapter. Their observers own host mutations, cached measurements, and cleanup. The controller connects and disconnects subscriptions when rebinding or disposing; callbacks from an old adapter cannot affect the current player.

`MediaFeaturesController.runCaptionOperation` owns the complete caption request lifecycle. Menu selection, keyboard toggling, saved-language restoration, retries and cue-window downloads all pass through it. It publishes the loading HUD, naming the track by the same display label the success HUD uses, and the CC busy state before calling the provider, applies the result once, and reports success or failure. Cue-window success dismisses the spinner without repeating the “Subtitles on” notification. Invalidation, media changes, adapter replacement and disposal dismiss pending loading UI and reject stale results and queued selections. Callers cannot opt out of loading feedback.

The HUD waits 400 ms before rendering the loading message, so quick downloads do not flash a spinner. A result or dismissal cancels the pending message; delayed rendering also checks the player session epoch and element. The CC busy state still updates immediately.

Providers that load captions in windows implement `prepareCaptionCueRefresh(id, time)`. It must synchronously return `null` when no download is needed, or return a lazy request that does no work until the controller calls it. The composite delegates to the adapter that activated the current track, so polling never rediscovers tracks or initiates an invisible download. Providers keep their network fallback, parsing and cache policies inside that request. Track discovery and timeline metadata do not activate a caption track and do not show caption loading UI.

An adapter whose host draws captions from its own source while the element's text tracks stay empty returns true from `replacesElementCaptions()`; the composite then offers none of the element's tracks, also before the adapter lists its own. Reddit's player (`providers/reddit/`) names a WebVTT file in `caption-url` and leaves hls.js's subtitle rendition without cues; the adapter lists that file only once it has loaded, since players name one even for videos without captions, and Reddit's own caption toggle becomes `hostCaptionTrack`.

Netflix native cue measurement lives in `providers/netflix/host-captions.ts`, and Crunchyroll native caption measurement lives in `providers/crunchyroll/host-surface.ts`. Native presentation remains available when a provider's data integration is disabled; the integration flag still controls its data adapter and host interactions.

## Audio tracks

Adapters that can list and switch audio implement `listAudioTracks()`, `selectAudioTrack(id, mediaId)` and `observeAudioTracks(onChange)` from `media-features/types.ts`. A list names the media item it describes (`mediaId`) and reports `blocked` while the host plays something else in the same player, such as an ad; each track carries an opaque `id`, a BCP-47 `languageTag` (empty when the host gives none), the host `label`, a `kind` (`original`, `dub`, `description`, `commentary`, `unknown`) and `selected`. Listing has no side effects and is cheap enough for every notification. Selection revalidates the item, the track and the blocking state against the live host before acting, and resolves to whether the host accepted it. The composite prefers a service adapter's tracks over the element's own and routes selection to the adapter that listed them. Selection may reload the host's media or rebuild its audio and subtitle track lists without changing the content identity. The theater session and host clock must survive that transition; adapters refresh rebuilt lists and preserve the viewer's playback intent without restoring tracks against the host. A command is confirmed only by observing the requested active track for the same media and session after the host call settles, never by the call returning alone.

`media-features/audio-tracks.ts` owns the list for the current adapter epoch. An item is evaluated once, when it first lists two or more tracks outside a block: the saved preference is applied at most once, a viewer's choice ends evaluation for that item, and later host changes (including the host restoring its own remembered choice) are left alone. Results for an earlier item, adapter or binding are dropped, and so are those of a pick that a later pick replaced before the host answered: only the newest is reported or saved. The preference is per service, stored like the subtitle preference (`audioPreferenceByHost`, keyed by `captionPreferenceHost`, see `media-features/audio-preference.ts`): `original` or a language tag, saved when the viewer picks a track and removed by the Default button. Automatic selection never chooses description or commentary tracks. After a viewer's pick, or the saved preference (also when it was already playing), the controller reports through `onResult` the track now playing and, for a refused pick, the track asked for; nothing is reported for a result that went stale, or when no preference matches. The UI shows these, and the track kept by the Default button, as the audio rows of the language notice (`ui/language-hud.ts`), which never replace the subtitles row.

The UI shows the Audio track row and its list only with two or more tracks and reads nothing but this contract. A provider may retain its last valid list for the same title with `stale: true`, `blocked: true` and disabled tracks while live availability is unknown; the menu remains visible, without an active check mark, and cannot select. Optional `bindingId` retires pending command results when a session or element changes without restarting the title's preference evaluation. Retention and recovery policy belong to the provider; existing adapters that omit these fields keep their current behavior. The generic adapter reads `HTMLMediaElement.audioTracks` where the browser exposes it; YouTube reads its watch, miniplayer and embed player through the MAIN-world bridge in `media-features/youtube-audio-tracks.ts`. Rakuten Viki lists the tracks from its own Video.js audio menu (`.vmp-audio-tracks-menu li`, present in the DOM while the menu is closed) and selects by clicking the host's row, so the player, the ad state and the track are revalidated first and the pick counts only once the host moves its check mark. The rows carry a label in the viewer's interface language and no tag, so the tag comes from the episode's `audio_languages` and the original from its recorded language; rows that cannot be matched stay untagged. Viki lists the viewer's current choice first, so a row's id is its label, not its position. Netflix reads Cadmium's matching watch session through its private JSON-string bridge, resolves a track from the current list by `trackId` and passes that exact object to `setAudioTrack`; a copy is rejected by the host. `ASSISTIVE` is audio description and `isNative` marks the original. Player events drive audio updates and refresh the legacy caption probe when Netflix rebuilds its timed-text list. Netflix retains title knowledge through transient manifest/ad/session/element failures and retries only while degraded and visible, with one timer backing off from 250 ms to 5 s; healthy playback has no audio timer. Discovery belongs to each theater client rather than a Cadmium wrapper; page suspension stops work and pageshow/visibility return revalidate it. Exit and RTE-off release ownership and retained data. Disney+ reads Hive's `mediaPlayer.audio` (an expando on `disney-web-player`, visible only in MAIN) through the bridge in `providers/disney/audio-main.ts`; `DisneyAdapter` serves these tracks beside its captions, previews and title. Hive marks audio description (`hasDescribesVideo`) but not the original recording, so its other tracks stay `unknown`. Its ad state is not detected, so the list is never `blocked`. A read that fails for a title that already listed two or more tracks (a getter throwing, a player that cannot be read, a list that shrinks) keeps them `stale` and disabled, retrying with one timer from 250 ms to 5 s while observed and visible; another play id, RTE-off and exit drop them, and `bindingId` names the Hive player object. MAIN passes the live track object to `setTrack`, which Hive debounces for 800 ms with a leading and a trailing call: a newer pick is sent at once and supersedes the pending one, which settles as refused. A pick counts only once `selectedTrack` names it after a media reload that began after the pick has finished (or, with no such reload, at the 8 s deadline); a throwing getter counts as not observed yet. That reload empties the element and restarts its `currentTime` on a new MSE timeline; the item is still the play id, the clock (`providers/disney/clock-policy.ts`) keeps Hive's playhead and rebinds the same player after `loadedmetadata`, and MAIN follows the viewer's playback intent through the switch and a short grace after it: the state at the pick, overridden by any Play or Pause pressed in theater meanwhile. When a reload resumes a title the viewer wants paused, MAIN pauses it again through Hive; it never pauses a title the viewer plays. Providers without any of these declare the `audio` capability `no`.

## Video quality

`ProviderHooks.videoQuality(element, host)` (isolated) adds the settings menu's Video quality row for the player holding `element` (`core/video-quality.ts`). The player lends `VideoQualityMenuHost`, its own settings panel, `ChoiceMenu` and icon helper, and the row with its nested list is one shared view, `mountVideoQualityMenu` in `providers/video-quality-view.ts`, bundled with the providers like the playlist panel so it stays out of the shared scripts. A provider supplies a `VideoQualitySource`: `read()` is cheap and side-effect free and returns the item's levels (highest first), the level the viewer fixed (null for Auto) and the level playing, or null whenever a pick would not reach the content (fewer than two levels, an ad, another item, the integration off); `select(id | null, mediaId)` revalidates the item and the level against the live host and passes null to hand the choice back to the host; `subscribe` reports changes. The view coalesces bursts of changes to one read per frame, reads again on every opening of the settings menu, hides the row without a state and closes its list when the row hides. Pointer and keyboard go through the choice list's own handling; there is no shortcut.

Hosts whose quality API lives in the page cross worlds through `providers/video-quality-bridge.ts`: string-only query and selection events dispatched on the bound `<video>`, so MAIN resolves the player that owns that exact element, answered synchronously in hidden JSON, and a payload-free change ping; MAIN revalidates a selection before calling the host, and both sides normalize with `normalizeVideoQuality`. The host keeps the viewer's choice in its own storage, as for a pick in its menu (YouTube's `yt-player-quality`); the extension stores no quality preference. YouTube reads `getAvailableQualityData`, `getPreferredQuality` and `getPlaybackQuality` and fixes a level with `setPlaybackQualityRange(q, q)` on the `.html5-video-player` holding the video (`providers/youtube/quality-main.ts`), leaves out levels it marks unplayable (Premium) and offers nothing during ads. Twitch reaches its media player through the React props above `.video-ref` and accepts the instance only while its `getHTMLVideoElement()` is the bound video; the item is what the player loaded, a VOD by the playlist `getPath()` names (it reports no channel for one) and a live stream by its channel (`providers/twitch/quality-main.ts`). Generic HTML5 has no quality source: `HTMLMediaElement.videoTracks` lists alternative tracks (angles, sign language), not renditions, and is off by default in Chromium and Firefox; MSE players and Chromium's native HLS choose renditions internally with no page API.

## Titles

Adapters supply `getTitle()` and optional `observeTitle(onChange)`; `MediaFeaturesController` publishes the title chip for the current epoch and adapter, and drops notifications from a replaced adapter. A service adapter's title outranks the native adapter's. Without a service integration, the native adapter also falls back to page metadata: selection lives in `media-features/page-title.ts`, DOM reading and observation in `providers/native/page-title.ts`. A VideoObject must match the playing media, and a heading must be tied to it. A client-side navigation can change the URL before `<title>`, meta tags or the heading, so page values left over from the previous URL are rejected; scoped observers on those elements report the replacement during theater mode only.

Optional `getAuthors()` names who published the item `getTitle()` names (`ContentAuthor` in `media-features/content-title.ts`: a stable id, name, channel URL, avatar, verified flag and a figure already in the page data), owner first in host order. The controller reads it with the title from the same adapter and publishes both together, so the title's epoch, adapter and de-duplication checks cover the authors; it is cheap, side-effect free, observed through `observeTitle`, and null while the provider cannot vouch for the current item. The title plate lends its start to `ProviderHooks.authorByline(element, host)`: the view (`providers/author-byline-view.ts`, bundled with the providers) renders an arrow-shaped panel, behind two switches it follows live from sync storage: the global Settings → Appearance switch (`authorByline`, read by `providers/settings-values.ts` and followed by `providers/author-byline-setting.ts`, on by default) and each provider's own `showAuthor` ("Show the channel"). Global off wins on every provider; global on defers to `showAuthor`; `bylineAllowed` (`providers/author-byline-setting.ts`) is that rule, and the Settings modal shows a service's switch unavailable while the global one is off. While the byline cannot show (either switch off or unread, no admitted author, or a cleared title, which also drops the published authors) the view builds and binds nothing, loads no avatar and starts no accent read; turning it off or leaving theater cancels a read that has not drawn yet. Gate in the view, never in a provider. A provider that leaves the author out of its title because the byline names them (SOOP's streamer suffix) decides with `bylineAllowed` too, from its own copy of the two switches, and republishes its title through `observeTitle` when either changes, so the title row with the byline off is the one it had before the byline. One author's panel is their channel link (a real anchor opening a new tab, with Space under the player's key guard like any `UI_ACTIVATION_SELECTOR` control), or a plain panel without one, and has no popup. Two or more get a popup in the player's menu shell listing every author, one row each: the arrow stands for the first author and is their link (the shell's link trigger: its activation follows the link and closes a hover-opened menu instead of pinning it), or the popup's button when they have none; hover and ↓ open the list (the player leaves ↓ on that arrow and the rows' arrow keys to the view). A change of shape builds a fresh panel, so no popup or open state of the old shape survives it. The panel is content the plate hosts, not its title: the plate's hover rules (`ui/shadow.css`) skip it and it clears the plate's tooltip, so pointing at it or its popup leaves the scrolling title, the Reduce motion reveal and the tooltip alone. Its boundary check (`providers/author-byline.ts`) keeps at most eight authors, links only to the provider's descriptor hosts and avatars only from the image hosts the provider lists. The panel takes its accent from the first author's avatar: when the page is idle the view reads a CORS copy of that avatar at 24×24 (a plain cross-origin image cannot be read back), `providers/avatar-accent.ts` picks its dominant color and moves it into a legible range, and the result is cached by URL and applied only while that avatar still leads the panel. The home button beside the plate (its header row's `.theater-home-pill`) takes the same color for its hover, focus and press: the view sets its `--accent-color` and `--contrast-accent` and an icon shade lifted towards the ink (`--home-ink`, which `ui/shadow.css` reads), and removes them whenever the panel has no color or ends; nothing else in the player takes the avatar color. Each popup row takes its own avatar's accent the same way, read the first time the popup opens and dropped when the list is replaced. An image host without `Access-Control-Allow-Origin`, a gray avatar or any failure keeps the user's accent, so a provider adding an image host should check its CORS headers. YouTube reads the channel from the player response for the expected video and completes it from the owner renderer in that video's watch-next response (ytInitialData or the in-app navigation's): the avatar, badge and subscriber count, or every channel of a collaboration in YouTube's order. A renderer naming one other channel replaces the player's (an Official Artist Channel over its VEVO or Topic uploader), linked as YouTube links that name; Twitch names the live page's channel or the VOD owner from Twitch's video metadata, and takes the display name, avatar and badge from the channel header only while its link names that login.

## Playback and presentation

`playback-surface.ts` defines the player's playback surface and capabilities. `playback-window.ts` handles shared timeline geometry, seek clamping, and pending-seek state. Host clocks and seek dispatch policies live in `providers/timeline/`. Controls consume the generic clock reader and observer rather than reading service-specific datasets or events. A provider whose host forbids seeking in a live stream returns `false` from `liveBounds` (YouTube without DVR), whatever the media's seekable ranges say; the window is then live and not seekable, like media with no seekable range, so the timeline stays inert and no seek is issued, and it `stopsOnPause`: play/pause reads Stop, as the host's own button does.

A host whose live clock is not the media's registers `readClock` and gives `liveBounds` in that clock; its `mediaSeek` and `liveSeek` must then claim every seek, because the element fallback would apply that clock to `currentTime`. A `mediaSeek` may name another time than the target when the host cannot land there, and a `liveSeek` may name a time when the host cannot go live now (an ad); the bar then shows that time while the seek is pending. Twitch's live rewind (`providers/twitch/dvr.ts`) is the example. Rewinding reloads the same element with the broadcast's recording, whose `currentTime` is seconds since the stream started. The live load's `currentTime` is not: it restarts with every load and again when Twitch pauses the load or tears it down for a rewind, and `getStartOffset()` trails a new load. So the live load's playhead is the edge Twitch reports: the seekbar's `liveDuration`, advanced in real time. `getStartOffset() + currentTime` stands in only without a seekbar and on an infinite element, because the player can name the live playlist while the element still plays the recording. MAIN (`dvr-main.ts`) reads rewind availability (`dvrVideoID` with `isDVRUnavailable === false`) and that edge from Twitch's React props on media events, plus a bounded number of `timeupdate`s after a load that published nothing (props mounted late), and publishes them on the video (`data-te-twitch-dvr`). The isolated timeline (`timeline.ts`) trusts that state only while the media agrees with it (infinite live, finite rewound), so a swap in flight, another recording or missing props leave the generic live and VOD rules. Seeks go through Twitch's `dvrSeek` with the live duration Twitch reports. A seek at the edge of the live load is dropped instead of reloading it. A rewind from the live load goes at least `MIN_LIVE_REWIND_SECONDS` back, nearer than Twitch can play without snapping to live or running off the recording. Seeks during a reload wait for it, and only the latest runs, within 8 s.

`ProviderHooks.playback` selects non-video theater targets and opens provider-owned playback sessions through `providers/playback-session.ts`. A session supplies a `PlaybackSurface`, a pointer-catcher capability, a replacement notification and idempotent disposal. Tencent owns WASM discovery, bridge setup and replacement observation; shared UI handles controls and viewport restoration when it receives a replacement. The provider also identifies its embedded player document, excludes its player windows from ordinary frame messaging and validates host-toggle messages against the live frame, origin and existing envelope. MAIN registers `playbackElement` for keyboard ownership. These native presentation hooks stay active with RTE off; metadata remains integration-gated.

`ProviderHooks.hostPlayback(action, video)` lets a host whose player keeps its own playing state take the theater's play and pause, so pausing only the `<video>` does not leave that player believing it plays. The theater asks before it acts on the element (Space in MAIN, the bar and other shortcuts in the isolated world) and the provider returns true once it has done it, false to leave the element to the caller (an ended title, a player it cannot reach, a state that already matches). Disney+ pauses and plays through Hive's `mediaPlayer` (`providers/disney/playback-main.ts`); its isolated half cannot reach Hive and passes the request to MAIN as a cancelable string event (`playback-bridge.ts`) that MAIN cancels once Hive was asked. Hive is always asked first, since its store can trail the element and a call to a model already in that state is ignored; if the element is not in the requested state 250 ms later, or at once when Hive refuses, the element is moved. A newer request, another title, a replaced player, an end and RTE off retire that check. Hive is used with Rich Theater Experience on only. Disney's own pause and play need no work here: Hive drives the element, whose events update the bar.

`ProviderHooks.hostVolume(video)` (isolated) is for a host whose player keeps its own volume and applies it to the element itself, so a level written only to the element is lost at the host's next video. The native playback surface reads and writes the `VolumeTarget` it returns instead of the element (`registeredHostVolume`), so the theater's volume, mute, shortcuts and slider set the host's level and show the level the host reports. Above 100% the boost stays the extension's Web Audio gain over the host at full level. YouTube applies its level again to every video it starts in the tab and scales the element by its loudness normalization (an ad sits well below the level it reports). Its isolated half (`providers/youtube/volume-bridge.ts`) asks MAIN synchronously with string events on the video; MAIN (`volume-main.ts`) calls `setVolume`, `mute` and `unMute` on the player that owns the video and answers with `getVolume` and `isMuted`. Without an answer the target is the element itself, and a player that answers without taking a change leaves the element to the theater from then on. YouTube's API does not change the level new tabs start with (`yt-player-volume`, written only by its own controls); leaving theater keeps the level, as it is YouTube's own. Like `hostPlayback`, the hook applies with the data integration off.

When the media really ends (`ended` on a finite duration; never a pause near the end, a loop or a live stream), `ui/ended-curtain.ts` covers the picture box in black after a 300 ms grace that lets a playlist hand-off pass, holds the title and controls, hides the player's caption overlay without changing the caption choice (host caption layers stay under it in the page), and mirrors the bar's play button (now Replay) and its Next, when shown, in the middle. A seek, new media (`loadstart`, `emptied`), rebinding and exit take it down; the controls' scope owns it.

Provider presentation code owns host containers, discovery preferences, native renderer styling, and stage policies. Shared UI owns viewport geometry, chrome, input, and teardown. Legacy factories under `providers/` compose host implementations by explicit provider selection; a new provider contributes the same pieces through its hooks instead of joining a factory. Cross-world and iframe protocols remain platform responsibilities and must retain their provenance checks.

Stages mount on entry and mount again when theater moves to another element without leaving: on a host's replacement and on Shift+T. `mount` must therefore be repeatable, and a stage that changes the host player it was given (Reddit hides that player's own caption box) moves that change to the new one.

`discovery.prepareShadowRoot` sizes host-owned shadow contents, `sharesPlaybackHost` constrains replacement to the same player and `standbySelector` names containers whose hidden videos are ineligible. Shared discovery helpers read standby selectors through the isolated runtime service, so provider bundles do not import a second registry. A provider without automatic entry omits `watchPlayback`; registering playback presentation does not advertise AutoTheater. Tencent registers metadata and host controls only on its watch-page hosts, and frame delegation only on its exact WASM frame URL under the descriptor's additional `vm.gtimg.cn` host. Other documents on that CDN keep generic behavior.

## Automatic theater entry

`ProviderDefinition.watchPlayback` separates two steps: `pageIdentity` qualifies a
provider's watch URL and returns a stable identity without tracking parameters;
`mainVideo` confirms the primary watch player in MAIN, excluding auxiliary players
and validating host content identity where available. Providers own further
filters: YouTube rejects ads and stale player identities; Netflix also checks its
native session identity when the API is available. Netflix and Disney+ treat ads
inside the primary watch player as part of the selected watch session, so missing
ad-plan discrimination does not block automatic entry on those services.

YouTube's player API can still report buffering at the native `playing` event;
playback readiness therefore comes from the video, while the provider confirms
content identity and excludes ads. Providers without this declaration never enter
automatically. The synchronous string bridge in `providers/watch-playback.ts`
confirms the exact element; the runtime also applies the existing switchable-video
filters and discovery ranking.

`ui/auto-theater-runtime.ts` listens for playback and existing provider navigation
publications, provider-declared watch refresh events, and focus/fullscreen gate
releases, and calls the regular theater entry path. Transition completion also
re-evaluates entry. A released gate can enter the same unentered visit while
playback remains active. Failed provider observation is retried on the next
refresh. YouTube observes the main player's ad-state classes, since ad
completion need not emit another playing event. A provider may also declare
`WatchPlayback.observeReveal`, attached while an entry is still possible and before any
video is found, for host reveals with no event of their own: YouTube's expanding the
miniplayer un-hides the watch page with attribute flips shortly after its last publication
and moves the player into the watch page's container later still, which can land after the
countdown has run out. The global preference defaults on. A provider's descriptor declares an `autoTheater`
boolean setting, also on by default, only when it advertises the AutoTheater capability.
`providers/settings-values.ts` resolves global AND provider enablement; domain exclusions,
RTE enablement and top-frame/watch-player qualification remain independent vetoes.
A service preference covers that provider across its hosts; exclusions retain their existing
domain scope. Disabling a service cancels pending entry and consumes its current visit without
exiting an active theater session. Re-enabling waits for a new watch identity. The global
preference, like the other gates, only blocks while off and does not consume the visit. A visit records
entry so exiting or changing preferences cannot reenter the same content. New content identities reset it.
Where the URL does not name the content (a live channel), a provider may declare the MAIN-only
`WatchPlayback.contentIdentity`, which the watch bridge appends to its confirmation (`<request id>:<id>`,
`[\w-]{1,64}`). The runtime records the first id it sees for a visit; a different one later, while theater is
closed, starts a new visit on the same URL. An unknown id (null) keeps the visit, and while theater is open the
recorded id is dropped, so exiting consumes whatever then plays.
Entry is announced first: once the provider confirms the main video's identity and
playback has been requested (not paused or ended, no media error, a source loading) —
even before the stream can play (`ui/auto-theater-intent.ts`) — a corner notice shows for at
least 5 s from that moment, and entry waits for both that time and actual playback; a
stream still loading when the time ends is simply awaited. The provider bridge confirms identity only;
the runtime decides playing versus loading.

A provider may also declare the optional `WatchPlayback.preparingVideo`, a looser,
countdown-only confirmation for the window after an SPA entry when the host has not yet
revealed, sourced or sized its player. It may return a hidden, sourceless or unsized
content video (a requested play on a sourceless one counts as loading), but never an ad,
an auxiliary player or one whose loaded identity differs from the URL's. It only starts or
keeps the notice; entry at the end of the timer still needs `mainVideo` plus the
switchable-video checks and actual playback, and leaving the watch URL cancels without
consuming the visit. YouTube declares it and also refreshes on `yt-navigate-start` and
`yt-page-type-changed`, because the later publications arrive only once the watch page is
revealed when entering from Home or search. It is a separate bridge query (same
string-only, top-frame, href-checked protocol as `mainVideo`). The notice is keyed by content identity.
Transient losses — pause, end, media error/abort/emptied, `mainVideo`/`preparing` confirmation, a
replaced video element, a YouTube ad — only start a grace (`AUTO_ENTER_CANCEL_GRACE_MS`, one timer
owned by the intent and cleared on dispose). If eligibility returns within it, the same notice and
original deadline continue and the appear animation does not replay; the grace is not extended by
repeated refreshes, which therefore need no coalescing. Once it lapses the notice closes without
consuming the visit and the countdown restarts from the full 5 s when playback resumes. Definitive
changes skip the grace: Click/Escape, a new content identity or leaving the watch URL, a disabled
setting or blocked policy, theater active, fullscreen, a transition, Skip countdown and disposal.
The notice can also mount a non-interactive scrim (`ui/auto-theater-scrim.ts`; currently switched off by
`AUTO_THEATER_SCRIM_ENABLED`, so the page is not dimmed). When enabled it dims the loading host page around the video's box. It is owned by the notice's lifecycle, so the
grace keeps it and every close removes it: cancellation fades it out, entry drops it in the same task
(the theater video already covers the viewport), and Reduce motion removes it without a fade. The cut-out
is re-read only on resize, scroll and video resize. The digit is the full seconds left (4, 3, 2, 1, 0; the first frame shows 4), so 0 is the last second, in which the ring exits before entry. Click or Escape cancels it and consumes the visit.
The optional AutoTheater Skip countdown preference bypasses the notice and its timer;
it still waits for active playback and revalidates every entry condition. Changing
this preference clears a pending notice without consuming the visit. Automatic entry requires an enabled provider, an allowed domain, a
top-level document, active playback, no fullscreen and no focused editable field.

YouTube `/watch?v=…`, ordinary Vimeo clip pages, Netflix `/watch/<numeric-id>`,
Disney+ `/play/<uuid>` (with an optional locale prefix), iQIYI `/play/<slug>-<id>` on www.iq.com, SOOP `play.sooplive.com/<bj>/<number>` (live) and `vod.sooplive.com/player/<number>` (recording), Bilibili `/video/BV…`
(with `p` identifying each part), Bilibili.tv `/<locale>/video/<id>` and
`/<locale>/play/<series>/<episode>`, and Patreon posts
(`/posts/<slug>-<id>`, `/<creator>/posts/<slug>-<id>`) declare this capability.
Netflix requires its watch-page player; Disney+ requires the primary Hive video
inside `disney-web-player` and excludes the auxiliary BTM media client. The primary video is the one
Disney names as `disney-web-player.mediaElement` (MAIN only, `providers/disney/watch-playback.ts`): Disney
replaces its classes, `hive-video` included, with the BTM client's whenever its player UI changes, so classes
decide only when it names none. Catalog
pages stay ineligible, even when previews are playing. Vimeo pages whose video
lives in an iframe remain ineligible. A Patreon post qualifies only when its page holds
exactly one `mux-player` whose single `<video>` (reached through open shadow roots) is not a live
stream and no other video is playing. Pages without `mux-player` (Patreon's own player) qualify when
they hold exactly one non-live `<video>`; galleries, related-post players and embedded iframes stay
manual, and identity is the URL's post id only. Patreon is a pushState SPA whose route changes fire
no `popstate`, so its MAIN-world hook (`providers/patreon/navigation.ts`) publishes one window event
per `pushState`/`replaceState` for the runtime to refresh on. Twitch declares VOD pages
(`/videos/<id>`) and channel pages (`/<login>`, identity `live:<login>`, query ignored); clips, channel
tabs such as `/<login>/videos`, Twitch's own single-segment routes (`/directory`, `/settings`, … in
`providers/twitch/routes.ts`), the front page's featured player, the mobile site and embeds stay manual.
Either qualifies only when its page holds exactly one `<video>`, inside the player's `video-ref`, and no
content classification gate ("Start Watching") covers the player: the stream already plays muted behind
it, and accepting it fires no media event, so the provider's `observe` refreshes entry when the gate
goes. A VOD needs a non-infinite duration (the previous channel's live video during SPA entry is
therefore rejected). A channel page needs an infinite duration and Twitch's media player, reached in
MAIN from the video-ref's React fiber (`providers/twitch/media-player.ts`), reporting the URL's channel
as loaded: after SPA navigation the previous channel's stream keeps playing on the same element for a
few seconds, and an offline channel's page autoplays a past broadcast (finite, no channel), so neither
qualifies; a stream rewound with Twitch's live rewind (its own recording, finite, no channel) does qualify, tied
to the channel by the player controls' content or the recording that channel was seen playing live; the countdown may start while the new stream's duration is still unknown. The channel's
current broadcast (`BROADCAST-ID` of the live manifest, read only while the player reports Playing and
no ad shows) is its `contentIdentity`, so a channel that goes offline and live again on the same page
starts a new visit. Ads stitched into a VOD or live stream are part of the watch session, as on Netflix
and Disney+. Twitch is a pushState SPA too and reuses the shared history publication
(`providers/history-publication.ts`); a raid is a navigation to the raided channel. Tencent
also has WASM/iframe playback; Crunchyroll commonly plays in a separate frame.
These providers remain undeclared until those content boundaries are qualified.
Bilibili confirms the live bpx player manifest (upload kind, BV id and part) and
its exact primary media element, excluding preview and mini-player surfaces.
Patched ad playlists reuse that element; because the public `hasValidAdv()` API
only identifies the playlist, those entire sessions stay manual (including content
after an ad). Missing or throwing player APIs also fail closed.
Its MAIN-world history hook publishes route changes, including part changes;
stale manifests fail closed during SPA transitions. The preparing confirmation
uses the same identity checks while allowing the content video to load.
Bilibili.tv uses a separate provider for its top-document `.bstar-player`: the
live DASH instance must own the exact primary video, and its static manifest
watch URL must match the current content identity. Locale and tracking changes
do not create new visits. Mini-player modes and visible/loading in-stream ad
surfaces fail closed; their mode/style changes refresh eligibility. Missing DASH
state, iframe players and season-only URLs remain manual. Both Bilibili providers
reuse the history publication and shared countdown runtime.
iQIYI confirms the single `iqp-player`'s own direct child video (ad videos sit in its ad container), requires the host's highlighted episode to match the URL, and refreshes on a MAIN-world `pushState` publication. SOOP confirms the one streamed `blob:` video of its `#webplayer #player` (`video#livePlayer`, infinite duration, on live; `video#video`, finite, on recordings), so the placeholder shown before the player terms are accepted and the separate ad element never qualify. Vimeo showcases, live events and OTT pages are also excluded.
Rakuten Viki declares `/videos/<id>v` (with an optional slug) on viki.com. Its player is the page's only
Video.js `video.vjs-tech`, and the player is rebuilt on every episode change without any id on the element, so
identity is the episode whose DASH manifest the page requested last (read from the resource timeline, which
fails closed when its buffer is full); another episode's video is rejected during SPA navigation. Ads share the
element and stay part of the visit. Route changes need no history hook: the rebuilt video's playback events
refresh entry.

A theater session that starts on a declared watch route ends through the
normal exit path when navigation leaves that route, independent of media state or
other videos on the destination page. History traversal, provider navigation
publications and replacement discovery revalidate the route. Replacement videos
on routes with a declared content identity must pass the provider's current
`mainVideo` identity check through the same string-only bridge, including with RTE
disabled. The replacement purpose accepts paused primary media; automatic entry retains its
integration gate. Sessions entered outside declared watch routes retain generic
video discovery and replacement behavior. A provider's optional `playbackPage`
can preserve manual playback routes without a stable URL content identity (such
as season pages); those retain generic replacement behavior and remain ineligible
for automatic entry.

A provider may declare `WatchPlayback.miniplayerVideo` for a player the host parks in a
miniplayer on non-watch routes. MAIN returns the parked video with the content identity its
player reports, or null while that identity is unknown, disagrees between player reads, or
belongs to an ad; a separate bridge query (same string-only, top-frame, href-checked protocol,
also with the integration disabled) carries the identity. The miniplayer is never a discovery,
Switch Video or AutoTheater candidate: `findProviderTheaterTarget` offers it to manual entry
only, when it is pointed at or chosen with the launcher, or when nothing else is a target. A
session entered there is keyed to the miniplayer, not the route: navigation between listing
pages keeps it, the next queue item on the same element keeps it (title, chapters, heatmap and
captions are cleared until the player confirms the new identity, then reloaded), and closing
the miniplayer ends it after the lost-surface grace. Expanding it continues the session as a
watch session once the provider confirms the player for the watch route. YouTube declares it
for `ytd-app[miniplayer-is-active] ytd-miniplayer`; entry re-pins the video after the ancestor
overrides, which remove the miniplayer's containing block, and the YouTube stage hides the
listing page behind it.

The YouTube data readers in both worlds resolve one expected content id: the URL's on watch
routes, otherwise the parked player's confirmed id while the miniplayer shows (MAIN reads it
from the player, the adapter through the miniplayer bridge for its bound video). In that case
matching is strict: data without that id, or any data while it is unknown, is rejected, and the
page-DOM fallbacks (watch heading, `og:title`, document title, rendered heatmap) are skipped
because they describe the page. An empty title hides the chip.

## Video launcher

`ProviderDefinition.launcherPlacement` (for a registered provider, `ProviderHooks.launcherPlacement`) supplies an optional `LauncherPlacement`
(`providers/launcher-placement.ts`). Its `read()` revalidates the current video,
player and native insertion anchor; `null` uses the generic overlay. The separate
RTE `launcher` capability describes this placement support, not automatic entry.
Disabled integrations never create a placement source. Providers own scoped
observation, native control styling and idempotent disposal; shared UI owns the
button, activation, playback gating and removal. Sources are disposed on video
removal, setting changes and navigation. Provider navigation publications reset
pointer selection before a new appearance, including YouTube SPA updates.

A slot may declare `persistent`: the native toolbar then owns when the button is
visible, and shared UI skips the overlay timing (paused-only eligibility, pointer
approach, idle hide, hide-on-play). The button stays mounted while the player,
anchor and the usual gates (setting, RTE, size, picture-in-picture, fullscreen and
theater exclusions) allow it. Without `persistent`, a slot follows the overlay's
pointer timing. The tooltip always carries the user's theater shortcut in square
brackets, whichever surface renders the button.

YouTube inserts immediately before the autoplay control in the right cluster,
without moving any existing controls, including other extensions' buttons, and
declares the slot `persistent`. A missing anchor falls back to the overlay, as does the
miniplayer, which keeps the right cluster hidden. The native `ytp-button` class supplies
control color and the monochrome mark uses `currentColor` with a transparent
play cutout and no background. Generic overlays use the `left-third` slot: a 12 px inset from the left edge and
one third of the video height down (clamped inside the margins for tiny videos),
regardless of page overlays or native controls. Dynamic placement is
intentionally retained behind `ACTIVATOR_DYNAMIC_PLACEMENT` in
`ui/video-activator.ts` for possible reuse; it is disabled by default and the pure
placement algorithm remains independent of that runtime flag. Provider slots
still take precedence. Generic overlay slots remain frozen for each
appearance despite page chrome mutations. A changed video rectangle or viewport
removes and remounts the button rather than moving the mounted control. Playback
ends the overlay launcher only when the viewer started it: a pointer press on the video, or a
key press inside its container, within `ACTIVATOR_PRESS_WINDOW_MS` before `play`. Any other
start is autoplay and leaves the launcher available, however long after the load (a press
elsewhere, such as accepting a consent banner, does not count; nor does `userActivation`, which
that click would also satisfy), as does any start within `ACTIVATOR_PLAY_GRACE_MS` of the page load
(or of an SPA visit's start, when the navigation click still lands on the page). The classification
is latched per video at `play` and discovery. When the viewer starts playback while the launcher is
shown, it stays for `PLAY_LINGER_MS` (3 s) and then hides like the idle fade; pointer movement does
not extend that, keyboard focus on the launcher keeps it, and pause, removal, navigation and entering
theater cancel it (persistent provider slots have no such timing). Pausing makes it eligible again through the same proximity selection.
There is no additional polling.

## Native chat

`chat/types.ts` defines `ChatSurface`, a description of the page's existing chat container, identity, live/replay kind, optional iframe and ancestors needed for presentation. It does not render messages or expose account actions. Providers supply their detection and identity checks through `ProviderChat` (`providers/youtube/chat.ts`, `providers/soop/chat.ts`, `providers/twitch/chat.ts`), registered in both worlds so MAIN's entry shortcut capture also leaves chat keys alone, with the palette adapter only in the isolated world. Keys on chat elements belong to the service on `matchesHost`, or on the wider `matchesEventHost` when the service shows chat outside its watch routes; a theme's `portals` names the service layers outside the chat (menus, emote pickers) whose insertion or removal re-applies the palette. `ChatController` owns visibility, width, geometry, observation and cleanup. It runs no timer on a page without chat: routes are noticed through `popstate`, YouTube's `yt-navigate-finish` / `yt-page-data-updated` and the Twitch and SOOP history publications, and shells through a mutation observer scoped to watch routes. The one timer left re-reads every 2 s while a native control is waiting to open the chat, unless the provider's `observeVisibility` watches the bound surface for open/close flips that change no structure; that watch belongs to the surface and is dropped when it is replaced and on stop. The player runtime starts and stops the chat session on theater entry and exit. `ui/chat.ts` renders one shared toggle, width slider and theme select, and persists visibility, width and theme per service; pending writes flush on session stop and `pagehide`.

On entry and each new watch identity, native visibility from the service adapter takes precedence over saved visibility. A collapsed native activation starts hidden; unavailable measurement falls back to the saved choice. In-theater toggles override that seed for the current content and remain saved for this fallback. Width and theme still persist independently; saved data is retained. Visibility discovery is synchronous and uses the same content identity checks as surface discovery.

SOOP's chat is in the same document as its player (`#chatting_area`, with the panel `.chatbox` inside, shown while `#webplayer` has `chat_open`); its palette adapter (`providers/soop/chat-theme.ts`) reuses SOOP's own dark mode, whose chat rules key on an unanchored `[dark=true]` ancestor: the attribute on `#chatting_area` darkens the chat alone, and an owned style paints the column, whose own dark rule is anchored above the player. Light needs nothing on a light page and is unavailable while SOOP's site dark mode is on (`html[dark=true]`), which darkens the chat from the root. The player's own chat button opens a panel closed before theater, and the panel's close button hides it by dropping `chat_open` and the column's display; neither raises a structural mutation, so SOOP observes only `#webplayer`'s class for `chat_open` flips. A close in theater counts as hiding the chat with the theater toggle (the picture takes the column, and the choice is saved); the toggle reopens it through the player button. `ChatThemeSession` owns palette readiness, document identity and restoration. `ChatThemeAdapter` supplies `apply` and `restore`; Twitch discovers the complete native palette class, while YouTube maps known compiled aliases to existing native palette tokens in the original chat document. An unavailable palette restores service appearance and keeps the requested preference. Chat layout and theme changes preserve the native container and iframe. Native menus, portals, keyboard events and chat-only documents retain service ownership. [Usage and qualification](research/native-chat-validation.md) distinguish the implemented behavior from replay/account/browser coverage still needed before release.

## Adding a feature

`ProviderHooks.playbackEnd` (isolated world) supplies a `PlaybackEndSource` for the
bound element. `ended()` returns true/false when the provider knows the content
state, or null to defer to the playback surface. Its `observe` callback feeds the
same curtain grace and teardown lifecycle as native media events; the returned
cleanup owns all observation. Providers must reject stale media/visits and ads,
report resumption, and defer when RTE is disabled. No provider timer advances
playback: autoplay progress and activation remain in `ServiceActionSource`.

`ProviderHooks.endScreen` (isolated world) supplies `EndScreenSource` from
`src/core/end-screen.ts`. The source belongs to one controls scope and bound media
element. The shared curtain passes its container, translated region label and a
fresh `DisposableScope` to `mount` on each appearance. That scope is the mount's
epoch: the provider rejects callbacks/clicks after `scope.isDisposed`, and adds
all nodes, observers and subscriptions to its cleanup. Hiding the curtain disposes
the mount before removing its container; controls teardown also disposes the source.
Providers own rendering, styles, extraction and native navigation. The source's
subscription invalidates host availability; `hostEndsPlayback` lets a native
countdown keep the picture instead of showing even the plain curtain. The same
method on `ServiceActionSource` lets a host's live post-play step do so. The curtain is triggered only by a real media end, never a pause. Empty
provider content leaves the existing Replay/Next screen unchanged.

The tiles, the recommendations switch and their stylesheet are one shared view (`providers/end-screen-view.ts`, keyed by the provider's id in `providerSettings`); a provider supplies only a snapshot and an activation. An item's optional `href`, an absolute http(s) URL on the page's own origin, makes its tile a real link: a plain click or Enter still runs the activation, while modified and middle clicks and the context menu stay the browser's; any other value leaves a button. YouTube reads its rendered end grid. Bilibili (CN) reads its ending panel (`.bpx-player-ending-panel`), which it fills only when nothing follows: a following part or series item switches through `pushState` at once and never shows it. Tiles carry a title and cover there, completed from the matching sidebar cards (uploader, views, duration), and a click goes through Bilibili's own tile; only a tile matched to a card links to its video. With autoplay on, the first tile carries a running countdown ring and a cancel control: the curtain yields while they are usable, Play now and Cancel are `ServiceActionSource` actions on Bilibili's own controls (the ring has no readable progress, so none is shown), and the viewer's autoplay setting is only ever read through that effect, never changed. Cancelling or autoplay being off leaves the tiles. The ended signal needs no `playbackEnd`: the video ends and `emptied`/`loadstart` fire on every switch.

1. Define a small shared contract for the feature, including availability and cleanup where needed.
2. Implement the interface once in the player using only that contract.
3. Implement each host's data and commands inside its provider (see below), exposed through a hook on that contract.
4. Test provider identity/expiry guards separately from generic rendering and lifecycle behavior. Verify the installed extension on the real host for behavior that a DOM fixture cannot prove.

## Adding a service integration

Every new RTE integration is a per-host provider that loads asynchronously with its host and registers itself; none is added to the shared bundles. [SOOP](../src/providers/soop/) and [YouTube](../src/providers/youtube/) are the references; start from `soop/provider.json`, `soop/isolated.ts` and `soop/main.ts`. Crunchyroll, still wired into the shared scripts, is legacy and migrates next. A change may edit their code in place but must not add shared-code coupling.

- **Descriptor.** `src/providers/<id>/provider.json` is the single source of truth for the provider's id, hosts, entry files and injection time; the parser in [`scripts/provider-descriptors.ts`](../scripts/provider-descriptors.ts) defines the fields. The id is one of `MEDIA_PROVIDER_IDS`. After editing it, run `pnpm exec tsx scripts/provider-descriptors.ts` to regenerate the host catalog (`providers/catalog.ts`) and the manifest `content_scripts`. Never hand-edit those. Build and packaging details are in [building.md](building.md).
- **Settings.** Optional `settings` contains boolean declarations (`id`, `type`, `default`, `label`, `description` message keys). The generator emits a separate settings export so modal metadata stays out of shared bundles. `providers/settings.ts` supplies the shared normalizer/store; options and isolated providers use the single `providerSettings` sync namespace. A global switch over one provider setting on every service (the byline's `authorByline` over `showAuthor`) is its own sync key, read by the shared view it gates: off wins, on defers to the provider's setting. Loading never writes; changed preferences merge into the latest namespace and are observed live with owned listeners. Declare `autoTheater` for every provider advertising that capability; its default must agree across descriptors and the generator derives the runtime default from them.
- **Broker admission.** Optional `mediaFetch` rules declare a media kind, exact HTTPS host and anchored pathname expression. The generated catalog admits these URLs in both the page runtime and the registry-free background broker; credentials, custom ports, other kinds and unmatched paths remain rejected. Keep rules limited to caption/preview metadata; never admit playback streams or license endpoints. Runtime-only admission can still use `allowsMediaFetch`.
- **Home pill.** Optional `home` declares the canonical HTTPS destination on a descriptor host. The generated catalog supplies it to `serviceHomeUrl` independently of runtime registration and RTE enablement; without it, legacy mappings and the page-origin fallback remain.
- **Loading.** The generator emits static `matches` for the descriptor's hosts (both dotted DNS spellings) and excludes them from the generic rules, so the provider's isolated and MAIN scripts load at `document_start` only on its hosts, in every frame of those hosts, and nowhere else. Never gate loading on `t`, theater entry or `document_idle`.
- **Hooks and registration.** The isolated and MAIN entries each call `providerRuntime(world)?.register(hooks)` with `ProviderHooks` (`providers/provider-api.ts`): adapter, watch playback, stage presentation (`ProviderStage`), video discovery (`discovery`), native caption source factory (`hostCaptions`), page-title policy (`titleFromPage`), element-reset refresh (`refreshOnElementReset`), timeline, launcher placement, service actions, navigation, playlist panel (`playlistPanel`), video quality (`videoQuality`), author byline (`authorByline`), host volume (`hostVolume`), chat, MAIN-world harvest, page fetch, seek, probe, asynchronous probe and install. Each hook belongs to one world (adapter, stage, discovery, host captions, title policy, element-reset refresh, timeline, launcher placement, navigation, playlist panel, video quality, author byline, host volume and service actions: isolated; `install`, harvest, page fetch, seek, `probe` and `probeAsync`: MAIN); `watchPlayback`, `chat`, `events` and `allowsMediaFetch` register in both, so MAIN's entry shortcut capture also leaves the chat alone. The types enforce this: `ProviderRuntimeApi<'isolated'>.register` takes `IsolatedProviderHooks` and `<'main'>` takes `MainProviderHooks`, so a hook registered in the wrong world fails to compile instead of being silently ignored (`providers/provider-hooks-world.test.ts` pins this). A new hook is added to the shared, isolated-only or MAIN-only group in `provider-api.ts`. `discovery.abandonedVideo` names a still-connected video the host has emptied for good (Twitch's reloaded player), so a loaded replacement may take over the session, and `discovery.rankBest` picks the theater candidate among the page's videos (Netflix's on-screen player over a blurred hero); like `stage` they apply with the data integration off. Navigation reads host controls (`readControls`), a host queue (`queue`) or, for directions neither offers, `fallback` steps (Netflix's Next, which outlives the toolbar it unmounts); `players` names host players whose own structure, class or `data-videoid` changes refresh it and `paints` the countdown or clock paint inside them that never does; `controls` adds host control elements beyond buttons and links (Disney+'s `play-next`), and `retainCache` lets a provider cache an expensive host lookup (Disney+'s Next hosts deep in shadow roots) only while the watcher observes the document, which invalidates it on every structural change. Registered harvest is text and JSON; a provider whose host requests metadata as XHR Blobs lists those targets in `blobTextTargets`. The core reads them as UTF-8 text through the bounded stream reader (`platform/blob-text.ts`): within the same cap and a 15 s deadline, and only while no navigation happened since the read began. A visit signal (`platform/navigation-visit.ts`, an AbortSignal per page visit, installed only when a provider declares Blob targets) ends on every committed navigation, including a return to the same URL, on a URL that differs from the visit's, and on back/forward, a hash change and page hide/show; a state-only `replaceState` keeps it. Its end cancels the reader, and a late completion is dropped. Committed navigations come from the Navigation API (`currententrychange`), whichever method or API made them. Where that API is missing (Firefox versions our minimum still allows), wrapped history methods stand in, re-checked at each read's start, chunks and completion; a host that replaced them ends the visit. The residual there: an A→B→A round trip through a native history method reached without replacing the property goes unseen. The same watcher is lent to MAIN providers as `services.navigationObserver()`, installed on first use, so a provider whose MAIN reads belong to a page visit (Bilibili's snapshot cache) follows committed navigations without wrapping history a second time. Binary bodies such as BIF thumbnail sets are `binaryTargets`: the core reads the fetch clone or the XHR `arraybuffer`/`blob` body itself, up to `MAX_BINARY_HARVEST_BYTES` (16 MiB) with the same 15 s deadline, skipping the text Content-Type check, and passes the bytes once to `binary` while the page URL is unchanged and the provider's integration is on. A binary target never reaches `json`, `text` or `response`, and the provider still validates the bytes (format, frame count) before using them. Twitch is the reference for both and for `wrapFetch: false`: its host replaces fetch with its own transport, so only the Response and XHR observers harvest there. Stateful shared owners (page fetch, probe, element tokens) come from `ProviderServices` on the runtime API, never from a second bundled copy. A snapshot that needs page requests (metadata APIs) is a MAIN `probeAsync(signal)`; the provider's isolated code (one requester per provider, normally its adapter) asks for it with `services.requestProviderProbe(id, timeoutMs)`. That resolves to the provider's unvalidated value, or null when MAIN refuses (no such registered hook, integration off), on timeout (also when the MAIN runtime is missing), or when a newer request for the same provider supersedes it. MAIN answers each request once, after the promise settles, and checks admission again then (an integration switched off meanwhile answers null). It aborts the read's `signal` and drops its result on a newer request for the same provider, at the requester's own timeout (the request carries it) and when the MAIN runtime tears down. Requests and replies cross worlds as JSON strings shaped in `protocol/page-requests.ts`. Request ids only correlate a reply with its request: page scripts see these events and can forge a well-shaped reply, so the provider must validate the value it receives and reject results for a page it no longer shows. Registration runs before the shared runtime starts and is closed afterwards; the registry (`providers/runtime-registration.ts`) refuses hooks for a host that does not match the descriptor, and a missing or rejected registration leaves generic HTML5 behavior. Shared code reads the registered hooks and capabilities and never imports the provider.
- **What stays out of shared code.** No service code, host checks, selectors or branches in `entries/content.ts`, `entries/main-world.ts`, `src/ui`, `src/core`, `src/platform`, `src/chat`, `src/media-features`, `src/protocol` or the shared `providers/` files. A missing capability gets a new generic hook or contract that the provider fills (see Adding a feature), not a branch. The shared edits a new integration may make are declarative: its id and flag in `media-features/provider-flags.ts`, its row in `providers/capabilities.ts`, and `_locales/` strings. The build rejects provider code in the shared scripts and runtime owners duplicated into a provider script (`provider-boundaries` in [`scripts/build.ts`](../scripts/build.ts)).
- **Consistency test.** [`scripts/provider-descriptors.test.ts`](../scripts/provider-descriptors.test.ts) fails when the descriptors, generated catalog, `manifest.json`, provider registry and entry inventory disagree, on overlapping or malformed hosts, and when provider modules leak into shared bundles. Do not edit it to make a new provider pass; fix the descriptor or regenerate.
- **Verification.** Prove load scope as well as behavior: the provider is present on its hosts and frames, absent from look-alike hosts, and generic playback is unchanged with RTE off. The installed-extension smoke for this is in [`scripts/smoke/providers.ts`](../scripts/smoke/providers.ts).
- **AutoTheater.** A provider whose capability row declares `autoTheater: yes` also proves automatic entry installed, on the host's real watch URL shape (language routes and all) and after the host's own client navigation to another video: call `assertAutoTheaterEntry` ([`scripts/smoke/provider-auto-theater.ts`](../scripts/smoke/provider-auto-theater.ts)) from its smoke. A fixture that mirrors a stale page shape proves nothing, so build the fixture from the live page (Vimeo's clip pages dropped `playerConfig`; fixtures kept it). [`provider-auto-theater.test.ts`](../scripts/smoke/provider-auto-theater.test.ts) fails for a declaring provider without the call; its known-gap list may only shrink.

### Staged provider extraction

A descriptor may enumerate `legacySharedFiles` while a provider migrates feature by feature. These exact, pre-existing files may remain in the shared bundles; every other file under the provider is host-only, including the descriptor entrypoints. The registry keeps one definition per id, retains the legacy MAIN startup gate and composes a registered adapter alongside the legacy one. Remove exemptions as the remaining features migrate; do not add new shared implementation to the list.
