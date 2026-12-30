import { forgetSoloistPerson } from '../countdown/soloist';
import type { PersonOnKiosk } from '../spotify/auth';
import { isKiosk } from './kiosk';
import { forgetUnlinkedPhone } from './phoneLinks';

/** Someone who was just removed from the kiosk's people. */
type RemovedPerson = Pick<PersonOnKiosk, 'spotifyId' | 'phoneAddress'>;

/**
 * Has the Pi drop what it keeps of a removed person: their phone's pairing, unless someone else links that phone, and
 * their Soloist session. Never rejects. A reload waits for it, as it would cut the requests off.
 */
export async function forgetOnPi({ spotifyId, phoneAddress }: RemovedPerson): Promise<void> {
  if (!isKiosk()) return;
  await Promise.all([forgetUnlinkedPhone(phoneAddress), spotifyId && forgetSoloistPerson(spotifyId)]);
}
