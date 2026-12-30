// Going through a finished setup again from one of its steps ("Set up again from" in the debug console), for testing the
// wizard without doing all of it each time. countdown-server works out the step from what the kiosk reports, so the
// kiosk takes back what it reported of that step and the later ones, and forgets its own part of them. That leaves out
// what the kiosk can't take back: Account and the Soloist key are countdown-server's, as is that Location is done, so
// none of them is asked for again (Location is, before Phone, on a setup that ended without it).
import { forgetActivePerson, linkPhone, peopleOnKiosk } from '../spotify/auth';
import { forgetOnPi } from '../utils/forgetOnPi';
import { forgetSetupVerifier, reopenSetup, sendSetupReport, setupSignInRequest } from './registration';
import { endRestore } from './testSetup';

/** The steps the setup can be gone through again from. */
export type AgainStep = 'spotify' | 'soloist_sign_in' | 'presence';

/**
 * Has the setup stand at `step` again, or at Spotify with nobody signed in: true once the page is to be loaded again,
 * which opens the wizard there. False, with nothing changed, when countdown-server or the Pi does not answer. A setup
 * kept for testing stays as it is (testSetup.ts), so holding the logo puts back what this forgets.
 */
export async function setUpAgain(step: AgainStep): Promise<boolean> {
  if (!(await endRestore())) return false;
  const person = peopleOnKiosk().find(({ active }) => active);
  const from = person ? step : 'spotify';
  // A new verifier, so that no sign-in from before is taken for this one's.
  if (from === 'spotify') forgetSetupVerifier();
  const status = await sendSetupReport({
    finished: false,
    phone_paired: false,
    ...(from !== 'presence' && { soloist_signed_in: false }),
    ...(from === 'spotify' && { spotify_signed_in: false, spotify: await setupSignInRequest() })
  });
  if (status === null) return false;
  reopenSetup();
  if (!person) return true;
  const { spotifyId, phoneAddress } = person;
  if (from === 'spotify') forgetActivePerson();
  else linkPhone(spotifyId, '');
  await forgetOnPi({ spotifyId: from === 'presence' ? '' : spotifyId, phoneAddress });
  return true;
}
