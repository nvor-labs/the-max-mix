import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { airPlayOutput } from '../../../e2e/fake-kiosk';
import { fakeAccount, PIXEL_GIF } from '../../../e2e/fake-spotify-account';
import { tabletChoice } from '../speakers/selection';
import type { SpeakerChoice } from '../speakers/selection';
import type { SpeakerSelection } from '../speakers/useSpeakerSelection';
import { expectTouchTargets, SpotifyRoom } from '../test/visual';
import { basePalette } from '../utils/themeColour';
import AlbumArtPlayer from './AlbumArtPlayer';
import SpeakersView from './SpeakersView';

// The Bluetooth speakers are the Pi's, which nothing here asks.
vi.mock('../audio/bluetooth', () => ({ listBluetoothSpeakers: () => Promise.resolve([]) }));

/** The browser tests' Spotify account, with black covers. */
const { playback } = fakeAccount(() => `data:image/gif;base64,${PIXEL_GIF}`);
const noop = () => {};

/** Where the music plays: the speakers to list and the choice the Speakers view shows. */
function selection(playingOn: SpeakerChoice, rest: Partial<SpeakerSelection>): SpeakerSelection {
  return {
    connectDevices: [{ ...playback.device, remembered: false }],
    sonosRooms: [],
    outputs: [],
    confirmed: playingOn,
    shown: playingOn,
    dirty: false,
    saving: false,
    error: null,
    toggle: noop,
    save: () => Promise.resolve(true),
    cancel: noop,
    refresh: () => Promise.resolve(),
    refreshing: false,
    tabletPlaying: false,
    alongRoom: null,
    playingLabel: playback.device.name,
    playingOn: { name: playback.device.name },
    readOutputs: () => Promise.resolve(),
    ...rest
  };
}

/** The Spotify tab with the Speakers view beside the player, the cover black, so Dynamic keeps the chosen colour. */
function speakers(given: SpeakerSelection, onKiosk: boolean, speakerLabel?: string) {
  return render(
    <SpotifyRoom
      view="speakers"
      palette={basePalette('forest')}
      player={
        <AlbumArtPlayer
          playback={playback}
          isPlaying
          onPlayPause={noop}
          onNext={noop}
          onPrevious={noop}
          onSeek={noop}
          onVolumeChange={noop}
          onToggleShuffle={noop}
          onCycleRepeat={noop}
          controlsEnabled
          speakerLabel={speakerLabel}
          speakersOpen
          onOpenSpeakers={noop}
        />
      }
      panel={<SpeakersView selection={given} onKiosk={onKiosk} browserDeviceId={onKiosk ? 'the-max-mix' : null} />}
    />
  );
}

describe('SpeakersView', () => {
  it('ticks the Spotify Connect speaker that plays', async () => {
    const screen = await speakers(selection({ family: 'connect', id: 'test-speaker' }, {}), false);
    await expect.element(screen.getByRole('checkbox', { name: 'Test speaker' })).toBeChecked();
    // In the photo tabs' near-white, with every control big enough for a finger.
    const view = screen.container.querySelector('.speakers-view');
    if (!view) throw new Error('No Speakers view');
    expect(getComputedStyle(view).color).toBe('rgb(245, 246, 255)');
    expectTouchTargets(view);
    await expect(screen.container).toMatchScreenshot('speakers-view');
  });

  it('shows the volumes of the AirPlay speakers this kiosk plays on', async () => {
    const kitchen = { ...airPlayOutput('Kitchen', 25), linked: true };
    const lounge = { ...airPlayOutput('Lounge', 20), linked: true };
    const given = selection(tabletChoice([kitchen.id, lounge.id]), {
      outputs: [kitchen, lounge, airPlayOutput('Study', 30)],
      tabletPlaying: true,
      playingLabel: '2 speakers',
      playingOn: { speakers: 2 }
    });
    const screen = await speakers(given, true, '2 speakers');
    await screen.getByRole('button', { name: 'AirPlay' }).click();
    await screen.getByRole('button', { name: 'Volumes' }).click();
    await expect.element(screen.getByRole('slider', { name: 'Lounge volume' })).toBeVisible();
    await expect(screen.container).toMatchScreenshot('speakers-view-airplay');
  });
});
