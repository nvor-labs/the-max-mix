// Claude, the guide through the setup, as the Pi's server (server/src/claude/) and the app (web/src/guide/) both know
// her: what a turn takes, and what it answers.

/** What she is called on the screen. Who she is there is in server/src/claude/character.md. */
export const GUIDE_NAME = 'Motherboard';

export const MAX_CHIPS = 3;
/** How many of them there is room for beside Spotify's window, above its keyboard. */
export const MAX_CHIPS_BESIDE_WINDOW = 2;

/** What the owner's phone can be asked for (countdown-api's SetupPhoneRequest). */
export const PHONE_REQUESTS = ['spotify_email', 'spotify_email_known', 'spotify_code', 'location'] as const;
export type PhoneRequestKind = (typeof PHONE_REQUESTS)[number];

/** The tools the app runs for her, each with what she gives it. What each does is in server/src/claude/tools.ts. */
export interface GuideTools {
  show_setup_code: Record<string, never>;
  open_spotify_sign_in: Record<string, never>;
  ask_phone: { kind: PhoneRequestKind };
  open_number_pad: Record<string, never>;
  get_soloist_key: Record<string, never>;
  show_pick_in_spotify: Record<string, never>;
  list_stops: Record<string, never>;
  save_stops: { ids: string[] };
  look_for_phone: Record<string, never>;
  pair_phone: { id: string };
  finish_setup: Record<string, never>;
}

/** One tool she wants run, by the id its result goes back with. */
export type ToolCall = {
  [Name in keyof GuideTools]: { id: string; name: Name; input: GuideTools[Name] };
}[keyof GuideTools];

/** What came of a tool: what is true now, or (`isRefused`) what has to happen before it can be done. */
export interface ToolResult {
  id: string;
  text: string;
  isRefused: boolean;
}

/** What the app tells her in one turn. */
export interface GuideNews {
  /** What the person tapped or typed, or null when only something happened. */
  said: string | null;
  /** The words of hers that it was said to, when she had said something else by then; otherwise null. */
  saidTo: string | null;
  /** What happened since the last turn, a line each. */
  events: string[];
  /** What is still missing, when she left it at that with nothing under way; otherwise null. */
  check: string | null;
  /** What came of the tools she wanted last. */
  results: ToolResult[];
  /** How the setup stands now, as the app sees it. */
  state: string;
}

/** What she says and does in one turn: the words for her bubble (null for none), up to MAX_CHIPS answers, and tools. */
export interface GuideReply {
  say: string | null;
  chips: string[];
  tools: ToolCall[];
}
