import { expect, test, type Page } from '@playwright/test';
import { countPlaybackReads, fakeSpotify, PIXEL } from './fake-spotify.ts';
import { openSpotifyTab, showSpotifyTab } from './spotify-tab.ts';

// What the fake Spotify account was sent, for the page of the test that is running.
const accounts = new WeakMap<Page, Awaited<ReturnType<typeof fakeSpotify>>>();
const accountOf = (page: Page) => {
  const account = accounts.get(page);
  if (!account) throw new Error('This page has no fake Spotify account');
  return account;
};

test.beforeEach(async ({ page }) => {
  await page.route('https://images.unsplash.com/**', route =>
    route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL })
  );
  accounts.set(page, await fakeSpotify(page));
});

const nowPlaying = (page: Page) => page.getByRole('region', { name: 'Now playing' });
const upcoming = (page: Page) => page.getByRole('region', { name: 'Upcoming tracks' });

test.describe('Player', { tag: '@player' }, () => {
  test('shows the song and what is queued, its buttons control it, Play moves it to the kiosk, the volume kept after a reload', async ({
    page
  }) => {
    const reads = countPlaybackReads(page);
    await openSpotifyTab(page);
    await expect(nowPlaying(page)).toContainText('One More Time');
    await expect(nowPlaying(page)).toContainText('Daft Punk');
    await expect(upcoming(page)).toContainText('Starboy');
    await expect(upcoming(page)).toContainText('Levitating');

    // The fake starts 45 s in and the clock keeps running, so the position is a second or two past the round number.
    const position = nowPlaying(page).getByRole('slider', { name: 'Playback position' });
    await expect(position).toHaveAttribute('aria-valuetext', /^0:4[5-9] of /);
    await nowPlaying(page).getByRole('button', { name: 'Forward 15 seconds' }).click();
    await expect(position).toHaveAttribute('aria-valuetext', /^1:0\d of /);
    await nowPlaying(page).getByRole('button', { name: 'Back 15 seconds' }).click();
    await expect(position).toHaveAttribute('aria-valuetext', /^0:4\d of /);

    await nowPlaying(page).getByRole('button', { name: 'Pause' }).click();
    // The button flips to Play at once, but the app ignores a second press while the first command is still on its way
    // (Spotify refuses the same command twice), so Play is tapped once the pause has gone through and been read back.
    await expect(nowPlaying(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await expect(nowPlaying(page).getByRole('button', { name: 'Pause' })).toBeHidden();
    await expect.poll(() => accountOf(page).commands).toContain('PUT /v1/me/player/pause');
    const sent = reads();
    await expect.poll(reads).toBeGreaterThan(sent);
    // Play moves the music to the kiosk's own player (Soloist), which takes the commands from then on.
    await nowPlaying(page).getByRole('button', { name: 'Play', exact: true }).click();
    await expect(nowPlaying(page).getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect.poll(() => accountOf(page).commands).toContain('PUT /v1/me/player');

    await nowPlaying(page).getByRole('button', { name: 'Next track' }).click();
    await expect(nowPlaying(page)).toContainText('Starboy');
    await expect(upcoming(page)).not.toContainText('Starboy');
    await nowPlaying(page).getByRole('button', { name: 'Previous track' }).click();
    await expect(nowPlaying(page)).toContainText('One More Time');
    await expect(upcoming(page)).toContainText('Starboy');

    const volume = nowPlaying(page).getByRole('slider', { name: 'Volume' });
    await expect(volume).toHaveValue('80');
    await volume.fill('35');
    await expect(volume).toHaveValue('35');
    await expect.poll(() => accountOf(page).commands).toContain('soloist set_volume 35');
    await page.reload();
    await showSpotifyTab(page);
    await expect(nowPlaying(page).getByRole('slider', { name: 'Volume' })).toHaveValue('35');
  });
});

test.describe('Switching person', { tag: '@player' }, () => {
  // Off the kiosk the Pi hears no phone, so tapping a face (your own too) shows the random song to play on that phone.
  // The switcher is the same on every tab's bar, so the Dashboard's stands for them all.
  test('tapping your own picture on the Dashboard tab starts the switch', async ({ page }) => {
    await page.route('https://api.spotify.com/v1/search**', route =>
      route.fulfill({
        json: {
          tracks: {
            items: [{ id: 'proof', name: 'Proof Song', artists: [{ name: 'Proof Artist' }], album: { images: [] } }]
          }
        }
      })
    );
    await page.goto('/');
    const panel = page.getByRole('tabpanel', { name: 'Dashboard' });
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'max: switch person' }).click();
    const sheet = page.getByRole('dialog', { name: 'Switch person' });
    const ownFace = sheet.getByRole('button', { name: 'max', exact: true });
    await expect(ownFace).toHaveAttribute('aria-pressed', 'true');
    await ownFace.click();
    await expect(sheet).toContainText('Proof Song');
  });
});
