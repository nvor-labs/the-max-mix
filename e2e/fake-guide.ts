// The setup that Claude runs, on the Pi's side (server/src/claude/): the real conversation, with a scripted Claude behind
// it, and the window over the page that Spotify is signed in to in. The conversation is checked as the API would check it
// on every turn, across the page's reloads too.
import type { Message, MessageParam } from '@anthropic-ai/sdk/resources/messages';
import type { Page } from '@playwright/test';
import { checkConversation, speaks, textOf } from '../server/src/claude/fixtures.ts';
import { Guide } from '../server/src/claude/guide.ts';
import type { Turn } from '../server/src/claude/guide.ts';
import type { PageView } from '../server/src/claude/page.ts';

const PI = 'http://127.0.0.1:7341';

/** What she does in the first turn in which she is told something like this. */
export type Cue = [told: RegExp, does: Pick<Message, 'content' | 'stop_reason'>];

/**
 * Has the kiosk set up by Claude, whose part is `script`: in each turn she takes the first cue left that fits what she is
 * told, and says nothing when none does. `readWindow` is what the window over the page shows her.
 */
export async function fakeGuide(page: Page, script: Cue[], readWindow: () => PageView | null) {
  const turns: string[] = [];
  let conversation: readonly MessageParam[] = [];
  const guide = new Guide({
    readPopup: () => Promise.resolve(readWindow()),
    send: ({ messages }) => {
      checkConversation(messages);
      conversation = messages;
      const told = messages.at(-1);
      if (!told) throw new Error('She was told nothing');
      const text = textOf(told);
      turns.push(text);
      const at = script.findIndex(([cue]) => cue.test(text));
      const [cue] = at === -1 ? [] : script.splice(at, 1);
      return Promise.resolve(cue?.[1] ?? speaks(null));
    }
  });
  // The setting, as the Pi says it in the page it serves (server/src/app-files.ts).
  await page.route('/?kiosk=1', async route => {
    const response = await route.fetch();
    const html = await response.text();
    const body = html.replace('</head>', '<meta name="claude-setup" content="on" /></head>');
    return route.fulfill({ response, body });
  });
  await page.route(`${PI}/claude/turn`, async route => {
    const { server, secret, ...news } = route.request().postDataJSON() as Omit<Turn, 'device'> & Turn['device'];
    return route.fulfill({ json: await guide.turn({ ...news, device: { server, secret } }) });
  });
  return {
    /** What she was told in each turn. */
    turns,
    /** The cues nobody gave her yet. */
    left: () => script.map(([cue]) => cue.source),
    /** All of it, as it was sent the last time. */
    conversation: () => JSON.stringify(conversation)
  };
}

/** What Spotify's page in the window waits for, `in` once it has signed them in. */
type Login = 'email' | 'code' | 'in';

/**
 * The window over the page (server/src/popup.ts) on Spotify's sign-in. The Pi types what their phone has left
 * (`left`) as soon as the page has a box for it, and the last of that signs them in (`onSignedIn`). The Soloist key is
 * then there to read in the background, which saves it (`onKey`).
 */
export async function fakeWindow(
  page: Page,
  { left, onSignedIn, onKey }: { left: ReadonlySet<Login>; onSignedIn: () => void; onKey: () => void }
) {
  let isOpen = false;
  let login: Login = 'email';
  await page.route(`${PI}/popup**`, route => route.fulfill({ status: 404 }));
  await page.route(`${PI}/popup/**`, route => {
    const { pathname } = new URL(route.request().url());
    switch (pathname) {
      case '/popup/open': {
        isOpen = true;
        return route.fulfill({ json: {} });
      }
      case '/popup/close': {
        isOpen = false;
        return route.fulfill({ json: {} });
      }
      case '/popup/spotify-login': {
        if (login === 'email' && left.has('email')) login = 'code';
        else if (login === 'code' && left.has('code')) {
          login = 'in';
          onSignedIn();
        }
        return route.fulfill({ json: { box: login === 'in' ? null : login } });
      }
      case '/popup/soloist-key/background': {
        if (isOpen && login === 'in') onKey();
        return route.fulfill({ json: { key: isOpen && login === 'in' ? 'saved' : 'none' } });
      }
      default: {
        return route.fulfill({ status: 404 });
      }
    }
  });
  await page.route(`${PI}/popup`, route =>
    route.fulfill({ json: isOpen ? { url: 'https://accounts.spotify.com/login', title: 'Log in' } : null })
  );
  return {
    isOpen: () => isOpen,
    /** What she reads of it: Spotify says where it sent the code. */
    read: (sentTo: string): PageView | null =>
      isOpen && login !== 'in'
        ? { url: 'https://accounts.spotify.com/login', title: 'Log in', text: `Enter the code we sent to ${sentTo}` }
        : null
  };
}
