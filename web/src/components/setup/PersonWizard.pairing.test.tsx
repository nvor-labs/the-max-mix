import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '../../test/user';
import type { PersonOnKiosk } from '../../spotify/auth';
import PersonWizard from './PersonWizard';

// Pairing a phone through the wizard's Presence chapter, with the Pi's pairing (utils/bluetoothMonitor.ts) faked: what
// the kiosk shows as the Pi looks, pairs and fails, and that the phone is linked to the person once paired.
const links = vi.hoisted(() => ({ setPersonPhone: vi.fn() }));
const monitor = vi.hoisted(() => ({ readBluetoothReport: vi.fn(), pairPhone: vi.fn(), pickPhone: vi.fn() }));
vi.mock('../../utils/phoneLinks', () => links);
vi.mock('../../utils/bluetoothMonitor', () => monitor);
vi.mock('../../hooks/useSoloistKeyStatus', () => ({ useSoloistKeyStatus: () => null }));

const flush = () => act(() => vi.advanceTimersByTimeAsync(1500));
const PHONE = { address: '1C:3C:78:F2:61:1D', name: 'Anna’s iPhone' };
const TV = { address: 'AA:BB:CC:DD:EE:05', name: 'Living room TV' };
const ANNA: PersonOnKiosk = {
  spotifyId: 'anna',
  name: 'Anna',
  imageUrl: '',
  phoneAddress: '',
  active: true,
  signedIn: true
};
const scanning = (nearby: { address: string; name: string }[]) => ({
  pairing: { state: 'scanning', secondsLeft: 100, nearby }
});

/** Opens the wizard to pair Anna's phone and OKs what to do on the phone, so the Pi starts looking. */
async function startPairing(onDone = vi.fn()) {
  const view = render(<PersonWizard task={{ kind: 'pair', person: ANNA }} onClose={vi.fn()} onDone={onDone} />);
  await userEvent.click(screen.getByRole('button', { name: 'OK' }));
  return view;
}

describe('PersonWizard, pairing a phone with the Pi', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    monitor.pairPhone.mockResolvedValue(undefined);
    monitor.pickPhone.mockResolvedValue(undefined);
    monitor.readBluetoothReport.mockResolvedValue(scanning([]));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('only starts looking once they tap OK', async () => {
    render(<PersonWizard task={{ kind: 'pair', person: ANNA }} onClose={vi.fn()} onDone={vi.fn()} />);
    await flush();
    expect(monitor.pairPhone).not.toHaveBeenCalled();
    expect(monitor.readBluetoothReport).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(monitor.pairPhone).toHaveBeenCalledWith(true);
    expect(screen.getByRole('list', { name: 'Nearby' })).toBeInTheDocument();
  });

  it('lists what the Pi hears, pairs with the phone tapped, shows the code and links the phone to the person', async () => {
    const onDone = vi.fn();
    await startPairing(onDone);
    const nearby = screen.getByRole('list', { name: 'Nearby' });
    await flush();
    expect(within(nearby).queryAllByRole('listitem')).toHaveLength(0);

    monitor.readBluetoothReport.mockResolvedValue(scanning([PHONE, TV]));
    await flush();
    expect(
      within(nearby)
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual([PHONE.name, TV.name]);

    monitor.readBluetoothReport.mockResolvedValue({
      pairing: { state: 'pairing', name: PHONE.name, code: null, isConfirmed: false }
    });
    await userEvent.click(screen.getByRole('button', { name: PHONE.name }));
    expect(monitor.pickPhone).toHaveBeenCalledWith(PHONE.address);
    await flush();
    expect(screen.getByText('Approve pairing request on')).toBeVisible();
    // The six boxes are there before the code is, empty.
    const boxes = screen.getByRole('group', { name: 'Waiting for the code' });
    expect(boxes.children).toHaveLength(6);
    expect(boxes).toHaveTextContent('');

    monitor.readBluetoothReport.mockResolvedValue({
      pairing: { state: 'pairing', name: PHONE.name, code: 287_389, isConfirmed: false }
    });
    await flush();
    expect(screen.getByRole('group', { name: '287389' })).toHaveTextContent('287389');

    monitor.readBluetoothReport.mockResolvedValue({
      pairing: { state: 'pairing', name: PHONE.name, code: 287_389, isConfirmed: true }
    });
    await flush();
    expect(screen.queryByRole('group', { name: '287389' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Pairing' })).toBeInTheDocument();
    // Out of sight, but keeping its place, so that nothing moves.
    expect(screen.getByText('Approve pairing request on')).toHaveClass('invisible');

    monitor.readBluetoothReport.mockResolvedValue({ pairing: { state: 'paired', ...PHONE } });
    await flush();
    expect(links.setPersonPhone).toHaveBeenCalledWith('anna', PHONE.address);
    expect(screen.getByText('Anna’s phone is paired')).toBeInTheDocument();
    const polls = monitor.readBluetoothReport.mock.calls.length;
    await flush();
    expect(monitor.readBluetoothReport).toHaveBeenCalledTimes(polls);
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalled();
  });

  it('stops the Pi looking when it is closed', async () => {
    const onDone = vi.fn();
    const { unmount } = await startPairing(onDone);
    await flush();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDone).toHaveBeenCalled();
    unmount();
    expect(monitor.pairPhone).toHaveBeenLastCalledWith(false);
    expect(links.setPersonPhone).not.toHaveBeenCalled();
  });

  it('says why pairing failed, and tries again', async () => {
    monitor.readBluetoothReport.mockResolvedValue({ pairing: { state: 'failed', error: 'The phone did not pair.' } });
    await startPairing();
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('The phone did not pair.');
    monitor.readBluetoothReport.mockResolvedValue(scanning([]));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(monitor.pairPhone).toHaveBeenCalledTimes(2);
  });

  it('says why a tapped phone could not be paired', async () => {
    monitor.readBluetoothReport.mockResolvedValue(scanning([PHONE]));
    monitor.pickPhone.mockRejectedValue(new Error('That phone is no longer nearby.'));
    await startPairing();
    await flush();
    await userEvent.click(screen.getByRole('button', { name: PHONE.name }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That phone is no longer nearby.');
  });

  it('says so when the Pi cannot start looking', async () => {
    monitor.pairPhone.mockRejectedValue(new Error('Bluetooth is off'));
    await startPairing();
    expect(await screen.findByRole('alert')).toHaveTextContent('Bluetooth is off');
    await flush();
    expect(monitor.readBluetoothReport).not.toHaveBeenCalled();
  });
});
