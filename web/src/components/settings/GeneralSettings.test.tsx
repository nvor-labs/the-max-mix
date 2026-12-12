import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { TouchscreenConfig } from 'countdown-api';
import fixture from '../../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { deviceCredentials } from '../../countdown/registration';
import userEvent from '../../test/user';
import { LanguageContext } from '../../i18n/language';
import { translate } from '../../i18n/translate';
import GeneralSettings, { LOCATION_POLL_MS } from './GeneralSettings';
import { postcodeLabel } from './noticeBoard';

const OWNED = fixture.config as TouchscreenConfig;

vi.mock('../../countdown/registration', () => ({ deviceCredentials: vi.fn() }));
vi.mock('../../countdown/server', () => ({ countdownServer: () => 'https://app.countdown.build' }));
// The code's address, to read in the test, under the name a screen reader gives it.
vi.mock('../QrCode', () => ({
  default: ({ text, label }: { text: string; label: string }) => <img alt={label} data-text={text} />
}));

afterEach(() => {
  vi.useRealTimers();
});

function setup(config: TouchscreenConfig = OWNED, onReload = vi.fn()) {
  const onSave = vi.fn();
  const view = render(<GeneralSettings config={config} onSave={onSave} onReload={onReload} />);
  return { onSave, view };
}

