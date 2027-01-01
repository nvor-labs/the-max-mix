// cspell:ignore Hvor står berøringsskjermen
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import type { SetupPhoneRequest, SetupStatus } from 'countdown-api';
import { LOCATED, POSITION_SAVED, WALWORTH, WIZARD_DEVICE } from '../../../e2e/fake-wizard';
import { LanguageContext } from '../i18n/language';
import type { Language } from '../i18n/language';
import { answerFetches, expectNoSideScroll, expectTouchTargets } from '../test/visual';
import Wizard from './Wizard';

// The page neither leaves nor closes the test's own.
vi.mock('./browser', () => ({ goTo: vi.fn(), closePage: vi.fn() }));

const API = `/device/${WIZARD_DEVICE}/setup/api`;
/** The phones the pages have to fit on: the tests' own, and a small one. */
const PHONE = [390, 844] as const;
const SMALL_PHONE = [320, 568] as const;

/** The wizard in a setup that Claude runs, asked for a `kind` of thing if for any, once it says `text`. */
async function open(text: string, kind?: SetupPhoneRequest['kind'], language: Language = 'en') {
  const status: SetupStatus = {
    step: 'spotify',
    guided: true,
    done: ['account'],
    ...(kind && { phone_request: { id: '9f2c4b7a1e6d8035', kind } })
  };
  const routes: Record<string, unknown> = {
    '/api/devices/setup': status,
    [`${API}/location`]: LOCATED,
    [`${API}/location/position`]: POSITION_SAVED
  };
  answerFetches(request => {
    const json = routes[new URL(request.url()).pathname];
    return json === undefined ? { status: 204 } : { json };
  });
  const screen = await render(
    <LanguageContext value={language}>
      <Wizard deviceId={WIZARD_DEVICE} />
    </LanguageContext>
  );
  await expect.element(screen.getByText(text)).toBeVisible();
  return screen;
}

/** The whole page is on the phone's screen, with nothing to scroll to, sideways or down. */
function expectFits() {
  expectNoSideScroll();
  expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(window.innerHeight);
}

describe('GuidedSetup', () => {
  beforeEach(async () => {
    await page.viewport(...PHONE);
  });

  it('says to look at the touchscreen, in the middle of the page', async () => {
    const screen = await open('Look at the touchscreen');
    expectFits();
    await expect(screen.container).toMatchScreenshot('look-at-the-touchscreen');
  });

  it('asks for the Spotify email', async () => {
    const screen = await open('What is your Spotify email?', 'spotify_email');
    expectTouchTargets(screen.container, 60);
    expectFits();
    await expect(screen.container).toMatchScreenshot('spotify-email');
  });

  it('asks for the code', async () => {
    const screen = await open('Enter the code from Spotify', 'spotify_code');
    expectTouchTargets(screen.container, 60);
    expectFits();
    await expect(screen.container).toMatchScreenshot('spotify-code');
  });

  it('asks for the location with one large button', async () => {
    const screen = await open('Where is your touchscreen?', 'location');
    expectTouchTargets(screen.container, 90);
    expectFits();
    await expect(screen.container).toMatchScreenshot('location');
  });

  it('asks for a postcode when the phone is refused its location', async () => {
    vi.spyOn(navigator.geolocation, 'getCurrentPosition').mockImplementation((_, failed) => {
      failed?.({ code: 1 } as GeolocationPositionError);
    });
    const screen = await open('Where is your touchscreen?', 'location');
    await screen.getByRole('button', { name: 'Share my location' }).click();
    await expect.element(screen.getByRole('textbox', { name: 'Postcode' })).toBeVisible();
    // Off the box, so no caret blinks in the picture.
    await screen.getByRole('heading', { name: 'Location' }).click();
    expectTouchTargets(screen.container, 60);
    expectFits();
    await expect(screen.container).toMatchScreenshot('location-postcode');
  });

  it('says what the location became, under a tick', async () => {
    vi.spyOn(navigator.geolocation, 'getCurrentPosition').mockImplementation(found => {
      found({ coords: WALWORTH } as GeolocationPosition);
    });
    const screen = await open('Where is your touchscreen?', 'location');
    await screen.getByRole('button', { name: 'Share my location' }).click();
    await expect.element(screen.getByText('Location saved')).toBeVisible();
    expectFits();
    await expect(screen.container).toMatchScreenshot('location-arrived');
  });

  it('fits a small phone in Norwegian, whose words are longer', async () => {
    await page.viewport(...SMALL_PHONE);
    const screen = await open('Hvor står berøringsskjermen din?', 'location', 'nb');
    expectTouchTargets(screen.container, 60);
    expectFits();
  });
});
