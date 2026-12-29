// What Tailscale says of itself (`tailscale status --json`), for the helper that joins the tailnet
// (kiosk-tailscale-join.ts, as root), for the debug console's row (kiosk-server's GET /tailscale/status) and for the
// health report.
import type { Run } from './run-command.ts';

const TAILSCALE = '/usr/bin/tailscale';
const SYSTEMCTL = '/usr/bin/systemctl';

/** `tailscale status --json`'s BackendState, or null when it has none. */
export function parseBackendState(stdout: string): string | null {
  try {
    const state = (JSON.parse(stdout) as { BackendState?: unknown } | null)?.BackendState;
    return typeof state === 'string' && state !== '' ? state : null;
  } catch {
    return null;
  }
}

/** Tailscale's BackendState now; null when the command failed (tailscaled is off, or would not say). */
export async function backendState(run: Run): Promise<string | null> {
  const result = await run([TAILSCALE, 'status', '--json']);
  // `tailscale status` exits with 1 while logged out or stopped, and still prints the JSON.
  return parseBackendState(result.stdout);
}

/** The Pi's node on the owner's tailnet. */
export interface TailscaleNode {
  /** The id Tailscale's API takes. */
  id: string;
  /** Its full name, which is its address on the tailnet too; null when Tailscale gives none. */
  name: string | null;
}

/**
 * The Pi's node on the owner's tailnet; null while it is on none, or Tailscale would not say. A logged-out Pi is on none,
 * whatever node it was on before: countdown-server removes nodes the Pi has left by this.
 */
export async function tailscaleNode(run: Run): Promise<TailscaleNode | null> {
  const { stdout } = await run([TAILSCALE, 'status', '--json']);
  const state = parseBackendState(stdout);
  if (state !== 'Running' && state !== 'NeedsMachineAuth') return null;
  const self = (JSON.parse(stdout) as { Self?: { ID?: unknown; DNSName?: unknown } }).Self;
  const id = self?.ID;
  if (typeof id !== 'string' || !/^[0-9A-Za-z]{1,64}$/.test(id)) return null;
  // As DNS writes a full name, with a dot at its end.
  const name = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  const labels = name.split('.');
  const isFull = labels.length > 1 && labels.every(label => /^[0-9a-z-]{1,63}$/.test(label));
  return { id, name: isFull && name.length <= 253 ? name : null };
}

/** What the debug console shows: "waiting" is a node that joined and waits for its approval in the admin console. */
export type TailscaleState = 'off' | 'not-joined' | 'waiting' | 'joined' | 'unknown';

const STATES: Record<string, TailscaleState> = {
  NeedsLogin: 'not-joined',
  NeedsMachineAuth: 'waiting',
  Running: 'joined'
};

/**
 * The state for GET /tailscale/status: "off" when tailscaled does not run (KIOSK_TAILSCALE=off), "unknown" when it
 * runs but the status could not be read, or is one in between (Starting, NoState, Stopped after `tailscale down`).
 */
export async function tailscaleState(run: Run): Promise<TailscaleState> {
  const active = await run([SYSTEMCTL, 'is-active', 'tailscaled.service']);
  // 127: no systemctl to ask (not a Pi), which says nothing of Tailscale.
  if (active.code === 127 || active.code === 124) return 'unknown';
  if (active.stdout.trim() !== 'active') return 'off';
  const state = await backendState(run);
  return (state === null ? undefined : STATES[state]) ?? 'unknown';
}
