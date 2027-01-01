import type { SpotifySignIn as ServerSignIn } from 'countdown-api';
import { useSetupSignIn } from '../../hooks/usePhoneSignIn';
import { closeWindow } from '../../utils/kioskWindow';
import { reloadPage } from './useFirstSetup';

/**
 * Finishes the sign-in the server made for the phone from the challenge the kiosk reported (useSetupSignIn), once the
 * setup's status names it.
 */
export default function SpotifySignIn({ signIn }: Readonly<{ signIn: ServerSignIn | undefined }>) {
  // The guided wizard's window is still on its own sign-in, which nobody needs any more.
  useSetupSignIn(signIn, () => void closeWindow().then(reloadPage));
  return null;
}
