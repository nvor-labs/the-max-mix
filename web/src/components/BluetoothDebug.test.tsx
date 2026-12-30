import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { pairPhone, parseBluetoothReport, readBluetoothReport } from '../utils/bluetoothMonitor';
import BluetoothDebug from './BluetoothDebug';
import { useBluetoothReport } from './debug/useBluetoothReport';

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

/** The section with the report it draws, as the console reads it. */
function Section() {
  return <BluetoothDebug {...useBluetoothReport(true)} />;
}

describe('BluetoothDebug', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the Pi’s adapter, phones and devices', async () => {
    fetchMock.mockImplementation(() => json(REPORT));
    render(<Section />);
    expect(await screen.findAllByText('Nikolai’s iPhone')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:7341/bluetooth/monitor', expect.anything());
    expect(screen.getByText('Unpaired nearby').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('State').nextSibling).toHaveTextContent('On, scanning, pairable');
    expect(screen.getByText('Pairing').nextSibling).toHaveTextContent('Looking for phones, 95 s left');
    const device = within(screen.getByRole('table', { name: 'Paired devices' })).getByRole('row');
    expect(device).toHaveTextContent('phone AA:BB:CC:DD:EE:01 public');
    expect(device).toHaveTextContent(/Here\. Paired, bonded-61 dBm, 1[12] s ago/);
  });

  it('says a saved phone that is no longer paired is so', async () => {
    fetchMock.mockImplementation(() => json({ ...REPORT, devices: [] }));
    render(<Section />);
    const phone = await screen.findByText('Nikolai’s iPhone');
    expect(phone.nextSibling).toHaveTextContent('Here, not paired');
    expect(screen.getByText('No paired devices.')).toBeInTheDocument();
  });

  it('says why when the Pi has no Bluetooth', async () => {
    fetchMock.mockImplementation(() => json({ error: 'Bluetooth is not available on this device.' }, 503));
    render(<Section />);
    expect(await screen.findByText('Bluetooth is not available on this device.')).toBeInTheDocument();
  });

  it('scans, forgets a device, and pairs a phone it found or stops looking', async () => {
    fetchMock.mockImplementation((_url, init) =>
      init?.method === 'POST' ? Promise.resolve(new Response(null, { status: 204 })) : json(REPORT)
    );
    render(<Section />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scan for 30 s' }));
    expect(audio.scanBluetoothSpeakers).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Forget Nikolai’s iPhone' }));
    expect(audio.forgetBluetoothSpeaker).toHaveBeenCalledWith('AA:BB:CC:DD:EE:01');
    fireEvent.click(screen.getByRole('button', { name: 'Pair Anna’s iPhone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop pairing' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => (typeof url === 'string' ? url : ''))).toEqual(
        expect.arrayContaining([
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
    render(<Section />);
    expect(await screen.findByText('Paired iPhone (4F:00)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Scan for 30 s' }));
    expect(await screen.findByText('Scan failed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair a phone' }));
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
    render(<Section />);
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
