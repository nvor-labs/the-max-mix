import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import type { SoloistKeyStatus } from '../../countdown/soloistKeys';
import type { PairingStatus } from '../../utils/bluetoothMonitor';
import { boxOf, expectNoSideScroll, expectTouchTargets, Tab } from '../../test/visual';
import PersonWizard from './PersonWizard';
import type { PersonTask } from './PersonWizard';

/** What the server says of the kiosk's Soloist key, whether the phone is back from Spotify as the wizard opens, and its pairing. */
const fake = vi.hoisted((): { key: SoloistKeyStatus; isBackFromSpotify: boolean; pairing: PairingStatus } => ({
  key: null,
  isBackFromSpotify: false,
  pairing: { state: 'idle' }
}));

vi.mock('../../countdown/registration', () => ({
  deviceCredentials: () => ({ deviceId: '0a1b2c3d4e5f', secret: 'a-secret' })
}));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://app.countdown.build' }));
vi.mock('../../hooks/useSoloistKeyStatus', () => ({ useSoloistKeyStatus: () => fake.key }));
vi.mock('../../hooks/usePhoneSignIn', () => ({
  usePhoneSignIn: (onSignedIn: () => void) => {
    useEffect(() => {
      if (fake.isBackFromSpotify) onSignedIn();
    }, [onSignedIn]);
    return { code: { pageUrl: 'https://app.countdown.build/spotify/sign-in?id=a-sign-in' }, error: null };
  }
}));
vi.mock('../../hooks/usePhonePairing', () => ({
  usePhonePairing: () => ({ pairing: fake.pairing, error: null, pick: () => {}, retry: () => {} })
}));
vi.mock('../../spotify/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('../../spotify/auth')>()),
  peopleOnKiosk: () => [{ spotifyId: 'ola', name: 'Ola', imageUrl: '', phoneAddress: '', active: true, signedIn: true }]
}));

const OLA = { spotifyId: 'ola', name: 'Ola', imageUrl: '', phoneAddress: '', active: true, signedIn: true };

/** Settings › Spotify's Add (or Sign in, or Pair new phone), tapped: the wizard over the Settings tab, on the chapter it opens on. */
const ADD: PersonTask = { kind: 'add' };

async function open(chapter: string, task = ADD, name = 'Add person') {
  const screen = await render(
    <Tab>
      <PersonWizard task={task} onClose={() => {}} onDone={() => {}} />
    </Tab>
  );
  const dialog = screen.getByRole('dialog', { name });
  await expect.element(dialog.getByRole('region', { name: chapter })).toBeVisible();
  return { screen, dialog };
}

/** The wizard fills the screen as the setup does, its chapters as large to tap as the setup's. */
function expectLikeTheSetup(dialog: Element) {
  const { width, height } = dialog.getBoundingClientRect();
  expect(width).toBe(window.innerWidth);
  expect(height).toBe(window.innerHeight);
  expectTouchTargets(dialog, 60);
  expectNoSideScroll();
}

describe('PersonWizard', () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
    fake.key = null;
    fake.isBackFromSpotify = false;
    fake.pairing = { state: 'idle' };
  });

  it('opens on Spotify, with the code to sign in with, over the whole screen like the setup', async () => {
    fake.key = 'missing';
    const { screen, dialog } = await open('Spotify');
    await expect.element(dialog.getByRole('img', { name: 'Sign in to Spotify' })).toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('add-person-spotify');
  });

  it("asks for the kiosk's Soloist key with the code of its page, while it has none", async () => {
    fake.key = 'missing';
    fake.isBackFromSpotify = true;
    const { screen, dialog } = await open('Soloist');
    await expect
      .element(dialog.getByRole('img', { name: 'QR code to add the Soloist key on your phone' }))
      .toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('add-person-soloist');
  });

  it('goes on to pairing their phone, as the setup ends', async () => {
    fake.key = 'saved';
    fake.isBackFromSpotify = true;
    const { screen, dialog } = await open('Presence');
    await expect.element(dialog.getByRole('button', { name: 'OK' })).toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('add-person-presence');
  });

  it('signs someone in again with the same Spotify page', async () => {
    const { screen, dialog } = await open('Spotify', { kind: 'sign-in', person: OLA }, 'Sign in to Spotify');
    await expect.element(dialog.getByRole('img', { name: 'Sign in to Spotify' })).toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('sign-in-spotify');
  });

  it("goes on to the Soloist key after signing in again, as the player's Soloist key needed opens it", async () => {
    fake.key = 'missing';
    fake.isBackFromSpotify = true;
    const { screen, dialog } = await open('Soloist', { kind: 'sign-in', person: OLA }, 'Sign in to Spotify');
    await expect
      .element(dialog.getByRole('img', { name: 'QR code to add the Soloist key on your phone' }))
      .toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('sign-in-soloist');
  });

  it("pairs someone's phone with the setup's Presence page alone", async () => {
    const { screen, dialog } = await open('Presence', { kind: 'pair', person: OLA }, 'Pair Ola’s phone');
    await expect.element(dialog.getByRole('button', { name: 'OK' })).toBeVisible();
    expectLikeTheSetup(dialog.element());
    await expect(screen.container).toMatchScreenshot('pair-presence');
  });

  it('says in large type which phone to approve the pairing on, all of it on a 7 inch screen too', async () => {
    const name = 'Grandmother’s iPhone 17 Pro Max';
    fake.pairing = { state: 'pairing', name, code: 287_389, isConfirmed: false };
    const { dialog } = await open('Presence', { kind: 'pair', person: OLA }, 'Pair Ola’s phone');
    await dialog.getByRole('button', { name: 'OK' }).click();
    const line = dialog.getByText('Approve pairing request on');
    await expect.element(line).toBeVisible();
    const sizeOf = (element: Element) => Number(getComputedStyle(element).fontSize.replace('px', ''));
    expect(sizeOf(line.element())).toBeGreaterThanOrEqual(32);
    expect(sizeOf(dialog.getByText(name).element())).toBeGreaterThanOrEqual(32);
    await page.viewport(1024, 600);
    expect(boxOf(line).top).toBeGreaterThanOrEqual(0);
    expect(boxOf(dialog.getByRole('group', { name: '287389' })).bottom).toBeLessThanOrEqual(window.innerHeight);
    expectNoSideScroll();
  });

  it('keeps everything in its place as the code comes, and as it is confirmed on the phone', async () => {
    const name = 'Ola’s iPhone';
    /** Where the phone's name and the place under it, for the code or the spinner, are drawn. */
    const places = async (code: number | null, isConfirmed: boolean) => {
      fake.pairing = { state: 'pairing', name, code, isConfirmed };
      const { screen, dialog } = await open('Presence', { kind: 'pair', person: OLA }, 'Pair Ola’s phone');
      await dialog.getByRole('button', { name: 'OK' }).click();
      const phone = dialog.getByText(name);
      await expect.element(phone).toBeVisible();
      const under = phone.element().nextElementSibling?.getBoundingClientRect();
      const drawn = { name: boxOf(phone).top, code: under?.top, height: under?.height };
      await screen.unmount();
      return drawn;
    };
    const waiting = await places(null, false);
    expect(waiting.height).toBeGreaterThan(100);
    expect(await places(287_389, false)).toEqual(waiting);
    expect(await places(287_389, true)).toEqual(waiting);
  });
});
