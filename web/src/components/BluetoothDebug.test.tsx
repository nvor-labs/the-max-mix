import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { pairPhone, parseBluetoothReport, readBluetoothReport } from '../utils/bluetoothMonitor';
import BluetoothDebug from './BluetoothDebug';

const audio = vi.hoisted(() => ({
  scanBluetoothSpeakers: vi.fn(() => Promise.resolve([])),
  forgetBluetoothSpeaker: vi.fn(() => Promise.resolve())
}));
vi.mock('../audio/bluetooth', () => audio);

const NOW = Date.now();
const REPORT = {
  adapter: {
    address: 'B8:27:EB:00:00:00',
    name: 'the-max-mix',
    powered: true,
    discoverable: false,
    pairable: true,
    discovering: true
  },
  devices: [
    {
      address: 'AA:BB:CC:DD:EE:01',
      name: 'Nikolai’s iPhone',
      addressType: 'public',
      icon: 'phone',
      paired: true,
      bonded: true,
      trusted: false,
      connected: false,
      rssi: -61,
      lastSeen: NOW - 12_000
    }
  ],
  nearby: 4,
  pairing: { state: 'scanning', secondsLeft: 95, nearby: [{ address: '1C:3C:78:F2:61:1D', name: 'Anna’s iPhone' }] },
  phones: [{ address: 'AA:BB:CC:DD:EE:01', name: 'Nikolai’s iPhone', isHere: true, lastSeen: NOW - 12_000 }],
  verbose: false,
  log: [
    { id: 1, time: NOW - 20_000, message: 'Watching B8:27:EB:00:00:00: powered on, 1 paired' },
    { id: 2, time: NOW - 12_000, message: 'Heard Nikolai’s iPhone (AA:BB:CC:DD:EE:01), -61 dBm' }
  ]
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status, headers: { 'Content-Type': 'application/json' } }));

