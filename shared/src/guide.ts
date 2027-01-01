// Claude, the guide through the setup, as the Pi's server (server/src/claude/) and the app (web/src/components/setup/)
// both know her.

/** What she is called on the screen. The page reader leaves out the part of the page that goes by it: her own words. */
export const GUIDE_NAME = 'Motherboard';

/** What she says in one turn: the words in her bubble, and up to MAX_CHIPS answers to tap under it. */
export interface GuideReply {
  say: string;
  chips: string[];
}

export const MAX_CHIPS = 3;
