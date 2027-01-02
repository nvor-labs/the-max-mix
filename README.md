# THE MAX MIX

A music-first Spotify touchscreen for a Raspberry Pi. It runs on whatever touch screen the Pi has, whatever its size,
resolution, shape or way round, so long as it is tablet-sized; phone and desktop layouts are not supported.

## Contents

- [What works](#what-works)
  - [The screen](#the-screen)
  - [The speakers drawer](#the-speakers-drawer)
  - [How playback is controlled](#how-playback-is-controlled)
  - [Wi-Fi from any phone (hotspot)](#wi-fi-from-any-phone-hotspot)
  - [Bluetooth speakers](#bluetooth-speakers)
  - [Native Spotify Jam limitations](#native-spotify-jam-limitations)
  - [Choosing music](#choosing-music)
  - [Lyrics](#lyrics)
  - [Messages](#messages)
  - [Debug console](#debug-console)
- [Releases](#releases)
- [Local development](#local-development)
  - [Checks and Git hooks](#checks-and-git-hooks)
- [Spotify configuration](#spotify-configuration)
- [Sonos](#sonos)
- [Raspberry Pi kiosk](#raspberry-pi-kiosk)
- [Map data](#map-data)

## What works

- Display the active Spotify track, progress, device, and upcoming queue.
- Play, pause, skip, seek, adjust supported device volume, and transfer playback
  using Spotify's real APIs. Device restrictions and API failures are shown.
  Previous restarts the song when it is more than 5 seconds in, and goes to the
  song before it only within the first 5 seconds.
- The kiosk plays through its own Spotify Connect player, Spotify Soloist, which the Pi runs for the active person
  under the kiosk's own name (`kiosk_name`, or "The Max Mix 4" on host `the-max-mix-4`). Select it in the speakers
  drawer before playing; opening the UI does not steal playback. Without a working Soloist nothing plays and the
  player says what is missing (see [How playback is controlled](#how-playback-is-controlled)).

Spotify Premium and access to a Spotify developer app are required for real
playback. Playing on the kiosk itself also needs a Soloist API key: the kiosk has
one, its owner's, which they paste on their phone during setup, or make on the kiosk
with **Set up with Claude** on (or later, from the
kiosk's page on countdown-server's settings site, or when adding a person under
Settings › Spotify while it has none).

### The screen

The layout fits whatever screen the kiosk has: a 7-inch 1024x600 panel is the smallest it is designed
for, and a bigger screen, such as a 10.1-inch 1280x800 one, gets more room with every control at least as large. A square artwork sits on the left, as wide as the room is tall minus the
control bar, so the cover is never stretched into a strip. The song title and artist and the upcoming queue are beside
it. One bar across the bottom holds the seek bar with the elapsed and total time, the previous, play/pause and next
buttons, the volume slider, and, at the bottom left, the device that is playing. Tap that to open the speakers drawer
(see below). The clock is in the top right of the header.
Playback problems show in a banner at the top, with buttons to fix them.

Tap a song in the queue to play it. Spotify's public API cannot start a queue item directly, so the app skips forward
past the songs before it, one at a time, which also takes them out of the queue. Removing or reordering queue items is
not possible with the public API; do that in the Spotify app.

### The speakers drawer

Tapping the device indicator at the bottom left of the control bar opens a drawer above it. It lists the Spotify Connect
devices, with the one that is playing first and marked Playing. On the kiosk they fill the left column, with the Sonos
rooms, and the AirPlay and Bluetooth speakers fill the right. Tapping
outside the drawer, the close button or Escape closes it.

### How playback is controlled

The kiosk is the speaker: the Pi runs Spotify Soloist, a headless Spotify Connect player, for the active person, and
the page drives it through the Pi service's `/soloist` WebSocket. While it is signed in, Soloist reports every change
of the account's playback as an event, whichever device plays, so the playback is never polled: the play/pause button,
progress and track follow the events at once. Soloist's commands act on whichever device is active, so the page only
sends them while Soloist itself is the active device. The first Play press makes it the active device (pressing, not
loading the page, so it never takes over what is playing elsewhere). If you pick another device in the speakers drawer,
the page is that device's remote: its commands go through the Web API, and Soloist's events still show what plays.

The app needs a working Soloist. Until it is ready the page reads nothing from Spotify's Web API, the controls are off,
and the player says what is wrong: **Soloist key needed** (Add key opens the wizard, which shows the code for the
owner's phone), **Pick … in Spotify on your phone** (Soloist runs but nobody has signed it in), or **Tablet player
disconnected** (Soloist did not start or went away; Reconnect player tries again).
If Spotify provides a retry deadline, Web API playback, queue and device requests all wait for it. Status reads
resume after the wait; failed controls are not automatically sent again. Commands to the kiosk's own player remain
independent of this Web API cooldown.

On the Pi kiosk, the speakers drawer also switches between two playback modes. **Spotify Connect** is the above: the tablet plays,
or Spotify moves playback to a Connect speaker. **AirPlay** keeps playback on the tablet and the Pi sends its sound on
to the AirPlay speakers you pick (Sonos included), several at once, through PipeWire. The AirPlay speakers stay disabled
until this tablet is the device that is playing, so choose This tablet first. The speakers are the audio
AirPlay sinks PipeWire made; picking them asks the Pi's local
[server](server/README.md) (127.0.0.1, answering only the app) to route the sound.

### Wi-Fi from any phone (hotspot)

Settings > Wi-Fi has a **Use your phone** button, under **Quick connect**, that works with any phone, an iPhone too, and needs no app. The tablet
starts a temporary Wi-Fi network and shows two QR codes. Scan the first with the phone's camera to join it; the phone then
opens a page by itself (or scan the second code) where you choose your Wi-Fi and type its password on the phone. The
kiosk joins it, and the tablet shows the new network. The hotspot replaces the kiosk's current Wi-Fi while it is up, ends by
itself after 10 minutes, and shows its own random password under the first code. How it works is in
[server](server/README.md).

### Wi-Fi from a QR code (camera)

On a kiosk with a camera, built into its screen or a USB webcam, Settings > Wi-Fi also has a **Scan Wi-Fi code** button under **Quick connect**. Show the Wi-Fi's QR code on a phone (its Wi-Fi settings share the network as one) and hold it up to
the camera: the tablet shows what the camera sees, reads the code and joins the network, a hidden one too, with nothing
to type. The Pi's service reads the camera with `rpicam-vid`, or a webcam with `v4l2-ctl`, and the page reads the code
out of the picture ([server](server/README.md)); the camera is on only while that dialog is open.

### Bluetooth speakers

On the kiosk, the Speakers drawer has a Bluetooth section below AirPlay. Put the speaker in pairing mode and tap **Find
speakers**, then **Pair** next to it; **Forget** removes it. A connected speaker is listed with the AirPlay speakers
above, where you pick it and set its volume. Like AirPlay it plays what this tablet plays, so choose This tablet first,
and it plays to one Bluetooth speaker at a time. It reconnects by itself when it is switched on again. The kiosk
service does the pairing ([server](server/README.md)).

### Native Spotify Jam limitations

Start a Jam, invite friends, manage guest permissions, reorder songs, and end the
Jam **in the official Spotify app**. This display reads the playback queue and
controls the active device. The public API does not expose Jam membership,
contributor identities, Jam status, or live queue reordering.

Guests add songs through the Spotify app. This page sees queue changes when the track changes and, while the kiosk
plays, when Soloist says its queue changed, so a guest add can take a moment to show.

### Choosing music

The library button in the header opens **Choose music**: Liked Songs and your playlists, or the tracks played recently.
Tapping one starts it on this tablet (or on the speaker picked under Speakers); a recent track carries on with the album
or playlist it was played from. This needs the
`user-read-recently-played` and `playlist-read-private` scopes, so a login from before them has to sign in again in
Settings.

### Messages

Friends' tablets send each other short voice and video messages. On a kiosk whose countdown-server has messages set up
(it keeps them on its Matrix server), a **Messages** tab lists those sent to this tablet for 7 days, newest first, with a
red badge of how many are new; the badge is read every 30 seconds. Tap one to play it full screen, which marks it heard;
the bin deletes it on a second tap. **New message** records a **Voice** message, or a **Video** one on a kiosk with a
camera, for up to 60 seconds (it stops by itself), plays it back, and sends it to the other tablets you tick. Nothing is
typed anywhere. Recording or playing a message pauses the music this tablet plays.

The voice comes from a USB microphone, which Chromium reads through PipeWire's Pulse server (the kiosk's Chromium policy
allows the app the microphone without asking); a video is the camera's picture from the Pi's service
(`/camera/stream?mode=clip`) drawn onto a canvas and recorded with it. The page records WebM itself with
MediaRecorder (Opus, and VP8 at no more than a megabit a second), so the Pi needs nothing new.

### Lyrics

Tap the artwork (the microphone button in its corner) to show the current song's lyrics in place of the artwork; tap the
picture button to bring the artwork back. The choice is remembered. Lyrics come from the kiosk service (`GET /lyrics`,
see [server](server/README.md)), which asks [LRCLIB](https://lrclib.net) (a free, open lyrics database),
Musixmatch, NetEase Cloud Music, QQ Music and KuGou; the app itself asks no lyrics site, so off the kiosk there are no
lyrics. All five can time each word, which lights the words up as they are sung: the service asks every one of them for
word-timed lyrics before it settles for line-timed ones, and for plain ones only when no source has synced lyrics.
Time-synced lyrics follow playback and keep the current line in the middle. Scrolling them pauses that, and they follow
the song again after 8 seconds of being left alone. Songs with only plain lyrics show them unsynced. Lookups happen only
while the lyrics are shown, once per track. Another source can be added as a `LyricsSource`
(`server/src/lyrics-sources.ts`) in the `SOURCES` list in `server/src/lyrics.ts`.

Spotify's own lyrics are not used: they come from an internal endpoint that is not part of the public Web API, needs
a signed-in web-player cookie (`sp_dc`) and a server to call it, and is against Spotify's terms.

### Debug console

On any tab, hold the clock in the top right for two seconds, tap Debug console on Settings > About, or press Ctrl+Shift+D with a keyboard to open the debug console.
It shows the app's state (version, connection, sign-in, audio route, the kiosk player's device and the
active device) and a log of recent problems, kiosk player events and console errors,
newest first. The playback banner's Details button opens it too. The log lives in memory, keeps the last 200 entries, and is cleared by a reload.

Two switches at the top of the log (remembered across reloads) log every HTTP call the page makes: **Log every HTTP call
and response** writes a line for each request and for its response or failure, and **Include headers** adds their headers.
Credentials are replaced with `[redacted]` (the `Authorization` and cookie headers, and query values such as `code` or
tokens), and only the response headers the browser lets the page read are shown. Leave them off normally: the kiosk's
heartbeat and speaker list make calls often, which fills the 200-entry log quickly. While logging is on, **Calls to
log** lists the kinds of call (the Spotify playback state, the queue, Spotify commands and sign-in, the kiosk's speaker list and
heartbeat, lyrics, other kiosk calls, everything else); untick a kind to mute it. The choice is remembered across reloads.

On the kiosk, **Set up with Claude** chooses a setup that Claude runs, in place of the ordinary wizard
([server](server/README.md#the-setups-guide)). It is off by default and is kept through **Register again** and
**Factory reset**.

**Register again** makes the kiosk a new screen to countdown-server and starts the setup again. It signs the active person
out of Spotify and unpairs their phone, so the setup asks who is using the kiosk; the other people on it stay signed in. If
their phone won't pair again, forget the kiosk in its Bluetooth settings first.

**Keep my setup for testing**, off by default, is for working on the setup wizard. While it is on, the Pi keeps a copy
of the setup, and **Factory reset** keeps the copy. Hold the logo in the wizard for two seconds, on the welcome or any
chapter (up to Wi-Fi with **Set up with Claude** on), to put back what this run has not done yet and open the app
([server](server/README.md#a-setup-kept-for-testing)). The copy holds the owner's sign-ins and Wi-Fi password: switch it
off, which deletes the copy, before you hand the kiosk to someone else.

**Set up again from** goes through a finished setup again from one step, with what comes before it left in place. The
copy above stays as it is, so holding the logo puts back what the step took away. If the phone won't pair again, forget
the kiosk in its Bluetooth settings first.

- **Spotify** signs the active person out, deletes their Soloist session and unpairs their phone. The setup asks for all
  three. It starts by showing the QR code, as their phone needs the setup page open: scan it, then tap **Continue**.
- **Pick in Spotify** deletes their Soloist session and unpairs their phone.
- **Phone** unpairs their phone.

Account, the Soloist key and Location are kept by countdown-server, so the setup passes over them. It stops at Location
if that was never done, as after a restore. **Register again** starts from Account.

## Releases

THE MAX MIX is not hosted anywhere: each kiosk serves the copy of the web app that came in its update bundle (server,
"The web app"). A release takes two steps:

1. **Beta:** push a beta tag from `main`: `git tag v1.2.3-beta && git push origin v1.2.3-beta` (a second beta of the
   same version is `v1.2.3-beta.2`). The tag has to be signed with a key the release runner trusts. GitLab's pipeline
   ([`.gitlab-ci.yml`](.gitlab-ci.yml)) checks the tag is on `main`, builds the Pis' signed update bundle from it,
   with the app's `config.json` naming countdown.build, publishes it as a pre-release and points the `beta` channel at
   it. Only Pis on the beta channel install it.
2. **Stable:** once the beta has been tried, Actions > Promote > Run workflow with the beta tag, or the Promote button
   of the GitHub dashboard or Devi. [`promote.yml`](.github/workflows/promote.yml) puts the tag `v1.2.3` on the beta's
   commit, and GitLab's pipeline for that tag ([`.gitlab/ci/promote.yml`](.gitlab/ci/promote.yml)) makes the release
   from the beta's bundle, with only the app's `config.json` (now naming countdown.run) and the release's name changed,
   publishes it as the latest release, which stable Pis install, and makes it the flash image. Pushing `v1.2.3` on the
   beta's commit by hand does the same, unless that commit has no beta of its version, or several: only Promote's tag
   says which one. If a workflow changed on `main` since the beta, Promote refuses it: release a new beta from `main`
   and promote that.

If a release's pipeline fails, open it in GitLab and press Retry within a day, which runs the failed jobs again and
finishes the release. A release that is out is never made again. Every release starts with a tag on GitHub: a pipeline
can't be started by hand in GitLab, and a tag that is only there is refused.

A rollback (see [Raspberry Pi kiosk](#raspberry-pi-kiosk)) wins over a promotion that is under way: the new release
stays a draft if another one became the latest since Promote was pressed. To release it all the same, run the Release
workflow with its tag; the flash image then stays at the release before it until the next promotion. Retry on an older
promotion never puts its cards over a newer release's.

The app reads which countdown-server it uses, and its version, from `config.json` beside `index.html`
(`web/src/config/runtimeConfig.ts`), so a promotion swaps that file and builds nothing again. A merge to `main` reaches
no Pi: the bundle built there is a check, published nowhere ([`image.yml`](.github/workflows/image.yml)).

## Local development

Use Node.js 24 LTS (the minimum). `vendor/countdown-api` is a Git submodule the build and tests need, so clone with
`--recurse-submodules` or initialise it first.

```bash
git submodule update --init
npm ci
npm run dev
```

Open **<http://127.0.0.1:5173/>**; the dev server uses exactly that address and port (it stops rather than choosing another port).

To try the production build (the same files the Pi serves), run
`npm run build && npm start` and open
**<http://127.0.0.1:4173/>** (`vite preview`). `npm test` runs the app and kiosk service tests.

### Checks and Git hooks

`npm run check` runs the checks CI's Lint workflow runs, among them ESLint, TypeScript, Prettier (`npm run format`
fixes), ShellCheck, spelling, markdownlint and Stylelint. ShellCheck and editorconfig-checker are system
tools, not npm packages: install them with `brew` or `apt`.

`npm install` at the repo root also installs a [Husky](https://typicode.github.io/husky/) pre-commit hook. For staged
files, lint-staged formats them with Prettier, lints them with ESLint and checks shell
scripts with ShellCheck when it is installed. Type checking covers the whole project, so it only runs in CI. The hook is
skipped automatically when there is no `.git` directory or when dev dependencies are absent (CI). Set
`HUSKY=0` or use `git commit --no-verify` to bypass it.

Claude Code sessions run the same setup at start (`.claude/settings.json`), so a session whose `node_modules` came from
`npm ci --ignore-scripts` or an earlier session still gets the hook. It never installs anything: without
`node_modules` it does nothing, and commits are not checked until the dependencies are installed.

## Spotify configuration

1. Create an app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard).
2. Register countdown-server's callback as the redirect URI, **exactly**:
   `https://app.countdown.build/spotify/sign-in/callback` and `https://app.countdown.run/spotify/sign-in/callback`.
3. The client ID is a constant in `web/src/spotify/settings.ts`; users never type it in. To use another Spotify app, change
   it there.
4. Choose **Connect Spotify** on the kiosk and scan the code with your phone. Spotify's sign-in opens on the phone; the
   kiosk signs in once the phone is back. The kiosk must be added to countdown-server first.
5. Tap the device indicator at the bottom left to open the speakers drawer, then select This tablet, an AirPlay speaker (kiosk only, several at once) or a Spotify Connect device. Press
   Play when ready. For a Connect device, first open Spotify on it so it is discoverable.

There is no client secret. Sign-in uses the Authorization Code flow with PKCE, which Spotify provides for apps that
cannot keep a secret: the kiosk creates a one-time code verifier for each sign-in and keeps it, and countdown-server
(`web/src/countdown/spotifySignIn.ts`) passes only its SHA-256 hash to the phone, which takes it to Spotify. Spotify sends
the phone back to countdown-server, which hands Spotify's code to the kiosk; the kiosk proves it holds the verifier
when it exchanges the code. countdown-server never sees the verifier or a token. The client ID is public by design, so
building it into the site is fine.

The refresh token is kept in the browser's `localStorage`, and the page calls the Spotify Web API directly. The
trade-offs:

- Clearing the site data signs you out; sign in again.
- Removing the last person in Settings drops the stored login and the cached access token. Spotify's own sign-in is on
  the phone, so the kiosk's browser never holds it.
- There is one login per browser profile.
- Anyone with access to the kiosk's browser profile has the Spotify login. See [SECURITY.md](SECURITY.md).

A login saved for a different client ID is ignored. Access tokens are short-lived and not stored.

## Sonos

On the kiosk, the Speakers drawer lists the Sonos rooms on the home network under Spotify Connect, found by the Pi
(`server/src/sonos.ts`) with the [sonos-ts](https://sonos-ts.svrooij.io) library. Spotify will not move its playback
to a Sonos, so there are two ways to play on one.

Ticking rooms keeps This tablet ticked: the tablet stays Spotify's player (so a phone sees it playing and can control
it), and the rooms play along with it. The Pi routes the tablet's sound to a sink of its own as well and serves it to
the rooms as a FLAC stream (`server/src/tablet-stream.ts`); the first room ticked fetches it and Sonos keeps the others
in time, about 1.5 seconds behind the tablet. Spotify's volume goes to full when the rooms start, and the tablet's
volume slider then moves the rooms' volume. Taking every room out pauses them.

Unticking This tablet while rooms are ticked hands the music over to them instead: the Pi starts the song on screen
there, from the point it had reached and with Spotify's queue after it, through the Spotify account linked in the Sonos
app, and the tablet lets go of Spotify. While that group plays, tapping another room adds it to the group; tapping a
room in the group again takes it out, and taking out the last one pauses it. The change shows at once, and the drawer
reads the rooms again until Sonos shows it too. From then on the tablet shows the group's song, progress and artwork and
sends its controls (play, pause, skip, seek, volume, and music picked in Choose music) to the group through the Pi
(`web/src/hooks/useSonosPlayer.ts`), until another speaker is picked, which pauses the Sonos. The Pi follows the
speakers' own events (on port 6329 on the home network), so a song change, pause, volume change or regrouping, from the
kiosk or the Sonos app, shows on the tablet straight away.

Either way, a room is turned down to 25% before music starts on it, if it was louder. There is no Sonos sign-in:
everything stays on the home network, so Sonos is listed on the kiosk only.

## Raspberry Pi kiosk

The kiosk is a Raspberry Pi 4 or 5 with a touch screen, running the app in Chromium under the labwc compositor. The
screen can be a DSI panel or an HDMI one, of any size, resolution or aspect ratio, landscape or turned on its side (such
as the Raspberry Pi Touch Display 2, a 1200x1920 portrait panel); the Pi reads the screen's mode from its EDID at each
start, and the kiosk's settings can rotate or scale it. With no connection, the app opens its Wi-Fi settings. Flash it with Raspberry Pi Imager from the
list at `https://github.com/nvor-labs/the-max-mix/releases/download/flash-image/the-max-mix.rpi-imager-manifest` and power
on. Imager's device list there names each Pi with each screen it goes with; choosing the screen gives the card that
screen's own boot settings ([image/README.md](image/README.md#the-pis-own-settings)). A card flashed again starts as a new kiosk: its first boot formats the data partition, which Imager leaves as it was.
To sign in to the Pi over SSH, give Imager your public key: it goes to the `nikolai` account, whatever user name you type there, and the image has no key of its own.

**The whole OS is one image**, built from [`image/`](image/README.md): the packages, the files over the root file
system, the systemd units, the accounts, the boot settings, the web app and the kiosk server. The root file system
is read-only and every update replaces it whole, so a file removed from `image/` is gone from every Pi after its next
update. Only what [`image/persist.list`](image/persist.list) names lives on `/data` and outlives updates, with the
Pi's own settings in `/data/the-max-mix/kiosk.env` ([image/README.md](image/README.md#the-pis-own-settings)). Change
`image/`, not the device.

- **A/B slots:** the card has two boot and two root partitions. [RAUC](https://rauc.io) installs an update into the
  slot the Pi is not running from, streaming the signed bundle from GitHub and downloading only
  the blocks that changed. The next boot tries the new slot once (the Pi firmware's `tryboot`); `kiosk-health` keeps it
  only when kiosk-server, labwc and the app are up within 5 minutes, and otherwise the Pi boots its old slot again and
  never retries that version.
- **Channels:** `stable` (the latest release) or `beta` (the current beta release), as the production countdown-server
  (countdown.run) says: it is the registry of every Pi, where only an admin moves one to beta. Every Pi starts on
  stable, and the stable app hands its identity there to kiosk-server, which the updater asks with
  (`server/src/registry.ts`). A Pi moved between the two is a separate device on each server: the app puts the other
  server's identity and setup away and brings them back when the Pi returns (`matchIdentityToApi`), so a beta Pi is set
  up once on countdown.build and is its old self again back on stable. Every Pi checks at 04:30
  (`kiosk-update-nightly.timer`) with one request to the bundle's URL. An update installs in the background, then the
  screen shows "Restarting to update" with a 20-second countdown; "Not now" leaves it installed until the next night.
  About > Check for updates does the same on any Pi.
- **Releases** are beta first, then stable (see [Releases](#releases)): a beta tag (`v1.12.0-beta`) from `main` reaches
  the Pis on the beta channel, and a promotion makes the stable `v1.12.0` from it for every other Pi. Each bundle goes
  up last, so a Pi installs a release only once it is all there. The version in the kiosk's Settings is the
  release's name.
- **The flash image** follows the stable releases: once one is out, the promotion puts its bundle's slots on
  a card image for Imager. A freshly flashed Pi updates itself to its channel's newest bundle at its first check.
- **Roll back:** run the Release workflow by hand with the earlier tag. A stable tag becomes the latest release again,
  and a beta tag the beta channel's, with the bundle it already has; the Pis install it as an ordinary update. On a Pi over SSH, `sudo kiosk-rollback`
  boots the other slot at once, since it still holds the previous version.
- **Check an update:** `sudo kiosk-status` on the Pi shows the last nightly update and Check for updates, the health
  check after a boot (and any rollback) and the kiosk's warnings; `journalctl -p warning` lists every warning and
  error. For the slots, `sudo rauc status`; for what the channel has, `sudo kiosk-update check`.

The kiosk opens the app with `?kiosk=1` (remembered across the Spotify sign-in redirect; `?kiosk=0` forgets it), which
adds kiosk-only entries to Settings: **Wi-Fi** (the networks in range, and joining one; it opens by itself when the kiosk starts with no network), the release the Pi runs and whether
a newer one is out, **Update now** (which opens the update console), **Restart kiosk**, **Reboot Pi**, **Screen sleep**, **Quiet hours** and, on a panel whose backlight the Pi can set (a DSI panel), **Brightness**. These go through the Pi's
[local service](server/README.md).

Left alone with nothing playing, the kiosk switches to the Dashboard after a minute. Five minutes later it dims the
Dashboard: on a panel with a backlight the Pi can set it turns the backlight down to under a third of the **Brightness**
setting, and on any other (an HDMI screen has no brightness control) it puts a half-black layer over the page. After
the **Screen sleep** time on top of that it fades to black and goes to sleep (**Never** leaves it dimmed). Once someone owns the kiosk,
the brightness, the screen sleep time and the quiet hours are kept on countdown-server with the rest of its settings. During **Quiet hours** (a start and end time, which may run past
midnight) the screen sleeps a minute after the last touch, on any tab. Music playing keeps the screen on and bright, in
quiet hours too, and music starting brings it back. The tap that wakes a sleeping screen presses nothing behind it, nor
does the tap that brightens a screen dimmed too dark to see (below a fifth of full brightness: quiet hours, or a low
**Brightness** setting). Dimmed any less, the tap brightens the screen and presses what it lands on.

Updates install in the background: at 04:30 on every Pi, and when someone taps
Check for updates in Settings > About. The app reads what waits from the kiosk service
(`GET http://127.0.0.1:7341/update/status`, which looks at nothing online) every 30 seconds. Once an update is
installed and offered, a "Restarting to update" popup counts down from 20 seconds and then restarts into it, unless
someone taps **Not now**; the update then waits for the next night's offer. Check for updates connects a WebSocket to
the kiosk service (`ws://127.0.0.1:7341/power/update`); connecting starts `kiosk-update.service`, and the service sends
its journal (`journalctl -u kiosk-update`) as the lines are written, which goes to the debug console. RAUC's
`Update progress: N%` lines drive a bar in About instead.

The app never polls the playback state from Spotify's Web API: the kiosk's own player (Soloist) brings it, and without
a ready Soloist nothing is read (polling it as a fallback once used up the app's whole Web API quota). The playback is
read once after a command sent through the Web API, and once when another device takes over from the kiosk, to learn
which. The queue comes from Soloist while the kiosk plays; while another device plays, Soloist does not pass its queue
on, so the Web API's is read at each new song, when the queue is opened, and every 30 seconds while something plays
(a change made in the middle of a song on that device can take that long to show), never while the screen sleeps or
the page is hidden. Seek and volume drags send at most one command every 300 ms and one read after the drag. The
Speakers panel reads the device list only while it can be seen, and for a minute at a time.

When Spotify answers a 429 with the reason `QUOTA_EXCEEDED` (the quota, which waiting does not lift), the app stops reading
Spotify by itself at once. A banner says so, and the buttons still work. It tries again once after 15 minutes, then
after an hour, then every 4 hours while the quota is still used up, and starts over once a reply works. This is
remembered across reloads. **Poll Spotify for updates** in the debug console turns the queue's timer off by choice: the
queue is then read at each new song, when it is opened and after a button press.

Spotify's browser API does not let the page read `Retry-After`, so after a 429 with no readable wait the app assumes one:
30 seconds, doubling with every 429 in a row up to 5 minutes. The streak drops by one step for every 10 minutes without
a 429, and like the wait itself it is remembered across reloads. A new wait and a used-up quota are logged as errors, so
they reach the kiosk's journal. All polling and the controls hold off until it passes
(the banner says "Waiting for Spotify"), and each assumed wait is written to the debug console.

References: [Raspberry Pi kiosk guide](https://www.raspberrypi.com/tutorials/how-to-use-a-raspberry-pi-in-kiosk-mode/),
[Spotify redirect requirements](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri),
[Spotify Soloist](https://developer.spotify.com/documentation/soloist).

## Map data

The map of Oslo which the tests draw (`web/src/test/fixtures/oslo-0184.pmtiles`) is cut from
[Protomaps](https://protomaps.com)' basemap. Its data is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/), not this repository's MIT licence.
