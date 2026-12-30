import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '../../test/user';
import { peopleOnKiosk } from '../../spotify/auth';
import { getClientId } from '../../spotify/settings';
import { deferred } from '../../test/deferred';
import { KIOSK_SERVICE } from '../../utils/kioskService';
import SpotifySettings from './SpotifySettings';

const person = (spotifyId: string) => ({
  spotifyId,
  name: spotifyId,
  imageUrl: '',
  refreshToken: `r-${spotifyId}`,
  phoneAddress: `phone of ${spotifyId}`
});

let session: ReturnType<typeof deferred<Response>>;
/** What the Pi was sent, by path. */
let sent: Record<string, unknown>;

beforeEach(() => {
  history.replaceState(null, '', '/?kiosk=1');
  localStorage.setItem(
    'maxmix.people',
    JSON.stringify({ clientId: getClientId(), activeId: 'max', people: [person('max'), person('friend')] })
  );
  session = deferred<Response>();
  sent = {};
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = new Request(input).url;
      if (init?.method === 'POST' && url.startsWith(KIOSK_SERVICE)) {
        sent[url.slice(KIOSK_SERVICE.length)] = JSON.parse(init.body as string);
      }
      if (url.endsWith('/soloist/forget')) return session.promise;
      return Promise.resolve(new Response(null, { status: url.startsWith(KIOSK_SERVICE) ? 204 : 503 }));
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

async function remove() {
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await userEvent.click(screen.getByRole('button', { name: 'Tap again to remove' }));
}

describe('SpotifySettings, removing someone', () => {
  it('has the Pi forget the one playing, their phone and their Spotify session, before it reloads', async () => {
    const onReload = vi.fn();
    render(<SpotifySettings signInError={null} onReload={onReload} />);
    await remove();
    expect(peopleOnKiosk()).toMatchObject([{ spotifyId: 'friend', active: true }]);
    expect(sent).toMatchObject({
      '/bluetooth/remove': { address: 'phone of max' },
      '/soloist/forget': { person: 'max' }
    });
    expect(onReload).not.toHaveBeenCalled();
    session.resolve(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(onReload).toHaveBeenCalledOnce();
    });
  });

  it('has the Pi forget someone who is not playing, without a reload', async () => {
    const onReload = vi.fn();
    render(<SpotifySettings signInError={null} onReload={onReload} />);
    await userEvent.click(screen.getByRole('button', { name: /friend/ }));
    await remove();
    expect(peopleOnKiosk()).toMatchObject([{ spotifyId: 'max', active: true }]);
    expect(sent).toMatchObject({
      '/bluetooth/remove': { address: 'phone of friend' },
      '/soloist/forget': { person: 'friend' }
    });
    session.resolve(new Response(null, { status: 204 }));
    await session.promise;
    expect(onReload).not.toHaveBeenCalled();
  });
});
