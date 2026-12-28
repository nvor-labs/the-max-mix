import { expect, test } from '@playwright/test';
import { DEVICE_CONFIGS, fakeCountdownServer } from './fake-countdown.ts';
import { cameraAnswer, wifiAnswer } from './fake-kiosk.ts';
import { fakeSpotify, PIXEL } from './fake-spotify.ts';
import { openSettings, showSection } from './settings.ts';
import { openSpotifyTab, showSpotifyTab } from './spotify-tab.ts';

test.describe('Settings', { tag: '@settings' }, () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route('https://images.unsplash.com/**', route =>
      route.fulfill({ status: 200, contentType: 'image/gif', body: PIXEL })
    );
    await fakeSpotify(page);
  });

  test('a colour picked on the kiosk recolours it and is saved to the server, with Dynamic and without', async ({
    page
  }) => {
    // Routes added later answer first, so this one stands in for fakeSpotify's.
    const server = await fakeCountdownServer(page, {
      ...DEVICE_CONFIGS.owned,
      style: { skin: 'night', colour: 'pink', dynamic: true }
    });
    await openSpotifyTab(page, '/?kiosk=1');
    const room = page.locator('.tablet-container');
    // The server's colour, asked for with the kiosk's secret.
    await expect(room).toHaveAttribute('data-colour', 'pink');
    expect(server.authorizations[0]).toBe('Bearer e2e-not-a-real-secret');

    const settings = await openSettings(page, 'Appearance');
    await expect(settings.getByRole('group', { name: 'Theme' })).toHaveCount(0);
    const dynamic = settings.getByRole('switch', { name: 'Dynamic' });
    await expect(dynamic).toHaveAttribute('aria-checked', 'true');
    await expect(room).toHaveAttribute('data-dynamic', '');
    const accent = () => room.evaluate(element => getComputedStyle(element).getPropertyValue('--accent').trim());
    const before = await accent();

    await settings.getByRole('button', { name: 'Navy' }).click();
    await expect(settings.getByRole('button', { name: 'Navy' })).toHaveAttribute('aria-pressed', 'true');
    await expect(room).toHaveAttribute('data-colour', 'navy');
    // With Dynamic on the accent cross-fades to the new colour, so it is polled rather than read once.
    await expect.poll(accent).not.toBe(before);
    await expect(settings.getByText('Saved', { exact: true })).toBeVisible();
    expect(server.saves).toHaveLength(1);
    expect(server.saves[0]).toMatchObject({ device_id: '0a1b2c3d4e5f', style: { colour: 'navy', dynamic: true } });

    // Turned off, the app takes the chosen colour itself, on the navy.
    await dynamic.click();
    await expect(room).not.toHaveAttribute('data-dynamic');
    await expect(room).toHaveCSS('background-color', 'rgb(9, 14, 31)');
    await expect(room).toHaveCSS('color-scheme', 'dark');
    await expect(room).toHaveCSS('--accent', '#5b8def');
    await expect.poll(() => server.saves.at(-1)?.['style']).toMatchObject({ colour: 'navy', dynamic: false });

    await page.reload();
    await showSpotifyTab(page);
    await expect(room).toHaveAttribute('data-colour', 'navy');
    await expect(room).not.toHaveAttribute('data-dynamic');
    await expect(page.getByRole('heading', { name: 'One More Time' })).toBeVisible();
  });

  test('Wi-Fi names the network, forgets it, joins another with its password and one from its QR code', async ({
    page
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('maxmix.kiosk', 'true');
    });
    const joined: unknown[] = [];
    const forgotten: unknown[] = [];
    await page.route('http://127.0.0.1:7341/**', route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === '/wifi/connect' && request.method() === 'POST') {
        joined.push(request.postDataJSON());
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { ok: true } });
      }
      if (pathname === '/wifi/forget' && request.method() === 'POST') {
        forgotten.push(request.postDataJSON());
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { ok: true } });
      }
      const answer = cameraAnswer(request, 'WIFI:T:WPA;S:Attic;P:battery staple;H:true;;');
      return route.fulfill(answer ?? wifiAnswer(request, 'Home network') ?? { status: 204 });
    });
    await openSpotifyTab(page);
    const dialog = await openSettings(page);
    await showSection(dialog, 'Wi-Fi');
    await expect(dialog.getByTestId('wifi-network')).toHaveText('Home network');
    // The network it is on is at the top, not among the others, which come strongest first.
    const available = dialog.getByRole('region', { name: 'Available networks' }).getByRole('listitem');
    await expect(available).toHaveText(['Neighbour', 'Cafe guest', /^Old router/, 'Other network']);
    await dialog.getByRole('button', { name: 'Forget', exact: true }).click();
    expect(forgotten).toEqual([]);
    await dialog.getByRole('button', { name: 'Tap again to forget' }).click();
    await expect.poll(() => forgotten).toEqual([{ ssid: 'Home network' }]);
    await expect(dialog.getByRole('button', { name: /^Old router/ })).toBeDisabled();
    await dialog.getByRole('button', { name: /^Neighbour/ }).click();
    const join = page.getByRole('dialog', { name: 'Join Neighbour' });
    await join.getByLabel('Password').fill('secret123');
    await join.getByRole('button', { name: 'Connect' }).click();
    await expect(join).toBeHidden();
    expect(joined).toEqual([{ ssid: 'Neighbour', password: 'secret123', hidden: false, security: 'psk' }]);

    await dialog.getByRole('button', { name: 'Scan Wi-Fi code' }).click();
    const scan = page.getByRole('dialog', { name: 'Show the Wi-Fi’s QR code' });
    // The page reads the code out of the picture itself, with the decoder it ships, and says how the join went.
    await expect(scan.getByRole('status')).toHaveText('Successfully connected to Attic.');
    await scan.getByRole('button', { name: 'Continue' }).click();
    await expect(scan).toBeHidden();
    expect(joined.at(-1)).toEqual({ ssid: 'Attic', password: 'battery staple', hidden: true, security: 'psk' });
  });
});
