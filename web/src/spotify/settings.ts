// The app's Spotify client ID. It is public by design (sign-in uses PKCE and there is no client secret), so it lives in the
// code and users never enter it.
const SPOTIFY_CLIENT_ID = '79012ca710ca4dd5ad18c2973510b670';

export function getClientId(): string {
  return SPOTIFY_CLIENT_ID;
}

/** Reload the app so it picks up the stored preferences. */
export function reloadSettings(): void {
  location.reload();
}
