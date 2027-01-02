// The tools Claude has in the setup. `say` is how she talks: Claude Sonnet 5.6 takes no forced tool and answers a JSON
// format or a tool, not both, but a tool's input always arrives whole and beside other calls, so her words come in the
// same answer as what she does. The app runs the others (web/src/guide/tools.ts), which is also where each refuses.
import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { MAX_CHIPS, MAX_CHIPS_BESIDE_WINDOW, PHONE_REQUESTS } from '../../../shared/src/guide.ts';
import type { GuideTools } from '../../../shared/src/guide.ts';

type Properties = Record<string, object>;

const describe = (name: string, description: string, properties: Properties = {}): Tool => ({
  name,
  description,
  // The API then keeps every call to its schema, but not to how long a list is.
  strict: true,
  input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
});

/** What she says, and the answers to tap under it. */
export const SAY = 'say';

const APP_TOOLS: Record<keyof GuideTools, [description: string, properties?: Properties]> = {
  show_setup_code: [
    'Shows a QR code on the tablet. Scanned with their phone’s camera, it opens the setup page there, where they sign in ' +
      'with the account they were sent, which makes the tablet theirs. Also for when the tablet is theirs already and ' +
      'they have lost that page: the same code brings it back. It takes the place of whatever else is open on the tablet, ' +
      'Spotify’s window too.'
  ],
  open_spotify_sign_in: [
    'Opens Spotify’s own sign-in page in a window on the tablet, beside you. The tablet types their email and the code ' +
      'Spotify sends them into it, once their phone has given them (ask_phone): open the window first, then ask. It closes ' +
      'by itself once they are in. Needs the tablet to be theirs.'
  ],
  ask_phone: [
    'Asks for one thing on the setup page on their phone, in place of whatever it asked for before. You are never told ' +
      'what they gave, only that they did. Nothing shows on the tablet, so tell them to look at their phone.',
    {
      kind: {
        type: 'string',
        enum: [...PHONE_REQUESTS],
        description:
          'spotify_email: they type the email they use for Spotify. spotify_email_known: they have told you that it is ' +
          'the one they signed in to the setup page with, so their phone gives it by itself. spotify_code: they type the ' +
          'code Spotify has just sent them. location: they share where the tablet is. Their phone lets them type a ' +
          'postcode instead once they have said no to sharing, or when it takes long.'
      }
    }
  ],
  open_number_pad: [
    'Puts big number keys on the tablet, which type straight into the box for Spotify’s code. For someone who has the ' +
      'code but can’t use the setup page on their phone. Only while Spotify’s window is asking for a code.'
  ],
  get_soloist_key: [
    'Gets the key the tablet’s own Spotify player needs, from Spotify’s developer page, with nothing shown. The tablet ' +
      'starts on this by itself once they are signed in to Spotify, so you only need it when it stopped. If Spotify wants ' +
      'something from them first, such as accepting its terms, a window opens on that page and you are told.'
  ],
  show_pick_in_spotify: [
    'Shows a drawing of the list in the Spotify app on their phone where they pick the tablet as the speaker. ' +
      'Picking it once is what signs the tablet’s player in. Needs the key (get_soloist_key).'
  ],
  list_stops: [
    'Lists the stations and bus stops near the tablet, with their lines, so that you can offer the ones that fit how ' +
      'they get about. Needs the location.'
  ],
  save_stops: [
    'Puts the departures of these stops on the tablet’s dashboard, in place of any it had. Only stops from list_stops.',
    {
      ids: { type: 'array', items: { type: 'string' }, description: 'The numbers list_stops gave them, such as "2".' }
    }
  ],
  look_for_phone: [
    'Has the tablet listen for phones nearby over Bluetooth, for two minutes. A phone is heard once its own Bluetooth ' +
      'settings page is open, so tell them to open Settings, then Bluetooth, and stay there. You are told the names it ' +
      'hears. Needs them to be signed in to Spotify.'
  ],
  pair_phone: [
    'Pairs the phone they have said is theirs. Their phone then asks them to confirm a number, which the tablet shows ' +
      'too, and they tap Pair there. Never pair one they haven’t said yes to.',
    { id: { type: 'string', description: 'The number the phone was given when it was heard, such as "1".' } }
  ],
  finish_setup: [
    'Has the tablet check that everything is done, and finishes the setup if it is. If something is missing it tells you ' +
      'what, and the setup goes on. Only this finishes the setup: nothing is finished because you say so.'
  ]
};

export const TOOLS: Tool[] = [
  describe(
    SAY,
    'Says something to the person, in the speech bubble beside you: the only way they hear you. Use it in every answer, ' +
      'first, together with any other tools you need, and once.',
    {
      words: { type: 'string', description: 'What you say: plain text, one or two short sentences.' },
      answers: {
        type: 'array',
        items: { type: 'string' },
        description: `Up to ${MAX_CHIPS} short answers they can tap, in their words, or ${MAX_CHIPS_BESIDE_WINDOW} while Spotify’s window is open; none when there is nothing to answer.`
      }
    }
  ),
  ...Object.entries(APP_TOOLS).map(([name, [description, properties]]) => describe(name, description, properties))
];

/** Whether the app has a tool of this name. */
export const isAppTool = (name: string): name is keyof GuideTools => Object.hasOwn(APP_TOOLS, name);
