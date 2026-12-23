import type { TouchscreenConfig } from 'countdown-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DEVICE_CONFIGS } from '../../../../e2e/fake-countdown';
import { Tab } from '../../test/visual';
import { toThemeColour } from '../../utils/themeColour';
import SettingsPanel from '../SettingsPanel';

vi.mock('../../countdown/registration', () => ({
  deviceCredentials: () => ({ deviceId: '0a1b2c3d4e5f', secret: 'a-secret' })
}));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://app.countdown.build' }));

describe('GeneralSettings', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the settings of an owned kiosk', async () => {
    // The time formats show the clock as each writes it.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T13:44:00'));
    const config = DEVICE_CONFIGS.owned as TouchscreenConfig;
    const screen = await render(
      <Tab colour={toThemeColour(config.style.colour)}>
        <SettingsPanel initialSection="general" deviceConfig={config} onDeviceConfigSave={() => {}} />
      </Tab>
    );
    await expect.element(screen.getByRole('img', { name: 'Norway' })).toBeVisible();
    await expect(screen.container).toMatchScreenshot('settings-general-owned');
  });

  it("shows Set location's code to scan with the owner's phone", async () => {
    // The page behind shows the clock in each time format, and it shows through the dialog.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T00:10:00'));
    const config = DEVICE_CONFIGS.owned as TouchscreenConfig;
    const screen = await render(
      <Tab colour={toThemeColour(config.style.colour)}>
        <SettingsPanel initialSection="general" deviceConfig={config} onDeviceConfigSave={() => {}} />
      </Tab>
    );
    await screen.getByRole('button', { name: 'Set location' }).click();
    const dialog = screen.getByRole('dialog', { name: 'Set location' });
    await expect.element(dialog.getByRole('img', { name: 'QR code to set the location on your phone' })).toBeVisible();
    await expect(dialog).toMatchScreenshot('settings-general-set-location');
  });
});
