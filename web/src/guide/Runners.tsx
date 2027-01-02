// The setup's own hooks, each run for as long as Claude has the thing going: they begin as they are mounted, and end as
// they go. They draw nothing, and tell her what comes of them.
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { usePhonePairing } from '../hooks/usePhonePairing';
import { useSignInWindow } from '../hooks/useSignInWindow';
import { useSoloistKeyWindow } from '../hooks/useSoloistKeyWindow';
import { useSoloistSignIn } from '../hooks/useSoloistSignIn';
import type { PairingStatus } from '../utils/bluetoothMonitor';
import type { WindowPage } from '../utils/kioskWindow';
import type { GuideTalk } from './useGuideTalk';

/** How long a page in Spotify's window has to stay before it counts as one they were taken to. */
const PAGE_SETTLES_MS = 3000;
/** How long phones are listened for before she hears of those found, so that she hears of them together. */
const PHONES_SETTLE_MS = 3000;

type Tell = GuideTalk['tell'];
/** What happened because the person did something. */
export const THEIRS = { isTheirs: true };

const isOpenPage = (page: WindowPage) => page !== 'opening' && page !== 'closed';

/** Tells her when a window goes on from one page to another and stays there, unless she hears of that page anyway. */
function usePageChanges(page: WindowPage, isToldAnyway: boolean, tell: Tell): void {
  const [address = ''] = isOpenPage(page) ? page.split(' ') : [];
  const shownRef = useRef('');
  const settle = useEffectEvent(() => {
    const isNew = shownRef.current !== '' && shownRef.current !== address && !isToldAnyway;
    shownRef.current = address;
    if (isNew) tell('window_changed');
  });
  useEffect(() => {
    if (!address) return;
    const timer = setTimeout(() => settle(), PAGE_SETTLES_MS);
    return () => clearTimeout(timer);
  }, [address]);
}

/** Calls `onIt` each time `isSo` comes to be true. */
function useWhen(isSo: boolean, onIt: () => void): void {
  const call = useEffectEvent(onIt);
  useEffect(() => {
    if (isSo) call();
  }, [isSo]);
}

/** Spotify's sign-in in its window. `onSignedIn` loads the page again; `onEnded` when it closed with nobody signed in. */
export function SignInRunner({
  tell,
  onCodeWanted,
  onSignedIn,
  onEnded
}: Readonly<{
  tell: Tell;
  /** Whether its page has a box for the code. */
  onCodeWanted: (isWanted: boolean) => void;
  onSignedIn: () => void;
  onEnded: () => void;
}>) {
  const { page, error, isCodeWanted } = useSignInWindow(onSignedIn);
  usePageChanges(page, isCodeWanted, tell);
  useWhen(isCodeWanted, () => tell('code_wanted', THEIRS));
  useWhen(page === 'closed', () => {
    tell(`sign_in_failed(${error ?? 'the window was closed, or did not open, before anyone had signed in'})`);
    onEnded();
  });
  const say = useEffectEvent(onCodeWanted);
  useEffect(() => {
    say(isCodeWanted);
    return () => say(false);
  }, [isCodeWanted]);
  return null;
}

/** How the getting of the key stands: in front of them, trying again as it could not be saved, or neither. */
export type KeySearch = 'hidden' | 'shown' | 'failing';

/** The key for the kiosk's player, got with nothing shown or else in Spotify's window; `onEnded` when that closed first. */
export function KeyRunner({
  tell,
  onChange,
  onEnded
}: Readonly<{ tell: Tell; onChange: (search: KeySearch) => void; onEnded: () => void }>) {
  const { page, hasFailed, isBackground } = useSoloistKeyWindow();
  const isShown = !isBackground && isOpenPage(page);
  usePageChanges(isShown ? page : 'opening', false, tell);
  useWhen(isShown, () => tell('key_needs_them'));
  useWhen(page === 'closed', () => {
    tell('key_needs_them(the window for it was closed, or did not open, before the tablet had the key)');
    onEnded();
  });
  const say = useEffectEvent(onChange);
  const unseen = hasFailed ? 'failing' : 'hidden';
  const search = isShown ? 'shown' : unseen;
  useEffect(() => {
    say(search);
  }, [search]);
  return null;
}

/** A phone the Pi hears, by the number she knows it by: its address is not hers to have. */
export interface HeardPhone {
  id: string;
  address: string;
  name: string;
}

/** The search for their phone: what it heard, where the pairing of one is, and how to pair one. */
export interface PhoneSearch {
  phones: readonly HeardPhone[];
  pairing: PairingStatus;
  pair: (phone: HeardPhone) => void;
}

/** As she is told of them. */
export const listPhones = (phones: readonly HeardPhone[]): string =>
  phones.map(({ id, name }) => `${id}: ${name}`).join(', ') || 'none';

/** Listens for phones and pairs the one she says. */
export function PhoneRunner({
  spotifyId,
  isHerTurnOver,
  isAsking,
  tell,
  onChange,
  onEnded
}: Readonly<{
  spotifyId: string;
  isHerTurnOver: boolean;
  /** Whether they have a question of hers to answer, which may be whether one of these phones is theirs. */
  isAsking: boolean;
  tell: Tell;
  onChange: (search: PhoneSearch | null) => void;
  onEnded: () => void;
}>) {
  const { pairing, error, pick } = usePhonePairing(spotifyId, true);
  const [phones, setPhones] = useState<readonly HeardPhone[]>([]);
  const nearby = pairing.state === 'scanning' ? pairing.nearby : [];
  const found = nearby.filter(({ address }) => phones.every(phone => phone.address !== address));
  if (found.length > 0) {
    setPhones([...phones, ...found.map((phone, index) => ({ ...phone, id: String(phones.length + index + 1) }))]);
  }
  const say = useEffectEvent(onChange);
  const pair = useEffectEvent(({ address, name }: HeardPhone) => pick(address, name));
  useEffect(() => {
    say({ phones, pairing, pair: phone => pair(phone) });
  }, [phones, pairing]);
  useEffect(() => () => say(null), []);

  const [told, setTold] = useState(0);
  // The first ones can't wait for an answer: it may never come, and the kiosk listens for two minutes only.
  const canTell = isHerTurnOver && (told === 0 || !isAsking);
  // Once one is being paired, the others no longer matter.
  const isUntold = phones.length > told && pairing.state === 'scanning';
  const tellPhones = useEffectEvent(() => {
    tell(`phones_heard(${listPhones(phones.slice(told))})`);
    setTold(phones.length);
  });
  useEffect(() => {
    if (!isUntold || !canTell) return;
    const timer = setTimeout(() => tellPhones(), PHONES_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [isUntold, canTell]);

  useWhen(error !== null, () => {
    tell(`pairing_failed(${error ?? ''} Heard: ${listPhones(phones)})`);
    onEnded();
  });
  // The hook has linked the phone to them, which the setup then sees for itself.
  useWhen(pairing.state === 'paired', onEnded);
  return null;
}

/** Waits for the kiosk's player to say that it is signed in, which picking the kiosk in Spotify does. */
export function SoloistRunner({ onSignedIn }: Readonly<{ onSignedIn: () => void }>) {
  useWhen(useSoloistSignIn(true), onSignedIn);
  return null;
}
