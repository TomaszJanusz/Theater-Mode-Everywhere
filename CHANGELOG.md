# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- YouTube and other supported services keep working when a script on the page locks the browser function they load data with (`fetch`). The extension's hook then left that function missing, even with the site on the exclusion list; on YouTube, search, opening another video and captions stopped working, and it could say you're offline.
- In the Raised layout, video wider than about 2:1 (such as 2.35:1 films) no longer goes to the top above a tall black bar. It moves up at most until two subtitle lines at your chosen size fit below it, so a tall letterbox stays split evenly around the picture. When two lines don't fit (large subtitles in a small window), it is raised fully as before. 16:9, 1.85:1 and taller video is unchanged.
- With Rich Theater Experience on, YouTube's Most Replayed heatmap shows in theater mode on videos opened from another YouTube page, such as Home, search, a recommendation or autoplay. Before, only a video loaded directly had it. A video without Most Replayed data shows none.
- With Rich Theater Experience on, a YouTube channel page's trailer no longer shows the Most Replayed heatmap of an earlier video in theater mode when you open the channel from a video or return to it. It can still appear while that video sits in YouTube's miniplayer.
- On Netflix, the subtitle menu in theater mode opens on the subtitle track Netflix is showing, instead of Off while subtitles are on screen. If subtitles are off in Netflix, it still opens on Off, and a language you chose in the extension still comes first. With subtitles on, entering theater mode now shows the Subtitles notice, and Raised only with subtitles raises the picture.
- A subtitle language you chose comes back in theater mode as soon as a video offers it, on every site, after a video that lacked it showed another language. If you have not chosen one, subtitles on Disney+ and Reddit follow the service when the next video starts, including the variant, such as English with sound descriptions, or Off. On Disney+, a video that starts before the player has reloaded keeps the previous subtitles.
- Turning subtitles off and on again in theater mode brings back the exact track that was showing, such as Spanish (Spain) or English with sound descriptions, instead of the first track of that language. This applies to every site with several tracks in one language, including Netflix, Disney+ and YouTube. If the track is no longer offered, one in the same language is used as before.
- When the extension updates while a video page is open in Chrome or another Chromium browser, the player in that page now asks you to reload it. The notice shows the first time you enter theater mode, and whenever you choose Extension settings, Customize shortcuts or the sleep timer, which did nothing there without saying why.
- The NEW badge on the toolbar icon goes away when you open Update highlights. In rare cases it stayed on afterwards, until the browser started the extension's background again.

## [2.2.0] - 2026-12-22

### Added

- With Rich Theater Experience on, YouTube playlists, mixes, "Play all" and queues get a Playlist button beside Previous and Next (Shift+Q, customizable in Settings). It opens a list above the bar with each video's position, thumbnail, duration, title and channel and the playing one highlighted; choose one with the mouse or keyboard. A long list shows as much as YouTube has loaded, and YouTube's own lists (queue, Watch later, Liked videos, channel uploads) use the extension's language.
- Sleep timer in the player's settings menu: choose 15, 30, 45, 60, 90, 120 or 240 minutes, or Off. One timer covers the whole browser profile, can be changed from any tab, and pauses whatever is playing in theater mode across tabs when time is up. A browser restart turns it off. While running, a moon badge with minutes left sits beside the settings button and opens the setting when clicked; Shift+S (customizable in Settings) steps through durations and back to Off.
- Choose video quality in theater mode on YouTube and Twitch (live channels and past broadcasts): with Rich Theater Experience on, Video quality in the player's settings menu lists offered resolutions (such as 1080p60 or 480p) and Auto (naming the current resolution), working by mouse or keyboard without signing in. YouTube remembers your pick across videos like its own menu. Hidden during ads, on DRM or account-gated services (such as Netflix, Disney+, Crunchyroll and Viki), and on other sites.
- AutoTheater now starts on Twitch live channels (twitch.tv/<channel>) once the stream plays, with the usual countdown. Opening another channel, following a raid or a channel going live again counts as a new stream, while exiting keeps it off for the current stream (including in-stream ads). Behind Twitch's content warning, it waits until you choose Start Watching. Offline channels, clips, directory pages, the front-page stream and embeds stay manual.
- Search field at the top of Settings → Keyboard shortcuts: type part of an action's name or description, or a key such as shift, q or alt+r, and only the matching shortcuts and their groups stay, with a count of how many are shown or No shortcuts match. Case, accents and extra spaces don't matter, and it works in every language. Esc or clearing the field brings back the full list. Shortcuts can be changed and reset as before while the list is filtered.
- With Rich Theater Experience on, the title row on YouTube, Twitch, bilibili.com (CN), SOOP, Vimeo and Patreon leads with the channel's name and avatar in an arrow tinted in its avatar color (or your accent); click opens it in a new tab. Collaborations list all channels on hover or ↓ in their own color. YouTube music videos name the artist, not VEVO/Topic; on SOOP the streamer moves from the title. Turn it off in Settings → Appearance (Channel beside the title) or per service (Show the channel).
- Echo reduction in the player's Audio settings (Off, Light, Strong; shortcut unassigned by default) shortens room echo trailing speech. Acting only in speech frequencies on decaying tails after speech, it leaves deep bass, highs and most music as they were, adapting to each recording in seconds. It cannot remove echo under spoken words, word endings may soften with the tail, and music can dip at accents or speech-to-music cuts. Unavailable on DRM-protected video or sites blocking WebAssembly.
- With Rich Theater Experience on, Reddit video posts show the post's title in theater mode instead of the subreddit or page name, and their captions work: the subtitles menu lists the captions Reddit has for the video, and they come on by themselves when Reddit's own captions are on. Moving to the next video post with Shift+T, or opening another post, brings its own title and captions. Videos Reddit has no captions for offer none.
- With Rich Theater Experience on, the channel name on a YouTube recommendation on the end curtain opens that channel in a new tab while theater stays, with the mouse or keyboard; a collaboration's names stay plain text. Recommendations on YouTube and bilibili.com (CN) also light up and enlarge their thumbnail when pointed at or focused, with the focus ring around the whole recommendation. Reduce motion makes the change instant.
- Pause other tabs in Settings → Features (off by default): when the active tab plays sound, audible media in other tabs and windows pauses (music included, even outside theater or on excluded sites) and stays paused. Background playback and sounds under 10 seconds never pause other tabs, and quiet scenes won't re-pause one you resumed. Calls, muted media, and Chrome/Edge picture-in-picture (Firefox pauses it) are left alone; sound without a video or audio element (some games) isn't detected.
- When audio effects or volume boost make the sound lag the picture noticeably, the Audio section of the player's settings menu says by about how much and how to remove it. Once a video plays through the effects, the browser no longer corrects the delay of the audio device, so a device with a lot of delay of its own puts the sound behind the picture; the note shows from 110 ms. Turning the effects off does not end the delay; reloading the page with effects and volume boost off does.
- Theater mode remembers its own volume on this device: each theater session starts at the level you last chose in theater mode, on any site and in any tab, also after a reload. On YouTube it becomes YouTube's volume in that tab. A level chosen in one tab does not change tabs already playing in theater mode. Sessions start at 100% at most: volume boost stays a choice for the current session. Mute and silence are not remembered; until you first change it in theater mode, each site keeps its own.

### Changed

- The short description shown on the browser's extension page and in the stores is reworded in all 16 languages and no longer mentions HTML5. The store descriptions are shorter, open with a warm, personal introduction to theater mode, and the Firefox listing now names every supported service.

### Fixed

