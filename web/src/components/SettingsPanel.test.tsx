import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import type { TouchscreenConfig } from 'countdown-api';
import userEvent from '../test/user';
import { partialProps } from '../test/partialProps';
import { defined } from '../test/defined';
import type { KioskUpdate } from '../hooks/useKioskUpdate';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/touchscreen.json';
import { DEFAULT_LYRICS_STYLE, getLyricsStyle, setLyricsStyle } from '../utils/lyricsStyle';
import * as deviceAccount from '../countdown/account';
import * as deviceServer from '../countdown/config';
import { PARCEL_LINK_POLL_MS } from '../hooks/useParcelLink';
import SettingsPanelFull from './SettingsPanel';

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a made-up address of the Pi on a home network
const PI_ADDRESS = '192.168.1.42';

const auth = vi.hoisted(() => ({
  checkPerson: vi.fn(),
  removePerson: vi.fn(),
  peopleOnKiosk: vi.fn(),
  getActivePersonId: vi.fn()
}));
const settings = vi.hoisted(() => ({
  reloadSettings: vi.fn()
}));
vi.mock('../spotify/auth', () => ({ ...auth, PEOPLE_LIMIT: 5 }));
vi.mock('../spotify/settings', () => settings);
// The wizard has tests of its own (setup/PersonWizard.test.tsx); here it shows what it is for and whom, and signs them
// in (Done) or is closed first (Cancel).
vi.mock('./setup/PersonWizard', () => ({
  default: ({
    task,
    onDone,
    onClose
  }: {
    task: { kind: string; person?: { spotifyId: string } };
    onDone: () => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="Wizard" data-kind={task.kind} data-person={task.person?.spotifyId}>
      <button type="button" onClick={onDone}>
        Done
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </div>
  )
}));
const wizard = () => screen.queryByRole('dialog', { name: 'Wizard' });
const SettingsPanel = partialProps(SettingsPanelFull);

describe('SettingsPanel', () => {
  const base = { onReload: vi.fn() };

  beforeEach(() => {
    for (const mock of [...Object.values(auth), ...Object.values(settings), base.onReload]) mock.mockReset();
    auth.peopleOnKiosk.mockReturnValue([]);
    // Spotify does not answer unless a test says so.
    auth.checkPerson.mockReturnValue(new Promise<never>(() => {}));
  });

  it('starts no update check when it comes up: the Pi checks by itself at night', () => {
    const start = vi.fn();
    const update = { start } as unknown as KioskUpdate;
    const { rerender } = render(<SettingsPanel {...base} kioskUpdate={update} />);
    rerender(<SettingsPanel {...base} kioskUpdate={update} />);
    expect(start).not.toHaveBeenCalled();
  });

  it('opens on the first page, and the navigation opens each page', async () => {
    history.replaceState(null, '', '/?kiosk=0');
    render(<SettingsPanel {...base} />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const sections = within(nav).getAllByRole('button');
    expect(sections.map(button => button.textContent)).toEqual(['Appearance', 'Spotify', 'About']);
    expect(within(nav).getByRole('button', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('region', { name: 'Appearance' })).toBeInTheDocument();

    await userEvent.click(within(nav).getByRole('button', { name: 'Spotify' }));
    expect(screen.getByRole('region', { name: 'Spotify' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Spotify' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Log in with Spotify' })).toBeInTheDocument();
  });

  it('says what the screen is on the About page, with no IP address or Pi software off the kiosk', () => {
    history.replaceState(null, '', '/?kiosk=0');
    const config = fixture.config as TouchscreenConfig;
    render(<SettingsPanel {...base} initialSection="about" deviceConfig={config} onDeviceConfigSave={vi.fn()} />);
    const facts = screen.getByRole('region', { name: 'About' });
    expect(within(facts).getByText('Device ID').nextSibling).toHaveTextContent(config.device_id);
    expect(within(facts).getByText('Size').nextSibling).toHaveTextContent(`${config.width} × ${config.height}`);
    expect(within(facts).getByText('App version')).toBeInTheDocument();
    expect(within(facts).queryByText('IP address')).not.toBeInTheDocument();
    expect(within(facts).queryByText('Software')).not.toBeInTheDocument();
  });

  it("offers none of the kiosk's own controls off the kiosk, and opens the debug console from About", async () => {
    history.replaceState(null, '', '/?kiosk=0');
    const onOpenDebug = vi.fn();
    const update = { start: vi.fn() } as unknown as KioskUpdate;
    render(<SettingsPanel {...base} initialSection="about" kioskUpdate={update} onOpenDebug={onOpenDebug} />);
    for (const name of ['Restart kiosk', 'Reboot Pi', 'Check for updates']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Debug console' }));
    expect(onOpenDebug).toHaveBeenCalledOnce();
  });

  it("shows the Pi's IP address on the kiosk's About page", async () => {
    history.replaceState(null, '', '/?kiosk=1');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ ssid: 'Home', address: PI_ADDRESS })))
    );
    render(<SettingsPanel {...base} initialSection="about" />);
    expect(screen.getByText('Device ID').nextSibling).toHaveTextContent('Not registered');
    await waitFor(() => expect(screen.getByText('IP address').nextSibling).toHaveTextContent(PI_ADDRESS));
    vi.unstubAllGlobals();
    history.replaceState(null, '', '/?kiosk=0');
  });

  it('offers no old appearance choice', () => {
    render(<SettingsPanel {...base} initialSection="appearance" />);
    expect(screen.queryByRole('button', { name: /studio|paper/i })).not.toBeInTheDocument();
  });

  it('offers the first sign-in, and nothing else of the people, while nobody is signed in', () => {
    render(<SettingsPanel {...base} initialSection="spotify" />);
    const page = screen.getByRole('region', { name: 'Spotify' });
    expect(
      within(page)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['Log in with Spotify']);
    expect(screen.queryByRole('list', { name: 'People' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/server environment|restart/i);
  });

  it("adds the first person in the setup's wizard from the login button, and reloads once they are added", async () => {
    render(<SettingsPanel {...base} initialSection="spotify" />);
    await userEvent.click(screen.getByRole('button', { name: 'Log in with Spotify' }));
    expect(wizard()).toHaveAttribute('data-kind', 'add');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(base.onReload).toHaveBeenCalledOnce();
  });

  it('closes the wizard on Cancel, changing nothing', async () => {
    render(<SettingsPanel {...base} initialSection="spotify" />);
    await userEvent.click(screen.getByRole('button', { name: 'Log in with Spotify' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(wizard()).not.toBeInTheDocument();
    expect(base.onReload).not.toHaveBeenCalled();
  });

  it('shows why the login stopped working', () => {
    render(<SettingsPanel {...base} signInError="Spotify login expired" initialSection="spotify" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Spotify login expired');
  });

  it('has no client ID field', () => {
    render(<SettingsPanel {...base} initialSection="spotify" />);
    expect(screen.queryByLabelText('Spotify client ID')).not.toBeInTheDocument();
  });

  describe('Wi-Fi setting', () => {
    const JOINED = { ok: true };
    const wifi = () => screen.queryByRole('button', { name: 'Other network' });
    /**
     * The kiosk service: GET /wifi/status answers `status`, GET /wifi/networks lists `networks`, and POST /wifi/connect
     * and /wifi/forget answer `joined`.
     */
    const kioskSays = (
      status: unknown,
      { networks = [], joined = JOINED }: { networks?: unknown[]; joined?: unknown } = {}
    ) => {
      const fetchMock = vi.fn((url: string) => {
        if (status instanceof Error) return Promise.reject(status);
        if (url.endsWith('/wifi/networks')) return Promise.resolve(Response.json({ networks }));
        if (url.endsWith('/wifi/forget') || url.endsWith('/wifi/connect')) {
          return Promise.resolve(Response.json(joined));
        }
        return Promise.resolve(status instanceof Response ? status.clone() : Response.json(status));
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    };

    beforeEach(() => {
      localStorage.clear();
      history.replaceState(null, '', '/');
      kioskSays(new Error('no kiosk'));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('is hidden by default and shown after ?kiosk=1, which is remembered on reload', () => {
      const { unmount } = render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(wifi()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Wi-Fi/ })).not.toBeInTheDocument();
      unmount();
      history.replaceState(null, '', '/?kiosk=1');
      const kiosk = render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(wifi()).toBeInTheDocument();
      kiosk.unmount();
      history.replaceState(null, '', '/');
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(wifi()).toBeInTheDocument();
    });

    it('names the network on its page', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const fetchMock = kioskSays({ ssid: 'Home' });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/status', expect.anything())
      );
      expect(await screen.findByTestId('wifi-network')).toHaveTextContent('Home');
    });

    it('says when the kiosk is on no network, and when it cannot tell', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      kioskSays({ ssid: null });
      const { unmount } = render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(await screen.findByText('Not connected')).toBeInTheDocument();
      unmount();

      kioskSays(new Response(null, { status: 404 }));
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(await screen.findByTestId('wifi-network')).toHaveTextContent('Status unknown');
    });

    it('is forgotten with ?kiosk=0', () => {
      history.replaceState(null, '', '/?kiosk=1');
      render(<SettingsPanel {...base} initialSection="wifi" />).unmount();
      history.replaceState(null, '', '/?kiosk=0');
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(wifi()).not.toBeInTheDocument();
    });

    it('lists the networks in range, and joins one with its password', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const onWifiJoined = vi.fn();
      const fetchMock = kioskSays(
        { ssid: null },
        {
          networks: [
            { ssid: 'Home', bars: 4, security: 'psk' },
            { ssid: 'Old', bars: 1, security: 'unsupported' }
          ]
        }
      );
      render(<SettingsPanel {...base} initialSection="wifi" onWifiJoined={onWifiJoined} />);
      expect(await screen.findByRole('button', { name: /^Old/ })).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: /^Home/ }));
      const dialog = screen.getByRole('dialog', { name: 'Join Home' });
      const connect = within(dialog).getByRole('button', { name: 'Connect' });
      expect(connect).toBeDisabled();
      await userEvent.type(within(dialog).getByLabelText('Password'), 'secret123');
      await userEvent.click(connect);
      await waitFor(() => expect(onWifiJoined).toHaveBeenCalled());
      expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'Home', password: 'secret123', hidden: false, security: 'psk' })
      });
      expect(screen.queryByRole('dialog', { name: 'Join Home' })).not.toBeInTheDocument();
    });

    it('shows the network it is on with its address, and forgets it on a second tap', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const onWifiJoined = vi.fn();
      const fetchMock = kioskSays({ ssid: 'Home', address: 'the address' });
      render(<SettingsPanel {...base} initialSection="wifi" onWifiJoined={onWifiJoined} />);
      expect(await screen.findByText('Connected · the address')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Forget' }));
      expect(fetchMock).not.toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/forget', expect.anything());
      await userEvent.click(screen.getByRole('button', { name: 'Tap again to forget' }));
      await waitFor(() => expect(onWifiJoined).toHaveBeenCalled());
      expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/forget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'Home' })
      });
    });

    it('has nothing to forget when the kiosk is on no network', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      kioskSays({ ssid: null });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(await screen.findByTestId('wifi-network')).toHaveTextContent('Not connected');
      expect(screen.queryByRole('button', { name: 'Forget' })).not.toBeInTheDocument();
    });

    it('says when the kiosk could not forget the network', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      kioskSays({ ssid: 'Home' }, { joined: { ok: false, error: 'Could not forget the network.' } });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await userEvent.click(await screen.findByRole('button', { name: 'Forget' }));
      await userEvent.click(screen.getByRole('button', { name: 'Tap again to forget' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not forget the network.');
    });

    it("says the kiosk's reason when it could not join, and keeps the dialog open", async () => {
      history.replaceState(null, '', '/?kiosk=1');
      kioskSays(
        { ssid: null },
        {
          networks: [{ ssid: 'Home', bars: 3, security: 'psk' }],
          joined: { ok: false, error: 'Wrong password. Check it and try again.' }
        }
      );
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await userEvent.click(await screen.findByRole('button', { name: /^Home/ }));
      const dialog = screen.getByRole('dialog', { name: 'Join Home' });
      await userEvent.type(within(dialog).getByLabelText('Password'), 'wrong-one');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Wrong password. Check it and try again.');
    });

    it('joins an open network at a tap, and says why when it could not', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const onWifiJoined = vi.fn();
      const fetchMock = kioskSays({ ssid: null }, { networks: [{ ssid: 'Cafe', bars: 2, security: 'open' }] });
      const { unmount } = render(<SettingsPanel {...base} initialSection="wifi" onWifiJoined={onWifiJoined} />);
      await userEvent.click(await screen.findByRole('button', { name: /^Cafe/ }));
      await waitFor(() => expect(onWifiJoined).toHaveBeenCalled());
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:7341/wifi/connect',
        expect.objectContaining({
          body: JSON.stringify({ ssid: 'Cafe', password: '', hidden: false, security: 'open' })
        })
      );
      unmount();

      kioskSays(
        { ssid: null },
        { networks: [{ ssid: 'Cafe', bars: 2, security: 'open' }], joined: { ok: false, error: 'Could not connect.' } }
      );
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await userEvent.click(await screen.findByRole('button', { name: /^Cafe/ }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect.');
    });

    it('searches again on Refresh, and says when the kiosk does not answer', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const fetchMock = kioskSays(
        { ssid: 'Home' },
        {
          networks: [
            { ssid: 'Cafe', bars: 1, security: 'open' },
            { ssid: 'Home', bars: 4, security: 'psk' },
            { ssid: 'Neighbour', bars: 3, security: 'psk' }
          ]
        }
      );
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(await screen.findByRole('button', { name: /^Cafe/ })).toBeInTheDocument();
      // The network the kiosk is on stands at the top with its signal, not in the list, which is strongest first.
      expect(screen.queryByRole('button', { name: /Home/ })).not.toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Signal 4 of 4' })).toBeInTheDocument();
      const available = within(screen.getByRole('region', { name: 'Available networks' })).getByRole('list');
      // Typing the name of one that isn't listed comes last.
      expect(
        within(available)
          .getAllByRole('button')
          .map(button => button.textContent)
      ).toEqual(['Neighbour', 'Cafe', 'Other network']);
      fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the kiosk service.');
      expect(screen.queryByRole('button', { name: /Cafe/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Other network' })).toBeEnabled();
    });

    it('shows and hides the password, and Cancel closes the dialog without joining', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const fetchMock = kioskSays({ ssid: null }, { networks: [{ ssid: 'Home', bars: 4, security: 'psk' }] });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await userEvent.click(await screen.findByRole('button', { name: /^Home/ }));
      const dialog = screen.getByRole('dialog', { name: 'Join Home' });
      const password = within(dialog).getByLabelText('Password');
      expect(password).toHaveAttribute('type', 'password');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Show' }));
      expect(password).toHaveAttribute('type', 'text');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Hide' }));
      expect(password).toHaveAttribute('type', 'password');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog', { name: 'Join Home' })).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/connect', expect.anything());
    });

    it('says when the kiosk did not answer a join', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      kioskSays({ ssid: null }, { networks: [{ ssid: 'Home', bars: 4, security: 'psk' }], joined: { ok: false } });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      await userEvent.click(await screen.findByRole('button', { name: /^Home/ }));
      const dialog = screen.getByRole('dialog', { name: 'Join Home' });
      await userEvent.type(within(dialog).getByLabelText('Password'), 'secret123');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not reach the kiosk service.');
    });

    it('joins a hidden network by name', async () => {
      history.replaceState(null, '', '/?kiosk=1');
      const fetchMock = kioskSays({ ssid: null });
      render(<SettingsPanel {...base} initialSection="wifi" />);
      expect(await screen.findByText('No networks found.')).toBeInTheDocument();
      await userEvent.click(defined(wifi()));
      const dialog = screen.getByRole('dialog', { name: 'Other network' });
      await userEvent.type(within(dialog).getByLabelText('Network name'), 'Secret');
      await userEvent.type(within(dialog).getByLabelText('Password'), 'secret123');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          'http://127.0.0.1:7341/wifi/connect',
          expect.objectContaining({
            body: JSON.stringify({ ssid: 'Secret', password: 'secret123', hidden: true, security: 'psk' })
          })
        )
      );
    });
  });

  describe('pages on the kiosk', () => {
    beforeEach(() => {
      history.replaceState(null, '', '/?kiosk=1');
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('no kiosk')))
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      history.replaceState(null, '', '/?kiosk=0');
    });

    it('opens on Wi-Fi on a kiosk no one owns yet, with screen sleep on Screen, which changes it', async () => {
      const onScreenSleepChange = vi.fn();
      render(<SettingsPanel {...base} screenSleep={5} onScreenSleepChange={onScreenSleepChange} />);
      const nav = screen.getByRole('navigation', { name: 'Settings' });
      expect(within(nav).queryByRole('button', { name: 'General' })).not.toBeInTheDocument();
      expect(within(nav).queryByRole('button', { name: 'Countdown' })).not.toBeInTheDocument();
      expect(within(nav).getByRole('button', { name: 'Wi-Fi' })).toHaveAttribute('aria-current', 'page');
      await userEvent.click(within(nav).getByRole('button', { name: 'Screen' }));
      const choices = screen.getByRole('group', { name: 'Screen sleep' });
      expect(within(choices).getByRole('button', { name: '5 min' })).toHaveAttribute('aria-pressed', 'true');
      await userEvent.click(within(choices).getByRole('button', { name: 'Never' }));
      expect(onScreenSleepChange).toHaveBeenCalledWith(0);
    });

    it('opens each of its pages from the navigation', async () => {
      render(<SettingsPanel {...base} screenSleep={5} onScreenSleepChange={vi.fn()} />);
      const nav = screen.getByRole('navigation', { name: 'Settings' });
      const pages = ['Wi-Fi', 'Screen', 'Appearance', 'Spotify', 'About'];
      expect(
        within(nav)
          .getAllByRole('button')
          .map(button => button.textContent)
      ).toEqual(pages);
      for (const page of pages) {
        // eslint-disable-next-line no-await-in-loop -- one page after another
        await userEvent.click(within(nav).getByRole('button', { name: page }));
        expect(within(nav).getByRole('button', { name: page })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('region', { name: page })).toBeInTheDocument();
      }
    });

    it('keeps the screen settings off General once someone owns the kiosk, and shows brightness with a backlight', async () => {
      render(
        <SettingsPanel
          {...base}
          screenSleep={5}
          onScreenSleepChange={vi.fn()}
          brightness={80}
          onBrightnessChange={vi.fn()}
          deviceConfig={fixture.config as TouchscreenConfig}
          onDeviceConfigSave={vi.fn()}
        />
      );
      const nav = screen.getByRole('navigation', { name: 'Settings' });
      expect(within(nav).getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page');
      expect(screen.getByText('Time format')).toBeInTheDocument();
      expect(screen.queryByText('Screen sleep')).not.toBeInTheDocument();
      await userEvent.click(within(nav).getByRole('button', { name: 'Screen' }));
      expect(screen.getByRole('slider', { name: 'Brightness' })).toHaveValue('80');
      expect(screen.getByRole('group', { name: 'Screen sleep' })).toBeInTheDocument();
      expect(screen.queryByText('Time format')).not.toBeInTheDocument();
    });

    it('offers the colour and Dynamic on the Appearance page, and no theme choice', () => {
      render(
        <SettingsPanel
          {...base}
          themeColour="navy"
          onThemeColourChange={vi.fn()}
          initialSection="appearance"
          dynamicColour
          onDynamicColourChange={vi.fn()}
        />
      );
      expect(screen.getByRole('button', { name: 'Navy' })).toBeEnabled();
      expect(screen.getByRole('switch', { name: 'Dynamic' })).toBeChecked();
      expect(screen.queryByRole('group', { name: 'Theme' })).not.toBeInTheDocument();
    });
  });

  describe('people', () => {
    const person = (spotifyId: string, active = false, signedIn = true) => ({
      spotifyId,
      name: spotifyId,
      imageUrl: '',
      active,
      signedIn
    });

    beforeEach(() => history.replaceState(null, '', '/?kiosk=0'));

    const faces = () => within(screen.getByRole('list', { name: 'People' })).getAllByRole('listitem');
    const face = (name: string) => {
      const list = screen.getByRole('list', { name: 'People' });
      const named = new RegExp(name);
      return within(list).getByRole('button', { name: named });
    };

    it('lists everyone signed in as faces, with the active person marked and chosen first', () => {
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true), person('Friend')]);
      render(<SettingsPanel {...base} initialSection="spotify" />);
      expect(faces().map(row => row.textContent)).toEqual(['Nikolai', 'Friend', 'Add']);
      const playing = defined(faces()[0]);
      expect(playing).toHaveAttribute('aria-current', 'true');
      expect(within(playing).getByLabelText('Active')).toBeInTheDocument();
      expect(face('Nikolai')).toHaveAttribute('aria-pressed', 'true');
      expect(face('Friend')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('group', { name: 'Nikolai' })).toHaveTextContent('NikolaiConnectedRemove');
    });

    it('shows where each login stands once Spotify answers, and offers signing in again where it does not work', async () => {
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true), person('Friend'), person('Guest', false, false)]);
      const answers: Record<string, string> = { Nikolai: 'connected', Friend: 'refused', Guest: 'unknown' };
      auth.checkPerson.mockImplementation((spotifyId: string) => Promise.resolve(answers[spotifyId]));
      render(<SettingsPanel {...base} initialSection="spotify" />);
      expect(screen.getByRole('group', { name: 'Nikolai' })).toHaveTextContent('NikolaiConnectedRemove');
      await userEvent.click(face('Friend'));
      expect(face('Friend')).toHaveAttribute('aria-pressed', 'true');
      const friend = screen.getByRole('group', { name: 'Friend' });
      await waitFor(() => expect(friend).toHaveTextContent('FriendNot allowedSign inRemove'));
      // Spotify could not be asked: what the kiosk knows stands.
      await userEvent.click(face('Guest'));
      expect(screen.getByRole('group', { name: 'Guest' })).toHaveTextContent('GuestExpiredSign inRemove');
      await userEvent.click(face('Friend'));
      await userEvent.click(
        within(screen.getByRole('group', { name: 'Friend' })).getByRole('button', { name: 'Sign in' })
      );
      expect(wizard()).toHaveAttribute('data-kind', 'sign-in');
      expect(wizard()).toHaveAttribute('data-person', 'Friend');
    });

    it('removes a person on the second tap, and reloads only when the active person changes', async () => {
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true), person('Friend')]);
      auth.removePerson.mockReturnValue('kept');
      render(<SettingsPanel {...base} initialSection="spotify" />);
      await userEvent.click(face('Friend'));
      const friend = screen.getByRole('group', { name: 'Friend' });
      await userEvent.click(within(friend).getByRole('button', { name: 'Remove' }));
      expect(auth.removePerson).not.toHaveBeenCalled();
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true)]);
      await userEvent.click(within(friend).getByRole('button', { name: 'Tap again to remove' }));
      expect(auth.removePerson).toHaveBeenCalledWith('Friend');
      expect(faces().map(row => row.textContent)).toEqual(['Nikolai', 'Add']);
      expect(screen.getByRole('group', { name: 'Nikolai' })).toBeInTheDocument();
      expect(base.onReload).not.toHaveBeenCalled();
    });

    it('reloads after removing the active person', async () => {
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true), person('Friend')]);
      auth.removePerson.mockReturnValue('switched');
      render(<SettingsPanel {...base} initialSection="spotify" />);
      const nikolai = within(screen.getByRole('group', { name: 'Nikolai' }));
      await userEvent.click(nikolai.getByRole('button', { name: 'Remove' }));
      await userEvent.click(nikolai.getByRole('button', { name: 'Tap again to remove' }));
      expect(auth.removePerson).toHaveBeenCalledWith('Nikolai');
      expect(base.onReload).toHaveBeenCalled();
    });

    it('adds a person in a wizard of their own, reloading once they are added, and offers no more than five', async () => {
      auth.peopleOnKiosk.mockReturnValue([person('Nikolai', true)]);
      const { unmount } = render(<SettingsPanel {...base} initialSection="spotify" />);
      await userEvent.click(screen.getByRole('button', { name: 'Add person' }));
      expect(wizard()).toHaveAttribute('data-kind', 'add');
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(wizard()).not.toBeInTheDocument();
      expect(base.onReload).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Add person' }));
      await userEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(base.onReload).toHaveBeenCalledOnce();
      unmount();
      auth.peopleOnKiosk.mockReturnValue(['a', 'b', 'c', 'd', 'e'].map(id => person(id, id === 'a')));
      render(<SettingsPanel {...base} initialSection="spotify" />);
      expect(screen.getByRole('button', { name: 'Add person' })).toBeDisabled();
    });
  });

  it('offers no sign out of everyone: removing the last person signs out', async () => {
    history.replaceState(null, '', '/?kiosk=0');
    auth.peopleOnKiosk.mockReturnValue([{ spotifyId: 'a', name: 'a', imageUrl: '', active: true, signedIn: true }]);
    auth.removePerson.mockReturnValue('signed-out');
    render(<SettingsPanel {...base} initialSection="spotify" />);
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await userEvent.click(screen.getByRole('button', { name: 'Tap again to remove' }));
    await waitFor(() => expect(base.onReload).toHaveBeenCalled());
  });

  it('has no playback destination setting', () => {
    render(<SettingsPanel {...base} />);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByText(/Playback destination/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply and reload' })).not.toBeInTheDocument();
  });

  it('keeps developer-facing wording out of the screen', () => {
    render(<SettingsPanel {...base} />);
    expect(document.body).not.toHaveTextContent(/HTTPS|encrypted media|Premium/i);
  });

  it("offers the Countdown page and its card only with an owned kiosk's config", async () => {
    history.replaceState(null, '', '/?kiosk=0');
    const { rerender } = render(<SettingsPanel {...base} />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryByRole('button', { name: 'Countdown' })).not.toBeInTheDocument();

    rerender(
      <SettingsPanel {...base} deviceConfig={fixture.config as TouchscreenConfig} onDeviceConfigSave={vi.fn()} />
    );
    expect(
      within(nav)
        .getAllByRole('button')
        .map(button => button.textContent)
    ).toEqual(['General', 'Countdown', 'Appearance', 'Spotify', 'Notices', 'About']);
    await userEvent.click(within(nav).getByRole('button', { name: 'Countdown' }));
    expect(screen.getByRole('region', { name: 'Countdown' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a station or stop' })).toBeInTheDocument();
  });

  it("saves each of the Notices page's parcel controls to the server as the whole of the parcels", async () => {
    history.replaceState(null, '', '/?kiosk=0');
    const onDeviceConfigSave = vi.fn();
    const config = fixture.config as TouchscreenConfig;
    const { rerender } = render(
      <SettingsPanel {...base} deviceConfig={config} onDeviceConfigSave={onDeviceConfigSave} />
    );
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Notices' })
    );

    const notices = screen.getByRole('switch', { name: 'Parcels' });
    const arriving = within(screen.getByRole('group', { name: 'Arriving by' }));
    const kept = within(screen.getByRole('group', { name: 'Delivered ones stay' }));
    expect(notices).not.toBeChecked();
    expect(arriving.getByRole('button', { name: 'Any day' })).toHaveAttribute('aria-pressed', 'true');
    expect(kept.getByRole('button', { name: '4 hours' })).toHaveAttribute('aria-pressed', 'true');
    expect(arriving.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Today',
      'Tomorrow',
      'Day after',
      'Any day'
    ]);
    expect(kept.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Not kept',
      '1 hour',
      '4 hours',
      'A day'
    ]);

    await userEvent.click(notices);
    expect(onDeviceConfigSave).toHaveBeenLastCalledWith('parcels', { enabled: true, days_ahead: null, kept_hours: 4 });
    await userEvent.click(arriving.getByRole('button', { name: 'Tomorrow' }));
    expect(onDeviceConfigSave).toHaveBeenLastCalledWith('parcels', { enabled: false, days_ahead: 1, kept_hours: 4 });
    await userEvent.click(kept.getByRole('button', { name: 'Not kept' }));
    expect(onDeviceConfigSave).toHaveBeenLastCalledWith('parcels', { enabled: false, days_ahead: null, kept_hours: 0 });
    expect(onDeviceConfigSave).toHaveBeenCalledTimes(3);

    // Once the server has them, the page shows them.
    rerender(
      <SettingsPanel
        {...base}
        deviceConfig={{ ...config, parcels: { enabled: true, days_ahead: 1, kept_hours: 24 } }}
        onDeviceConfigSave={onDeviceConfigSave}
      />
    );
    expect(arriving.getByRole('button', { name: 'Tomorrow' })).toHaveAttribute('aria-pressed', 'true');
    expect(kept.getByRole('button', { name: 'A day' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('saves how soon the notice board mentions a bank holiday from the Notices page', async () => {
    const onDeviceConfigSave = vi.fn();
    const config = fixture.config as TouchscreenConfig;
    const { rerender } = render(
      <SettingsPanel {...base} initialSection="notices" deviceConfig={config} onDeviceConfigSave={onDeviceConfigSave} />
    );
    const holidays = within(screen.getByRole('group', { name: 'Bank holidays' }));
    expect(holidays.getAllByRole('button').map(button => button.textContent)).toEqual([
      '2 days before',
      '4 days before',
      '1 week before',
      '2 weeks before'
    ]);
    expect(holidays.getByRole('button', { name: '4 days before' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(holidays.getByRole('button', { name: '2 weeks before' }));
    expect(onDeviceConfigSave).toHaveBeenCalledExactlyOnceWith('holidays', { days_ahead: 14 });

    // A config from before the setting mentions them a week ahead.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out, as a config from before it has none
    const { holidays: _, ...older } = config;
    rerender(
      <SettingsPanel {...base} initialSection="notices" deviceConfig={older} onDeviceConfigSave={onDeviceConfigSave} />
    );
    expect(holidays.getByRole('button', { name: '1 week before' })).toHaveAttribute('aria-pressed', 'true');
  });

  it("says how to set Parcel up while the owner's account has no key, and has the settings once it does", async () => {
    vi.spyOn(deviceServer, 'serverClient').mockReturnValue({ baseUrl: 'https://countdown.build', secret: 'a-secret' });
    const fetchAccount = vi
      .spyOn(deviceAccount, 'fetchDeviceAccount')
      .mockResolvedValue({ parcel: { linked: false }, spotify: { linked: true }, nrk: { linked: false } });
    const onShow = vi.fn();
    const props = {
      ...base,
      initialSection: 'notices',
      deviceConfig: fixture.config as TouchscreenConfig,
      onDeviceConfigSave: vi.fn(),
      onShow
    } as const;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<SettingsPanel {...props} />);
      // Neither page until the server has said which.
      expect(screen.queryByRole('switch', { name: 'Parcels' })).not.toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Set up Parcel' })).toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: 'Parcels' })).not.toBeInTheDocument();
      expect(onShow).toHaveBeenCalledOnce();

      // The key is pasted on the phone: the settings come up, and the config is read again.
      fetchAccount.mockResolvedValue({ parcel: { linked: true }, spotify: { linked: true }, nrk: { linked: false } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARCEL_LINK_POLL_MS);
      });
      expect(screen.getByRole('switch', { name: 'Parcels' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Set up Parcel' })).not.toBeInTheDocument();
      expect(onShow).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('turns parcels on from a config from before parcels, which has them off', async () => {
    const onDeviceConfigSave = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out, as a config from before parcels has them
    const { parcels, ...config } = fixture.config as TouchscreenConfig;
    render(
      <SettingsPanel
        {...base}
        initialSection="notices"
        deviceConfig={config as TouchscreenConfig}
        onDeviceConfigSave={onDeviceConfigSave}
      />
    );
    const notices = screen.getByRole('switch', { name: 'Parcels' });
    expect(notices).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Any day' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '4 hours' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(notices);
    expect(onDeviceConfigSave).toHaveBeenCalledExactlyOnceWith('parcels', { enabled: true });
  });

  it('saves the time format from the General page, which shows with an owned kiosk only off the kiosk', async () => {
    history.replaceState(null, '', '/?kiosk=0');
    const onDeviceConfigSave = vi.fn();
    const { rerender } = render(<SettingsPanel {...base} />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryByRole('button', { name: 'General' })).not.toBeInTheDocument();

    rerender(
      <SettingsPanel
        {...base}
        deviceConfig={fixture.config as TouchscreenConfig}
        onDeviceConfigSave={onDeviceConfigSave}
      />
    );
    await userEvent.click(within(nav).getByRole('button', { name: 'General' }));
    expect(screen.getByRole('region', { name: 'Location' })).toBeInTheDocument();
    expect(screen.getByText('Postcode')).toBeInTheDocument();
    expect(screen.queryByText('Screen sleep')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '24-hour' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: '12-hour' }));
    expect(onDeviceConfigSave).toHaveBeenCalledExactlyOnceWith('clock_format', '12h');
  });

  it('saves the lyrics look to the server once someone owns the kiosk, and on the tablet before that', async () => {
    const onDeviceConfigSave = vi.fn();
    const { rerender } = render(<SettingsPanel {...base} initialSection="appearance" />);
    expect(screen.getByRole('region', { name: 'Synced lyrics' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Right' }));
    expect(getLyricsStyle()).toEqual({ size: 'medium', align: 'right' });
    expect(screen.getByRole('button', { name: 'Right' })).toHaveAttribute('aria-pressed', 'true');

    rerender(
      <SettingsPanel
        {...base}
        initialSection="appearance"
        deviceConfig={fixture.config as TouchscreenConfig}
        onDeviceConfigSave={onDeviceConfigSave}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Extra large' }));
    expect(onDeviceConfigSave).toHaveBeenCalledExactlyOnceWith('lyrics', { size: 'x-large', align: 'right' });
    // The look changes once the config does, which the kiosk then applies.
    expect(getLyricsStyle()).toEqual({ size: 'medium', align: 'right' });
    act(() => setLyricsStyle(DEFAULT_LYRICS_STYLE));
  });

  it('shows the save status over the page, which has no heading of its own', () => {
    history.replaceState(null, '', '/?kiosk=0');
    const { rerender } = render(<SettingsPanel {...base} initialSection="appearance" />);
    expect(screen.queryByRole('heading', { name: 'Appearance' })).not.toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    rerender(<SettingsPanel {...base} initialSection="appearance" saveStatus="saved" />);
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });
});
