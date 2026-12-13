import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  currentWifi,
  factoryReset,
  finishKioskSetup,
  kioskSetupDoneFor,
  getDismissedOffer,
  isKiosk,
  isRelease,
  piVersion,
  rebootPi,
  restartKiosk,
  setDismissedOffer
} from './kiosk';

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- a made-up address of the Pi on a home network
const PI_ADDRESS = '192.168.1.42';

function visit(search: string) {
  history.replaceState(null, '', `/${search}`);
}

describe('isKiosk', () => {
  beforeEach(() => {
    localStorage.clear();
    visit('');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is off by default', () => {
    expect(isKiosk()).toBe(false);
  });

  it('turns on with ?kiosk=1 and is remembered without the query', () => {
    visit('?kiosk=1');
    expect(isKiosk()).toBe(true);
    visit('');
    expect(isKiosk()).toBe(true);
  });

  it('is forgotten with ?kiosk=0', () => {
    visit('?kiosk=1');
    isKiosk();
    visit('?kiosk=0');
    expect(isKiosk()).toBe(false);
    visit('');
    expect(isKiosk()).toBe(false);
  });

  it('ignores other values', () => {
    visit('?kiosk=yes');
    expect(isKiosk()).toBe(false);
    expect(localStorage.getItem('maxmix.kiosk')).toBeNull();
  });

  it('copes with unavailable storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      }
    });
    expect(isKiosk()).toBe(false);
    visit('?kiosk=1');
    expect(isKiosk()).toBe(true);
    visit('?kiosk=0');
    expect(isKiosk()).toBe(false);
  });
});

describe('piVersion', () => {
  beforeEach(() => {
    localStorage.clear();
    visit('');
  });

  it('is unknown by default', () => {
    expect(piVersion()).toBeNull();
  });

  it('reads the kiosk address and remembers it without the query', () => {
    visit('?kiosk=1&pi_ref=v1.12.0&pi_commit=5a39e9a');
    expect(piVersion()).toEqual({ ref: 'v1.12.0', commit: '5a39e9a' });
    visit('?code=abc');
    expect(piVersion()).toEqual({ ref: 'v1.12.0', commit: '5a39e9a' });
  });

  it('is forgotten by a kiosk address without it', () => {
    visit('?kiosk=1&pi_ref=v1.12.0&pi_commit=5a39e9a');
    piVersion();
    visit('?kiosk=1');
    expect(piVersion()).toBeNull();
    visit('');
    expect(piVersion()).toBeNull();
  });

  it('rejects values that are not a ref and a commit', () => {
    for (const query of ['pi_ref=stable&pi_commit=xyz1234', 'pi_ref=a b&pi_commit=5a39e9a', 'pi_ref=stable']) {
      visit(`?kiosk=1&${query}`);
      expect(piVersion()).toBeNull();
    }
  });

  it('ignores the parameters without ?kiosk=1', () => {
    visit('?pi_ref=v1.12.0&pi_commit=5a39e9a');
    expect(piVersion()).toBeNull();
  });
});

describe('the dismissed restart offer', () => {
  beforeEach(() => localStorage.clear());

  it('is remembered by when the offer was made', () => {
    expect(getDismissedOffer()).toBeNull();
    setDismissedOffer(1_700_000_000_000);
    expect(getDismissedOffer()).toBe(1_700_000_000_000);
    localStorage.setItem('maxmix.updateOfferDismissed', 'soon');
    expect(getDismissedOffer()).toBeNull();
  });
});

describe('restart and reboot', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ask the kiosk service', () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    restartKiosk();
    rebootPi();
    factoryReset();
    expect(fetchMock.mock.calls).toEqual([
      ['http://127.0.0.1:7341/power/restart', { method: 'POST' }],
      ['http://127.0.0.1:7341/power/reboot', { method: 'POST' }],
      ['http://127.0.0.1:7341/power/reset', { method: 'POST' }]
    ]);
  });
});

describe('finishKioskSetup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks the kiosk to finish the setup with the time zone, or none', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await finishKioskSetup('America/New_York', 'device-1')).toBe(true);
    expect(await finishKioskSetup(null, null)).toBe(true);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
      [
        'http://127.0.0.1:7341/setup/finish',
        'POST',
        JSON.stringify({ timezone: 'America/New_York', deviceId: 'device-1' })
      ],
      ['http://127.0.0.1:7341/setup/finish', 'POST', '{}']
    ]);
  });

  it('says no when the kiosk refuses or does not answer, as off the Pi', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 422 })));
    expect(await finishKioskSetup('Mars/Olympus_Mons', null)).toBe(false);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await finishKioskSetup(null, null)).toBe(false);
  });
});

describe('kioskSetupDoneFor', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names the device the kiosk has as finished', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ deviceId: 'device-1' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await kioskSetupDoneFor()).toBe('device-1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:7341/setup');
  });

  it('names none when none finished, or the kiosk does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ deviceId: null })));
    expect(await kioskSetupDoneFor()).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    expect(await kioskSetupDoneFor()).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await kioskSetupDoneFor()).toBeNull();
  });
});

describe('isRelease', () => {
  it('tells release tags from branches', () => {
    expect(isRelease('v1.12.0')).toBe(true);
    expect(isRelease('stable')).toBe(false);
    expect(isRelease('main')).toBe(false);
    expect(isRelease('v')).toBe(false);
  });
});

describe('currentWifi', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks the kiosk which network it is on, and its address there', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ssid: 'Home', address: PI_ADDRESS }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(currentWifi()).resolves.toEqual({ ssid: 'Home', address: PI_ADDRESS });
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/wifi/status', { signal: null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ssid: null, address: null })));
    await expect(currentWifi()).resolves.toEqual({ ssid: null, address: null });
  });

  it('has no address from an older kiosk service, which says only the network', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ssid: 'Home' })));
    await expect(currentWifi()).resolves.toEqual({ ssid: 'Home', address: null });
  });

  it('is undefined when the kiosk does not say', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(currentWifi()).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(currentWifi()).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ssid: 7 })));
    await expect(currentWifi()).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('no kiosk')));
    await expect(currentWifi()).resolves.toBeUndefined();
  });
});