- A setting you change in one tab is no longer undone when you then change something in another open tab, such as one left in the background or still loading at the time: the chat's width, theme and visibility, the subtitle style, and the subtitle and audio languages remembered per service. Each tab now saves only what you change in it. A subtitle slider is saved when you release it.
- Twitch's live rewind now works in theater mode on streams where Twitch offers it to you: click or drag the timeline, or use the seek keys, to rewind from the live edge, which goes at least 30 seconds back, as near as Twitch can reliably play. While rewound, the bar shows you are behind live, and clicking LIVE goes back to the live edge. Before, the timeline was locked at live, and a rewound stream looked like a finished recording with no way back to live. Streams without rewind behave as before.
- In Firefox, Twitch live channels now get the live timeline in theater mode, as in Chrome and Edge: LIVE instead of an elapsed time and over two billion hours left, and where Twitch offers no rewind, a bar that cannot be dragged and seek keys that do nothing. Before, Firefox treated the stream as a recording thousands of centuries long, and screen readers announced it that way.
- Space now pauses and resumes the video in theater mode on sites whose player keeps its video inside a web component, such as Reddit posts, the Reddit feed and Reddit embeds. Before, Space did nothing there, while the play button and a click on the picture worked. Space in a text field still types a space.
- On Twitch past broadcasts behind Twitch's content warning ("intended for certain audiences"), AutoTheater now waits until you choose Start Watching instead of entering theater behind the warning.
- YouTube chapters show in theater mode again on videos opened from another YouTube page, such as Home, search, a recommendation or autoplay: the timeline marks them and the preview names them, as YouTube's own player does. Before, only a video loaded directly in a new tab had them. Chapters written in a description with the time after the title, such as "Intro - 0:00", are also recognized: on YouTube when it supplies no chapter list, and on Patreon.
- Recommended videos on the end curtain are now real links on YouTube and bilibili.com (CN): right-click offers Open link in new tab, Ctrl/Cmd-click, Shift-click and middle-click open the video in a new tab or window, and the browser shows the address on hover. A plain click or Enter still continues in theater mode, and keyboard focus stays on the same video when the list updates. Bilibili tiles that cannot be matched to a video stay plain buttons.
- On the end curtain, the Show recommendations switch now follows the language chosen in Settings instead of the browser's.
- On YouTube videos that also carry broadcast captions, such as English - CC1, theater mode shows the subtitle track chosen in its menu, such as English (auto-generated), instead of the broadcast track YouTube loaded on its own. Subtitles whose timing arrives in pieces, such as broadcast captions sent two letters at a time, show whole words with normal spacing instead of a gap between every piece.
- On YouTube live streams that cannot be rewound, the progress bar shows LIVE and cannot be dragged, the seek keys do nothing, and play/pause is a Stop button that resumes at the live edge, as on YouTube. Before, seeking back left a spinner turning and play/pause could fall out of step with the video.
- After leaving theater mode on YouTube, YouTube's own player controls fit the player again when fullscreen was switched on or off in theater mode, including when leaving theater mode from fullscreen: the chapters on the progress bar stay on one line, and the settings menu opens at its full height instead of as a thin strip.
- On Twitch, opening another live channel or following a raid in theater mode now shows the new stream's title in the title row. Before, it could keep the previous stream's title for a moment and then stay empty.
- On bilibili.com (CN), when bilibili moves on to the next video by itself in theater mode, the title row now names that video instead of keeping the previous video's title.
- On YouTube, the volume set in theater mode is now YouTube's own volume: it stays when YouTube starts another video (autoplay, a playlist item, a recommendation), and the volume slider and mute follow YouTube's player, also during ads, which YouTube plays quieter. Before, the next video went back to YouTube's earlier volume while the slider still showed the new one. Leaving theater mode keeps the volume.

## [2.1.0] - 2026-11-02

### Added

