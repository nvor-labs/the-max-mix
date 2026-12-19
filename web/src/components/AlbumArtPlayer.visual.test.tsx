import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { COLOURED_ART_PNG, fakeAccount, PIXEL_GIF, track } from '../../../e2e/fake-spotify-account';
import type { PlaybackState, Track } from '../types';
import { boxOf, expectNoSideScroll, expectTouchTargets, SpotifyRoom } from '../test/visual';
import { extractArtColours } from '../utils/colorExtractor';
import { coverPalette } from '../utils/themeColour';
import AlbumArtPlayer from './AlbumArtPlayer';
import TrackQueue from './TrackQueue';

/** The browser tests' Spotify account, with a coloured cover on every song. */
const COVER = `data:image/png;base64,${COLOURED_ART_PNG}`;
const { playback, queue } = fakeAccount(() => COVER);
const noop = () => {};

/**
 * The Spotify tab playing the account's song (or `song`, on its speaker), with `queued` beside it, in the colours
 * Dynamic (on by default) takes from the cover.
 */
async function playing(queued: Track[], song: PlaybackState = playback) {
  const colours = await extractArtColours(COVER);
  return render(
    <SpotifyRoom
      palette={colours ? coverPalette(colours.dominant, 'forest') : undefined}
      player={
        <AlbumArtPlayer
          playback={song}
          isPlaying
          onPlayPause={noop}
          onNext={noop}
          onPrevious={noop}
          onSeek={noop}
          onVolumeChange={noop}
          onToggleShuffle={noop}
          onCycleRepeat={noop}
          controlsEnabled
          onOpenSpeakers={noop}
        />
      }
      panel={<TrackQueue queue={queued} onRetry={noop} onConnect={noop} onPlay={noop} onSearch={noop} />}
    />
  );
}

/** A title and an artist longer than any Spotify has, the title partly one unbroken word. */
const LONG_TITLE = `${'An extended placeholder title with extra recording details '.repeat(8)}${'Unbroken'.repeat(24)}`;
const LONG_ARTIST = 'A placeholder artist with a second guest artist '.repeat(4);

