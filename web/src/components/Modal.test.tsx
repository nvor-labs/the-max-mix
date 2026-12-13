import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, fireEvent } from '@testing-library/react';
import Modal, { TabShownContext, useIsAnySheetOpen } from './Modal';

describe('Modal', () => {
  it('opens a named native dialog and closes it on unmount, including in Strict Mode', () => {
    const show = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    const close = vi.spyOn(HTMLDialogElement.prototype, 'close');
    const { unmount } = render(
      <StrictMode>
        <Modal labelledBy="title" onClose={vi.fn()} className="app-modal-panel">
          <h2 id="title">Settings</h2>
        </Modal>
      </StrictMode>
    );
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveAttribute('open');
    expect(show).toHaveBeenCalled();
    unmount();
    expect(close).toHaveBeenCalledTimes(show.mock.calls.length);
  });

  it('delegates native cancellation to the owner without independently closing the dialog', () => {
    const onClose = vi.fn();
    render(
      <Modal labelledBy="title" onClose={onClose} className="app-modal-panel">
        <h2 id="title">Settings</h2>
      </Modal>
    );
    const dialog = screen.getByRole('dialog');
    const cancelled = !fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(cancelled).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveAttribute('open');
  });

  it('closes on a click on the backdrop but not on the dialog box or its content', () => {
    const onClose = vi.fn();
    render(
      <Modal labelledBy="title" onClose={onClose} className="app-modal-panel">
        <h2 id="title">Settings</h2>
      </Modal>
    );
    const dialog = screen.getByRole('dialog');
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 300,
      top: 100,
      bottom: 300
    } as DOMRect);
    fireEvent.click(screen.getByText('Settings'), { clientX: 50, clientY: 50 });
    fireEvent.click(dialog, { clientX: 150, clientY: 150 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(dialog, { clientX: 50, clientY: 150 });
    fireEvent.click(dialog, { clientX: 150, clientY: 350 });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('says a sheet is open from when it opens until it closes, in Strict Mode too', () => {
    const { result } = renderHook(() => useIsAnySheetOpen());
    expect(result.current).toBe(false);
    const { unmount } = render(
      <StrictMode>
        <Modal labelledBy="title" onClose={vi.fn()} className="app-modal-panel">
          <h2 id="title">Settings</h2>
        </Modal>
      </StrictMode>
    );
    expect(result.current).toBe(true);
    unmount();
    expect(result.current).toBe(false);
  });

  it('asks its owner to close it once its tab is hidden, so it never leaves the screen frozen', () => {
    const onClose = vi.fn();
    const sheet = (shown: boolean) => (
      <TabShownContext value={shown}>
        <Modal labelledBy="title" onClose={onClose} className="app-modal-panel">
          <h2 id="title">Problems</h2>
        </Modal>
      </TabShownContext>
    );
    const { rerender } = render(sheet(true));
    expect(onClose).not.toHaveBeenCalled();
    rerender(sheet(false));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
