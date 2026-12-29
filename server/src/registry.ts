// Which update channel the Pi is on, as the production countdown-server (countdown.run) says: the central registry of
// every Pi, where only an admin moves one between stable and beta (countdown-api's setTouchscreenUpdateChannel). The
// Pi's identity there is the stable app's own registration: every Pi starts on stable (the flash image is the latest
// release), and the stable app, whose config.json names the production API, hands its device ID and secret to
// kiosk-server (POST /registry), which keeps them here. The updater (image-update.ts, as root) reads them and asks the
// production API for the touchscreen's config, whose update_channel is the channel: with a token when the Pi has an
// OAuth client there (oauth-client.ts), and with that secret until it does. A beta app talks to
// countdown.build, so it hands nothing over, and the identity the stable app left goes on serving the updater.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.ts';

/** The production countdown-server's screens' API: the registry, whatever server the app itself uses. */
export const REGISTRY_API = 'https://api.countdown.run';
/** kiosk-server's copy of the identity (the kiosk user's state, on /data through /home/kiosk); root reads it. */
export const REGISTRY_FILE = '/home/kiosk/.local/state/the-max-mix/registry.json';

/** The Pi's device on the registry. */
export interface RegistryIdentity {
  deviceId: string;
  secret: string;
}

/** Which releases the registry says the Pi installs. */
export type RegistryChannel = 'stable' | 'beta';

/** The identity in a body or a file, or null for anything else. */
export function parseIdentity(value: unknown): RegistryIdentity | null {
  if (typeof value !== 'object' || value === null) return null;
  const { deviceId, secret } = value as Record<string, unknown>;
  return typeof deviceId === 'string' &&
    typeof secret === 'string' &&
    /^[\w-]{1,64}$/.test(deviceId) &&
    /^[0-9a-f]{64}$/.test(secret)
    ? { deviceId, secret }
    : null;
}

/** What POST /registry takes: the app's API and its identity there, kept only when that API is the registry. */
export function parseHandedIdentity(value: unknown): { api: string; identity: RegistryIdentity } | null {
  const identity = parseIdentity(value);
  const api = (value as { api?: unknown } | null)?.api;
  return identity && typeof api === 'string' ? { api, identity } : null;
}

/** The channel in a touchscreen's config from the registry (GET /api/devices/config), or null when it has none. */
export function parseRegistryChannel(config: unknown): RegistryChannel | null {
  if (typeof config !== 'object' || config === null) return null;
  const { type, update_channel } = config as Record<string, unknown>;
  return type === 'touchscreen' && (update_channel === 'stable' || update_channel === 'beta') ? update_channel : null;
}

/** The identity kept in `file`, for kiosk-server to write and the updater to read. */
export function registryFile(file: string): {
  read: () => Promise<RegistryIdentity | null>;
  write: (identity: RegistryIdentity) => Promise<void>;
} {
  return {
    read: async () => {
      try {
        return parseIdentity(JSON.parse(await readFile(file, 'utf8')) as unknown);
      } catch {
        return null;
      }
    },
    write: async identity => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, `${JSON.stringify(identity)}\n`, { mode: 0o600 });
    }
  };
}

/** The Pi's device ID in `file`, as the contract has them, for the health report; null when it has none. */
export async function registryId(file: string): Promise<string | null> {
  const id = (await registryFile(file).read())?.deviceId;
  return id !== undefined && /^[0-9a-f]{12}$/.test(id) ? id : null;
}
