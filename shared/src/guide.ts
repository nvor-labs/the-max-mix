// Claude, the guide through the setup, as the Pi's server (server/src/claude/) and the app (web/src/components/setup/)
// both know him.

/** What he is called on the screen. The page reader leaves out the part of the page that goes by it: his own words. */
export const GUIDE_NAME = 'Claude';

/** What he says in one turn: the words in his bubble, and up to MAX_CHIPS answers to tap under it. */
export interface GuideReply {
  say: string;
  chips: string[];
}

export const MAX_CHIPS = 3;
