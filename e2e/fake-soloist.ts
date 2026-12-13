import type { Page, WebSocketRoute } from '@playwright/test';
import type { PlaybackState, SpotifyDevice, Track } from '../web/src/types.ts';
import { KIOSK_SERVICE } from '../web/src/utils/kioskService.ts';

const SOLOIST_SOCKET = `${KIOSK_SERVICE.replace(/^http/, 'ws')}/soloist`;

/**
 * Spotify Soloist as Spotify lists it, under the kiosk's name (server/src/kiosk-name.ts): the-max-mix-1's.
 */
const SOLOIST_DEVICE: SpotifyDevice = {
  id: 'soloist-device',
  name: 'The Max Mix 1',
  type: 'Speaker',
  is_active: false,
  is_restricted: false,
  supports_volume: true,
  volume_percent: 80
};

const send = (ws: WebSocketRoute, message: object) => {
  ws.send(JSON.stringify(message));
};

/** A song as Soloist describes it in its events (web/src/spotify/soloistPlayer.ts reads it back). */
function soloistItem(song: Track) {
  return {
    uri: song.uri ?? `spotify:track:${song.id ?? ''}`,
    decorations: {
      identity: { name: song.name },
      creators: (song.artists ?? []).map(artist => ({ entity: { decorations: { identity: { name: artist.name } } } })),
      visual_identity: { cover: (song.album?.images ?? []).map(image => ({ url: image.url, size: 'large' })) },
      ...(song.duration_ms !== undefined && { playback: { duration_ms: song.duration_ms } })
    }
  };
}

/** The account's playback as Soloist reports it, whichever device plays. */
function playbackStateOf(playback: PlaybackState, isActive: boolean) {
  const isPlaying = playback.is_playing === true;
  return {
    type: 'playback_state',
    is_active: isActive,
    status: isPlaying ? 'playing' : 'paused',
    item: playback.item ? soloistItem(playback.item) : null,
    position: { position_ms: playback.progress_ms ?? 0, timestamp_ms: Date.now(), speed: isPlaying ? 1 : 0 },
    options: { shuffle: playback.shuffle_state ?? false, repeat: playback.repeat_state ?? 'off' },
    // Soloist's own volume, which it reports while it plays.
    ...(isActive && playback.device?.volume_percent !== undefined && { volume: playback.device.volume_percent })
  };
}

/** The fake account Soloist follows: its devices, its playback and its queue, which fake-spotify.ts keeps. */
interface SoloistAccount {
  devices: SpotifyDevice[];
  playback: PlaybackState;
  queue?: Track[];
}

/**
 * The kiosk's own player, Spotify Soloist, as the Pi runs it once it is set up: the service's /soloist WebSocket
 * (server/src/soloist-socket.ts) says Soloist is there, signed in and ready under its device id, and passes on the
 * account's playback, as Soloist does whichever device plays. The account lists it as a device, and it is the active
 * device while the account plays on it: then the commands Soloist takes (play, pause, skip, seek, volume) go to
 * `control`, which changes the account, and it lists the account's queue. `relay` passes a change of the account on,
 * as Soloist's events would.
 */
export async function relaySoloist(
  page: Page,
  account: SoloistAccount,
  control?: (command: string, fields: Record<string, unknown>) => void
) {
  account.devices.push({ ...SOLOIST_DEVICE });
  const isActive = () => account.playback.device?.id === SOLOIST_DEVICE.id;
  const authState = () => ({
    type: 'auth_state',
    logged_in: true,
    is_active: isActive(),
    device_name: SOLOIST_DEVICE.name,
    device_id: SOLOIST_DEVICE.id
  });
  const queueChanged = () => ({
    type: 'queue_changed',
    upcoming: (account.queue ?? []).map(song => ({ item: soloistItem(song) }))
  });
  const connections = new Set<WebSocketRoute>();
  const relayTo = (ws: WebSocketRoute) => {
    send(ws, playbackStateOf(account.playback, isActive()));
    if (isActive()) send(ws, queueChanged());
  };
  await page.routeWebSocket(SOLOIST_SOCKET, ws => {
    connections.add(ws);
    ws.onClose(() => connections.delete(ws));
    send(ws, { type: 'bridge', connected: true });
    ws.onMessage(text => {
      const fields = JSON.parse(String(text)) as Record<string, unknown>;
      const { command } = fields;
      if (command === 'get_state') {
        send(ws, authState());
        send(ws, playbackStateOf(account.playback, isActive()));
      } else if (command === 'get_auth_state') {
        send(ws, authState());
      } else if (command === 'get_queue') {
        send(ws, queueChanged());
      } else if (typeof command === 'string') {
        if (isActive()) control?.(command, fields);
        send(ws, { type: 'command_result', command });
        for (const connection of connections) relayTo(connection);
      }
    });
  });
  return {
    /** Soloist reports the account's playback as it is now (and its queue, while it plays). */
    relay: () => {
      for (const ws of connections) {
        send(ws, authState());
        relayTo(ws);
      }
    }
  };
}

/**
 * Soloist as a new kiosk has it once its owner's key is saved: running, but signed out until they pick the kiosk in
 * Spotify on their phone, which `signIn` stands in for. `saidSignedOut` is whether it has told the page it is signed out.
 */
export async function fakeSignedOutSoloist(page: Page) {
  const connections: WebSocketRoute[] = [];
  let isSignedIn = false;
  let hasSaidSignedOut = false;
  const authState = () => ({
    type: 'auth_state',
    logged_in: isSignedIn,
    is_active: false,
    device_name: SOLOIST_DEVICE.name
  });
  await page.routeWebSocket(SOLOIST_SOCKET, ws => {
    connections.push(ws);
    send(ws, { type: 'bridge', connected: true });
    ws.onMessage(text => {
      const { command } = JSON.parse(String(text)) as { command?: string };
      if (command !== 'get_auth_state' && command !== 'get_state') return;
      hasSaidSignedOut ||= !isSignedIn;
      send(ws, authState());
    });
  });
  return {
    saidSignedOut: () => hasSaidSignedOut,
    /** They pick the kiosk in Spotify on their phone, and Soloist says it is signed in. */
    signIn: () => {
      isSignedIn = true;
      for (const ws of connections) send(ws, authState());
    }
  };
}