- A short setup opens once on a fresh install, in a single tab, and asks a few things before anything is saved: the language, which services get Rich Theater Experience features (all, the ones you choose, or none), how theater mode starts (the theater key only, the key or a button on videos, or AutoTheater), whether to hold Seek Forward for 2x speed and use Volume Boost, the accent color, the layout (Centered or Raised) and whether to pin the player controls. Every answer can be changed later in Settings. Skipping the setup or closing the tab changes nothing else.
- Updates, reinstalls and installs whose settings already sync from another device never open the setup. A fresh install now starts with AutoTheater off until you choose it; existing installs keep their setting. The setup works by keyboard, with screen readers and in right-to-left languages.
- Settings → About can run the setup again, or first reset every setting to how a fresh install starts, also on devices that sync your settings. It asks first and keeps excluded websites and keyboard shortcuts unless you tick them too.
- With Rich Theater Experience on, the end curtain on YouTube and bilibili.com (CN) shows up to three recommended videos with thumbnails, durations and channel or uploader details when a video ends; on YouTube this includes the end after a post-roll ad. Choose one with the mouse or keyboard to keep watching in theater mode. Pausing never shows recommendations, and if the service supplies none, the Replay screen stays.
- Native autoplay on the end curtain appears as Play Now and Cancel, with a countdown on YouTube. Cancelling leaves the Replay screen and recommendations available. On Bilibili, parts and series items that follow still switch at once.
- Recommendations on the end curtain can be switched off and on with the switch under them, or in the service's Settings in the extension options. Services that support AutoTheater also have an individual switch there; the global AutoTheater switch and website exclusions still apply.
- When playback ends, the player shows a black screen with a Replay button instead of the last frame. It covers only the picture, so the chat stays, and it appears a moment after the end, so a playlist that moves straight on never flashes it. The title and controls stay, subtitles stay hidden, and Next sits beside Replay when the playlist has one. Seeking back, Replay or a new video removes it. Reduce motion shows it without fading.
- The Replay screen never shows on live streams or looping videos such as Shorts. With Rich Theater Experience on, a service's own next step, such as Netflix's next episode countdown or the Disney+ end card, keeps the picture instead; after a series finale, or once you close that step or cancel its countdown, the black screen appears.
- Choose the audio track in theater mode: when a video offers several, such as YouTube's dubbed versions, Audio track in the player's settings menu lists them and marks the original. With Rich Theater Experience on it works for Netflix watch pages (dubs, original and audio description), Disney+ (languages and audio description; the picture reloads for a moment and a paused film stays paused) and YouTube watch pages, the miniplayer and embedded players. Elsewhere it works only where the browser exposes the video's audio tracks; live streams offer none so far.
- The audio language or original audio you pick is remembered per service, like the subtitle language, and a later video uses it when there is an unambiguous match; Default forgets the choice. It is applied only when a video loads, once per video, never over a track you chose yourself, never during ads (except on Disney+, whose ads are not detected), and audio description or commentary tracks are never chosen automatically. Entering theater on a video you are already watching never changes its audio.
- The subtitle notice in the corner is now one language notice with a row each for subtitles and audio, such as Subtitles English and Audio Français. It appears when you pick an audio track, choose Default, or your saved language applies, and adds a row when a track could not be switched to. A spinner shows while subtitles load, and the notice stays at least 4 seconds. Reduce motion makes its changes instant.
- Rich Theater Experience for SOOP (sooplive.com): theater mode on live broadcasts and recordings shows the title with the streamer. On recordings it marks chapters from the title history, moves to the previous and next recording, and offers SOOP's "next video" countdown as an action. AutoTheater works on both, and a live stream that loads paused can be started with the theater Play button or playback shortcut. SOOP shows no subtitle tracks or timeline previews. It can be switched off in Settings → Features.
- SOOP's own chat shows beside the video on live broadcasts and recordings, with the same show/hide toggle, resize handle and Light / Dark theme as Twitch and YouTube chat. Dark uses SOOP's own dark colors for the chat only, and Light is unavailable while SOOP's own dark mode is on. Closing the chat with SOOP's own close button hides it like the toggle, and the picture takes the freed space.
- Rich Theater Experience for iQIYI (iq.com): on episode pages theater mode shows the series title with the episode label, marks the intro and outro on the timeline, moves to the previous and next episode, and AutoTheater can enter theater. iQIYI has no skip-intro button or timeline previews on free episodes, so neither is shown. It can be switched off in Settings → Features.
- On iQIYI, theater lists the episode's subtitle languages and selects them through iQIYI's own menu, and its audio tracks (original and dubs) through iQIYI's own Audio menu. iQIYI's own player shows the subtitles, and Off hides them while in theater. A language chosen in theater stays selected in iQIYI after you leave; if you never chose one, iQIYI's default shows again.
- Rich Theater Experience for Rakuten Viki (viki.com), loaded only on Viki pages: choose any of the episode's subtitle languages from the player's subtitle menu, or Off. In theater the menu replaces Viki's own subtitles; with Viki switched off they stay on screen above the controls bar. Dubbed episodes get Audio track in the player's settings menu.
- Viki also gets timeline preview thumbnails, Intro / Credits chapters on the seek bar, Skip Intro and Next episode buttons that appear when Viki shows them, a next-episode button in the player bar, and AutoTheater on episode pages. It can be switched off in Settings → Features. The previous episode and episode queue are unavailable, because Viki loads its episode list only when its own Episodes panel is opened.
- Czech and Slovak translations for settings, the extension popup, player controls and store listings.
- British English wording in the extension and store listings.
- On YouTube, theater now works on the miniplayer: with a video playing in the corner of Home, search or another page, press the theater shortcut or the video launcher on the miniplayer to fill the window with it. The title, chapters, heatmap, previews and subtitles are that video's own. It stays in theater when the next video of a playlist or queue starts, and follows you between pages.
- Expanding the YouTube miniplayer keeps theater on the video page; closing it or leaving theater puts the miniplayer back in its corner, still playing. AutoTheater never starts on the miniplayer, hover previews and Shorts are still never a target, and leaving a video page in theater still ends theater.
- Navigate the player bar from the keyboard: W opens the controls bar and focuses the settings button, then W, A, S and D move up, left, down and right across the bar and into its menus. W on a menu button opens the menu on its bottom row, and S below that row closes it. S on the bar's bottom row hides the bar, and Escape ends navigation (a second Escape leaves theater as before). The time readouts and progress bar are passed over; Tab still reaches them.
- In the navigated menus, A and D lower and raise a setting with several levels, a slider or a drop-down such as the chat Theme; elsewhere in a menu they move between controls side by side, such as a list's Back and its Service default.
- The four navigation keys are one "Navigation" group in the shortcut settings and the shortcuts help, with a short hint on how to reach the bar and menus. They work by position, so the same cluster sits under your left hand on QWERTY, QWERTZ and AZERTY, showing the letter your layout prints where the browser reports it (Chromium), the QWERTY letter otherwise. Outside theater, and while typing in a field, the keys stay the page's own.
- Playback speed shortcuts, as on YouTube: < and > lower and raise the speed one step of the speed menu (0.25x to 2x), and the new speed shows on screen with a gauge. Like the speed button, they do nothing on live streams. They can be changed in Settings and are listed in the shortcuts help. Thanks to [@wesleyel](https://github.com/wesleyel) for contributing this in [#308](https://github.com/TomaszJanusz/Theater-Mode-Everywhere/pull/308).
- Frame step moves to , and . to make room for the speed shortcuts. If yours still used < and >, it moves too; keys you chose yourself stay, and a key another action already uses is never taken (the speed shortcut then starts unassigned). The keys work wherever your keyboard prints them, including QWERTZ and AZERTY, where . needs Shift. On Dvorak , is also Navigate up, so give Frame step another key there.
- Hold the Seek Forward key in theater mode to play at 2x until you let go. It follows Seek Forward in Settings → Keyboard Shortcuts (→ by default), including combinations such as Shift+L. A tap still skips 5 seconds; keep the key down a little longer and playback speeds up instead. A 2x notice appears once the hold starts, and releasing brings back your previous speed unless you picked another during the hold. It works in embedded players, and does nothing on live streams. To keep skipping while holding the key, turn off Settings → Keyboard Shortcuts → Hold for 2x speed. Thanks to [@wesleyel](https://github.com/wesleyel) for contributing this in [#308](https://github.com/TomaszJanusz/Theater-Mode-Everywhere/pull/308).

### Changed

- Updates to a new version, such as 2.1, are announced with a yellow NEW badge on the toolbar icon instead of Settings opening by itself; patch releases stay silent. The popup shows "Updated to 2.1" with See what's new, and the last row of the player settings menu reads "Version 2.1 – see what's new"; both open Update highlights in Settings. Opening Update highlights from any of them removes the badge, popup panel and menu label; until then the badge returns after a browser restart.
- Update highlights show everything new since the last highlights you opened, so a skipped version is not lost. The NEW badges and dots on individual settings, services and menu rows are gone, and so are Settings → Appearance → Highlight new features and Hide until next version.
- Resize the chat beside the picture by dragging the handle on the edge between them, in your accent colour, instead of the Width setting, which is gone from the player settings menu. The handle fades with the player controls. On pages where live resizing would stutter, such as YouTube on a slower computer, only the handle follows while you drag and the chat and picture catch up when you pause or let go. Double-click restores the default width. Each service keeps your width across pages, chat reloads and theater sessions, starting from the width you had before. A narrow window that puts the chat below the picture has no handle.
- The chat handle also works from the keyboard: Tab to it, then ← and → widen and narrow the chat (with Shift in larger steps), and Home and End make it narrowest and widest.
- The notice that replaces the audio effects on DRM-protected video, or when the video's server blocks them, now says "Audio effects are unavailable" instead of "Audio settings", and appears as a quiet, centred, muted line.
- A player menu that opened when you pointed at its button stays open once you click inside it, so a row that opens a list (such as Audio track) no longer closes the menu. Pointing away without clicking still closes it, and a click outside or Escape closes it as before.
- The video launcher no longer vanishes the instant you press play on a video: it stays for three seconds and then fades as before. Pausing, switching videos, navigating or entering theater ends the wait early.
- The Korean store listing now highlights Crunchyroll alongside YouTube, Netflix and Disney+.
- Keyboard shortcuts now show the names printed on the keys, one key cap per key: arrows as ← ↑ → ↓, Space, Esc and Page Up instead of ARROWLEFT or SPACE, and Ctrl, Alt, Shift and Win (Super on Linux), with ⌃ ⌥ ⇧ ⌘ on macOS. This applies in Settings, the shortcuts help, the player settings menu, player button tooltips, the popup, the AutoTheater notice and the video launcher tooltip. Screen readers hear symbol keys as words in the interface language, such as "Left arrow". Saved shortcuts are unchanged.
- The keyboard shortcuts help is wider and easier to scan. Shortcuts are grouped into Playback, Audio, Subtitles, Theater, Fullscreen & PiP, and Picture and layout, most-used first, in two columns that become one on a narrow window and mirror in right-to-left languages. Opposite actions share a row (seek back / forward, volume down / up, previous / next video), and an unassigned shortcut reads "Not assigned". Customize shortcuts opens Settings at the Keyboard Shortcuts tab.
- The AutoTheater countdown ring now fills to a full circle during the last two seconds, holds, then zooms out just before entry. If the video is still not ready when the countdown ends, the notice shows an animated ellipsis until it is. With reduced motion the ring switches to full and disappears without animating.
- Settings with several levels or choices (Voice boost, Reduce loud sounds, Bass, Video fit, Volume boost, Layout, Pin controls and AutoTheater) now have a stepper: arrows lower or raise the value one step at a time without wrapping, and a row of segments shows how many options there are and which is active. Lowering Bass no longer means cycling up through every level, and on/off settings read Off and On. AutoTheater keeps its dimmed "Unavailable" reading on unsupported pages. Cycle and toggle shortcuts keep wrapping and toggling as before. Reduce motion switches the short animations off.
- The volume and speed sliders now look and behave alike, with the same marker for 100% and 1x. Scrolling or using the volume keys always stops at 100% before going into boost, and stops there again on the way back down.
- YouTube's integration now loads only on YouTube pages (youtube.com, youtube-nocookie.com and youtu.be, including YouTube players embedded in other sites), so every other site loads about 90 KB less extension script. YouTube features work as before.
- Play and Pause now show as one large icon in the round plate the buffering indicator uses, with no text; screen readers still announce "Play" or "Pause". While a video buffers, pressing Play leaves the buffering indicator turning, and pressing Pause shows the Pause icon for the usual time before the indicator returns if the video is still loading.
- The frame step shortcuts in Settings are now labelled Frame Step Backward and Frame Step Forward in every language, without a seconds figure, and the store listings describe the comma and period keys as stepping frame by frame: the step is always one frame, whatever the video's frame rate.

### Fixed

- When your saved subtitle language fails to load on its first try, such as on YouTube, the Subtitles row in the corner notice keeps showing its spinner while the one automatic retry runs, instead of flashing "Couldn't load" first. "Couldn't load" appears only when the retry fails too.
- Twitch chat beside the picture no longer cuts off the end of messages, the message box and its buttons when the chat is narrower than Twitch's own minimum: live and replay chat now wrap to the chat's width. The narrowest chat is now 300 px instead of 280, so the narrowest YouTube chat fits without being cut off.
- On Twitch past broadcasts that have closed captions, theater mode now lists them as Closed Captions in the subtitle menu and shows them over the picture, above the controls, when you pick them. Before, they were left out of the menu and Twitch's own captions drew below the window where nothing showed. While the menu says Off, captions Twitch remembers from earlier videos stay hidden in theater; Twitch's own caption setting is left as it was. Twitch live streams still offer no captions in the menu.
- In theater mode on large pages such as YouTube, the controls bar now appears on the first mouse move after a pause and hides after idle without the brief hitch it used to cause; the pointer still disappears over the video while idle.
- Letter shortcuts now work on Cyrillic, Greek, Hebrew and other non-Latin keyboard layouts: M mutes and Shift+T cycles on the key in that position without switching layout. Shortcuts recorded on such a layout are saved as the Latin letter of that position, so they also work on any other layout. QWERTY, AZERTY, QWERTZ and Dvorak keep going by the letter the key prints.
- Keyboard focus is now visible on the volume and speed sliders, the caption sliders and the time-remaining button, which showed no focus frame before. A focused volume or speed button shows the same focus frame as the other bar buttons instead of opening its panel around it; the panel opens when you point at it or move into the slider.
- The player settings menu no longer closes when you click Pin controls, or click a row's label or an empty part of the menu after changing another setting.
- The volume and speed sliders no longer stay open after you adjust them with the mouse and move away: they close five seconds after the pointer leaves, unless you are still dragging or reached them with the keyboard.
- On YouTube, AutoTheater now starts when you expand the miniplayer back to the video page, even if the page is slow to show the player.
- The loading spinner no longer sits under the Pause, volume and setting confirmations when they appear while a video buffers: it steps aside and comes back after the confirmation if the video is still loading. Play leaves the spinner turning.
- Theater and fullscreen no longer end when a video site briefly hides its player while switching videos; they still end when the player stays gone.
- Switch Video on Page (Shift+T or the player settings menu) now fills the window with the next video on pages that list several videos, such as a Telegram channel's post list (t.me/s/…). The next video could appear shifted up and to the left, partly or entirely off-screen.
- Theater opens and closes with less of a freeze on large pages such as YouTube. Leaving theater no longer holds up the page, and entering it holds it up for a shorter moment. Theater looks and behaves as before.
- Hovering the subtitle button no longer leaves a keyboard focus ring on it. Hover now only shows the menu, and closing it with the pointer leaves no focus; keyboard users keep their place on the button.
- On Bilibili.tv, the video's own subtitles no longer stay on screen in theater mode while the subtitle menu says Off. Once the menu lists the episode's languages, theater hides Bilibili.tv's subtitles until you pick one (it then shows yours, or Bilibili.tv's again if it cannot load it). They come back when you leave theater, open another episode or switch Bilibili.tv off in Settings. Bilibili.tv's own subtitle choice is left as it was.
- AutoTheater now enters on Vimeo video pages (vimeo.com/<id>), where it never started because Vimeo's current page no longer exposes the player details the check relied on.
- AutoTheater now enters on Bilibili video pages under a language route, such as bilibili.com/zh-Hans/video/BV…, as it does on bilibili.com/video/BV….
- Corrected translations in Arabic, Chinese (Simplified), French, German, Italian, Japanese, Polish, Portuguese (Brazil), Russian, Spanish and Ukrainian: AutoTheater and Pin controls now read On/Off instead of Yes/No in French, Italian, Portuguese and Spanish, the confirmation shown when controls are set to auto-hide is shorter, and list punctuation, key names and capitalisation are fixed in several places.
- The note under an empty Website Exclusions list in Settings no longer says theater mode starts on every video page: it now says AutoTheater starts theater mode on supported services and that adding a site keeps it off there.
- On Disney+, the subtitles and the elapsed time in theater mode no longer stop on one line while the film plays on after its video reloads, such as when you change the audio track in theater or in Disney+'s own menu.
- On Disney+, pausing with the player bar or Space now pauses Disney+'s own player, not only the picture, and playing resumes it, so Disney+'s own bar shows the right icon and changing the audio track on a paused film no longer jumps the film ahead. Needs Rich Theater Experience on; with it off, the picture alone is paused as before.
- On Disney+, Disney+'s own subtitle no longer stays on screen in theater mode while the subtitle menu says Off. Entering theater with Disney+'s subtitles on opens the menu on that language, which theater then shows itself (a saved language still wins); with none on, Off shows nothing. Choosing Off hides Disney+'s subtitle too. It comes back when you leave theater, open another title, switch Disney+ off in Settings, or if theater cannot load the language you picked. Disney+'s own subtitle choice is left as it was.

## [2.0.8] - 2026-10-28

### Fixed

- Live YouTube streams opened after using YouTube's miniplayer or queue now show as live in theater mode. The progress bar ran to a made-up end time, the remaining time counted down as if the stream were a finished video, and the live button could seek to a stale point. Reloading the page hid the problem.
- Theater mode no longer slows a page down after being entered and exited many times. Each exit left part of the previous session running, so pages such as YouTube grew slower to navigate the more often theater was used, until the page was reloaded.

## [2.0.7] - 2026-10-26

### Fixed

- Theater mode now fills the window on pages that list several posts with videos, such as a Telegram channel's post list (t.me/s/…). The video could instead appear shifted up and to the left, cut off at the top-left corner of the window, with the page showing around it.

## [2.0.6] - 2026-10-24

### Fixed

- With AutoTheater on, a page opened in a background tab no longer shows its native chat as closed when you switch to it if the site's chat was already open.

## [2.0.5] - 2026-10-23

### Fixed

- In Firefox, seeking with the arrow keys, the progress bar or the live button on Netflix, Disney+ and live YouTube streams now reaches the site's own player. The request was blocked by Firefox's cross-script isolation, so those seeks were dropped and each one logged a "Permission denied" error in the page console. Chromium was not affected.
- In Firefox, the extension's requests to a site's own scripts for site data on supported sites and for switching YouTube's and Twitch's built-in captions were also blocked by Firefox's cross-script isolation and never answered, so YouTube caption tracks waited several seconds to switch. They now go through. Chromium was not affected.

## [2.0.4] - 2026-10-21

### Fixed

- Theater mode now exits when you navigate back or forward to a page without the player on single-page sites, instead of leaving the stage on screen or switching it to another video.

## [2.0.3] - 2026-10-20

### Fixed

- Some websites no longer break when the extension is installed: its page script no longer leaks names into the page's global scope, which could replace or clash with the site's own globals (for example a third-party login page whose analytics call failed with a TypeError). Synthetic key events from page scripts no longer raise errors from the extension either.
- The title bar on Netflix now shows the episode (season marker and episode title) as a styled subtitle after the show title, instead of one run-on title.

## [2.0.2] - 2026-10-19

### Changed

- The Firefox build no longer declares a minimum version for Firefox for Android; Firefox for Android is not supported.

## [2.0.1] - 2026-10-19

### Added

- AutoTheater now works on Twitch past broadcasts (videos); live channels and clips stay manual.

### Changed

- The chat panel now follows whether the site's own chat was visible when you entered theater; your last choice is used only when the site's state cannot be read.
- The Firefox build requires Firefox for Android 142 or newer; the minimum for desktop Firefox is unchanged.
- Translated text and icons are now built without HTML injection, a hardening change with no visible difference.

### Fixed

- On YouTube, theater no longer starts on a hover preview or the miniplayer, and leaves theater when you navigate away from the video instead of leaving the page broken.
- The subtitle overlay now uses the full video width instead of half of it.
- The seek circles now sit on the same horizontal line as the buffering spinner and volume indicator, centred on the picture, when the picture is not centred in the window.
- With an audio effect or Volume Boost enabled, entering theater on a video whose server does not allow audio processing no longer makes the site's player stop with an "unavailable or not supported" error; playback continues and the audio option shows as unavailable.
- Pinned controls no longer let busy page content show through them.
- On Twitch, after the player reloads itself following an error, theater follows the new video and the remaining time keeps updating.

## [2.0.0] - 2026-10-18

### Added

- Adjust volume with the mouse wheel or trackpad over the theater volume controls, including optional boost.
- **Video launcher (BETA):** Enter theater directly from a video; enable it in Settings → Features (off by default). It appears beside videos or in YouTube's native toolbar with Rich Theater Experience enabled, shows your shortcut, and can be dismissed with Escape. It remains available for autoplay after navigation, hiding during user-initiated playback or inactivity except while YouTube controls are available. Tiny videos, muted looping previews, and videos already in theater, fullscreen or picture-in-picture are excluded. Disabling AutoTheater offers to enable it once.
- **Theater playback controls:** Double-click the video to toggle fullscreen without leaving theater; single-click to play or pause with visual feedback. Clicking an open player panel only closes it, and double-clicking controls or menus has no effect. Outside theater, page behavior is unchanged.
- **Accessibility and appearance:** Settings → Appearance offers independent High contrast, Reduce transparency and Reduce motion preferences with Auto / On / Off choices. Auto follows system preferences; changes apply immediately to Settings, the popup and player without changing subtitle styling. Reduce motion disables decorative animation and replaces scrolling titles with text that expands on hover or focus.
- Report translation problems from Settings → Language with a GitHub issue form prefilled with your language and extension version.
- Read the English-only privacy policy in Settings → About, or open its online version.

#### Rich Theater Experience

- **Service settings:** Settings → Features offers individual service switches, capability details and filters, including AutoTheater and Playlists. Playlists covers playlists, queues and episode navigation on YouTube, Vimeo, Netflix, Disney+, Bilibili and Tencent Video / WeTV. All services changes only the displayed services; Clear filter resets filtering. Disabled services remain configurable. The popup switch controls the active tab's supported service and stays synchronized with Settings.
- Bilibili and Tencent Video / WeTV gain titles, subtitles, chapters, timeline previews and native previous/next navigation where available, including Tencent's WebAssembly player.
- Bilibili.tv episode and upload pages gain titles, subtitles, timeline previews, Intro/Outro markers and next-episode navigation.
- Crunchyroll gains episode titles, intro/credits chapters, timeline previews and subtitle selection; burned-in subtitles have no misleading Off option.
- Netflix gains trailer/preview support, plus episode titles, native subtitle selection and timeline previews on watch pages, preserving existing RTE preferences.
- Skip intro, credits, recap and up-next actions appear over supported Netflix, Disney+, Crunchyroll and Bilibili videos, alongside YouTube's native ad-skip action, following host availability and countdowns.
- **AutoTheater:** Automatic entry now supports Bilibili `/video/BV…` pages and separate parts, Bilibili.tv videos/episodes, Netflix, Disney+ and Patreon posts with one native video in either player variant. Mini players, in-stream ads, Bilibili ad playlists, and Patreon multi-video posts, live streams and embeds stay manual. A playback notification counts down for at least five seconds; click it or press Esc to cancel for that video. YouTube starts counting down on navigation; brief interruptions do not reset it, while longer pauses, ads or errors cancel it. Settings → Features → Rich Theater Experience → Skip countdown enters as soon as playback is ready. Unsupported pages show AutoTheater as Unavailable in Player settings.

#### Chat, layout and player controls

- Search longer subtitle lists by track name or language, ignoring accents, with keyboard selection; Escape clears search before closing.
- **Native chat:** Keep Twitch and YouTube chat beside the picture or below it in narrow windows. Toggle it from the toolbar or Alt+R, including while YouTube chat has focus; collapsed YouTube chat reopens natively. Player settings remembers width and Light / Service settings / Dark themes per service. Unsupported replays show no chat controls. [Usage and availability](docs/research/native-chat-validation.md).
- Choose Centered or Raised picture layout in Settings → Appearance, Player settings or with configurable Shift+L. Raised is the default, placing widescreen video above captions when space allows; Raised only with subtitles is on by default. Turn it off to raise the picture without subtitles. Fill and Stretch stay centered; returning to Fit restores Raised.
- Raised captions use the space below the picture; both layouts use the subtitle background opacity you choose.
- Pin playback controls and the progress bar in Player settings, Settings → Appearance or with configurable Shift+H; the choice persists across videos and tabs while the title and cursor still hide when idle. Thanks to [@liango2](https://github.com/liango2) for suggesting this in [#3](https://github.com/TomaszJanusz/Theater-Mode-Everywhere/issues/3).
- Previous/next controls support YouTube playlists and queues, PeerTube / video.js, Dailymotion, Vimeo Showcase and RTE episode navigation, appearing only when usable and previewing targets where available.
- Player controls show the video title and a home button, including titles from supported sites and same-origin embeds; the configured fullscreen shortcut enters theater with its controls and overrides host shortcuts, while F can open fullscreen without theater.
- Click the trailing time readout to switch between remaining time and total duration.
- Choose any bundled interface language or Automatic (browser language) in Settings → Appearance; open Settings, popup and player controls update immediately.
- Screen-reader labels, states and announcements, keyboard seeking, and focus handling for player and Settings popovers/dialogs.
- **Settings overhaul:** Appearance, Features, Website Exclusions, Keyboard Shortcuts and About tabs replace the long page, with linkable sections such as `options.html#shortcuts`. About includes the author's note, installed version and MIT license. Shortcut conflicts let you keep an assignment or move it, leaving the previous action unassigned; existing duplicates are highlighted and edits across Settings tabs are preserved.
- **Audio effects:** Player settings → Audio offers Volume boost, Voice boost (light/strong dialogue enhancement), Reduce loud sounds and Bass (Less, Original, More, MOAAR, MOAAARR!), with shortcuts V, R, B and Shift+B. Active effects are highlighted; audio is processed only while an effect is on. DRM-protected media and servers refusing cross-origin access are unsupported, with the reason shown in the menu.
- Display installed SponsorBlock markers and notices on YouTube; toggle support in Settings → Features.

### Changed

- Centred playback, volume and status confirmations stay visible two seconds longer; Play/Pause notices no longer animate their text, and theater entry notices have a solid appearance.
- Chromium extension names include the translated tagline; Firefox keeps the plain name.
- Store descriptions, summaries and keywords are translated and updated for 2.0.
- Settings and player dialogs share accessible keyboard behavior, High contrast and right-to-left support; subtitle options returns focus to CC.
- The privacy policy explains browser settings sync and direct video-service requests.
- Refreshed Settings/footer, standalone popup/Settings logo, accent-colored scrollbars, layout previews and Privacy Thing promo.
- Update highlights presents the English 2.0 announcement with localized controls and acknowledgements; new-feature badges expire after 30 days or opening Update highlights, not merely viewing Settings. Settings → Appearance → Highlight new features toggles badges; Hide until next version / Restore badges controls reminders without marking features seen. Fresh installs start acknowledged; development builds remember acknowledgements and highlight new additions after rebuilds.
- Improved translations, control labels and theater terminology, including the About tagline.
- Player settings opens on hover and groups fit, player switching, controls visibility, audio and keyboard help; playback, captions, speed, PiP, fullscreen and exit stay directly accessible.
- Keyboard help adapts to narrow windows; Help and Settings regroup shortcuts into Theater, Fullscreen & PiP, Playback & Volume Controls (including frame stepping), and Player Controls.
- Settings uses grouped panels, with accessibility and Pin controls together in Appearance.
- Subtitle menus open at the active track and preserve subsequent scrolling; long menu labels have full-name tooltips.
- Subtitle loading uses a CC indicator and delayed notice; completion shows the language, and Reduce motion removes loading transitions.
- Disney+ titles include episode labels, and captions remain clear of playback controls.
- Reduced background CPU and memory use.

### Fixed

- Loading indicators clear after unrecoverable video resets and stay hidden when the reset video is paused.
- Videos without subtitles no longer show an empty subtitle-menu rectangle.
- Theater exits when an embedded player frame reloads or navigates.
- Embedded-player fullscreen exits consistently via F, double-click or button, regardless of which frame has focus.
- Escape exits theater even when the page intercepts the key.
- YouTube AutoTheater resumes after player readiness, leaving focused fields/fullscreen or expanding the miniplayer.
- Clicking the picture or controls restores play/pause feedback; closing a menu by clicking the picture does not pause.
- Disney+ next episodes keep the picture visible and support seeking across the full timeline.
- Seeking by progress bar or keyboard shows loading until the requested position is ready.
- Playback and volume feedback remain centered on the picture, including in Raised layout.
- YouTube captions retain the selected track.
- Cancelling Volume Boost during loading restores host playback.
- Navigation and theater-exit races no longer disrupt the player.

## [1.5.0] - 2026-09-20

Theater Everywhere 1.5.0 is the biggest playback upgrade so far. Rich Theater
Experience brings service-aware subtitles, chapters, hover previews, and richer
timelines to YouTube, Vimeo, Patreon, Twitch, and Disney+, while the core theater
mode remains available on any HTML5 video. This release also makes subtitles
easier to customize and restore, improves live and DVR playback, and fixes a
wide range of player-specific reliability issues.

**Highlights:**
- Choose, style, and remember subtitles directly in theater mode.
- Preview scenes, jump between chapters, and see YouTube's Most Replayed moments on supported services.
- Navigate live streams and DVR windows with clearer LIVE state and more reliable seeking.
- Enjoy more consistent controls, HUD feedback, layout isolation, and playback across complex video sites.

### Added

#### Subtitles and player interface

- Added a media-features layer for captions, chapters, and hover previews, starting with native HTML5 tracks, YouTube description chapters, YouTube session caption tracks, and YouTube storyboard thumbnails.
- Added word-timed caption rendering for YouTube json3/srv3 tracks, plus subtitle appearance options (text, size, shadow, background) from the CC menu.
- Remember the selected subtitle language per site (by language code, not the menu label) and turn it back on in later theater sessions.
- Theater mode autoloads captions when the last session on that site left them on, even if the next video only has a different language.
- Added a `C` shortcut to toggle subtitles in theater mode, using the remembered language code when turning them back on.
- Added Settings → Features toggles for YouTube, Vimeo, Patreon, Twitch, and Disney+ extras (captions, chapters, previews). Theater mode still works on those sites when a toggle is off.
- Theater chrome now renders in an isolated shadow tree so host page CSS cannot restyle the player UI (including the subtitles menu font).
- Mute and unmute from the theater speaker button or the default `M` shortcut share one action and show the center HUD, same as play/pause and volume.
- Caption HUD has a top-right variant (top-left in RTL) with the same 24px edge inset as the control bar. Captions use it for on/off, a spinner with “Loading subtitles…” while a track is fetching, and the loaded track name on a second line.

#### Rich Theater Experience integrations

- Vimeo timeline hover previews now use the same sprite thumbnails as Vimeo's own scrubber.
- Patreon native Mux videos now use Mux storyboard sprites for timeline hover previews, Mux caption WebVTT when the post has closed captions, plus post-body chapter timestamps when they follow the usual `00:00 Title` pattern.
- Live streams now show a LIVE badge, map the scrubber onto the DVR `seekable` window when one exists, hide seeking on unseekable live, and hide the speed control on all live. Detection is generic from the media element (`duration === Infinity`, sliding DVR ranges) plus host live hints such as YouTube `getVideoData().isLive`, because YouTube Live reports a growing finite duration that would otherwise look like a VOD. On seekable live, clicking LIVE jumps to the live edge.
- Twitch VODs now use page `seekPreviewsURL` sprites for timeline hover previews and `video.moments` game-change markers as chapters, without calling Helix or `gql.twitch.tv`.
- Disney+ theater extras harvest the page's playback JSON and thumbnail index (never by calling BAM GraphQL from the extension). Captions come from the signed HLS master on `*.dssott.com` (`#EXT-X-MEDIA` subtitle playlists and WebVTT segments). Hover previews use the MAIN Roku BIF the page already fetched.
- YouTube theater extras now draw the Most Replayed heatmap above the seek bar from watch-page JSON (`MARKER_TYPE_HEATMAP` / legacy `HEATSEEKER`) already loaded by the player, with the native SVG path as fallback. The chart appears when hovering the seek bar, uses a white ridge and a fade-to-transparent fill, and tints the played side to the accent color. The extension does not POST extra InnerTube requests for it.

### Changed

#### Playback and presentation

- New installs no longer exclude `youtube.com` by default. Website exclusions still apply only to the top-level site, so provider embeds keep working.
- Privacy policy now describes in-session provider requests for captions and timeline previews.
- Timeline hover previews now open from the same height as the volume and speed popovers.
- The theater clock uses tabular digits and a duration-stable format so ticking seconds do not resize the scrubber.
- Seekable live that is behind the live edge keeps a LIVE label in the control bar, in the same color as VOD time, instead of a negative clock that can jitter by a second. Hovering the scrubber still shows how far behind you are.
- Captions only lift when a control actually overlaps them, instead of always clearing the tallest open overlay.
- Theater mode now flattens 3D containing blocks on ancestors, so players on sites like Threads fill the viewport instead of staying in the post column.
- The subtitles menu is compact and scrollable, with a sticky header, so long language lists (Disney+ and similar) keep the top of the menu on screen.

#### Runtime architecture

- MAIN world always installs Space and volume-boost handlers. Fetch/XHR harvest still patches only on provider hosts.
- `PlayerSession` owns the theater element: enter goes through `rebind`, exit through `dispatch({ type: 'EXIT' })`, and a network EXIT without `sessionId` is ignored.
- Player chrome is split out of `player-runtime.ts` into `hud`, `help`, `discovery`, `toolbar`, and `controls`, sharing a `PlayerChromeContext` so views do not import `src/providers/*`.
- Playback keys and chrome clicks go through `PlayerCommand` (`PLAY_PAUSE`, `SEEK_BY`, `TOGGLE_CAPTIONS`, `CYCLE_VIDEO`, `CYCLE_FIT`, `TOGGLE_HELP`) instead of calling host seek/play APIs from the views.

### Fixed

#### Playback, live video, and controls

- The heatmap accent/white split no longer leaves a 1px white fringe at the hover pin.
- Pressing play in theater mode on an unstarted Vimeo (or similar) player now clicks the host Play control instead of calling `video.play()` on an empty element, which left a spinner and never attached media.
- Unmuting from the theater speaker button restores the last audible level (or 100% when the player started at volume 0), instead of leaving autoplay-muted videos silent.
- Native HTML5 captions now render through the same theater overlay as YouTube, so subtitle options apply and host players like AblePlayer no longer show a second unstyled layer.
- Theater time and scrubber no longer treat `video.duration === Infinity` as a VOD at 0%; live DVR can seek inside `video.seekable`.
- MSE/Hive VOD that reports `duration === Infinity` with a seekable range starting at 0 (Disney+ and similar) is no longer labeled LIVE; the scrubber maps onto the known prefix, or the native chrome/session duration when that is available.
- YouTube Live no longer shows about an hour behind the live edge: the media `duration` includes lookahead past the actual head, so theater mode maps the DVR window from YouTube's progress bar and seeks through the player API.
- YouTube VODs are no longer treated as live just because the player has `ytp-livebadge-color`; that class is now on regular watch-page chrome even when `getVideoData().isLive` is false and the Live badge is `display: none`.
- Seeking inside a YouTube Live DVR window no longer snaps the theater scrubber back to the previous click while HTML5 `currentTime` is still catching up.
- Live chrome no longer treats a huge or paused-at-zero `seekable` range as a 300,000-hour DVR window; unseekable live now shows `LIVE` and locks the scrubber.
- Leaving theater mode on YouTube now asks the native player to recompute its chrome width, so the progress bar no longer stays full-viewport.
- Volume and speed hover bridges no longer steal clicks from the top half of their toolbar buttons.

#### YouTube playlists and subtitles

- Advancing a YouTube playlist no longer keeps the previous video's seek-bar thumbnails, chapters, or overlay captions.
- Overlay captions reload for the next YouTube playlist item instead of staying enabled with no text.
- YouTube playlist items no longer show “No subtitles” when the native player has captions: theater was reading the previous video’s `ytInitialPlayerResponse` after SPA navigation, discarding it as stale, and leaving an empty track list. It now prefers the live player response (skipping hidden Shorts leftovers) and a published current-video snapshot.

#### Patreon

- Patreon hover previews now read the signed Mux `storyboard.vtt` from the post payload. Mux Player leaves `.storyboard` empty when a playback token is set without a storyboard token, so theater mode previously had no thumbnails even though the sprites existed.
- Patreon captions can be turned on from theater mode. Mux keeps subtitle WebVTT off the inner `<video>` until the host CC menu is used; theater mode now loads `stream.mux.com/.../text/*.vtt` from the post payload.
- Patreon no longer lists the same Mux caption twice (host `English (auto-generated)` plus a generic `Captions` sidecar).

#### Subtitle feedback and player discovery

- Subtitle HUD waits for overlay cues, so `C` and the CC icon stay in sync instead of reporting on before captions exist.
- Volume boost stays orange only after the Web Audio graph exists, Picture-in-Picture uses the same active color as CC, and LIVE only offers “Go to live” when playback is behind the live edge.
- Theater mode on players like TikTok that hide the `<video>` under an overlay now keeps native right-click menus: the video is forced visible and clickable, right-button presses are not swallowed, and host `contextmenu` blockers are stopped from reaching the theater video.
- Switch Video no longer appears on a single YouTube watch page just because hover-preview, miniplayer, a hidden leftover Shorts player, or empty leftover `<video>` elements exist. Cycling also skips those dummies, which previously opened theater on an unloaded player and left the loading spinner up.
- YouTube caption tracks now load in theater: unsigned `/api/timedtext` URLs get the same-video `pot` from the player session, instead of hanging on unsigned fetches and then reporting Subtitles off.
- Caption HUD now covers `C`, the CC menu, and a successful auto-restore, names the language when captions turn on, and says the load failed instead of Subtitles off when the track list exists but cues do not.
- HTML5 subtitle tracks that only have a label (no language code) are remembered per site the same way coded tracks are.
- Theater chrome no longer flashes unstyled HTML on enter: the player UI lives in a shadow tree, and `content.css` was loaded there with an async `<link>`. The skin is now inlined before the controls are mounted.

#### Disney+ and remaining platform fixes

- Disney+ captions follow the Hive player clock (`playheadPositionMs`) instead of MSE `currentTime`, which is a different timeline and made overlay cues look late or early.
- Clicking the theater seek bar on Disney+ no longer leaves a stuck spinner: seeks go through the host player API, and a failed HTML5 `currentTime` assignment is no longer used.
- Disney+ hover previews no longer stick on a gray opening still: theater was keeping the 1-frame `DUB_CARD` BIF that loads after the MAIN timeline file, and MAIN frame timestamps are milliseconds (`multiplier = 1`) rather than seconds.
- Volume, speed, and subtitle popovers no longer stay pinned after a mouse click on their toggle, a click on the video, or the chrome auto-hide timeout. Subtitle language rows now use the full menu width as the hit target.
- YouTube description chapters now accept a two-stamp `Contents:` list (`00:00:00 - Intro` plus a later title). Theater previously required three timestamps, which is YouTube's auto-chapter UI rule, not a useful floor for the scrubber.
- Disney+ theater seek now drives the Hive player on `DISNEY-WEB-PLAYER` / `hive-video`, not the hidden dummy `<video>`, and does not pin the clock or captions to the scrubber target until the host playhead moves. A stuck opening MSE prefix retries with `play`/`scrub` instead of assigning `currentTime`.
- Space and volume boost work again on ordinary HTML5 pages. MAIN still harvests YouTube/Twitch/Disney only on those hosts.

## [1.4.0] - 2026-09-06

### Added
- Added native video fit modes (Fit, Fill, Stretch) in theater mode, with a toolbar button, a `Z` shortcut, HUD feedback, and a persisted preference.
- Added a Report a Bug header action and GitHub issue templates for bug reports and feature requests.
- Added a Privacy Thing promo chip in the settings header using `@privacy-thing/brand`, with a hover popover that explains it is a new, free, open-source privacy extension.
- Added a reusable settings dialog and a What's New header action that opens on the first visit after a new announcement, without tying acknowledgement to every extension version bump.

### Changed
- Renamed the video cycle shortcut to “Switch Video on Page” and explained that it only works when more than one HTML5 video is present.
- Show HUD feedback when `Shift+T` has nothing to switch, including iframe-based players.

## [1.3.1] - 2026-07-20

### Fixed
- Restored automatic hiding of theater controls and the cursor after inactivity in theater and fullscreen modes, including while playback is paused.
- Preserved host-page cursor styles, cleaned up transient player overlays on exit, and removed the page-triggerable CWS capture hook from the production content script.
- Fixed forwarded keyboard shortcuts throwing inside iframe-based players when they attempted to stop event propagation.

## [1.3.0] - 2026-07-10
### Added
- Added Korean locale support, including UI strings, Chrome Web Store and AMO listing copy, Noto Sans KR screenshot font support, and locale-specific promo assets.
- Added a `--locale <code>` option to the CWS screenshot renderer so a single locale can be regenerated without replacing every screenshot.
- Added generated 1280x800 CWS promo screenshots for all supported locales.

### Changed
- Refined French, Italian, Brazilian Portuguese, Korean, and Ukrainian store listing copy for clarity, store limits, and feature accuracy.
- Localized Japanese and Korean copyright footer text.
- Improved RTL direction handling in theater overlays, tooltips, help dialogs, and screenshot fallback rendering.

### Fixed
- Fixed Arabic CWS shortcut screenshots rendering the help dialog in LTR mode when the screenshot fallback mocked extension i18n.
- Fixed Japanese AMO listing copy that mixed a Korean particle into the Vimeo embed sentence.
- Fixed Ukrainian AMO listing copy typo and removed stale context-menu wording from Korean and Ukrainian store listings.

## [1.2.5] - 2026-07-10
### Added
- Added support for new extension locales: French, Brazilian Portuguese, Russian, Japanese, Italian, Arabic, and Ukrainian, including translated site-exception copy and locale-specific assets.
- Added extension homepage link in the settings header, with localized text and an icon-styled home button.
- Added generation of CWS promo screenshots for newly added locales and updated the screenshot pipeline.

### Changed
- Improved localization consistency by adding a localized “Made with ❤ in 🇵🇱” message across all 12 locales and styling it in footer variants.
- Implemented full RTL layout direction compatibility for supported right-to-left locales.
- Styled and localized footer/homepage UI elements (heart accent coloring and homepage button text/icon presentation).
- Updated screenshot tooling configuration to bundle locale-specific fonts (Japanese and Arabic) and run Chrome screenshots in headless mode by default.

### Fixed
- Fixed theater mode video viewport positioning under edge cases.
- Disabled AMO Android compatibility where it caused unsupported behavior.
- Corrected the Japanese translation for “Made in Poland” copy.

## [1.2.0] - 2026-07-09

### Added
- Localized extension UI and manifest metadata for English, Spanish, Simplified Chinese, German, and Polish using WebExtensions `_locales`.
- Paste-ready Chrome Web Store and AMO store listing copy for all supported locales.
- Release helper workflow for ensuring a requested version has a GitHub Release.
- Optional AMO, Chrome Web Store, and Microsoft Edge Add-ons publishing steps for release builds.
- Store publishing setup documentation and helper scripts for Chrome Web Store and Microsoft Edge Add-ons APIs.

### Changed
- Popup, options, and theater overlay text now use shared localization helpers and browser-selected language.
- Build packaging now copies `_locales` into Chrome and Firefox release artifacts.
- Local macOS, editor, and browser extension build artifacts are ignored by Git.

## [1.1.0] - 2026-07-02

Completely redesigned controls experience — volume and speed now live in vertical pop-up panels that appear on hover, the in-player help overlay groups shortcuts just like the settings page, and a new volume/playback HUD gives instant visual feedback when adjusting volume or toggling play/pause with keyboard shortcuts. Volume can now be boosted up to 300% using the Web Audio API with a non-linear slider design prioritizing the 0-100% range, controlled by a new feature toggle in the options panel to enable or disable it. On pages with multiple videos, the extension automatically picks the best candidate based on visibility, playback state, and size — and you can cycle between them with a single shortcut. Fullscreen transitions now automatically resume playback if the site's scripts pause the video during transition. The extension also works on more sites thanks to Shadow DOM support, and the overall look has been refined with glassmorphic tooltips and seek overlays.

### Added
- Shadow DOM traversal to discover video players inside shadow roots.
- Custom glassmorphic tooltips with keyboard shortcut hints on control buttons.
- New icon design with active/disabled states and youtube.com as a default exclusion.
- Vertical pop-up sliders for volume and speed controls replacing the inline horizontal sliders.
- Volume Boost option allowing users to amplify volume up to 300% using the Web Audio API, mapped non-linearly to the top 1/3 of the slider track.
- Volume Boost feature toggle switch in the options page to enable/disable the feature.
- Customizable keyboard shortcuts: Volume Up (`ArrowUp`), Volume Down (`ArrowDown`), Toggle PiP (`P`), Show/Hide Help (`H`).
- macOS/iOS-style volume HUD overlay with dynamic speaker icons and directional zoom-in/zoom-out text animations.
- Play and Pause HUD overlay notifications when using keyboard shortcuts to toggle playback.
- Unified glassmorphic seek overlays matching the volume HUD visual style.
- Help overlay now organized into the same shortcut groups as the settings page.

### Changed
- Website exclusions redesigned from tag/badge cloud to a compact vertical domain list.
- Default frame step shortcuts changed from `N`/`M` to `<`/`>`.
- Migrated from npm to pnpm.
- UI overlay and loading indicator appended to `document.body` for layout isolation.
- `Escape` key now closes the help overlay first instead of exiting theater mode when help is open.

### Fixed
- Mozilla Addons (AMO) validator errors and warnings resolved.
- Security, compatibility, and store compliance issues addressed.
- Player controls, slider styling, www-domain matching, and CI versioning.
- Content script shortcut initialization mapping for new shortcuts.
- CSS `!important` removed from `@keyframes` declarations (browsers ignore it per spec).
- Playback pausing when entering/exiting fullscreen on pages containing multiple video elements.

## [1.0.0] - 2026-06-29

Initial public release of Theater Everywhere.

### Added
- Core theater mode: maximize any HTML5 video to fill the browser viewport with a single keypress (`T`).
- Multi-video cycling with `Shift+T` to switch between videos on a page.
- Full player controls overlay: play/pause, seek bar with buffering indicator, loading spinner, volume and speed sliders.
- Subtitle support with native `textTracks` selection and custom cue styling.
- Configurable keyboard shortcuts with options page and per-key reset buttons.
- Website blacklist to disable the extension on specific domains.
- Dynamic system AccentColor integration for theming.
- ArrowLeft/ArrowRight seek with animated YouTube-style visual overlay indicators.
- Frame-stepping with `N`/`M` keys.
- Fullscreen toggle with `F` key.
- Play/Pause with `Space` key.
- GitHub Actions CI workflow for automated builds and tagged releases.
- Chrome and Firefox extension packaging (MV3).
