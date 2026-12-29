import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../i18n/translate';

/** How long the screen takes to go black, and the page to come back out of it (sleep-screen.css has the same). */
export const SLEEP_FADE_MS = 2000;
export const WAKE_FADE_MS = 700;

/**
 * The kiosk's black sleep screen (hooks/useScreenSleep), or while `dimmed` a half-black layer over the page, for a panel
 * with no brightness control. On a `backlit` panel the backlight is turned down instead (utils/backlight), so the layer
 * is clear. It covers everything, so the tap that wakes the screen lands here and never presses a button
 * behind it: asleep, or dimmed too dark to see what the tap would press (utils/backlight's tapPassesDim). Dimmed but
 * bright enough, the page shows instead, under a DimLayer on a panel without a backlight. Black also keeps the panel dark
 * if the Pi could not turn its light off.
 * It is a modal dialog of its own: an open dialog (Settings, say) sits in the browser's top layer, above any z-index, and
 * would otherwise hide the sleep screen until it closed. Opened last, this one goes on top of it.
 */
function SleepScreen({
  dimmed = false,
  backlit = false,
  isInstant = false,
  onWake
}: Readonly<{
  dimmed?: boolean;
  backlit?: boolean;
  /** Black at once rather than fading: the page loaded with the screen asleep, and must not light it up. */
  isInstant?: boolean;
  onWake: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const t = useT();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // How it came up, which it keeps: going from dimmed to asleep then only blackens it.
  const [entrance] = useState(() => {
    if (dimmed || isInstant) return '';
    return backlit ? ' sleep-screen-fades' : ' sleep-screen-fades-on';
  });
  let className = `sleep-screen${entrance}`;
  if (dimmed) className += backlit ? ' sleep-screen-clear' : ' sleep-screen-dimmed';

  return (
    <dialog
      ref={dialogRef}
      className={className}
      aria-label={t(dimmed ? 'sleep.dimmed' : 'sleep.asleep')}
      onCancel={event => {
        // Escape wakes the screen (useScreenSleep) rather than closing the dialog behind React's back.
        event.preventDefault();
      }}
    >
      <button
        type="button"
        className="sleep-screen-button"
        aria-label={t('sleep.wake')}
        onPointerDown={event => event.preventDefault()}
        onClick={event => {
          event.stopPropagation();
          onWake();
        }}
      />
    </dialog>
  );
}

/**
 * The half-black layer over the page of a dimmed screen with no backlight, while it is bright enough to see what a tap
 * presses: it takes no taps, so the tap that brightens the screen (hooks/useScreenSleep) presses what it lands on too.
 */
function DimLayer() {
  return <div className="dim-layer" aria-hidden="true" data-testid="dim-layer" />;
}

/**
 * What lies over the app while the kiosk's screen dims, sleeps and wakes (hooks/useScreenSleep). It goes black over
 * SLEEP_FADE_MS, well before the Pi turns the panel's light off (KIOSK_SCREEN_OFF_AFTER, kiosk.service), and the page
 * comes back out of the black at the tap that wakes it. `dimTapThrough` as useScreenSleep's.
 */
export default function SleepLayers({
  asleep,
  dimmed,
  backlit,
  dimTapThrough,
  onWake
}: Readonly<{ asleep: boolean; dimmed: boolean; backlit: boolean; dimTapThrough: boolean; onWake: () => void }>) {
  const [startedAsleep, setStartedAsleep] = useState(asleep);
  const [wasAsleep, setWasAsleep] = useState(asleep);
  // Black all the way: a tap while it still fades brings the page straight back, with no black to come out of.
  const [isBlack, setIsBlack] = useState(asleep);
  const [isWaking, setIsWaking] = useState(false);
  if (asleep !== wasAsleep) {
    setWasAsleep(asleep);
    setIsWaking(!asleep && isBlack);
    setIsBlack(false);
    if (!asleep) setStartedAsleep(false);
  }
  useEffect(() => {
    if (!asleep) return;
    const timer = setTimeout(() => setIsBlack(true), SLEEP_FADE_MS);
    return () => clearTimeout(timer);
  }, [asleep]);
  useEffect(() => {
    if (!isWaking) return;
    const timer = setTimeout(() => setIsWaking(false), WAKE_FADE_MS);
    return () => clearTimeout(timer);
  }, [isWaking]);
  return (
    <>
      {dimmed && dimTapThrough && !backlit && <DimLayer />}
      {(asleep || (dimmed && !dimTapThrough)) && (
        <SleepScreen dimmed={dimmed} backlit={backlit} isInstant={startedAsleep} onWake={onWake} />
      )}
      {isWaking && <div className="wake-layer" aria-hidden="true" data-testid="wake-layer" />}
    </>
  );
}
