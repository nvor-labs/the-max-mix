# THE MAX MIX kiosk server

A small TypeScript server that runs on the Pi as a user unit (`kiosk-server.service`, as the `kiosk` user) and answers
the app on `127.0.0.1:7341`. It does everything the app cannot do from a browser: it serves the app itself, routes the
sound, talks to Sonos, Bluetooth and Wi-Fi, fetches lyrics, watches that the app is alive and updates the Pi. Its code
is in `src/`, and the file names below are in that folder. Its first two jobs:

- **AirPlay.** It lists the AirPlay speakers PipeWire found, and sends the kiosk's music (Spotify Soloist's stream, and Chromium's while the
  Podcasts tab plays an episode) to the ones picked in the app (Sonos and other AirPlay 2 speakers that also accept RAOP). It is what the app's **AirPlay** mode under Speakers
  drives.
- **The kiosk buttons.** Update now (which streams the update's journal to the app), Restart kiosk, Reboot Pi, the Wi-Fi
  panel and waking the screen.

## The two playback modes

- **Spotify Connect** (the default): Spotify plays on the kiosk's own player (Spotify Soloist), or on any Spotify Connect
  speaker it is moved to under Speakers. Switching to it sends `POST /audio/route` with no speakers, which sends Soloist's sound to the
  silent sink, `kiosk_silent`: the kiosk has no speaker of its own, so no speaker plays that nobody chose.
- **AirPlay**: playback stays on the kiosk's own player, and the Pi links Soloist's PipeWire stream to every speaker
  picked in the app, all at once, and off the Pi's own output. Speakers can be added and removed while the music plays.

## The web app

The built web app is part of the Pi's image, at `/opt/the-max-mix/app`. A new one comes with a reboot into a new slot,
or, when a release changed nothing else, onto `/data/the-max-mix/apps` with a restart of the kiosk and of this service
([Updates](#updates)). Either way this service keeps the folder it started with, so a page that is already open never
loses a file to a newer release. It serves it (`KIOSK_APP_DIR`, set by `app-node` to the app in use; `app-files.ts`) on `http://127.0.0.1:7341/`, which lets the kiosk start the app with no internet:
`index.html` and the top-level files are checked again on every load, and the hashed files under `assets/` are kept
for good. Every file goes out with `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options`.

When the app is this local copy, its own GETs are same-origin and Chromium sends no `Origin` with them, so the checks
that answer only the app also take `Sec-Fetch-Site: same-origin` (`isFromApp` in `server.ts`).

### Moving the saved data over

The browser keeps `localStorage` per origin, so the people, their Spotify logins and the countdown device secret that the
hosted app saved stay on its origin. While the kiosk still opens the hosted app, that app hands its `maxmix.*` items to
this service at every start and every ten minutes (`POST /handover`, the hosted origin only), which keeps them in
`~/.local/state/the-max-mix/handover.json` (readable by the kiosk user only, `handover.ts`). Once the kiosk opens the
local copy, that copy takes them on its first start (`GET /handover`, same-origin only), keeping any it already has, and
has the file deleted (`POST /handover/done`). See `web/src/utils/handover.ts`.

## Screen

`GET /screen` answers what the tablet's screen is, for registering with countdown-server (`screen.ts`):
`{"width": 1280, "height": 800, "brightness_control": false}`. The size is the first mode of the first connected
display connector in `/sys/class/drm`, the mode labwc runs at, so it holds for a DSI panel (no EDID) as for HDMI. A
screen the kiosk shows turned by 90 or 270 degrees (`KIOSK_SCREEN_ROTATION`) has its width and height the other way
round: 1920x1200 for a 1200x1920 panel.

How the kiosk shows the screen is worked out as it starts (`screen-setup.ts`, run as root by `kiosk.service`): a screen
in its `KNOWN_SCREENS` table gets its own rotation and scale (the 10.1 inch Raspberry Pi Touch Display 2: 90 degrees,
1.5; the 10.1 inch Waveshare RPI-HMI-101D: 180 degrees, 1), any other is shown as it is, and `KIOSK_ROTATION` and `KIOSK_SCALE` in `kiosk.env` win when set. It
writes `KIOSK_SCREEN_ROTATION` and `KIOSK_SCREEN_SCALE` to `/run/the-max-mix/screen.env`, which `kiosk.service` and this
service read, and the touch screen's rotation to `/run/udev/rules.d/90-kiosk-touch-rotation.rules`. So a fresh Pi with a
known screen registers with its landscape size from the first start, with no settings.
`brightness_control` is true when `/sys/class/backlight` has an entry: a DSI panel's driver makes one, HDMI never
does. 503 with no screen connected.

The boot firmware finds Raspberry Pi's own screens and HDMI ones, but not the Waveshare RPI-HMI-101D.
`kiosk-detect-screen.ts` (root, `kiosk-detect-screen.service`, on each boot) looks for that one when no screen is
connected after 10 seconds: it asks the I2C bus of the Pi 5's CAM/DISP 0 connector which addresses answer. The panel's
`0x45` and its touch chip's `0x14` mean the Waveshare. Raspberry Pi's screens have `0x45` too, but their touch chips are
at `0x5d` and `0x38`, and with either of those there it does nothing. It then writes the Waveshare's lines to
`/data/the-max-mix/config.txt` and into the running slot's `config.txt`, and reboots once. A Pi that has lines of its own
there is left alone. When the power goes before the slot has the lines, the next boot writes them. A new slot on its first
boot is started again as a trial, since an ordinary reboot would go back to the old one. `journalctl -u kiosk-detect-screen`
says what answered, and a panel it does not know, or a bus it cannot ask, is in the health report too.

The app also gets `serial`, the Pi's serial number (`serial.ts`), which it registers with. A Pi set up again, after a
flash, a reset or **Register again**, has a new secret, so it registers as a new device, and the serial number is how
countdown-server knows it is the same Pi. Its owner's phone then offers to replace the earlier registration. The health
report says the serial number too, with the Pi's Tailscale node, so the server can take the node of a replaced
registration off the tailnet. The node's name there and the Pi's device ID on the production server go with them, for
Devi, which shows which Pi a tablet runs on and moves it between the update channels.

The screen mode on the kernel command line (`video=HDMI-A-1:1280x800@60`, which sets the console's mode and the one an
HDMI screen with no EDID gets): the boot partition comes from the image, so `screen-setup.ts --cmdline=/boot/firmware/cmdline.txt` writes it at every kiosk start: `KIOSK_VIDEO_MODE`
from `/data/the-max-mix/kiosk.env` (`--video-mode`) if set, else the screen's own (`screen-mode.ts`), else the mode
already there, else 1024x600. It takes effect at the next boot, so an update writes it into the new slot's boot
partition too (`node screen-mode.ts --cmdline <file> [--mode <mode>]`).

The Pi's machine ID goes on that command line the same way (`systemd.machine_id=`, `machine-id.ts`). The first boot keeps
it on `/data`, but systemd needs it before `/data` is mounted, and would otherwise make up another one at each boot. Each
ID has a journal folder of its own, and `journalctl` reads only the current one's: with one ID, the journal goes back
over the reboots, up to its 64 MB (`journalctl --list-boots`).

## First boot and factory reset

`kiosk-first-boot.ts` runs as root on every boot, before `/data` is mounted
(`image/rootfs/etc/systemd/system/kiosk-first-boot.service`). It grows the data partition to the end of the card and
formats it when it holds no filesystem, then takes in what Raspberry Pi Imager's customisation wrote to the card's first
partition: the host name (`/data/identity/hostname`), the SSH keys (the `nikolai` account's, whatever account name was
typed), and the Wi-Fi as a NetworkManager profile (`/data/network/system-connections`). It then deletes Imager's
`user-data`, `network-config` and `meta-data` from the card, as they hold the Wi-Fi password. The tests read Imager's
files from `imager-fixtures/`. None of that is needed: a card flashed with no Imager settings names the Pi
`the-max-mix-<last 4 hex digits of its serial number>`, the app opens its Wi-Fi setup as it has no network, and the
first network it joins fetches Soloist at once (`image/rootfs/etc/NetworkManager/dispatcher.d/50-kiosk-online`).

`sudo kiosk-reset` over SSH, or **Factory reset** in the debug console (`POST /power/reset`, which starts
`kiosk-reset.service`), logs out of Tailscale, marks `/data` and reboots. The next boot formats `/data`, keeping only
the Pi's name, `kiosk.env`, its own `config.txt` lines and **Set up with Claude**, so the Pi starts as a new kiosk with the Wi-Fi step and the
QR code. It also keeps [a setup kept for testing](#a-setup-kept-for-testing), if there is one.

`POST /display/brightness` sets that backlight (`backlight.ts`): `{"percent": 40}` is 40% of the panel's own full
brightness, and never off, which is `kiosk-display`'s. With `"fade": true` it gets there in steps over 1.5 s, answering once the
first step is written rather than after the fade, and a newer request stops the fade. The app uses it for its brightness setting and to fade an idle screen down; on a screen with no backlight it answers 404 and the app darkens its page instead. The kernel lets only root
write the backlight, so the role's udev rule (`90-kiosk-backlight.rules`) gives it to the `video` group.

## Sonos

Spotify will not move its playback to a Sonos speaker from this app (its Web API hides Sonos as a restricted device), so
tapping a Sonos room in the app's Speakers drawer sends `POST /sonos/play` with `{"room": "Kitchen", "uri":
"spotify:track:…", "next": ["spotify:track:…", …], "positionMs": 61000}` (the song on screen, Spotify's queue and how far into the song it was). The service talks to the speakers with the
[sonos-ts library](https://sonos-ts.svrooij.io) (`sonos-library.ts`): it finds a speaker on the home network (SSDP),
empties the room's group's Sonos queue (`RemoveAllTracksFromQueue`), adds the song to it (`AddUriToQueue`), with the songs in `next` (Spotify's queue, at most 50; or, with `"queueFrom": "Kitchen"` when the music moves from one Sonos to another, the songs that group still has to play) after it (`AddMultipleURIsToQueue`, 16 at a time), goes to it, seeks to `positionMs` and plays it, through the Spotify account linked in the Sonos app; no
Spotify credentials are needed on the Pi. A failure answers 502 with the reason, which the app shows.

The app reaches everything else about Sonos here too:

- `GET /sonos/groups`: the household's groups and their rooms, the leading room first, and how long finding them took
  (`ms`).
- `GET /sonos/now?room=`: what the room's group plays (song, position, whether it plays, and the next 20 songs in its Sonos queue, which the app shows as up next), its volume, and whether it
  can seek.
- `GET /sonos/art?room=`: the song's artwork, fetched from the speaker's own address only.
- `POST /sonos/control` (`play`, `pause`, `next`, `previous`, `seek` with `positionMs`), `POST /sonos/volume` (the whole
  group, 0 to 100), `POST /sonos/join` (`room` joins the group `to` is in) and `POST /sonos/leave`.
- `POST /sonos/stream` (`room`): the room's group plays the tablet's own sound, so the tablet stays Spotify's player and
  the rooms play along (`tablet-stream.ts`). The app routes Soloist's stream (and Chromium's podcast) to the `kiosk_sonos` sink as well
  (`POST /audio/route` with that id), and the Pi serves what that sink plays as one endless FLAC stream (verbatim frames,
  `flac.ts`, about 1.4 Mbit/s) at `GET /tablet.flac` on `SONOS_STREAM_PORT` (6330) on the home network. Only the group's
  leading room fetches it; Sonos keeps the other rooms in time (about 1.5 s behind the tablet). While the tablet is
  paused the stream carries silence, so the speakers keep it open. `GET /sonos/stream` answers `{"rooms"}`: the rooms
  whose group plays it now.
- `POST /sonos/move` (`room`, `from`, `to`, `name`): moves a song in the group's Sonos queue (`ReorderTracksInQueue`),
  from place `from` to place `to` among the songs `GET /sonos/now` lists as next (counted from 0). The song at `from`
  must still be called `name`, so a queue that moved on meanwhile is not reordered wrongly.
- `GET /sonos/events`: server-sent events while the app listens (`sonos-events.ts`). `{"kind": "groups"}` when rooms join
  or leave a group, `{"kind": "now"}` when what a group plays or its volume changes; the app then reads what changed
  with the GETs above. For this the Pi subscribes to the speakers' own events (UPnP): the household's grouping on one
  speaker, and play state and volume on each group's leading speaker, following new leaders as the grouping changes. The
  speakers send those events to the Pi's own listener (`sonos-listener.ts`, in place of the sonos-ts library's) on
  `SONOS_LISTENER_PORT` (6329) of the Pi's Wi-Fi or cable address. When that address changes, the listener moves there
  and the Pi subscribes again, so the events follow. The subscriptions end when the last app goes away.
  The app keeps a slow read (once a minute) as a fallback, and reads as before when the stream is not there.

## Lights

The kiosk can switch the lights its owner allows, which are Home Assistant's. Which ones is in the kiosk's config on
countdown-server, its `lights` section: Home Assistant's address and up to 32 entities (a `light`, a
`switch` or a `group`), each with an optional name. A config without the section has no lights.

- **The list is read here, not sent by the app.** The app says where the config is (`POST /lights/config`, with the
  device secret, as `POST /soloist/person` does), and this service fetches it (`lights.ts`), with a token once the
  screen has an OAuth client ([Tokens](#tokens-for-countdown-server)). Anything not on the list is
  refused here, since Home Assistant lets an ordinary user switch every entity.
- **The sign-in stays on the Pi.** The service is signed in as an ordinary Home Assistant user through Home Assistant's
  login for apps: a one-time code is exchanged for a refresh token (`home-assistant.ts`), kept in
  `~/.local/state/the-max-mix/home-assistant.json`, which only the `kiosk` user can read. It outlives updates and a
  factory reset wipes it. Access tokens last 30 minutes and are made from it as needed; none of them reaches the app.
  A sign-in Home Assistant no longer takes is forgotten, and the lights are then `signed-out`.
- **Signing in happens on the kiosk's own screen.** The Lights tab's Sign in button asks for Home Assistant's login
  page (`POST /lights/sign-in`) and the kiosk's browser goes to it, as the app `http://127.0.0.1:7341/`. Home Assistant
  sends the browser back to `GET /lights/callback` with a one-time code and the `state` this service made at the start.
  That request comes from Home Assistant's page, so it has no origin to check: only that state is taken, once, within
  ten minutes. The browser is then sent on to the app's plain address, signed in or not, which keeps what the app
  remembered from its first load (`?kiosk=1` and the Pi's version). Away from the app nothing sends heartbeats, so
  the watchdog waits those ten minutes longer; a login that never comes back ends with Chromium restarted into the app.
  The kiosk has no keyboard outside the app, so a login page that needs typing needs a USB keyboard for that once.
- **The app follows the lights.** While signed in, the service follows the allowed lights over Home Assistant's
  WebSocket API (`subscribe_entities`) and connects again when the connection ends (after 5 s, then doubling up to a
  minute). `GET /lights/events` sends the status as a server-sent event, now and after every change, so the buttons
  stay right when a light is switched some other way.

The status is `{"state", "lights"}`. `state` is `off` (no lights in the config), `signed-out`, `connecting`, `ready` or
`unreachable`; each light is `{"id", "name", "on", "brightness", "dimmable", "colour", "colourful", "available"}`,
with `brightness` in percent, or null for a light that is off or does not dim, and `colour` the colour of a light that
is on, `{"hue", "saturation"}` or a white as `{"kelvin"}`, or null. `colourful` says whether its colour can be set:
`POST /lights/set` with a `colour` turns it on in that colour (`hs_color` or `color_temp_kelvin`), which the app's
Lights tab offers as the Tapo app's seven presets.

## A setup kept for testing

With **Keep my setup for testing** ticked in the debug console, the Pi keeps a copy of the owner's setup
(`test-setup.ts`), and holding the logo in the setup wizard for two seconds puts it back
(`web/src/countdown/testSetup.ts`).

- **What is kept**: the Wi-Fi and its password, the people and their Spotify sign-ins, the kiosk's device on each
  countdown-server with its last config, the Soloist key, Soloist's session for each person, and the paired phones. The
  app sends its part when it changes; the Pi collects its own with it, and again before a factory reset.
- **Where**: `/data/the-max-mix/test-setup/saved.json`, which only the `kiosk` user can read. The file is the switch:
  switching off deletes it. The phones' Bluetooth keys are root's, so `kiosk-bonds@.service` (`kiosk-bonds.ts`) keeps
  them, in `/data/the-max-mix/test-bonds.json`. A factory reset keeps both files; flashing the card does not.
- **What is put back**: only what this run of the wizard has not done. The app registers with the kept device's secret,
  so nothing has to be scanned while countdown-server still has that device; once a phone has linked another in its
  place, the QR code shows.
- **The Soloist key** stays on the Pi: with none on countdown-server for the device, Soloist starts with the kept one.
  Adding a person in Settings asks countdown-server, so it still asks for the key.
- **The update channel** is countdown-server's, by device. The production device is put back, so the Pi follows its
  channel again; a device that replaced it starts on stable.

## The setup's guide

On a kiosk whose debug console has **Set up with Claude** ticked, Claude runs the setup once the kiosk is on a network, in
a wizard of its own (`web/src/components/setup/GuidedWizard.tsx`): a character with a speech bubble, up to three answers
to tap, a box to type in, and the one thing that is open, such as the QR code. There are no steps: Claude is told what has
to be true at the end and what depends on what ([job.md](src/claude/job.md)), and who she is, which can be changed apart
from it ([character.md](src/claude/character.md)). When she can't be reached the screen says so and offers to try again. The character is a plain shape for now (`GuidedCharacter.tsx`).

- **The tools** (`tools.ts`, and `web/src/guide/`). Claude has a tool for each thing the kiosk can do, such as opening
  Spotify's sign-in or asking the owner's phone for something. The app runs them, and refuses one whose turn hasn't come,
  saying what has to come first. Each answers with what is true now; what takes a person's time comes later as an event.
- **The check.** The setup finishes only when countdown-server and the kiosk, both asked again, agree that every part is
  done. Otherwise Claude is told what is missing and goes on. She is told so too when she leaves it with something missing
  and nothing under way, twice at most before the person does something; after that the screen says it.
- **What she never gets** (`page.ts`). She reads the window below as text, from its page's accessibility tree, and what
  the person types. What is typed into a box there, the query of the page's address, email addresses, the
  street half of a UK postcode, positions, codes and anything that looks like a key are left out of all she is told. Words typed
  to her that may have any of it in them, or a password or an address, are hidden whole (`typed.ts`).
- **The window** (`popup.ts`). Spotify's pages will not open inside another page, so on the Spotify chapter the app has
  the Pi open its sign-in in a window over the setup: a second Chromium, with no tabs or menu, a DevTools port of its own (9223)
  and a profile that is deleted when it closes, so nobody's sign-in stays on the kiosk. It opens the page a phone is
  handed otherwise, then, still signed in, Spotify's page for the Soloist key, and nothing else. labwc
  gives it its place, a title bar and a cross ([rc.xml](../image/rootfs/etc/the-max-mix/labwc/rc.xml)), and squeekboard, a
  keyboard for any window, runs while it is open. Its pages keep the screen on, as the app does. It closes once the kiosk
  has its Soloist key, at the cross, or half a minute after the app last asked after it.
- **The email and the code** (`spotify-login.ts`). While the window is on Spotify's login page, the app has the service
  look every second for its box for an email or for a one-time code. If it has one, the service fetches what the owner's
  phone left for it on countdown-server, types it in and presses Enter. It types on no other page and into no other box:
  a wrong code or a human check is left on the screen. The app's own number keys press one key at a time in the box for
  the code. Neither the email nor the code is answered to the app, logged or shown to Claude.
- **The Soloist key** (`soloist-key.ts`). While the window is on Spotify's dashboard, the app has the service look for the
  key there, in the page's "Your API key" section or as copied by its own Copy button, and save it on countdown-server
  as the kiosk. Spotify names no format for a key, so any whole one is taken; one shown in part is not, which the journal
  says once. The clipboard is never read. The key is not answered to the app, logged or shown to Claude.
- **The conversation** (`guide.ts`). Each `POST /claude/turn` sends the Claude API the brief, the tools, the conversation
  so far and the news: how the setup stands, what the person tapped or typed, what happened, and what came of the tools
  she wanted last. It answers what she says, up to three answers to tap, and the tools the app is to run. It is kept in
  memory only, and goes on across the page's reloads; `"start": true` begins a new one. A whole setup takes about 20 of
  the 200 answers countdown-server gives a kiosk a day.
- **The key.** No kiosk has one. The call goes to countdown-server (`/api/devices/claude`) with the kiosk's own token or
  device secret, which the app passes along, and countdown-server passes it on to Claude with its key. The request
  answers 409 while countdown-server does not know the kiosk yet, and the app asks again.

## Bluetooth monitor

`GET /bluetooth/monitor` feeds the Bluetooth section of the app's debug console (hold the clock 2 s): the Pi's adapter,
the devices paired with it, when each was last heard and its signal strength, how many unpaired devices were heard in the
last minute, and a log of what BlueZ reported (`bluetooth-monitor.ts`). It watches BlueZ's objects on the system bus with
dbus-native, from the first time the app asks, and only listens: it never scans, pairs or advertises by itself (the
section's Scan button uses `POST /bluetooth/scan`). Unpaired devices are logged only after `POST /bluetooth/monitor`
with `{"verbose": true}`. It is the first step towards recognising people's phones; the log stays in memory.

**Pairing a phone** (the app's pairing sheet, or **Pair my phone** in the same section; `POST /bluetooth/pair-phone`,
`phone-pairing.ts`) makes the kiosk look for phones for two minutes, over Classic Bluetooth and LE together
(`phone-discovery.ts`). With Settings > Bluetooth open, an iPhone is discoverable over Classic under its fixed public
address and its own name, so the kiosk lists the named devices it hears (`bluetooth-monitor.ts`, phones first). Tapping
one (`POST /bluetooth/pair-phone/pick`) stops the scan and asks BlueZ to pair; the phone shows a code to confirm, the
kiosk shows the same code, and an agent, there only while that phone pairs and for no other device, says yes on the
kiosk's side. The kiosk then notes the phone in `~/.local/state/the-max-mix/phones.json` under that address and the name
it was picked by, and disconnects it. The name is never updated from BlueZ afterwards: BlueZ renames a device from any
advert carrying a name, and an app on a phone can advertise as anything. The Classic pairing also gives BlueZ the
phone's LE identity key, which lets it recognise the phone's changing LE addresses later. **Forget** on a device row (`POST /bluetooth/remove`) unpairs it and drops it from
`phones.json`, so a phone can pair again. The adapter's Alias is THE MAX MIX (set at start-up), which is what the phone's
pairing prompt shows. This was checked on the-max-mix-2 with `scripts/pi/bt-probe.mts` before it was built.

`presence.ts` scans Bluetooth LE (an LE-only discovery filter on hci0) only while the app's person switcher is open
(`POST /bluetooth/presence`), for two minutes at most, and never with no phone saved. It counts a saved phone as here
while it is connected or was heard in the last two minutes; for the first 8 s of a watch a phone not heard yet is
"checking", not away. The debug section shows Here or Away for each, and the log notes each change.

## How it works

1. **Discovery.** `libpipewire-module-raop-discover` (enabled by `/etc/pipewire/pipewire.conf.d/50-kiosk-raop.conf`)
   finds RAOP speakers through Avahi and makes a PipeWire sink for each, with `raop.latency.ms = 500`
   (`kiosk_raop_latency_ms`) so play, pause and skip reach the speakers quickly. The same file makes `kiosk_silent`, a
   null sink with a high session priority, so it is the default sink and Soloist's stream joins it at start without
   making a sound; it is not listed as a speaker. The server
   also answers `GET http://127.0.0.1:7341/speakers` (`server.ts`, localhost only, readable by the app's origin alone) with
   the names of those sinks and of connected Bluetooth speakers' sinks, and the app lists them every 5 seconds. Its
   `outputs` list gives each sink by PipeWire's node name (its `id`), its `kind` (`airplay` for `raop_sink.*`,
   `bluetooth` for `bluez_output.*`, the names PipeWire's own modules give them), a Bluetooth speaker's `address` (from
   the sink's `api.bluez5.address`, as in `GET /bluetooth/devices`), its volume, and `linked`: whether one of
   the players' streams (Soloist's, or Chromium's podcast) is linked to it in PipeWire right now, which is where the
   sound really goes. Chromium's own device list is not used: it hides
   the names until a microphone is open, and the Pi has none.
2. **Routing.** Picking speakers sends `POST /audio/route` with `{"outputs": ["raop_sink.Kitchen.local.7000", …]}` (ids
   from `outputs`), or `{"speakers": ["Kitchen", "Lounge"]}` (the sinks' descriptions) from older apps. An id keeps two
   speakers with the same name apart; but an AirPlay sink's node name holds the speaker's address and port, so the
   service saves each id with its name, and routes by the name only while no sink has the id. The service saves the
   choice in `~/.local/state/the-max-mix/speakers.json` and links each of the players' (Soloist's and Chromium's)
   channels to the same channel of every chosen sink with `pw-link`, before removing its links to other sinks, so the
   music does not drop out. Links to anything that is not a sink (a level meter) are left alone.
3. **Keeping it there.** The `kiosk-server` user unit (`node kiosk-server.ts watch`) reads the saved choice every 2
   seconds and routes again when needed, so a stream Soloist or Chromium opens again, or a speaker that drops off the network and
   comes back, plays in the right place. If none of the chosen speakers is on the network, nothing changes.

4. **Volume.** `GET /speakers` also gives each speaker's volume, and the drawer shows a slider under each chosen
   speaker. Moving it sends `POST /audio/volume` with `{"output": "raop_sink.Kitchen.local.7000", "volume": 40}`
   (percent; `{"speaker": "Kitchen", …}` from older apps), and the
   service runs `wpctl set-volume <sink> 0.40`. The AirPlay sink passes the volume on to the speaker itself, so it is the
   same volume the speaker's own app shows. Both use wpctl's cubic scale (the cube root of PipeWire's channel volumes),
   like any volume slider.
   A speaker louder than 10% is turned down to that as the music starts going to it (`speakers.ts`), never up. An
   AirPlay sink that was never linked says no volume (wpctl reads 100%) and ignores one set on it, so the service looks
   again right after linking it and turns it down as soon as it says one.

The app still remembers its own choice (`maxmix.airplaySpeakers` in its storage); `linked` in `GET /speakers` is what
the Pi confirms.

## The watchdog

With `?kiosk=1` the app sends `POST /heartbeat` every 20 seconds while it shows something. When none has come for 3
minutes (a crashed tab, a hung page, or an app that went blank), the service stops Chromium and kiosk-session starts it
again. It only acts after this service has had a heartbeat, and gives every new Chromium the full 3 minutes; each restart without a heartbeat in between
doubles the wait (up to an hour), so a page that cannot load is not restarted in a loop. The app also sends its errors
to `POST /log` (at most 30 lines a minute reach the journal), and its Content-Security-Policy violations with them.
Both are in the journal: `journalctl _SYSTEMD_USER_UNIT=kiosk-server.service` (as root), lines starting `app` or
`No heartbeat`.

## Content-Security-Policy reports

The app goes out with a Content-Security-Policy (`server/src/app-files.ts`), report-only for now, whose `report-uri`
and `report-to` (with `Reporting-Endpoints`) send every violation to `POST /csp-report` (`server/src/csp-report.ts`).
It takes report-uri's `application/csp-report` and the Reporting API's `application/reports+json` (a batch), reads at
most 16 KiB, and writes one line per violation, at most 30 a minute: `csp warn: report: img-src would block
https://example.com at http://127.0.0.1:7341/assets/index-1a2b3c.js:12` (the disposition, the directive, the blocked
URL's origin only and the file and line). Chromium sends report-uri's reports with the page's `Origin`; the Reporting
API's uploads come from the browser's network service, so a missing or `null` `Origin` is taken too, and any other
origin is refused (403). The page's own `securitypolicyviolation` events (source `csp` in the debug console) also go to
`POST /log`, which catches the ones before the report endpoint is known. To check a Pi before the policy is enforced:

```sh
journalctl _SYSTEMD_USER_UNIT=kiosk-server.service | grep csp
```

The policy names the countdown-server API that the release's `config.json` names (`countdownApi`), read once when the
first file is served, as beta and stable run the same code against different servers; with no readable config it names
both.

The kiosk's programs (kiosk-server, kiosk-health, kiosk-update) write their warnings and errors, the app's among them,
at warning and err priority in the journal (`journal.ts` puts journald's `<4>` and `<3>` prefixes on `console.warn`
and `console.error`), so `journalctl -p warning` and `sudo kiosk-status` find them. Run by hand outside systemd, they
print plain lines.

## The health report

The kiosk reports to countdown-server (`POST /api/devices/health`, countdown-api's `KioskHealthReport`): that it is
there, how it and its Pi are, what it logged as a warning or worse, and a failed nightly update's logs. The server keeps
the latest status and vitals, and forwards the lines to VictoriaLogs. The app sends the report, with the device secret,
10 seconds after it starts (so after each nightly run, which restarts the kiosk), every 5 minutes, and within 10 seconds
of a change of state (`web/src/countdown/health.ts`): the version, anything in the status, or a power supply that is too
weak or no longer is (`web/src/countdown/reported.ts`). Everything else waits for the timer. There is at most one report
every 10 seconds, and fewer while they fail. The app adds its own half, the `status` its debug console shows
(`web/src/countdown/status.ts`), and leaves that out while it has none, as in the setup wizard. This service makes the
Pi's half (`health-report.ts`, `GET /health/report`, the app's origin only):

- **`version`**: the version running.
- **`update_failure`**: set when the last nightly run, which `kiosk-update run --nightly` notes in `state.json`,
  `failed` or was `rolled_back` and no report has carried it yet: when, the version that failed, and the journal
  lines of `kiosk-update.service`, `kiosk-update-nightly.service` and `kiosk-health.service` from half an hour before
  it to two minutes after, at every priority, the newest 500 (`journalctl --output=json`; the kiosk user is in
  `systemd-journal`). Once countdown-server has taken it, the app says so (`POST /health/report/ack` with its `at`),
  and that time is kept in `~/.local/state/the-max-mix/health-reported`, so it goes once, across restarts too.
  Otherwise `null`.
- **`vitals`**: the Pi's temperature, CPU use, throttling, power, uptime, free disk, free and total memory, and Wi-Fi
  signal (`vitals.ts`). Each is `null` when it can't be read. `cpu_percent` is the mean since the report before (the
  first since the Pi started; a read within 10 seconds repeats the last); `throttled` and `under_voltage` are for now,
  not since the start; the disk is `/data`, as the root is a read-only image; a megabyte is 1,000,000 bytes.
- **`errors`**: the journal's lines at warning or worse from `kiosk-server.service` (a unit of the kiosk user's, so
  journalctl's `--user-unit`) and the system's kiosk units but the Bluetooth pings (`KIOSK_UNITS`), oldest first:
  those since the last report countdown-server took, the newest 100. Until one was, only those since this service
  started. Left out when the journal can't be read.
- **`errors_cursor`** and **`tailscale`** are for the app, and not in the report: how far `errors` goes (the journal's
  cursor of its last line, `null` for none), which the app gives back with the failure (`POST /health/report/ack` with
  `errors_cursor`) and which is kept in `~/.local/state/the-max-mix/health-errors-sent`, so each line goes once, across
  restarts too; and the state of `GET /tailscale/status`, for the report's status.

The app hears of its own changes, but not of the Pi's: it asks for those every 5 seconds with `GET /health/state`
(`{"version", "under_voltage", "tailscale"}`, the app's origin only), which stays on the Pi.

**Nothing in a report may say what plays or was searched for.** The app's errors are in the kiosk's journal, so that goes
for every line logged at warning or worse, here and (at error) in the app: log an error in the program's own words, not
with what Spotify, a lyrics source or a URL says.

## The requests

| Request                                | What it does                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /speakers`                        | `{"speakers": [...], "volumes": {"Kitchen": 40}}`                                                             |
| `POST /audio/route`                    | Routes the sound to the speakers in the JSON body                                                             |
| `POST /audio/volume`                   | Sets one speaker's volume (404: not on the network)                                                           |
| `WS /power/update`                     | Connecting starts the update and streams it (below)                                                           |
| `POST /power/restart`, `/power/reboot` | Restarts the kiosk; reboots                                                                                   |
| `POST /display/wake`                   | Turns the screen on (`kiosk-display on`)                                                                      |
| `POST /display/brightness`             | Sets the backlight to `{"percent": 1-100, "fade"?: true}` (404: the screen has none)                          |
| `POST /heartbeat`                      | The app is alive (the watchdog, below)                                                                        |
| `POST /log`                            | An app error, written to the journal                                                                          |
| `POST /csp-report`                     | CSP violations from Chromium, one journal line each ([CSP reports](#content-security-policy-reports))         |
| `GET /health/report`                   | The Pi's half of [the health report](#the-health-report) (the app's origin only)                              |
| `GET /health/state`                    | What of that report is sent as soon as it changes (the app's origin only)                                     |
| `POST /health/report/ack`              | `{"at"?, "errors_cursor"?}`: the failure and the errors that were taken, so they are not sent again           |
| `GET /lyrics?title=&artist=&duration=` | Lyrics: `{"source"}` with `"lrc"`, `"plain"` or `"instrumental"` (404, 502)                                   |
| `GET /bluetooth/devices`               | `{"devices": [{"address", "name", "paired", "connected"}]}`                                                   |
| `POST /bluetooth/scan`                 | Looks for speakers for 30 seconds, or until one is connected; the same answer                                 |
| `POST /bluetooth/connect`              | Pairs, trusts and connects `{"address"}`                                                                      |
| `POST /bluetooth/remove`               | Forgets `{"address"}`                                                                                         |
| `POST /wifi/hotspot`                   | Starts the setup hotspot: name, password, address, QR codes                                                   |
| `POST /wifi/hotspot/stop`              | Ends it and puts the earlier network back                                                                     |
| `GET /wifi/hotspot`                    | `{"state": "running" \| "connected" \| "joining" \| "joined" \| "failed" \| "idle"}`                          |
| `POST /setup/claude`                   | Keeps whether Claude guides the setup, `{"on"}`; the page is told in a `claude-setup` meta tag                |
| `GET /test-setup`                      | The [kept setup](#a-setup-kept-for-testing), the app's part of it (the local app only, as the four below)     |
| `POST /test-setup`                     | Keeps the setup from now on, or deletes what is kept: `{"on"}`                                                |
| `POST /test-setup/save`                | Keeps the app's part, `{"people", "devices"}`, and collects the Pi's                                          |
| `POST /test-setup/restore`             | Puts back the Pi's part (404: nothing kept)                                                                   |
| `POST /test-setup/done`                | The app has everything: the restore is over                                                                   |
| `POST /claude/turn`                    | What Claude says next in the setup: `{"say", "chips", "tools"}` ([The setup's guide](#the-setups-guide))      |
| `POST /popup/open`                     | Opens a Spotify sign-in or the Soloist key's page, `{"url"}`, in a window over the app (400: any other page)  |
| `POST /popup/close`                    | Closes that window                                                                                            |
| `POST /popup/soloist-key`              | Saves the Soloist key it shows on countdown-server: `{"key"}` is `"saved"`, `"none"` or `"failed"`            |
| `POST /popup/spotify-login`            | Types the email or code the phone left into Spotify's login page: `{"box": "email", "code" or null, "typed"}` |
| `POST /popup/spotify-login/key`        | Presses `{"key"}`, a digit, Backspace or Enter, in its box for the code (409: no such box)                    |
| `GET /popup`                           | The page in it, `{"url", "title"}`, or `null` for no window                                                   |
| `POST /oauth/client`                   | Keeps the screen's OAuth client on an API ([Tokens](#tokens-for-countdown-server); the local app only)        |
| `GET /oauth/token?api=`                | `{"accessToken", "expiresAt"}` for that API (404: no client; 502: refused; 503: unreachable)                  |
| `POST /oauth/reset`                    | Forgets the client on `{"api"}`                                                                               |
| `POST /lights/config`                  | Reads the config's lights from `{"server", "secret"}`; answers the status ([Lights](#lights))                 |
| `GET /lights`, `GET /lights/events`    | The status; the status as server-sent events, now and after every change (the app's origin only)              |
| `POST /lights/set`                     | `{"id", "on", "brightness"?: 1-100, "colour"?}` switches a light (403: not allowed; 409: not signed in; 502)  |
| `POST /lights/sign-in`                 | Starts a sign-in: `{"url"}`, Home Assistant's login page to go to (409: no lights)                            |
| `GET /lights/callback?code=&state=`    | Where that login comes back to; keeps the sign-in and sends the browser to the app's plain address            |
| `POST /lights/sign-out`                | Forgets the sign-in to Home Assistant                                                                         |
| `GET /camera`                          | `{"available": true}`: whether the kiosk has a camera, a USB webcam included (the app's origin only)          |
| `GET /camera/stream`                   | The camera's picture as JPEG frames while the request is open (the app's origin only)                         |
| `GET /camera/stream?mode=clip`         | The same, 640x480 at 15 frames a second, for a video message (the Messages tab)                               |
| `GET /wifi/status`                     | `{"ssid"}`: the network the Wi-Fi is on, or null (the app only)                                               |
| `GET /tailscale/status`                | `{"state"}`: off, not-joined, waiting (for approval), joined or unknown (the app only)                        |
| `GET /wifi/networks`                   | The Wi-Fi networks in range, strongest first (the app only)                                                   |
| `POST /wifi/connect`                   | Joins one (`{"ssid", "password", "hidden", "security"}`)                                                      |

## Bluetooth speakers

`bluetooth.ts` drives BlueZ's `bluetoothctl` (an argument list, never a shell; an address is checked first) to find,
pair, connect and forget Bluetooth speakers, one job at a time. The `kiosk` user is in the `bluetooth` group, which is
what BlueZ's D-Bus policy needs. Once a speaker is connected, PipeWire (`libspa-0.2-bluetooth`) makes an output named
`bluez_output.…` for it, and `speakers.ts` lists it with the AirPlay (`raop_sink.…`) ones, so choosing it, routing the
sound to it and its volume slider work as they do for AirPlay. Bluetooth plays to one speaker at a time, a little
behind the screen. A speaker is trusted when it is connected, so it reconnects by itself when it is switched on again.
The `/bluetooth/*` requests answer the app's origin only. The app's Speakers drawer has the Bluetooth section (Find
speakers, Pair or Connect, Forget).

## Wi-Fi from any phone (the hotspot)

`POST /wifi/hotspot` (a **Hotspot** button on the tablet) works with any phone, with no app (the Bluetooth route below
needs Chrome on Android). `hotspot.ts` scans the networks in range, then asks NetworkManager for a hotspot (`nmcli device wifi hotspot`:
the name `THE MAX MIX setup`, a random 10-character password, 2.4 GHz). NetworkManager runs the DHCP and DNS for it
(`dnsmasq-base`), and `50-kiosk-captive.conf` makes that DNS answer every name with the kiosk's address, so the phone's
check for internet ends at the kiosk and its _sign in to Wi-Fi_ screen opens the hotspot's page by itself. The tablet shows
two QR codes (`qr.ts`, made on the Pi with `qrcode-generator`, loaded only when needed): one the phone's camera joins the
hotspot with, and one that opens the page, for a phone that does not open it by itself. The page (`hotspot-portal.ts`)
lists the networks scanned before the hotspot took the radio and asks for the password on the phone's own keyboard.

It is the service's own HTTP server that answers the phone: while the hotspot is up it also accepts connections on the
hotspot's address, on port 80 (`50-kiosk-unprivileged-ports.conf` lets the service use it; without that, port 8080, and
only the second QR code reaches it). Whatever arrives that way, and not on `127.0.0.1`, is given to the hotspot page's
handler and to nothing else, whatever its `Origin` says, and the update WebSocket refuses it too, so nobody on the
hotspot can reboot the kiosk or start an update.

The Pi has one Wi-Fi radio, so the hotspot replaces the network it was on. When the phone has chosen a network, the
kiosk answers it, leaves the hotspot, and joins; `GET /wifi/hotspot` then says `joined`, which the tablet's Hotspot
dialog waits for. When it fails,
`GET /wifi/hotspot` says why and the earlier network comes back, and the hotspot can be started again. The hotspot also ends by itself after 10
minutes. The hotspot's own password is shown on the tablet, and is only a barrier for those who can see the screen.

`GET /lyrics` answers the app's origin only (each request makes the Pi call out), and is the app's only way to lyrics.
`lyrics.ts` asks LRCLIB (`lyrics-lrclib.ts`), Musixmatch (`lyrics-musixmatch.ts`) and NetEase, QQ Music and KuGou
(`lyrics-sources.ts`; these four have no public API for this and do not allow a web page to call them), and keeps only a
song whose title, artist and length match. Lyrics that time each word come first: all five are asked for those at once
(LRCLIB's Lyricsfile, Musixmatch's richsync, NetEase's YRC, QQ Music's QRC and KuGou's KRC, each turned into LRC with a
`<mm:ss.xxx>` tag before every word), and the first in that order that has them wins. Only when none has them are the
five asked in turn for line-timed lyrics (text with several timed lines), and after that for plain ones, which only
LRCLIB keeps. A song LRCLIB knows as instrumental and has no synced lyrics for is answered as instrumental. QRC comes
encrypted with QQ's own variant of Triple DES, which `qrc-cipher.ts` undoes. The service remembers the synced lyrics it
found, and for an hour anything less (plain lyrics, an instrumental song, nothing). A song it does not remember is only
looked up after a pause of 1.5 s, and the lookup stops asking the sources once the app hangs up (the app cancels the
request when it moves on to the next song), so songs skipped in a row cost (almost) no requests.

LRCLIB has a documented API (<https://lrclib.net/docs>): the service names itself in `User-Agent`, searches with the
search that sends no lyrics and then fetches the one record it wants, one request at a time. After a 429, or an error
with `Retry-After`, it does not call LRCLIB again until that time has passed (a minute for a 429 that does not say),
logging that once rather than for each lookup it fails meanwhile. Musixmatch is called through the API its desktop app uses: the service
asks it for a user token (`token.get`) and keeps it until Musixmatch stops taking it; when Musixmatch hands out a token
of only zeros (it does for addresses it will not serve, such as cloud servers), the source is skipped for five minutes.
KuGou's search host is called over plain http because its https certificate is for another domain. QQ Music's search
answers with nothing for a few minutes after several searches in a row. The endpoints of those four are unofficial and
can change: a source that breaks is skipped, so remove it from `SOURCES` if it keeps failing.

The Wi-Fi requests are for the app's Settings > Wi-Fi, which lists the networks in range and joins one, and which opens
by itself when the kiosk starts with no network. The app works offline because this service serves it (its origin is
then `http://127.0.0.1:7341`), and the Wi-Fi POSTs answer the app's origin only. They use nmcli (`nmcli.ts`): the
password reaches nmcli on stdin, never in argv or the journal, and a failed attempt deletes the profile it made and
brings back the Wi-Fi that was on. Joining a network restarts nothing: the app stays up and sees the new network.

The service's own error messages stay in English in the code; the app shows them in its language with `localize` from
`shared/src/words.ts`. The hotspot's page for a phone follows the phone's `Accept-Language`, with its words in that
file too. `shared/` holds what the server and the app both import; it is packed beside the server on the Pi.

| File               | What it is                                                              |
| ------------------ | ----------------------------------------------------------------------- |
| `kiosk-server.ts`  | The program: `watch`, the background unit that also starts the service. |
| `shutdown.ts`      | Ending on SIGTERM: the hotspot and the tablet's stream first, in time.  |
| `server.ts`        | The HTTP service: the requests above, and the origin checks.            |
| `update-socket.ts` | The WebSocket at `/power/update`: origin check, one update at a time.   |
| `update.ts`        | The update: follows the journal, runs the pull and the restart.         |
| `actions.ts`       | The fixed commands behind the power and screen requests.                |
| `nmcli.ts`         | Wi-Fi through nmcli: scanning, joining, locating, the error messages.   |
| `watchdog.ts`      | Restarts Chromium when the app's heartbeats stop.                       |
| `journal.ts`       | Warnings and errors at their own priority in the journal.               |
| `health-report.ts` | The health report: the version, the errors, a failed update's lines.    |
| `vitals.ts`        | The Pi's temperature, power, disk, memory and Wi-Fi, for that report.   |
| `speakers.ts`      | Checking speaker lists, the saved choice, and routing to it.            |
| `pipewire.ts`      | `pw-dump` parsing, the link plan, `pw-link` and `wpctl set-volume`.     |

It is TypeScript that Node runs directly, so the image build copies the `.ts` files as they are and nothing is built.
Its npm packages are installed with `npm ci` from `server/package-lock.json` (so only the reviewed versions;
Renovate watches that lockfile). That needs Node 22.18 or later, so the image has Node 24 (as in `.nvmrc`) from
NodeSource's archive, since Debian trixie has Node 20.

## The update stream

`WS /power/update` is a WebSocket on the same port. Connecting to it starts an update, and the service sends JSON text
frames: `{"type":"log","line":"…"}` for each line of the journal (`journalctl --output short-iso`, so each carries its
timestamp), `{"type":"error","line":"…"}` for journalctl's own complaints, and `{"type":"status","state":…}` with state
`installing`, `installed` (with the version), `done`, `unreachable` (it could not check: the channel did not answer, or
the Pi has no network) or `failed` (and a `message`). It then closes the connection.

It starts `journalctl --unit kiosk-update.service --follow` (from the second before, so nothing is missed), then
`systemctl start kiosk-update.service`, which returns when the check and any install are done. Nothing reboots during
the stream: an installed update is offered afterwards with the restart countdown (see [Updates](#updates)). The journalctl is stopped when
the unit ends, when the app goes away, after 45 minutes, and when the service stops. If the app goes away, the update
goes on by itself. Only one update runs at a time.

It needs the `kiosk` user to read the journal (the `systemd-journal` group) and to start the unit
(`50-kiosk-power.rules`).

## Updates

Every Pi updates as a whole: the OS, this service and the web app
are one signed RAUC bundle on GitHub, installed into the slot the Pi does not run from. `image-update.ts` holds the one
code path the timer, the screen and `kiosk-rollback` share:

- **Channels.** `stable` (the latest release) or `beta` (the rolling `beta` pre-release, which names the current beta
  release), as the production countdown-server's registry says (`registry.ts`). The stable app hands its device ID and
  secret there to kiosk-server (`POST /registry`), which keeps them in `~kiosk/.local/state/the-max-mix/registry.json`
  (and starts `kiosk-tailscale-join.service`, which joins the owner's tailnet with them, see Security);
  each check asks `GET /api/devices/config` on api.countdown.run as that device for `update_channel` (with a token when
  it can get one, see [Tokens](#tokens-for-countdown-server), else the secret), and keeps the answer in
  the state for when it can't ask (stable until it has answered once). Every Pi checks at 04:30
  (`kiosk-update-nightly.timer`, `run --nightly`), and whenever someone taps Check for updates. Each release has
  `bundle.txt`, which names its bundle: each release's has a name of its own (`the-max-mix-<tag>.raucb`) and is never
  replaced, so a Pi in the middle of an install keeps streaming the file it started on.
- **Check.** It reads `bundle.txt` (not the rate-limited API); only when that names another bundle is its manifest read
  (RAUC's `InspectBundle`, a few range requests). Its version (`<ref>+<commit>`) is compared with the running one
  (`/usr/lib/the-max-mix/release.env`), the one waiting for a restart and the ones that failed here.
- **Install.** `kiosk-update.service` (root) runs `rauc install` over D-Bus, streaming from the URL, and logs
  `Update progress: N% …` lines. `WS /power/update` starts that unit and streams its journal (above), and ends with
  `installed` (with the version), `done` or `unreachable`. The tablet stays usable meanwhile. A run that could not reach
  the channel logs why and exits with status 75.
- **Offer.** After an install, and for one waiting from before when someone checks or at 04:30, the updater sets
  `offeredAt` in its state. `GET /update/status` (no network, the app's origin only) says what waits and when it was offered; the app shows
  "Restarting to update" and counts down from 20 seconds. "Not now" leaves it installed until the next night's offer.
  At 04:30 with nothing to offer, the kiosk restarts instead.
- **Apply.** At the countdown's end and on Restart (`kiosk-restart.service`) the Pi reboots with `tryboot` into the new
  slot, once.
- **Health.** `kiosk-health.service` gives each boot 5 minutes: this service answers, labwc and Chromium run and the app
  sends heartbeats (`GET /health`). Then `rauc status mark-good`, which makes a new slot the one every boot starts
  (`boot-slots.ts` rewrites `autoboot.txt`). A new slot that fails, hangs (hardware watchdog) or panics ends up back on
  the old slot, and its version is never installed again.
- **Rollback.** `sudo kiosk-rollback` tries the other slot (the previous version) at once and keeps it once healthy.
- **Only the app changed.** Most releases change just the web app and this service, 26 MB of a 4 GB slot. Each bundle
  has that app beside it (`….app.tar.gz`), with a manifest (`….app.json`: version, `KIOSK_RELEASE_OS`, size, SHA-256)
  signed with the bundle's key (`….app.json.sig`). When the manifest is signed and names the running slot's
  `KIOSK_RELEASE_OS`, Install only downloads and unpacks the app into `/data/the-max-mix/apps/<version>`
  (`app-store.ts`) and runs its `kiosk-update.ts check` once. Apply then points `/run/the-max-mix/app` at it and
  restarts this service and the kiosk, with no reboot, and runs the same health check at once: healthy, the app stays
  and the one before it is kept for a rollback; not healthy, the Pi changes back and never installs that version
  again. Anything else (another OS, no manifest, a bad signature) takes the whole bundle. An app on `/data` counts
  only over the slot release it was installed on (`over`), so a new slot starts with its own app; the image's
  `app-select` decides that at each boot. `kiosk-rollback` goes back to the app before, or to the image's own.
  On a Pi 5 the download, unpack and change-over took 4 seconds and the kiosk was back about 5 seconds later; the whole
  bundle took 3 minutes 39 seconds and a reboot.

State lives in `/data/the-max-mix/update/state.json`; `sudo kiosk-update check` prints what the channel has.

## Tokens for countdown-server

Once a screen is paired, countdown-server makes it an OAuth client in its Pocket ID, and the screen's requests carry
access tokens from there, which last about an hour, in place of its device secret.

- **The app hands the client over** (`POST /oauth/client`), and `oauth-client.ts` keeps it in
  `~kiosk/.local/state/the-max-mix/oauth-client.json`, which only the `kiosk` user and root can read. There is one for
  each API, so a Pi on beta keeps its production client for the updater beside its dev one.
- **This service gets the tokens.** It sends the client's secret to that API's own Pocket ID (`id.countdown.run` or
  `id.countdown.build`) and to nowhere else, keeps the token in memory and gets a new one a minute before it runs out.
  The app asks for it with `GET /oauth/token`; Soloist and the lights use the same ones.
- **The updater and the tailnet helper** run as root outside this service, so each reads the file and gets a token of
  its own.
- **Without a token the device secret is sent, as before**: with no client yet, with Pocket ID out of reach, or when
  countdown-server refuses two tokens in a row (`device-auth.ts`). The journal says so, once for each reason.
- `POST /oauth/reset` forgets a client (the debug console's **Register again**).

The three requests answer only the copy of the app this service serves, as `POST /registry` does.

## Security

- It listens on 127.0.0.1 only (`server.ts` binds there), apart from the Sonos events port (6329), open once the app
  follows the speakers, and the tablet's stream (6330), which answers
  `GET /tablet.flac` alone (404 otherwise) and sends only what the `kiosk_sonos` sink plays. The stream listens on the
  Pi's Wi-Fi or cable address alone, never Tailscale's or another tunnel's, listens on the new one when that address
  changes, and serves at most four speakers at once (503 for a fifth). While the setup hotspot runs, ports 80 and 8080
  on the hotspot's address answer a phone with the hotspot's page (`hotspot-portal.ts`) and nothing else. The Sonos
  events port listens on the Pi's Wi-Fi or cable address alone, as the stream does, and takes only a speaker's `NOTIFY`
  of an event, at most 64 KiB, for a subscription the Pi holds (412 for any other, 404 for anything else). It answers the app's origin alone
  (CORS), and refuses every POST and every WebSocket whose `Origin` header is not the app's (a browser does not apply CORS
  to a WebSocket), so no other web page can trigger an action.
- A request names a fixed action; it never carries a command. Routing accepts at most 16 speaker names of up to 256
  characters and can only link Soloist's and Chromium's streams to existing sinks. Everything runs by absolute path with an argument
  list, no shell. `POST /sonos/play` takes a room name (one line, at most 64 characters, not starting with `-`) and a
  `spotify:<kind>:<22-character id>` URI, and hands them to the sonos-ts library, which runs no program. polkit (`50-kiosk-power.rules`) limits what the `kiosk` user may do with systemd and power.
- Everything runs as the `kiosk` user, next to that user's PipeWire.
- Joining the owner's tailnet is not this service's work: `POST /registry` only starts `kiosk-tailscale-join.service`
  (`kiosk-tailscale-join.ts`, as root, also started when the network comes up). That helper reads the kept identity,
  asks api.countdown.run for a short-lived Tailscale auth key (`POST /api/devices/tailscale/key`) and gives it to
  `tailscale up` in a root-only file under `/run`, deleted straight after. The key never reaches the browser, this
  service, a command line or the journal, and the node then waits for the admin's approval in Tailscale's console.

## On the device

- `systemctl --user -M kiosk@ status kiosk-server` and `journalctl _SYSTEMD_USER_UNIT=kiosk-server.service` (as root).
- `wpctl status` lists the AirPlay sinks; `pw-link -l` shows where Soloist's and Chromium's streams go; `wpctl get-volume <id>`
  shows a speaker's volume as the app does.
- `curl -s http://127.0.0.1:7341/speakers` lists what the app sees. A POST needs the app's `Origin`, for example
  `curl -X POST -H 'Origin: http://127.0.0.1:7341' http://127.0.0.1:7341/power/restart`.

## Tests

The Vitest suite (`npm test`) includes `server/src/*.test.ts`, with `pw-dump` replies stubbed. It is type-checked
and linted with the repository's tooling rules (`tsconfig.node.json`).
