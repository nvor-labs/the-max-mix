# Restore a kept setup by holding the logo

## Why

Working on the setup wizard means wiping the kiosk and going through the wizard again and again. A wrong tap, or a step
that breaks, means starting it over by hand. Holding the logo for two seconds, at any point of the wizard, should put
the owner's own setup back and open the app.

## What it does

- **Keep my setup for testing**, a switch in the debug console, off by default. On, the Pi keeps a copy of the setup
  and keeps it up to date, and a factory reset keeps the copy. Off deletes it.
- Holding the logo for two seconds in the wizard (the welcome's, or the one over the chapters) puts back what this run
  of the wizard has not done yet, and ends the setup. With the switch off, or nothing kept, it does nothing.
- What this run has done stays: a network joined, an account linked, a person signed in, a phone paired, a location set.

The switch is off by default because a factory reset is for handing the kiosk to someone else, and the copy holds the
owner's Wi-Fi password, Spotify sign-in and Soloist key.

## What is kept

One file, `/data/the-max-mix/test-setup/saved.json`, for the kiosk user alone (0600):

| What                                                          | From                                | Put back                                     |
| ------------------------------------------------------------- | ----------------------------------- | -------------------------------------------- |
| Wi-Fi name and password                                       | NetworkManager                      | when the Pi is on no network                 |
| The device on each countdown-server (ID, secret, last config) | the app                             | see below                                    |
| The people and their Spotify sign-ins                         | the app                             | when nobody is signed in                     |
| The Soloist key                                               | countdown-server's answer           | used when the server has none for the device |
| Soloist's session for each person                             | their data folder, small files only | unless Soloist signed in this run            |
| The paired phones' list                                       | `phones.json`                       | the ones missing                             |

The Bluetooth keys are root's, so a root helper keeps them apart, in `/data/the-max-mix/test-bonds.json` (root, 0600).

A save merges: it never puts a blank over something kept. The config is saved only from a finished setup, and a place,
postcode or list of stops that is empty leaves the kept one.

## The device

The devices are kept by server, because a reset can leave the Pi on another release than it had, and so on another
server: an update that changed only the app lives on `/data`, which the reset wipes.

- Not linked to an account yet: the kiosk takes the kept device's secret and registers with it. If countdown-server
  still has that device, it is the owner's at once, and nothing has to be scanned. If a phone has replaced it since, the
  QR code shows: that scan is the one thing left to do by hand.
- Linked in this run: the kiosk stays that device. The kept config's sections are saved to it.
- The production device also goes back to the updater (`registry.json`), so the Pi follows the channel the admin set for
  it. The channel itself is countdown-server's, by device: a kiosk that was replaced there starts on stable, and only
  the admin can move it.

The OAuth clients are not kept: the app asks for them with the device's secret at every start.

## Ending the setup

The kiosk reports `finished`, which ends it on the server whatever step it was on, so the server and its contract do not
change. The Soloist key saved on the server for a new device stays missing: the Pi uses the kept one. Adding another
person in Settings then still asks for the key, as that asks the server.

Done restarts the session, and Chromium can lose what it stored just before. So the Pi remembers that it is restoring
(`restoring`, in the kiosk user's state folder, which a reset wipes) until the app that comes back has everything.

## Approaches

1. **One flow that can go on after a reload, on the Pi alone** (chosen).
2. Copy the whole data partition and put it back: fails once a phone has replaced the device, and needs a reboot.
3. Replay the wizard's taps: cannot do the parts on the phone.
4. Keep the copy on the phone: no link to the tablet before Wi-Fi and the scan, and the sign-ins would pass the server.

## To check on a real Pi

- Whether Soloist still takes its session after a reset, which gives the Pi a new machine ID. If not, the owner picks
  the kiosk in Spotify once.
- Whether the phone still accepts the Bluetooth keys put back.