describe('AlbumArtPlayer', () => {
  it('plays a song beside its queue', async () => {
    const screen = await playing(queue);
    await expect.element(screen.getByRole('slider', { name: 'Playback position' })).toBeVisible();
    await expect.element(screen.getByRole('button', { name: /^Play Starboy/ })).toBeVisible();
    await expect(screen.container).toMatchScreenshot('player');
  });

  it('has a way into search in the queue’s place when nothing is queued', async () => {
    const screen = await playing([]);
    await expect.element(screen.getByRole('button', { name: 'Search for music' })).toBeVisible();
    await expect(screen.container).toMatchScreenshot('player-empty-queue');
  });

  it('keeps the artwork square, its controls under it and the buttons beside it on the screen, each big enough for a finger', async () => {
    const screen = await playing(queue);
    const art = boxOf(screen.getByRole('img', { name: /album artwork/ }));
    expect(Math.abs(art.width - art.height)).toBeLessThanOrEqual(2);
    // The seek and volume sliders and the transport buttons all sit on the screen, under the artwork.
    for (const control of [
      screen.getByRole('slider', { name: 'Playback position' }),
      screen.getByRole('slider', { name: 'Volume' }),
      screen.getByRole('button', { name: 'Pause' })
    ]) {
      // eslint-disable-next-line no-await-in-loop -- one control after another
      await expect.element(control).toBeInViewport({ ratio: 1 });
      expect(boxOf(control).top).toBeGreaterThan(art.bottom);
    }
    // Queue, Lyrics and Speakers are one pill under the panel, centred in its column. The artwork reaches out as far as
    // the glass pane around the panel and pill, 12px below the pill's bottom.
    const nav = screen.getByRole('navigation', { name: 'Beside the artwork' });
    const pill = boxOf(nav);
    const panel = screen.container.querySelector('.side-panel')?.getBoundingClientRect();
    for (const name of ['Queue', 'Lyrics', 'Speakers']) {
      expect(boxOf(nav.getByRole('button', { name, exact: true })).height).toBeGreaterThanOrEqual(44);
    }
    expect(pill.top).toBeGreaterThanOrEqual(panel?.bottom ?? Infinity);
    expect(Math.abs(pill.left + pill.width / 2 - (panel?.left ?? 0) - (panel?.width ?? 0) / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(pill.bottom + 12 - art.bottom)).toBeLessThanOrEqual(1);
    // The queue shows whole rows only: each row is either all inside the list or all below it.
    const list = screen.getByRole('list', { name: 'Track queue' }).element();
    const { bottom } = list.getBoundingClientRect();
    const cut = [...list.children].filter(row => {
      const rect = row.getBoundingClientRect();
      return rect.top < bottom && rect.bottom > bottom + 0.5;
    });
    expect(cut).toEqual([]);
    expectTouchTargets(screen.container);
    expectNoSideScroll();
  });

  it('takes taps on the slim seek and volume sliders from the space around them, short of the other controls', async () => {
    const screen = await playing(queue);
    const seek = screen.getByRole('slider', { name: 'Playback position' });
    const volume = screen.getByRole('slider', { name: 'Volume' });
    await expect.element(volume).toHaveValue('80');
    const art = boxOf(screen.getByRole('img', { name: /album artwork/ }));
    const seekBox = boxOf(seek);
    const volumeBox = boxOf(volume);
    const pause = boxOf(screen.getByRole('button', { name: 'Pause' }));
    // At least about 9 mm on the kiosk's touch screen.
    expect(seekBox.height).toBeGreaterThanOrEqual(56);
    expect(volumeBox.height).toBeGreaterThanOrEqual(64);
    // The seek bar reaches up to the artwork and stops above the transport row, and the volume is beside that row.
    expect(seekBox.top).toBeGreaterThan(art.bottom);
    expect(seekBox.bottom).toBeLessThanOrEqual(pause.top + 0.5);
    // It fills what is left of that row: from the repeat button (and its speaker icon) to where the seek bar's row ends.
    const repeat = boxOf(screen.getByRole('button', { name: /^Repeat/ }));
    const bar = screen.container.querySelector('.player-controls')?.getBoundingClientRect();
    expect(volumeBox.left).toBeGreaterThan(repeat.right);
    expect(volumeBox.left - repeat.right).toBeLessThanOrEqual(48);
    expect(Math.abs((bar?.right ?? 0) - volumeBox.right)).toBeLessThanOrEqual(1);

    // A tap near the top or bottom edge of the touch area, well away from the thin track, still moves the slider.
    const value = () => (volume.element() as HTMLInputElement).value;
    await userEvent.click(volume, { position: { x: 4, y: 2 } });
    await expect.poll(value).toMatch(/^\d$/);
    await userEvent.click(volume, { position: { x: volumeBox.width - 4, y: volumeBox.height - 2 } });
    await expect.poll(value).toMatch(/^(9\d|100)$/);
    // Just under the artwork, the seek bar is what takes the tap.
    expect(document.elementFromPoint(seekBox.left + seekBox.width / 2, seekBox.top + 2)).toBe(seek.element());
  });

  it('fits a whole long title and artist, wrapping the title and scrolling them both', async () => {
    const song = {
      ...playback,
      progress_ms: 12_000,
      item: track('long', LONG_TITLE, LONG_ARTIST, 200_000, () => `data:image/gif;base64,${PIXEL_GIF}`),
      device: { ...playback.device, name: 'Test kitchen speaker', volume_percent: 55 }
    };
    const screen = await playing([], song);
    const metadata = screen.getByRole('region', { name: 'Track information' });
    const title = metadata.getByRole('heading', { name: LONG_TITLE });
    await expect.element(title).toBeVisible();
    await expect.element(metadata.getByText(LONG_ARTIST.trim())).toBeVisible();
    const heading = title.element();
    const style = getComputedStyle(heading);
    expect(style.whiteSpace).toBe('normal');
    expect(heading.scrollWidth).toBeLessThanOrEqual(heading.clientWidth);
    const px = (length: string) => Number(length.replace('px', ''));
    expect(heading.getBoundingClientRect().height).toBeGreaterThan(px(style.lineHeight));
    const artistStyle = getComputedStyle(metadata.element().querySelector('p') ?? heading);
    expect(px(style.fontSize)).toBeGreaterThan(px(artistStyle.fontSize));
    await expect.element(screen.getByText('Test kitchen speaker', { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole('img', { name: `${LONG_TITLE} album artwork` }))
      .toHaveStyle({ objectFit: 'contain' });
    expectNoSideScroll();

    const { scrollHeight, clientHeight } = metadata.element();
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    (metadata.element() as HTMLElement).focus();
    await userEvent.keyboard('{End}');
    await expect.poll(() => metadata.element().scrollTop).toBeGreaterThan(0);
    await expect.element(screen.getByRole('button', { name: 'Pause' })).toBeInViewport();
    await expect.element(screen.getByRole('img', { name: `${LONG_TITLE} album artwork` })).toBeInViewport();
    // Pause, Previous and Next among them.
    expectTouchTargets(screen.container);
  });
});
