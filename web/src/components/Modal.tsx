import { createContext, use, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

/**
 * Whether the tab a sheet sits in is the one showing; true outside any tab. A modal sheet left open in a hidden tab
 * cannot be seen, yet the browser still makes everything behind it inert, so the whole screen stops taking touches.
 */
export const TabShownContext = createContext(true);

// How many sheets are open now, so the kiosk can stay where it is while one is (see TabletView's useIdle).
let openSheets = 0;
const openSheetListeners = new Set<() => void>();

function changeOpenSheets(by: number) {
  openSheets += by;
  for (const listener of openSheetListeners) listener();
}

function subscribeOpenSheets(listener: () => void) {
  openSheetListeners.add(listener);
  return () => {
    openSheetListeners.delete(listener);
  };
}

const isAnySheetOpen = () => openSheets > 0;

/** True while any sheet is open. */
export function useIsAnySheetOpen(): boolean {
  return useSyncExternalStore(subscribeOpenSheets, isAnySheetOpen, isAnySheetOpen);
}

function closeOnBackdropClick(onClose: () => void) {
  return (event: MouseEvent) => {
    const dialog = event.currentTarget;
    if (event.target !== dialog || !(dialog instanceof HTMLDialogElement)) return;
    // The dialog's own padding also targets the dialog, so only the backdrop lies outside its box.
    const box = dialog.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    ) {
      onClose();
    }
  };
}

function keepFocusInDialog(event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  const dialog = event.currentTarget;
  if (!(dialog instanceof HTMLDialogElement)) return;
  const controls = [...dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')]
    .filter(element => element.tabIndex >= 0 && !element.matches(':disabled'))
    .filter(element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
  const first = controls[0];
  const last = controls.at(-1);
  const active = document.activeElement;
  if (!first || !last) {
    event.preventDefault();
    dialog.focus();
  } else if (active === dialog || active === (event.shiftKey ? first : last) || !dialog.contains(active)) {
    // Native dialogs otherwise let boundary tabs move into the browser chrome.
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export default function Modal({
  labelledBy,
  onClose,
  className,
  children
}: Readonly<{ labelledBy: string; onClose: () => void; className: string; children: ReactNode }>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  // A sheet whose tab is hidden closes, so it never leaves the screen frozen behind it.
  const tabShown = use(TabShownContext);
  useEffect(() => {
    if (!tabShown) onCloseRef.current();
  }, [tabShown]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    // Close before React removes the element so native modal cleanup runs while it is connected.
    dialog.showModal();
    changeOpenSheets(1);
    dialog.querySelector<HTMLElement>('[data-modal-autofocus]')?.focus();
    const onBackdropClick = closeOnBackdropClick(() => onCloseRef.current());
    dialog.addEventListener('keydown', keepFocusInDialog);
    dialog.addEventListener('click', onBackdropClick);
    return () => {
      dialog.removeEventListener('keydown', keepFocusInDialog);
      dialog.removeEventListener('click', onBackdropClick);
      dialog.close();
      changeOpenSheets(-1);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={labelledBy}
      className={`app-dialog ${className}`}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}
