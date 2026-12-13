import type { Page, Route } from '@playwright/test';
import { getClientId } from '../web/src/spotify/settings.ts';
import type { SpotifyDevice, Track } from '../web/src/types.ts';
import { KIOSK_SERVICE } from '../web/src/utils/kioskService.ts';
import { fakeCountdownServer } from './fake-countdown.ts';
import { relaySoloist } from './fake-soloist.ts';
import { fakeAccount, PIXEL_GIF, searchAnswer, track } from './fake-spotify-account.ts';

/** An opaque black 1x1 GIF that stands in for every album cover and playlist image in the tests. */
export const PIXEL = Buffer.from(PIXEL_GIF, 'base64');

/**
 * The kiosk's lyrics service has lyrics for no song, so the panel beside the artwork opens on the queue. The lyrics are
 * looked up as each song starts, and there is no kiosk service to answer in a test. A test wanting lyrics routes the
 * service itself after this (`kioskLyrics`). It answers an empty 200, which the app reads as nothing found, as a 404
 * or an unreachable kiosk would be logged to the console as an error.
 */
export async function noLyrics(page: Page) {
  await kioskLyrics(page, null);
}

/** Has the kiosk's lyrics service answer every lookup with `answer`: what its GET /lyrics sends, or null for none. */
export async function kioskLyrics(page: Page, answer: { source: string; lrc: string } | null) {
  await page.route(`${KIOSK_SERVICE}/lyrics?*`, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(answer)
    })
  );
}

/**
 * Signs the page in to a fake Spotify account that answers in memory (fake-spotify-account.ts): one track playing on a
 * Spotify Connect speaker and four queued. Play, pause, seek, next, previous, shuffle, repeat, and volume change what it
 * reports, like the real Web API does. The kiosk's own player, Soloist, is set up and passes the account's playback on
 * (fake-soloist.ts), as the app needs it to play at all. Returns what a test may want to look at: every command it was
 * sent, and the devices it lists.
 */
