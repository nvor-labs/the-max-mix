import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '../test/user';
import PersonSwitcher from './PersonSwitcher';

const auth = vi.hoisted(() => ({ peopleOnKiosk: vi.fn(), PEOPLE_LIMIT: 5 }));
const monitor = vi.hoisted(() => ({ readBluetoothReport: vi.fn(), watchPresence: vi.fn() }));
vi.mock('../spotify/auth', () => auth);
vi.mock('../utils/bluetoothMonitor', () => monitor);
const proof = vi.hoisted(() => ({ findRandomTrack: vi.fn(), playingTrackIdOf: vi.fn(), pauseFor: vi.fn() }));
vi.mock('../spotify/api', () => ({ findRandomTrack: proof.findRandomTrack }));
vi.mock('../spotify/songProof', () => ({ playingTrackIdOf: proof.playingTrackIdOf, pauseFor: proof.pauseFor }));

const person = (spotifyId: string, phoneAddress: string, active = false) => ({
  spotifyId,
  name: spotifyId.charAt(0).toUpperCase() + spotifyId.slice(1),
  imageUrl: '',
  phoneAddress,
  active
});

describe('PersonSwitcher', () => {
  beforeEach(() => {
    monitor.watchPresence.mockResolvedValue(undefined);
    auth.peopleOnKiosk.mockReturnValue([
      person('nikolai', 'AA:01', true),
      person('anna', 'aa:02'),
      person('olav', 'AA:03'),
      person('kari', '')
    ]);
    monitor.readBluetoothReport.mockResolvedValue({
      phones: [
        { address: 'AA:01', name: 'N', isHere: false },
        { address: 'AA:02', name: 'A', isHere: true },
        { address: 'AA:03', name: 'O', isHere: false }
      ]
    });
  });

  it('greys out everyone whose phone the Pi does not hear, and switches to someone it hears straight away', async () => {
    const onSwitch = vi.fn();
    render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
        N
      </PersonSwitcher>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Anna' })).not.toHaveAttribute('data-away'));
    expect(screen.getByRole('button', { name: 'Nikolai' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Olav' })).toHaveAttribute('data-away', 'true');
    expect(screen.getByRole('button', { name: 'Kari' })).toHaveAttribute('data-away', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Anna' }));
    expect(onSwitch).toHaveBeenCalledWith('anna');
    expect(proof.findRandomTrack).not.toHaveBeenCalled();
  });

  describe('someone whose phone the Pi does not hear', () => {
    const song = { id: 'song-1', name: 'Random Song', artists: [{ name: 'Someone' }], album: { images: [] } };
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      proof.findRandomTrack.mockResolvedValue(song);
      proof.playingTrackIdOf.mockResolvedValue(null);
      proof.pauseFor.mockResolvedValue(undefined);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.clearAllMocks();
    });

    const showSongForOlav = async () => {
      const onSwitch = vi.fn();
      render(
        <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
          N
        </PersonSwitcher>
      );
      await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Olav' }));
      expect(await screen.findByText('Random Song')).toBeInTheDocument();
      return onSwitch;
    };

    it('shows a random song with a QR code for it, and switches once it plays on their account', async () => {
      const onSwitch = await showSongForOlav();
      expect(screen.getByRole('img', { name: 'https://open.spotify.com/track/song-1' })).toBeInTheDocument();
      // Looked at every 5 s. The clock also moves with the real one, so the check before that leaves it room.
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(proof.playingTrackIdOf).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(proof.playingTrackIdOf).toHaveBeenCalledWith('olav');
      expect(onSwitch).not.toHaveBeenCalled();
      proof.playingTrackIdOf.mockResolvedValue('song-1');
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(proof.pauseFor).toHaveBeenCalledWith('olav');
      expect(onSwitch).toHaveBeenCalledWith('olav');
    });

    it('goes back to the faces after two minutes without the song', async () => {
      const onSwitch = await showSongForOlav();
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(screen.queryByText('Random Song')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Olav' })).toBeInTheDocument();
      expect(onSwitch).not.toHaveBeenCalled();
    });

    it('goes back to the faces when no song can be found', async () => {
      proof.findRandomTrack.mockRejectedValue(new Error('offline'));
      render(
        <PersonSwitcher className="dashboard-avatar" onSwitch={vi.fn()}>
          N
        </PersonSwitcher>
      );
      await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Olav' }));
      expect(await screen.findByRole('button', { name: 'Olav' })).toBeInTheDocument();
      proof.findRandomTrack.mockResolvedValue(null);
      await userEvent.click(screen.getByRole('button', { name: 'Kari' }));
      expect(await screen.findByRole('button', { name: 'Kari' })).toBeInTheDocument();
    });
  });

  it('puts the active person through the same check, so it can be tried with one account', async () => {
    const onSwitch = vi.fn();
    proof.findRandomTrack.mockResolvedValue({ id: 'song-1', name: 'Random Song' });
    render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
        N
      </PersonSwitcher>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nikolai' })).toHaveAttribute('data-away', 'true'));
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai' }));
    expect(await screen.findByText('Random Song')).toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('switches to the active person again at once when the Pi hears their phone', async () => {
    monitor.readBluetoothReport.mockResolvedValue({ phones: [{ address: 'AA:01', name: 'N', isHere: true }] });
    const onSwitch = vi.fn();
    render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
        N
      </PersonSwitcher>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nikolai' })).not.toHaveAttribute('data-away'));
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai' }));
    expect(onSwitch).toHaveBeenCalledWith('nikolai');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('has the Pi listen only while the faces show', async () => {
    const { unmount } = render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={vi.fn()}>
        N
      </PersonSwitcher>
    );
    expect(monitor.watchPresence).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await waitFor(() => expect(monitor.watchPresence).toHaveBeenCalledWith(true));
    unmount();
    expect(monitor.watchPresence).toHaveBeenLastCalledWith(false);
  });

  it('greys nobody out while the Pi is still checking, and a tap waits for the answer', async () => {
    monitor.readBluetoothReport.mockResolvedValue({
      phones: [{ address: 'AA:03', name: 'O', isHere: false }],
      presenceChecking: true
    });
    const onSwitch = vi.fn();
    render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
        N
      </PersonSwitcher>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await waitFor(() => expect(monitor.readBluetoothReport).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Olav' })).not.toHaveAttribute('data-away');
    await userEvent.click(screen.getByRole('button', { name: 'Olav' }));
    expect(screen.getByRole('button', { name: 'Olav' })).toHaveAttribute('aria-busy', 'true');
    monitor.readBluetoothReport.mockResolvedValue({
      phones: [{ address: 'AA:03', name: 'O', isHere: true }],
      presenceChecking: true
    });
    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith('olav'), { timeout: 3000 });
    expect(proof.findRandomTrack).not.toHaveBeenCalled();
  });

  it('shows the song to someone who tapped while the Pi was checking, once it stops without hearing them', async () => {
    const olav = { address: 'AA:03', name: 'O', isHere: false };
    monitor.readBluetoothReport.mockResolvedValue({ phones: [olav], presenceChecking: true });
    proof.findRandomTrack.mockResolvedValue({ id: 'song-1', name: 'Random Song' });
    const onSwitch = vi.fn();
    render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={onSwitch}>
        N
      </PersonSwitcher>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Nikolai: switch person' }));
    await userEvent.click(screen.getByRole('button', { name: 'Olav' }));
    expect(screen.getByRole('button', { name: 'Olav' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Random Song')).not.toBeInTheDocument();
    monitor.readBluetoothReport.mockResolvedValue({ phones: [olav], presenceChecking: false });
    expect(await screen.findByText('Random Song', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('shows nothing when nobody is active', () => {
    auth.peopleOnKiosk.mockReturnValue([]);
    const { container } = render(
      <PersonSwitcher className="dashboard-avatar" onSwitch={vi.fn()}>
        N
      </PersonSwitcher>
    );
    expect(container).toBeEmptyDOMElement();
  });
});
