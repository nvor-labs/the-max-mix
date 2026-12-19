import { lazy, Suspense, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageContext } from '../i18n/language';
import { translate } from '../i18n/translate';
import { clearDebugLog, getDebugEntries } from '../utils/debugLog';
import { reloadApp } from '../utils/reloadApp';
import ErrorBoundary from './ErrorBoundary';

vi.mock('../utils/reloadApp', () => ({ reloadApp: vi.fn() }));

/** Whether Fragile throws as it draws; a test changes it to make it work again. */
let broken = true;

/** A tab that fails to draw while `broken` is true, with a counter that starts again at 0 each time it is mounted. */
function Fragile() {
  const [taps, setTaps] = useState(0);
  if (broken) throw new Error('The queue went missing');
  return (
    <button type="button" onClick={() => setTaps(taps + 1)}>
      Tapped {taps}
    </button>
  );
}

/** The message Chromium gives a dynamic import whose file is gone, as after an update replaced the app's chunks. */
const CHUNK_GONE = 'Failed to fetch dynamically imported module: http://localhost/assets/BikesMap-1a2b3c.js';

describe('ErrorBoundary', () => {
  beforeEach(() => {
    broken = true;
    clearDebugLog();
    vi.mocked(reloadApp).mockClear();
    // React reports each error a boundary catches on the console too.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    clearDebugLog();
  });

  it('shows what it holds while that draws', () => {
    broken = false;
    render(
      <ErrorBoundary name="lights">
        <Fragile />
      </ErrorBoundary>
    );
    expect(screen.getByRole('button', { name: 'Tapped 0' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a message and a button in place of a tab that fails to draw, and logs the error with its name', () => {
    render(
      <>
        <p>The tab bar</p>
        <ErrorBoundary name="lights">
          <Fragile />
        </ErrorBoundary>
      </>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong here.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    // What is outside the boundary keeps showing.
    expect(screen.getByText('The tab bar')).toBeInTheDocument();
    const logged = getDebugEntries().filter(entry => entry.source === 'lights');
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe('error');
    expect(logged[0]?.message).toContain('The queue went missing');
    expect(logged[0]?.message).toContain('Fragile');
  });

  it('catches and logs a thrown value that is not an Error', () => {
    function Throws(): never {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- what a careless library might throw
      throw 'no queue';
    }
    render(
      <ErrorBoundary name="lights">
        <Throws />
      </ErrorBoundary>
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(getDebugEntries().find(entry => entry.source === 'lights')?.message).toMatch(/^no queue\n/);
  });

  it('says it in the tablet’s language', () => {
    render(
      <LanguageContext value="nb">
        <ErrorBoundary name="lights">
          <Fragile />
        </ErrorBoundary>
      </LanguageContext>
    );
    expect(screen.getByRole('alert')).toHaveTextContent(translate('boundary.failed', 'nb'));
    expect(screen.getByRole('button', { name: translate('common.try_again', 'nb') })).toBeInTheDocument();
  });

  it('draws the tab afresh when Try again is tapped', () => {
    render(
      <ErrorBoundary name="lights">
        <Fragile />
      </ErrorBoundary>
    );
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tapped 0' })).toBeInTheDocument();
    expect(reloadApp).not.toHaveBeenCalled();
  });

  it('shows the message again when the tab fails again after Try again', () => {
    render(
      <ErrorBoundary name="lights">
        <Fragile />
      </ErrorBoundary>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong here.');
    expect(getDebugEntries().filter(entry => entry.source === 'lights')).toEqual([
      expect.objectContaining({ count: 2 })
    ]);
  });

  it('loads the app again when a lazy part of it cannot be fetched, as only a reload fetches it afresh', async () => {
    const BikesMap = lazy(() => Promise.reject(new TypeError(CHUNK_GONE)));
    render(
      <ErrorBoundary name="bikes">
        <Suspense fallback={null}>
          <BikesMap />
        </Suspense>
      </ErrorBoundary>
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('This part of the app couldn’t be loaded.');
    expect(getDebugEntries().find(entry => entry.source === 'bikes')?.message).toContain(CHUNK_GONE);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reloadApp).toHaveBeenCalledOnce();
  });

  it('tries the tab again by itself when its resetKey changes, such as on another tab or person', () => {
    const { rerender } = render(
      <ErrorBoundary name="spotify" resetKey="alice">
        <Fragile />
      </ErrorBoundary>
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    broken = false;
    rerender(
      <ErrorBoundary name="spotify" resetKey="bob">
        <Fragile />
      </ErrorBoundary>
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tapped 0' })).toBeInTheDocument();
  });

  it('keeps a working tab as it is when its resetKey changes', () => {
    broken = false;
    const { rerender } = render(
      <ErrorBoundary name="spotify" resetKey="alice">
        <Fragile />
      </ErrorBoundary>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tapped 0' }));
    rerender(
      <ErrorBoundary name="spotify" resetKey="bob">
        <Fragile />
      </ErrorBoundary>
    );
    expect(screen.getByRole('button', { name: 'Tapped 1' })).toBeInTheDocument();
  });

  it('shows a sheet that fails in a dialog of its own, which closes the sheet, leaving the tab behind it as it was', () => {
    const onDismiss = vi.fn();
    render(
      <>
        <p>The queue</p>
        <ErrorBoundary name="music" onDismiss={onDismiss}>
          <Fragile />
        </ErrorBoundary>
      </>
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('app-dialog');
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong here.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(document.querySelector('.tab-failed')).toBeNull();
    expect(screen.getByText('The queue')).toBeInTheDocument();

    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tapped 0' })).toBeInTheDocument();
  });

  it('keeps the message while its resetKey stays the same', () => {
    const { rerender } = render(
      <ErrorBoundary name="spotify" resetKey="alice">
        <Fragile />
      </ErrorBoundary>
    );
    broken = false;
    rerender(
      <ErrorBoundary name="spotify" resetKey="alice">
        <Fragile />
      </ErrorBoundary>
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