describe('GeneralSettings', () => {
  it('saves the language tapped, each named in itself beside its flag', async () => {
    const { onSave } = setup({ ...OWNED, language: 'en' });
    const languages = screen.getByRole('group', { name: 'Language' });
    expect(
      within(languages)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['English', 'Norsk']);
    expect(within(languages).getByRole('button', { name: 'English' }).querySelector('.country-flag')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Norsk' }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith('language', 'nb');
  });

  it('is in Norwegian when the tablet is', () => {
    render(
      <LanguageContext value="nb">
        <GeneralSettings config={{ ...OWNED, language: 'nb' }} onSave={vi.fn()} onReload={vi.fn()} />
      </LanguageContext>
    );
    const nb = (id: Parameters<typeof translate>[0]) => translate(id, 'nb');
    expect(screen.getByRole('group', { name: nb('general.language') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: nb('general.24h') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Norsk' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: nb('general.location') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: nb('general.set_location') })).toBeInTheDocument();
  });

  it('shows the clock as each time format writes it, and saves the one tapped', async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 23, 13, 44), toFake: ['Date'] });
    const { onSave } = setup({ ...OWNED, clock_format: '24h' });
    vi.useRealTimers();
    const formats = within(screen.getByRole('group', { name: 'Time format' })).getAllByRole('button');
    expect(formats.map(button => button.textContent)).toEqual([
      '13:4424-hour',
      expect.stringMatching(/^1:44\s?PM12-hour$/i)
    ]);
    expect(screen.getByRole('button', { name: '24-hour' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: '12-hour' }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith('clock_format', '12h');
  });

  it('shows the postcode with its flag and the town, with Set location the only thing to tap', () => {
    setup();
    const location = screen.getByRole('region', { name: 'Location' });
    expect(
      within(location)
        .getAllByRole('term')
        .map(term => term.textContent)
    ).toEqual(['Postcode', 'Location']);
    const values = within(location)
      .getAllByRole('definition')
      .map(value => value.textContent);
    expect(values).toEqual(['0150', 'Oslo']);
    expect(within(location).getByRole('img', { name: 'Norway' })).toBeInTheDocument();
    expect(
      within(location)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Set location']);
    expect(within(location).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('calls the postcode a ZIP code on a kiosk in the US', () => {
    setup({ ...OWNED, notice_board: { postcode: '10036', country: 'US', address: null } });
    const location = screen.getByRole('region', { name: 'Location' });
    expect(within(location).getByText('ZIP code')).toBeInTheDocument();
    expect(within(location).queryByText('Postcode')).not.toBeInTheDocument();
    expect(within(location).getByRole('img', { name: 'United States' })).toBeInTheDocument();
  });

  it('says Not set for a postcode and a town the kiosk has none of', () => {
    setup({
      ...OWNED,
      weather: { location: '', key: null },
      notice_board: { postcode: null, country: null, address: null }
    });
    const location = screen.getByRole('region', { name: 'Location' });
    expect(within(location).getAllByText('Not set')).toHaveLength(2);
  });

  it("shows Set location's code, asks for the config again while it is open, and closes once the location changes", () => {
    vi.mocked(deviceCredentials).mockReturnValue({ deviceId: fixture.device_id, secret: 'a-secret' });
    vi.useFakeTimers();
    const onReload = vi.fn();
    const { onSave, view } = setup(OWNED, onReload);
    act(() => screen.getByRole('button', { name: 'Set location' }).click());
    const dialog = screen.getByRole('dialog', { name: 'Set location' });
    expect(within(dialog).getByRole('img', { name: 'QR code to set the location on your phone' })).toHaveAttribute(
      'data-text',
      `https://app.countdown.build/device/${fixture.device_id}/location`
    );
    expect(onReload).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(LOCATION_POLL_MS * 2);
    });
    expect(onReload).toHaveBeenCalledTimes(2);

    // The same config again changes nothing; the phone's save does.
    view.rerender(<GeneralSettings config={{ ...OWNED }} onSave={onSave} onReload={onReload} />);
    expect(screen.getByRole('dialog', { name: 'Set location' })).toBeInTheDocument();
    const moved = {
      ...OWNED,
      notice_board: { postcode: '0184', country: 'NO', address: null },
      weather: { location: 'Oslo', key: 'oslo-no-3143244' }
    } satisfies TouchscreenConfig;
    view.rerender(<GeneralSettings config={moved} onSave={onSave} onReload={onReload} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Location' })).toHaveTextContent('0184');
    act(() => {
      vi.advanceTimersByTime(LOCATION_POLL_MS * 2);
    });
    expect(onReload).toHaveBeenCalledTimes(2);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('stops asking for the config once Set location is cancelled', async () => {
    vi.mocked(deviceCredentials).mockReturnValue({ deviceId: fixture.device_id, secret: 'a-secret' });
    const onReload = vi.fn();
    setup(OWNED, onReload);
    await userEvent.click(screen.getByRole('button', { name: 'Set location' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    vi.useFakeTimers();
    act(() => {
      vi.advanceTimersByTime(LOCATION_POLL_MS * 2);
    });
    expect(onReload).not.toHaveBeenCalled();
  });

  it('says so when it has no settings site to send the phone to', async () => {
    vi.mocked(deviceCredentials).mockReturnValue(null);
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Set location' }));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
      "This screen's location can't be set from here right now."
    );
  });
});

describe('postcodeLabel', () => {
  const board = (country: 'GB' | 'NO' | 'US' | null) => ({ postcode: country && '1', country, address: null });

  it("goes by the notice board's country, and by the time zone without one", () => {
    expect(postcodeLabel({ notice_board: board('US'), timezone: 'Europe/Oslo' })).toBe('general.zip_code');
    expect(postcodeLabel({ notice_board: board('GB'), timezone: 'America/New_York' })).toBe('general.postcode');
    expect(postcodeLabel({ notice_board: board(null), timezone: 'America/Los_Angeles' })).toBe('general.zip_code');
    expect(postcodeLabel({ notice_board: board(null), timezone: 'America/Indiana/Indianapolis' })).toBe(
      'general.zip_code'
    );
    expect(postcodeLabel({ notice_board: board(null), timezone: 'Pacific/Honolulu' })).toBe('general.zip_code');
    expect(postcodeLabel({ notice_board: board(null), timezone: 'America/Toronto' })).toBe('general.postcode');
    expect(postcodeLabel({ notice_board: board(null), timezone: 'Europe/London' })).toBe('general.postcode');
    expect(postcodeLabel({ notice_board: board(null), timezone: null })).toBe('general.postcode');
  });
});
