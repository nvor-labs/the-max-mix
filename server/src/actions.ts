// What the app's kiosk buttons can ask of the Pi, and nothing else: each action is a fixed command (no argument comes
// from the request). The service runs as the kiosk user, so polkit (50-kiosk-power.rules) still decides what it may do.
import { execFile } from 'node:child_process';

/** The Bluetooth keys of the kept setup (kiosk-bonds.ts, as root), which test-setup.ts asks for; no route does by name. */
type BondsAction = 'bonds-save' | 'bonds-restore' | 'bonds-forget';

export type Action = 'restart' | 'reboot' | 'reset' | 'wake' | 'session' | 'tailscale-join' | BondsAction;

const SYSTEMCTL = '/usr/bin/systemctl';
const COMMANDS: Record<Action, string[]> = {
  // Restart also starts an installed update (kiosk-update.ts restart), as 04:30 does.
  restart: [SYSTEMCTL, 'start', '--no-block', 'kiosk-restart.service'],
  reboot: [SYSTEMCTL, 'reboot'],
  // The factory reset (kiosk-reset.service, the debug console's button): it wipes /data and reboots.
  reset: [SYSTEMCTL, 'start', '--no-block', 'kiosk-reset.service'],
  // Turns the screen back on; it needs labwc's Wayland socket.
  wake: ['/usr/local/bin/kiosk-display', 'on'],
  // Starts labwc and Chromium afresh (and kiosk-server with them), so they take a new time zone (timezone.ts).
  session: [SYSTEMCTL, 'restart', '--no-block', 'kiosk.service'],
  // Joins the owner's tailnet as root (kiosk-tailscale-join.ts), once the Pi is paired; no route asks for it by name.
  'tailscale-join': [SYSTEMCTL, 'start', '--no-block', 'kiosk-tailscale-join.service'],
  'bonds-save': [SYSTEMCTL, 'start', '--no-block', 'kiosk-bonds@save.service'],
  // This one is waited for: the app goes on, and may restart the session, once the keys are back.
  'bonds-restore': [SYSTEMCTL, 'start', 'kiosk-bonds@restore.service'],
  'bonds-forget': [SYSTEMCTL, 'start', '--no-block', 'kiosk-bonds@forget.service']
};

export type Execute = (argv: string[]) => Promise<void>;

/** Runs a program without a shell, with a small fixed environment. Rejects when it fails. */
const execute: Execute = ([file = '', ...args]) =>
  new Promise((resolve, reject) => {
    const env = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '',
      WAYLAND_DISPLAY: process.env['WAYLAND_DISPLAY'] ?? 'wayland-0'
    };
    // Callers pass the absolute paths above, so PATH only matters to the scripts they start.
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    execFile(file, args, { env, timeout: 15_000 }, error => {
      if (error) reject(new Error(error.message, { cause: error }));
      else resolve();
    });
  });

export async function perform(action: Action, { run = execute }: { run?: Execute } = {}): Promise<void> {
  await run(COMMANDS[action]);
}
