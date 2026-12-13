import { expect, test, type Page, type Locator } from '@playwright/test';
import { getClientId } from '../web/src/spotify/settings.ts';
import type { PlaybackState } from '../web/src/types.ts';
import { relaySoloist } from './fake-soloist.ts';
import { noLyrics, PIXEL } from './fake-spotify.ts';
import { openSpotifyTab } from './spotify-tab.ts';

const playback = {
  is_playing: true,
  progress_ms: 12_000,
  item: {
    id: 'test-track',
    name: 'A placeholder title with recording details '.repeat(8),
    duration_ms: 200_000,
    artists: [{ name: 'Test artist' }]
  },
  device: {
    id: 'test-device',
    name: 'Test speaker',
    is_active: true,
    is_restricted: false,
    supports_volume: true,
    volume_percent: 50
  }
} satisfies PlaybackState;

async function mockSpotify(page: Page) {
  const api: { playback: PlaybackState; nextStatus: number; commands: string[]; playbackReads: number } = {
    playback,
    nextStatus: 204,
    commands: [],
    playbackReads: 0
  };
  await noLyrics(page);
  // The kiosk's own player, which the app needs, passes the playback on.
  await relaySoloist(page, { devices: [], playback });
  await page.route('https://accounts.spotify.com/api/token', route =>
    route.fulfill({ json: { access_token: 'not-a-real-access-token', expires_in: 3600 } })
  );
  await page.route('https://api.spotify.com/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    switch (`${route.request().method()} ${path}`) {
      case 'GET /v1/me': {
        await route.fulfill({ json: { id: 'tester', display_name: 'Tester', images: [] } });
        break;
      }
      case 'GET /v1/me/player': {
        api.playbackReads++;
        await route.fulfill({ json: api.playback });
        break;
      }
      case 'GET /v1/me/player/queue': {
        await route.fulfill({ json: { currently_playing: api.playback.item, queue: [] } });
        break;
      }
      case 'GET /v1/me/player/devices': {
        await route.fulfill({ json: { devices: [playback.device] } });
        break;
      }
      case 'POST /v1/me/player/next': {
        api.commands.push(path);
        await route.fulfill(
          api.nextStatus === 204
            ? { status: 204 }
            : { status: api.nextStatus, json: { error: { message: 'Test playback rejection' } } }
        );
        break;
      }
      default: {
        throw new Error(`Unexpected Spotify request: ${route.request().method()} ${path}`);
      }
    }
  });
  await page.addInitScript(clientId => {
    localStorage.setItem('maxmix.auth', JSON.stringify({ clientId, refreshToken: 'not-a-real-refresh-token' }));
  }, getClientId());
  return api;
}

async function expectControlsFit(page: Page, player: Locator) {
  const targets = await player.locator('button:visible').evaluateAll(elements =>
    elements.map(element => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    })
  );
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
}

test.describe('Playback status and recovery', { tag: '@status' }, () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route('https://images.unsplash.com/**', route =>
      route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL })
    );
  });

  test('goes offline and back, then recovers from a failed skip without repeating it', async ({ page }) => {
    const api = await mockSpotify(page);
    await openSpotifyTab(page);
    const player = page.getByRole('region', { name: 'Now playing', exact: true });
    await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled();

    // Offline: the warning says so and the controls wait, still on screen.
    await page.context().setOffline(true);
    const warning = page.getByRole('button', { name: 'Problems', exact: true });
    await warning.click();
    const problems = page.getByRole('dialog', { name: 'Problems' });
    await expect(problems).toContainText('No internet connection');
    await problems.getByRole('button', { name: 'Close' }).click();
    await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeDisabled();
    await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeInViewport();
    await expectControlsFit(page, player);
    await page.context().setOffline(false);
    await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled();
    await expect(warning).toHaveCount(0);

    // A skip Spotify fails: the problem is shown, its details are in the debug console, and Refresh reads playback
    // again without sending the skip a second time.
    api.nextStatus = 500;
    await player.getByRole('button', { name: 'Next track' }).click();
    await expect(player.getByRole('alert')).toContainText('Playback problem');
    await expectControlsFit(page, player);
    await expect(player.getByRole('button', { name: 'Refresh playback' })).toBeInViewport();
    await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeInViewport();
    await warning.click();
    await expect(problems).toContainText('Playback problem');
    await problems.getByRole('button', { name: 'Details', exact: true }).click();
    const debug = page.getByRole('dialog', { name: 'Debug console' });
    await expect(debug).toContainText('Spotify request failed (500).');
    await debug.getByRole('button', { name: 'Close debug console' }).click();
    const reads = api.playbackReads;
    await player.getByRole('button', { name: 'Refresh playback' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(api.playbackReads).toBeGreaterThan(reads);
    expect(api.commands).toEqual(['/v1/me/player/next']);
  });
});