export async function fakeSpotify(page: Page) {
  // The app also asks countdown-server for its config at start; unowned, the answer changes nothing.
  await fakeCountdownServer(page, null);
  await noLyrics(page);
  const commands: string[] = [];
  const { playback, queue, playlists, recentlyPlayed } = fakeAccount();
  const history: Track[] = [];
  // The devices Spotify lists: the speaker that plays, the kiosk's own player (fake-soloist.ts), and any other one once it
  // is played on.
  const devices: SpotifyDevice[] = [playback.device];
  const play = (target: Track) => {
    playback.item = target;
    playback.progress_ms = 0;
  };
  /** Skips to the next song in the queue, and says which; undefined when there is none. */
  const skipNext = () => {
    const target = queue.shift();
    if (!target) return undefined;
    history.push(playback.item);
    play(target);
    return target;
  };
  /** Goes back to the song before, and says which; undefined when there is none. */
  const skipBack = () => {
    const target = history.pop();
    if (!target) return undefined;
    queue.unshift(playback.item);
    play(target);
    return target;
  };
  // While the account plays on Soloist, the page sends it these commands itself, listed as "soloist <command>".
  const soloist = await relaySoloist(page, { devices, playback, queue }, (command, fields) => {
    const volume = typeof fields['volume'] === 'number' ? ` ${fields['volume']}` : '';
    commands.push(`soloist ${command}${volume}`);
    switch (command) {
      case 'play':
      case 'pause': {
        playback.is_playing = command === 'play';
        break;
      }
      case 'skip_next': {
        skipNext();
        break;
      }
      case 'skip_prev': {
        skipBack();
        break;
      }
      case 'seek': {
        playback.progress_ms = Number(fields['position_ms']);
        break;
      }
      case 'set_volume': {
        playback.device.volume_percent = Number(fields['volume']);
        break;
      }
      default:
    }
  });

  await page.route('https://accounts.spotify.com/api/token', route =>
    route.fulfill({ json: { access_token: 'not-a-real-access-token', expires_in: 3600 } })
  );
  await page.route('https://api.spotify.com/v1/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (route.request().method() === 'GET') return answer(route, url);
    commands.push(`${route.request().method()} ${path}${url.search}`);
    await answer(route, url);
    // Soloist passes every change of the account's playback on, whichever device plays.
    soloist.relay();
  });
  function answer(route: Route, url: URL) {
    const path = url.pathname;
    switch (`${route.request().method()} ${path}`) {
      case 'GET /v1/me/player': {
        return route.fulfill({ json: playback });
      }
      case 'GET /v1/me/player/queue': {
        return route.fulfill({ json: { currently_playing: playback.item, queue } });
      }
      case 'GET /v1/me': {
        return route.fulfill({ json: { id: 'max' } });
      }
      case 'GET /v1/me/playlists': {
        return route.fulfill({ json: { items: playlists } });
      }
      case 'GET /v1/search': {
        return route.fulfill({ json: searchAnswer({ queue, playlists }, url.searchParams.get('q') ?? '') });
      }
      case 'GET /v1/me/player/recently-played': {
        return route.fulfill({ json: { items: recentlyPlayed } });
      }
      case 'GET /v1/me/player/devices': {
        return route.fulfill({ json: { devices } });
      }
      case 'PUT /v1/me/player': {
        // Playing on another device: the one named in the body becomes the active one.
        const body = route.request().postDataJSON() as { device_ids: string[]; play?: boolean };
        const id = body.device_ids[0] ?? '';
        let target = devices.find(device => device.id === id);
        if (!target) {
          target = { ...playback.device, id, name: 'The Max Mix', is_active: false };
          devices.push(target);
        }
        for (const device of devices) device.is_active = device === target;
        playback.device = target;
        if (body.play) playback.is_playing = true;
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/play': {
        playback.is_playing = true;
        // A choice from the music picker: a playlist or Liked Songs, or a recently played track.
        const body = (route.request().postDataJSON() ?? {}) as { context_uri?: string; uris?: string[] };
        if (body.context_uri) {
          play(track(`from-${body.context_uri}`, `First of ${body.context_uri}`, 'Someone', 180_000));
        }
        const picked = recentlyPlayed.find(({ track: recent }) => recent.uri === body.uris?.[0]);
        if (picked) play(picked.track);
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/pause': {
        playback.is_playing = false;
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/shuffle': {
        playback.shuffle_state = url.searchParams.get('state') === 'true';
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/repeat': {
        playback.repeat_state = url.searchParams.get('state') as typeof playback.repeat_state;
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/volume': {
        playback.device.volume_percent = Number(url.searchParams.get('volume_percent'));
        return route.fulfill({ status: 204 });
      }
      case 'PUT /v1/me/player/seek': {
        playback.progress_ms = Number(new URL(route.request().url()).searchParams.get('position_ms'));
        return route.fulfill({ status: 204 });
      }
      case 'POST /v1/me/player/next': {
        return route.fulfill({ status: skipNext() ? 204 : 409 });
      }
      case 'POST /v1/me/player/previous': {
        return route.fulfill({ status: skipBack() ? 204 : 409 });
      }
      default: {
        return route.fulfill({ status: 204 });
      }
    }
  }
  await page.addInitScript(clientId => {
    // Signed in once for each tab, so that a test can sign out (a reload would otherwise sign it straight back in).
    if (sessionStorage.getItem('fake-spotify-signed-in')) return;
    localStorage.setItem('maxmix.auth', JSON.stringify({ clientId, refreshToken: 'not-a-real-refresh-token' }));
    sessionStorage.setItem('fake-spotify-signed-in', 'true');
  }, getClientId());
  return { commands, devices };
}

/** Counts the app's reads of the playback state (GET /v1/me/player), which it makes after a command sent there. */
export function countPlaybackReads(page: Page) {
  let reads = 0;
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/v1/me/player' && request.method() === 'GET') reads++;
  });
  return () => reads;
}
