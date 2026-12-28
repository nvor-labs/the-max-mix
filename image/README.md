# The kiosk image

What the A/B image is made of, as plain files: the image build reads them, and nothing on the Pi changes them. A
release replaces the whole root file system, so a file removed here is gone from every Pi after its next update. Only
what [persist.list](persist.list) names outlives an update.

Every bundle is built from this folder: a release's from its tag, and on each merge to `main` one that only checks the
build and is published nowhere.

| File                         | What the build does with it                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [packages.txt](packages.txt) | Installs these on Raspberry Pi OS Lite (arm64) with no recommended packages, after adding the archives in `rootfs/`; purges the `-` lines |
| [rootfs/](rootfs)            | Copies it over the root file system as root:root, keeping symlinks and the executable bit (files 0644, programs 0755)                     |
| [boot/](boot)                | The boot partition for either slot (`root=PARTLABEL=root-a`); RAUC's post-install handler points slot B's at `root-b`                     |
| [units.txt](units.txt)       | `systemctl enable`, `systemctl --global enable` or `systemctl mask` for each line                                                         |
| [persist.list](persist.list) | Each line becomes a bind mount from `/data`; the build makes each path, empty, in the image                                               |

After copying, the build also runs `systemd-sysusers` (the accounts, `rootfs/usr/lib/sysusers.d`), `locale-gen`, and
writes `/usr/lib/the-max-mix/release.env`:

```sh
KIOSK_RELEASE_REF=v2.53.0   # the release's tag
KIOSK_RELEASE_COMMIT=<the full commit>
KIOSK_RELEASE_OS=<names everything but the app: the base layer's Pi OS and package versions, and image/>
```

It drops in the built artefacts: the web app at `/opt/the-max-mix/app`, `server/src` (without its tests) with its
`node_modules` (installed from [server/package-lock.json](../server/package-lock.json)) at
`/opt/the-max-mix/server`, and `shared/src` beside it at `/opt/the-max-mix/shared`, so the server's imports of it
resolve as they do in the repository. Spotify Soloist is not in the image: its terms do not allow passing it on, and
each build expires after 90 days, so `kiosk-soloist-update.timer` fetches it onto `/data/soloist`, where
`/usr/local/bin/soloist` links (the build makes the link).

