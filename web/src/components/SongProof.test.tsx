import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { SpotifyApiError } from '../spotify/http';
import { deferred } from '../test/deferred';
import { getDebugEntries } from '../utils/debugLog';
import SongProof from './SongProof';

const proof = vi.hoisted(() => ({ findRandomTrack: vi.fn(), playingTrackIdOf: vi.fn(), pauseFor: vi.fn() }));
vi.mock('../spotify/api', () => ({ findRandomTrack: proof.findRandomTrack }));
vi.mock('../spotify/songProof', () => ({ playingTrackIdOf: proof.playingTrackIdOf, pauseFor: proof.pauseFor }));

describe('SongProof', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs a failed search in the app’s own words, as the log goes in the health report', async () => {
    proof.findRandomTrack.mockRejectedValue(new SpotifyApiError('Refused.', 403, 0, 0, 'Bad query: dancing queen'));
    const onGiveUp = vi.fn();
    render(<SongProof spotifyId="olav" onProven={vi.fn()} onGiveUp={onGiveUp} />);
    await waitFor(() => expect(onGiveUp).toHaveBeenCalledOnce());
    expect(getDebugEntries().at(-1)?.message).toBe('Could not pick a random song: Refused.');
  });

  it('shows a song without artists by its title alone', async () => {
    proof.findRandomTrack.mockResolvedValue({ id: 's1', name: 'Lone Song' });
    render(<SongProof spotifyId="olav" onProven={vi.fn()} onGiveUp={vi.fn()} />);
    expect(await screen.findByText('Lone Song')).toBeInTheDocument();
  });

  it('says nothing once gone, whether the search then finds no song or fails', async () => {
    const onGiveUp = vi.fn();
    const found = deferred<null>();
    proof.findRandomTrack.mockReturnValue(found.promise);
    render(<SongProof spotifyId="olav" onProven={vi.fn()} onGiveUp={onGiveUp} />).unmount();
    found.resolve(null);
    await found.promise;

    const failing = Promise.reject(new Error('offline'));
    failing.catch(() => null);
    proof.findRandomTrack.mockReturnValue(failing);
    render(<SongProof spotifyId="olav" onProven={vi.fn()} onGiveUp={onGiveUp} />).unmount();
    // SongProof hears of the failure a few microtasks later.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onGiveUp).not.toHaveBeenCalled();
  });
});
