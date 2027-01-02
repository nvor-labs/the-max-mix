# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub:
[Security > Report a vulnerability](https://github.com/nvor-labs/the-max-mix/security/advisories/new).

Useful details: what you found, the commit or the date you saw it, steps to reproduce, and the impact (for example exposure of a
Spotify refresh token). You can expect an initial reply within a few days.

## Threat model

THE MAX MIX is a client-only app: static files that run in the browser. The kiosk is Chromium opening the copy of the app its own kiosk server serves on 127.0.0.1 (`server/src/app-files.ts`); the app is not hosted anywhere else. There is no backend of ours and no server-side secret.

- **No client secret.** Sign-in uses the Authorization Code flow with PKCE, which Spotify provides for apps that cannot
  keep a secret. The Spotify client ID is public by design and is a constant in the code (`web/src/spotify/settings.ts`).
- **The refresh tokens live in the browser.** One per person who signed in on the kiosk is stored in the browser's
  `localStorage` (key `maxmix.people`, with their Spotify ID, name and picture) and the page calls the Spotify Web API
  directly. Anyone who can use the kiosk's browser profile, or read its files, has the
  Spotify login. Treat the device and its profile like the account: restrict physical access, keep SSH key-protected and
  keep the OS and browser updated. Signing out in Settings removes every token, and you can revoke the app under your
  Spotify account's apps. Access tokens are short-lived and kept in memory only.
- **Cross-site scripting matters more.** Script running in the page's origin can read `localStorage`. The app renders
  Spotify's text as plain text and ships no user-supplied HTML, but keep the origin dedicated: do not host other apps
  on the same origin, and keep dependencies up to date. The kiosk server sends the app with
  `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` and a Content-Security-Policy (`appHeaders` in
  `server/src/app-files.ts`): nothing by default; scripts and styles only from the app itself (plus WebAssembly, no
  eval, and no inline script or style); images from the app, the kiosk server, countdown-server, Spotify's CDNs and
  NRK; audio from NRK (and Telenor's CDN, where its MP3s redirect); connections only to the kiosk server,
  countdown-server (the API the release's `config.json` names), Spotify and NRK; no plugins, frames, forms or `<base>`.
  The policy is report-only for now: each violation goes to the kiosk server's journal (`POST /csp-report`, and the
  page's own reports through `POST /log`) and shows in the debug console (source "csp"). It is enforced once
  `journalctl _SYSTEMD_USER_UNIT=kiosk-server.service | grep csp` comes back empty on a beta and a stable Pi.
- **The kiosk's image.** Each Pi installs, as its whole OS, the RAUC bundle on its channel's GitHub release: the latest
  release, or the current beta release. RAUC installs only a bundle signed with the key whose certificate is in the
  image (`image/rootfs/etc/rauc/keyring.pem`); the private key is in OpenBao, and only GitLab's release and promotion
  pipelines read it, with their GitLab id token on a protected tag (GitHub's Release workflow still may, with its OIDC
  token, in the jobs that no longer run). The bundle built on each merge to `main` and on pull requests is a check: it
  is signed with a throwaway key and published nowhere. Whoever can push a `v*` tag or run the Promote workflow can
  have a signed bundle built and so change what runs on the Pis that follow that channel, so protect the repository and
  its tag rules. GitLab starts a pipeline only for a protected tag that was pushed, never by hand, and the pipeline
  refuses a tag that is not on GitHub and on `main` there. Its runner refuses a commit that no trusted key signed,
  itself or with a tag on it. A stable tag needs no signature of its own: it is on the commit of the beta it promotes,
  whose tag is signed, and releases nothing but that beta's bundle. The `kiosk` user has no password, no `sudo` and no
  SSH; Chromium keeps its sandbox enabled. The `nikolai` account has no password either: SSH lets it in by key only (the
  keys set in Raspberry Pi Imager when the card was flashed; the image has none of its own), and it has `sudo`. wayvnc
  is in the image, and its package's own service, which listens on every network, is masked. wayvnc shows the screen
  over VNC and takes clicks and keys, with no password, and runs in two cases only. One is `sudo kiosk-vnc`, on
  127.0.0.1:5901 until the SSH session that started it ends: whoever can sign in with `sudo` can watch and use the
  kiosk, as they could already, and while it runs so can any program on the Pi. The other is a connection to port 5900
  from the tailnet, which starts it and which it ends with. That port is always open while Tailscale runs, and VNC
  checks nobody, so **the tailnet's access rules decide who can watch and use the kiosk**: every device they let reach
  port 5900 of the Pi can, at any time, without signing in to it. The port is bound to Tailscale's interface, so the
  Pi's own network does not reach it, and wayvnc itself listens on a socket only the `kiosk` user reaches. The package
  also adds a system account, `vnc`, in the groups `shadow`, `render` and `video`, for that masked service: it has no
  password or shell of its own to sign in with, and nothing runs as it.
- **The app is public static code.** Anyone who runs it can sign in with their own Spotify account, and each browser
  keeps its own login; a shared browser profile is a shared login. Only addresses registered as redirect URIs in the
  Spotify dashboard can sign in.
- **The kiosk's local service.** `server/` runs as the `kiosk` user. The app's requests come to 127.0.0.1:7341 only.
  It also listens on the home network for the Sonos speakers, on the Pi's Wi-Fi or cable address alone (never
  Tailscale's), and moves with that address: their events on port 6329 (`server/src/sonos-listener.ts`), which takes
  only a `NOTIFY` under `/sonos/` for a subscription the Pi holds, with a body of at most 64 KiB and a 10 s limit per
  request, and answers anything else 404, 412 or 413; and the tablet's stream on port 6330, which answers
  `GET /tablet.flac` and nothing else, to at most four speakers at once.
  While the setup hotspot runs, ports 80 and 8080 on the hotspot's address give a phone the hotspot's page and nothing of
  the kiosk's own requests. The unit (`kiosk-server.service`) keeps it to Unix, IP and netlink sockets but has no IP
  address allow list, since the speakers are wherever the home network puts them. On 127.0.0.1 it answers the app's
  origin alone: CORS names that origin, and every POST and every
  WebSocket without its `Origin` header is refused (browsers do not apply CORS to a WebSocket), so no other web page can
  trigger an action. The one exception is `POST /csp-report`, which also takes a report with no `Origin` (the Reporting
  API's uploads may carry none) but only writes violation reports to the journal, at most 30 lines a minute. A request names one of a few fixed actions and carries no command: update (a WebSocket that streams
  the pull's and the restart's journal), restart or reboot the Pi, turn the screen on, or route the
  sound to at most 16 speaker names. Routing only links the browser's audio stream to PipeWire sinks with `pw-link`;
  commands run with an argument list and no shell, by absolute path, or by bare name (`nmcli`, `bluetoothctl` and a few
  others) looked up on a fixed `PATH` of system folders that the service passes with the command, never the one it
  inherits from its unit. The polkit rule (`50-kiosk-power.rules`) lets the
  `kiosk` user restart `kiosk.service`, start `kiosk-update.service`, `kiosk-restart.service`, `kiosk-reset.service` and
  `kiosk-tailscale-join.service`, and reboot, and nothing
  else to do with units or power. The last of those joins the owner's tailnet as root with a short-lived auth key from
  countdown-server, which it keeps in a root-only file under `/run` while `tailscale up` reads it and never logs. The `kiosk` user is in the `systemd-journal` group, so it can read the journal (which
  holds the output of the updater, not secrets). A page on the app's origin can therefore restart or reboot the kiosk, which is a nuisance at worst. Node comes
  from NodeSource's apt archive (Debian's is too old to run TypeScript), whose signing key is committed with the image (`image/rootfs/etc/apt/keyrings`);
  that archive is trusted like Debian's and Raspberry Pi's. The service's npm packages (`@anthropic-ai/sdk`, `@svrooij/sonos`, `dbus-native`,
  `qrcode-generator`, `ws` and `yaml`, and what they depend on) are installed with `npm ci` from a committed lockfile
  (`server/package-lock.json`, integrity-checked and watched by Renovate) with install scripts off.
- **Claude.** `POST /claude/turn` sends what the kiosk's screen shows, as text, and the answer the person tapped to
  Anthropic's API, through countdown-server, which has the API key: no kiosk holds one. The call goes with the kiosk's own token or
  device secret, to a countdown-server's API alone. It is answered to the app's origin alone, and is meant for the setup. What
  is typed into a box is never read, only that it is filled in, the page's address goes without its query, and email
  addresses, text set as code and long strings of letters and digits are hidden (`server/src/claude/page.ts`). The same goes for the page in
  the sign-in window below, while it is open. Claude can only answer: it has no tools, and
  nothing it says is run. The DevTools port the screen is read from (9222) is on 127.0.0.1, open to any program on the
  Pi.
- **The sign-in window.** `POST /popup/open` opens Spotify's sign-in in a second Chromium over the setup
  (`server/src/popup.ts`). It takes the app's origin alone, and only the address of a sign-in on countdown-server's own
  settings site, which sends the browser on to Spotify. Its profile is a new folder that is deleted when it closes, so no
  sign-in to Spotify, Apple or Google stays on the kiosk. Its DevTools port (9223) is on 127.0.0.1 too, while it is open.
- **Wi-Fi.** The app's Settings > Wi-Fi joins networks through the local service above, which runs `nmcli` as the
  non-root `kiosk` user; a polkit rule (`50-kiosk-networkmanager.rules`, in the image) lets only that
  user manage NetworkManager connections. Joining a network (`POST /wifi/connect`), and starting the phone setups,
  answers only the app's origin, not any other web page's. The password reaches `nmcli` on stdin, never in argv, and
  is not logged; every call is an argument list with no shell. A kiosk
  has no password for any account, and SSH only by key for `nikolai`. See [`server/README.md`](server/README.md).
