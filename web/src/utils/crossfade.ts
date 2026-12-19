import { flushSync } from 'react-dom';

/** How many fades have started: the latest one alone takes the mark off when it ends. */
let fades = 0;

/**
 * Runs a screen change as a full-screen crossfade (the View Transitions API: the browser snapshots the old screen,
 * applies `update`, and fades to the new one over 500 ms, see styles/app-shell.css). Chromium cuts the previous fade
 * short when a new one starts, so rapid taps cannot leave a fade half done. Without the API, or when the person asks
 * for less motion, the screen changes at once.
 *
 * While it runs the page carries `data-tab-change`, which lifts the tab bar out of the fade to morph between the two
 * tabs' bars (styles/app-shell.css). Only then: the name that lifts it also makes it a layer of its own, which would keep what
 * the bar holds (the song playing) under a notice's backdrop the rest of the time.
 */
export function crossfade(update: () => void) {
  // Older browsers and jsdom lack the API, which the DOM types take for granted.
  const start = (document as Partial<Document>).startViewTransition?.bind(document);
  if (!start || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  fades += 1;
  const mine = fades;
  const root = document.documentElement;
  root.dataset['tabChange'] = '';
  // flushSync: the new screen has to be in the DOM when the callback returns, or the fade would end on the old one.
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the snapshot of the new screen is taken when this returns
  const transition = start(() => flushSync(update));
  const done = () => {
    if (mine === fades) delete root.dataset['tabChange'];
  };
  // A fade cut short by the next rejects `finished` only where the update itself threw; either way it has ended.
  void transition.finished.then(done).catch(done);
}

/** Takes the name off the ends of the latest fly, while it is the latest: a newer one clears it first. */
let clearLastFly: (() => void) | null = null;

/**
 * Like crossfade, but one element flies from where it was to where its counterpart is after `update`, growing or
 * shrinking on the way (a shared-element transition: `from` names the element before the change, `to` after it; both
 * are looked up when needed, so they can be inside what `update` adds or removes). The rest of the screen fades as in
 * crossfade. When either end is missing the whole screen just fades. Only one element carries the name at a time, as
 * the API requires.
 */
export function flyAcross(
  name: string,
  from: () => HTMLElement | null,
  to: () => HTMLElement | null,
  update: () => void
) {
  const start = (document as Partial<Document>).startViewTransition?.bind(document);
  const source = from();
  if (!start || !source || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  let target: HTMLElement | null = null;
  const clear = () => {
    source.style.viewTransitionName = '';
    if (target) target.style.viewTransitionName = '';
  };
  // The fly this one cuts short lets go of its names now, before this one names its own, and leaves them alone after.
  clearLastFly?.();
  clearLastFly = clear;
  const isLatest = () => clearLastFly === clear;
  source.style.viewTransitionName = name;
  const transition = start(() => {
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the snapshot of the new screen is taken when this returns
    flushSync(update);
    if (!isLatest()) return;
    source.style.viewTransitionName = '';
    target = to();
    if (target) target.style.viewTransitionName = name;
  });
  const done = () => {
    if (!isLatest()) return;
    clear();
    clearLastFly = null;
  };
  // `finished` rejects when the fly is cut short; `finally` would pass that on as an unhandled rejection.
  void transition.finished.then(done).catch(done);
}