describe('BluetoothDebug', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the Pi’s adapter, devices and log', async () => {
    fetchMock.mockImplementation(() => json(REPORT));
    render(<BluetoothDebug />);
    expect(await screen.findAllByText('Nikolai’s iPhone')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/bluetooth/monitor', expect.anything());
    expect(screen.getByText('Unpaired nearby').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('Scanning').nextSibling).toHaveTextContent('Yes');
    expect(screen.getByText('Pairing').nextSibling).toHaveTextContent('Looking for phones, 95 s left');
    expect(screen.getAllByText('Nikolai’s iPhone')[0]?.nextSibling).toHaveTextContent('Here');
    expect(screen.getByText('-61 dBm')).toBeInTheDocument();
    expect(screen.getByText('Paired, bonded')).toBeInTheDocument();
    expect(screen.getByText(/^1[12] s ago$/)).toBeInTheDocument();
    const lines = screen.getByRole('list', { name: 'Bluetooth log, newest first' });
    expect(lines.firstChild).toHaveTextContent('Heard Nikolai’s iPhone');
  });

  it('says why when the Pi has no Bluetooth', async () => {
    fetchMock.mockImplementation(() => json({ error: 'Bluetooth is not available on this device.' }, 503));
    render(<BluetoothDebug />);
    expect(await screen.findByText('Bluetooth is not available on this device.')).toBeInTheDocument();
  });

  it('switches logging of unpaired devices, scans, forgets a device and pairs', async () => {
    fetchMock.mockImplementation((_url, init) =>
      init?.method === 'POST' ? Promise.resolve(new Response(null, { status: 204 })) : json(REPORT)
    );
    render(<BluetoothDebug />);
    const verbose = await screen.findByRole('checkbox', { name: 'Log unpaired devices' });
    fireEvent.click(verbose);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:7341/bluetooth/monitor',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ verbose: true }) })
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Scan for 30 s' }));
    expect(audio.scanBluetoothSpeakers).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Forget Nikolai’s iPhone' }));
    expect(audio.forgetBluetoothSpeaker).toHaveBeenCalledWith('AA:BB:CC:DD:EE:01');
    fireEvent.click(screen.getByRole('button', { name: 'Pair my phone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pair Anna’s iPhone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop pairing' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => (typeof url === 'string' ? url : ''))).toEqual(
        expect.arrayContaining([
          'http://127.0.0.1:7341/bluetooth/pair-phone',
          'http://127.0.0.1:7341/bluetooth/pair-phone/pick',
          'http://127.0.0.1:7341/bluetooth/pair-phone/stop'
        ])
      )
    );
  });

  it('shows a paired phone, a scan failure and a refused pairing', async () => {
    fetchMock.mockImplementation((_url, init) =>
      init?.method === 'POST'
        ? json({ error: 'Bluetooth is not available, so no phone can pair.' }, 503)
        : json({ ...REPORT, pairing: { state: 'paired', phone: { name: 'iPhone', address: '4F:00', pairedAt: 1 } } })
    );
    audio.scanBluetoothSpeakers.mockImplementationOnce(() => Promise.reject(new Error('Scan failed.')));
    render(<BluetoothDebug />);
    expect(await screen.findByText('Paired iPhone (4F:00)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Scan for 30 s' }));
    expect(await screen.findByText('Scan failed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair my phone' }));
    expect(await screen.findByText('Bluetooth is not available, so no phone can pair.')).toBeInTheDocument();
  });

  it.each([
    [{ state: 'failed', error: 'No phone paired within 2 minutes.' }, 'No phone paired within 2 minutes.'],
    [{ state: 'pairing', name: 'Anna’s iPhone', code: 287_389 }, 'Pairing Anna’s iPhone, code 287389'],
    [
      { state: 'pairing', name: 'Anna’s iPhone', code: 287_389, isConfirmed: true },
      'Pairing Anna’s iPhone, code confirmed'
    ],
    [{ state: 'idle' }, 'Not pairing']
  ])('shows pairing %o as %s', async (pairing, shown) => {
    fetchMock.mockImplementation(() => json({ ...REPORT, pairing }));
    render(<BluetoothDebug />);
    expect(await screen.findByText(shown)).toBeInTheDocument();
  });

  it('says when the kiosk does not answer', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(readBluetoothReport()).rejects.toThrow('The kiosk’s server did not answer: Failed to fetch');
  });

  it('says the kiosk refused pairing when it gives no reason', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response('nope', { status: 500 })));
    await expect(pairPhone(false)).rejects.toThrow('The kiosk refused that (500).');
  });

  it('reads an answer with missing or odd fields as empty', () => {
    expect(
      parseBluetoothReport({ devices: [{}], phones: [7], log: [{ id: 1, time: 'x', message: 'y' }], nearby: 'many' })
    ).toEqual({
      adapter: null,
      pairing: { state: 'idle' },
      phones: [{ address: '', name: '', isHere: false }],
      presenceChecking: false,
      devices: [
        {
          address: '',
          name: '',
          addressType: '',
          icon: '',
          paired: false,
          bonded: false,
          trusted: false,
          connected: false,
          rssi: null,
          lastSeen: null
        }
      ],
      nearby: 0,
      verbose: false,
      log: []
    });
  });
});

describe('parseBluetoothReport pairing', () => {
  it('reads each pairing state', () => {
    const pairing = (value: unknown) => parseBluetoothReport({ pairing: value }).pairing;
    expect(pairing({ state: 'paired', phone: { name: 'iPhone', address: 'A', pairedAt: 1 } })).toEqual({
      state: 'paired',
      name: 'iPhone',
      address: 'A'
    });
    expect(pairing({ state: 'failed', error: 'No phone paired within 2 minutes.' })).toEqual({
      state: 'failed',
      error: 'No phone paired within 2 minutes.'
    });
    expect(pairing({ state: 'odd' })).toEqual({ state: 'idle' });
  });
});