Beside the bundle, the build packs the app on its own: `the-max-mix.app.tar.gz` (`app`, `server`, `shared` and that
`release.env`), `the-max-mix.app.json` (its version, `KIOSK_RELEASE_OS`, and the archive's size and SHA-256) and
`the-max-mix.app.json.sig`, the signature of that file by the bundle's key. A release whose `KIOSK_RELEASE_OS` is the
running slot's changed only the app, so a Pi can take the archive alone, onto `/data/the-max-mix/apps`, with no reboot.

A release also carries `wizard-<tag>.tar.gz`, which is not for the Pi: the phone's half of the setup wizard
([web/src/wizard](../web/src/wizard)), a static site that countdown-server downloads for a kiosk on that release and
serves to its owner's phone. [release.yml](../.github/workflows/release.yml) builds it, packs it with
[scripts/pack-wizard.sh](../scripts/pack-wizard.sh) and attests it (a GitHub artifact attestation, which the server
checks before unpacking it), and [promote.yml](../.github/workflows/promote.yml) puts the same bytes on the stable
release under the stable tag's name, so the beta's attestation still verifies them.

Nothing on the Pi names `/opt/the-max-mix` itself, apart from the first boot. `kiosk-app.service` points
`/run/the-max-mix/app` at the app each boot uses (`app-select`): the image's own, or the newer one on `/data` when it
was put over this slot's release. The units and wrappers run kiosk-server's programs through
`/usr/local/lib/the-max-mix/app-node`, which follows that link.

## The maintenance shell

iTerm2's [`it2copy`](https://iterm2.com/utilities/it2copy) and [`it2dl`](https://iterm2.com/utilities/it2dl) are in
`/usr/local/bin` as iTerm2 publishes them (not linted here): over SSH from iTerm2, `it2copy` puts its input on the
Mac's clipboard and `it2dl` downloads a file or folder to the Mac. To move to a newer copy, download it over the old one.
[`clipboard.sh`](rootfs/etc/profile.d/clipboard.sh) gives every interactive bash login (nikolai's over SSH) `cpc`, which
copies a command, its prompt and its output with `it2copy` (`some command |& cpc`), and `cpm`, the same as a Markdown
code block.

## The screen over VNC

A VNC viewer shows what the touchscreen shows, and takes clicks and keys. [wayvnc](https://github.com/any1/wayvnc) asks
Cage for the screen as the `kiosk` user, with no password, and runs only while someone looks. There are two ways in.

**Over the tailnet**, with nothing to start: point the viewer at the Pi's name there, `the-max-mix-2` (port 5900, a
viewer's default). This is the way for a phone.

- `kiosk-vnc.socket` holds port 5900 on Tailscale's interface alone, so the Pi's own network does not reach it. Each
  connection starts `kiosk-vnc@.service`, which passes it on to wayvnc, and wayvnc starts with the first and is stopped
  when the last has gone (`kiosk-wayvnc.service`).
- The tailnet's access rules are the only lock. They have to let your device reach port 5900 of `tag:kiosk`, and they
  should let nobody else: see [SECURITY.md](../SECURITY.md).
- The socket is there while Tailscale runs, so not on a Pi with `KIOSK_TAILSCALE=off` or one that is on no tailnet.

**Through SSH**, for a Pi you reach on its own network only:

```sh
npm run kiosk-vnc -- the-max-mix.local   # or: ssh -L 5901:127.0.0.1:5901 nikolai@the-max-mix.local sudo kiosk-vnc
```

Then open `vnc://localhost:5901` in a VNC viewer. `sudo kiosk-vnc` has wayvnc listen on the Pi's own 127.0.0.1:5901 for
as long as that SSH session lasts. Ctrl-C ends it, and so does losing the session: the command stops wayvnc when its
input closes. A session that dies without closing, as when a laptop's lid shuts, is ended by sshd after 45 seconds
(`ClientAliveInterval`); over Tailscale SSH, which is not sshd, it can take longer. The next `kiosk-vnc` ends a wayvnc
that is still there.

Nothing else starts wayvnc. Its package enables a server of its own, which listens on every network, and
[units.txt](units.txt) masks it.

- Either way turns the screen on first, and does not turn it off again: a screen that slept stays lit until someone
  touches it and leaves it. A DSI screen that goes to sleep again is no screen to Cage, so wayvnc ends and the viewer
  loses its connection: connect again.
- It costs nothing while nobody looks. While someone does, wayvnc copies and compresses the screen each time it changes.
- Not tried on a Pi yet: any of it. wayvnc with Cage (Cage has the protocols it needs), the socket on Tailscale's
  interface and its start with Tailscale, the forwarded port through Tailscale SSH, and macOS's own Screen Sharing,
  which may want a password. TigerVNC and RealVNC's viewers take a server without one.
- When it does not work, `systemctl status kiosk-vnc.socket` and `journalctl -u kiosk-wayvnc -u 'kiosk-vnc@*'` say
  what happened.

## AirDrop during setup

In the setup wizard's Wi-Fi chapter an iPhone can send the kiosk a screenshot of its network's QR code with AirDrop.
AirDrop runs over AWDL, Apple's own use of a Wi-Fi radio, which needs a radio that hears every frame and sends frames
of its own making. The Pi's driver and firmware do neither. So for the few minutes of a receive window the chip gets
other ones, and the Pi has no Wi-Fi:

- `kiosk-airdrop.service` runs [`airdrop-radio`](rootfs/usr/local/lib/the-max-mix/airdrop-radio) as root. It unloads
  the Pi's Wi-Fi driver, loads [nexmon](https://github.com/seemoo-lab/nexmon)'s build of it with nexmon's firmware for
  the chip of the Pi 3 B+, 4 and 5 (bcm43455c0), and starts [OWL](https://github.com/seemoo-lab/owl), which speaks
  AWDL and gives the kernel the network interface `awdl0`. OWL reads frames from anyone nearby, so it runs as `nobody`
  with only the two rights it needs.
- The unit is started by what needs it, the receiver that kiosk-server starts for a window, and stops when that has
  gone (`StopWhenUnneeded=`). Stopping it, a start that fails, a firmware that halts and the unit's own limit of six
  minutes all end the same way: the Pi's own driver is loaded again, and NetworkManager is back on its network about
  ten seconds later.
- Nothing in `/lib/modules` or `/lib/firmware` is replaced. The module, the firmware and OWL are in
  `/usr/local/lib/the-max-mix/airdrop`, which only that unit uses, so every boot starts with the Pi's own Wi-Fi.
- nexmon's firmware halts now and then while it sends (about once in 25 pictures, in the trial on a Pi 5). The unit
  then ends as failed, and kiosk-server opens the window again.
- The radio stays on one channel: 44, which iPhones sold in Europe use for AWDL on 5 GHz. `KIOSK_AIRDROP_CHANNEL` in
  `kiosk.env` sets another. iPhones sold in the United States use 149 there, which has not been tried; 6, on 2.4 GHz,
  worked from a Mac.

The base step of [build.sh](build.sh) compiles these from source, each at one commit, with the patches in
[airdrop/](airdrop):

| What         | From                                                                                                                 | Patch                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| OWL          | [Its repository](https://github.com/seemoo-lab/owl), which is archived                                               | [owl.patch](airdrop/owl.patch): what a current iPhone and nexmon's firmware need |
| The driver   | nexmon's brcmfmac for kernel 6.12, as [Kali](https://gitlab.com/kalilinux/packages/brcmfmac-nexmon-dkms) packages it | [brcmfmac-nexmon.patch](airdrop/brcmfmac-nexmon.patch): builds for kernel 6.18   |
| The firmware | Kali's [firmware-nexmon](https://gitlab.com/kalilinux/packages/firmware-nexmon), a binary, by its SHA-256            | none                                                                             |

The driver is built for each kernel the base layer has, against that kernel's headers, in a copy of the layer that is
thrown away, so the compilers' packages stay out of the image. A Raspberry Pi OS kernel that the patched driver no
longer builds for fails the image build at that step: the patch then has to follow the kernel's change. Both patches
say at their top what they change and why.

OWL is under the GNU General Public License, version 3 or later, and the driver under version 2; each patch is under
its program's licence, not this repository's. The firmware is a binary that Cypress lets others pass on. The image has
a `README` beside the programs that names each one's source.

## The Pi's own settings

`/data/the-max-mix/kiosk.env` holds what differs from one Pi to the next, as `KEY=value` lines (a systemd
`EnvironmentFile`). Every key may be missing.

| Key                     | Read by                                       | Meaning                                             |
| ----------------------- | --------------------------------------------- | --------------------------------------------------- |
| `KIOSK_SSH`             | ssh.service (drop-in)                         | `off` keeps sshd from starting                      |
| `KIOSK_TAILSCALE`       | tailscaled.service (drop-in)                  | `off` keeps Tailscale from starting                 |
| `KIOSK_ROTATION`        | kiosk.service, `screen-setup.ts --rotation`   | 0, 90, 180 or 270, for a screen it does not know    |
| `KIOSK_SCALE`           | kiosk.service, `screen-setup.ts --scale`      | Such as 1.5, for a screen it does not know          |
| `KIOSK_VIDEO_MODE`      | kiosk.service, `screen-setup.ts --video-mode` | Such as 1280x800@60, for a screen with a wrong EDID |
| `KIOSK_AIRDROP_CHANNEL` | kiosk-airdrop.service                         | The AirDrop radio's channel, in place of 44         |

Tailscale needs no `sudo tailscale up` by hand: once the setup has paired the Pi, `kiosk-tailscale-join.service` asks
the production countdown-server for a short-lived auth key and joins the owner's tailnet, where the node waits for
approval in the admin console (`sudo kiosk-status` shows its state). A Pi that is not paired does not join.
It joins with [Tailscale SSH](https://tailscale.com/kb/1193/tailscale-ssh) on, so the tailnet's access rules, not the
Pi's SSH keys, say who signs in over the tailnet. A Pi that joined before this needs `sudo tailscale set --ssh` once.
Those rules name the account as well: `nikolai` signs in over the tailnet only when a rule's `users` has it.

Every kiosk's name is picked once, by its first boot, from the host name set in Raspberry Pi Imager, and kept in
`/data/the-max-mix/kiosk-name` (`kioskNameFor` in [shared/src/brand.ts](../shared/src/brand.ts)): `the-max-mix-4` is
The Max Mix 4, so two kiosks on one Spotify account differ. A friend's kiosk has a name of its own in place of that:
flash it with a host name such as `the-max-mix-101`, and its first boot looks the number up in `FRIEND_NAMES`. The logo,
the setup screens, Spotify Connect (Soloist's `--device-name`), Bluetooth, the setup hotspot and Sonos all go by it.
Updates and resets keep it; a new flash picks it again. To add a friend, add their number and name to `FRIEND_NAMES`.

A Pi's own lines for the boot firmware go in `/data/the-max-mix/config.txt`, such as the `dtoverlay` of a screen the
firmware does not find by itself:

```ini
# Waveshare RPI-HMI-101D on DSI0
dtoverlay=vc4-kms-dsi-waveshare-panel,10_1_inch,dsi0
```

A screen listed in [screens.json](screens.json) needs none of this by hand. Each entry is a screen, the Pis it goes
with (`pis`, Imager's device tags) and, for a screen the firmware does not find, its `config` lines and the name of a
flash `image` of its own. The Flash image workflow builds that image beside the plain one
(`the-max-mix-v1.2.3-<image>.img.zst` beside `the-max-mix-v1.2.3.img.zst`, named for the release): the same card with the lines already in slot A's `config.txt`, and in
`the-max-mix-config.txt` on the first partition, which the first boot moves to `/data/the-max-mix/config.txt`. Imager's
list then has a device for each Pi and screen ("Raspberry Pi 5 with Waveshare RPI-HMI-101D"), and choosing it leads to
that image, so a card flashed again still gets its screen's lines. Add a screen there once it has been tried on a Pi.

Every slot's `config.txt` comes from the image, so the updater writes these lines into the end of it, under `[all]`:
into each new slot as it is installed (RAUC's post-install handler), and into the slot the Pi runs from with
`sudo kiosk-update boot-config` after the file changed, which counts from the next boot. Without them such a Pi
shows nothing after an update, the app sends no heartbeat, and `kiosk-health` goes back to the old slot.

## From Ansible

Where each part of the Ansible role that set up the first Pis went:

- Values from `defaults/main.yml` are written into the files (the kiosk and maintenance accounts, ports, timer intervals,
  the journal cap, the AirPlay latency), except the ones above, which each Pi reads from `kiosk.env`.
- The accounts are `sysusers.d` with fixed IDs (nikolai 1000, kiosk 1001), as their homes on `/data` outlive images.
  The first was called `admin` until it was renamed, and its home on `/data` is still the folder `home/admin`.
- `/etc/hosts` no longer gets the host name: `libnss-myhostname` resolves it, so the file is the same on every Pi.
- The kernel command line and `config.txt` are whole files in `boot/` instead of edits to Pi OS's. `video=` is written
  at kiosk start by `screen-setup.ts`.
- SSH host keys live on `/data` (`/etc/ssh/host-keys`); `kiosk-ssh-host-keys` makes missing ones before sshd starts.
- The cursor links, the tty1 mask and the kiosk-server link are symlinks in `rootfs/` or lines in `units.txt`.

Left out, because the image replaces them:

- `kiosk-pull`, the release tarball, the restart marker, the package and part stamps, `install-files.ts`, `task_progress.py`: updates are
  `kiosk-update` and RAUC.
- `kiosk-app-switch` and the app's `releases/`, `next` and `current`: the app is part of the image, and the reboot into
  the new slot is the switch.
- unattended-upgrades and its settings: security fixes ship as image releases.

The read-only root: `/tmp`, `/var/tmp` and `/var/cache` are in memory, and `/var/lib` is an overlay whose changes stay
in memory (logind, the backlight level, udisks2), with `persist.list`'s binds from `/data` on top. Swap is zram only
(`/etc/rpi/swap.conf.d`), and the radios' rfkill state is not restored, so Wi-Fi is never left blocked.
`timedatectl set-timezone` cannot replace `/etc/localtime` on it, so `/etc/localtime` and `/etc/timezone` link into
`/etc/the-max-mix/zone` (bound from `/data`, Europe/London at first), where kiosk-server sets the zone countdown-server
gives the kiosk's config (`server/src/timezone.ts`) and restarts the session.

Proven on a Pi 5 with the Touch Display 2 (the spike, 2026-11-24): booting from either slot on the read-only root with
Wi-Fi, SSH, Cage, Chromium and kiosk-server up; adaptive installs that download under a tenth of the bundle; a healthy
trial slot kept, and a failed one marked bad with the Pi back on its old slot. After a fallback, the firmware's
[tryboot] section points at the good slot again, so a plain `reboot '0 tryboot'` does not retry the bad one: only a
new install, or `rauc status mark-active other`, makes it the slot to try.
