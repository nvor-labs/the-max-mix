// What is on the kiosk's screen, as text for Claude: Chromium's DevTools port (kiosk-session opens it on 127.0.0.1)
// answers the open page's accessibility tree, which is what a screen reader would say of it.
// It leaves the Pi, so nothing secret may be in it: what is typed into a box is never read, only that the box is filled
// in; the address goes without its query, where a sign-in puts its codes; and anything that looks like a key is hidden.
import { WebSocket } from 'ws';
import { GUIDE_NAME } from '../../../shared/src/guide.ts';

const DEVTOOLS = 'http://127.0.0.1:9222';
const TIMEOUT_MS = 5000;
/** Longer than any page of the wizard; a page that goes on for ever is cut here. */
const MAX_TEXT = 8000;

/** What the screen shows. */
export interface PageView {
  /** The page's address, without its query and fragment. */
  url: string;
  title: string;
  /** What is on it, top to bottom, a line each: a control's role before its name, and plain text as it is. */
  text: string;
}

/** The part of a DevTools accessibility node that is read. */
export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  childIds?: string[];
}

/** Boxes someone types into, whose text sits in the nodes under them. */
const INPUTS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
/** What only holds other nodes, or repeats the text above it. */
const SILENT = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'ListMarker', 'RootWebArea']);

/** Hides anything long and unbroken with both letters and digits in it, as keys and tokens are. */
export function hideKeys(text: string): string {
  return text.replaceAll(/[\w-]{20,}/g, word => (/\d/.test(word) && /[a-z]/i.test(word) ? '[hidden]' : word));
}

const textOf = (field: { value?: unknown } | undefined) => (typeof field?.value === 'string' ? field.value.trim() : '');

/** The accessibility tree as lines, in the order they are on the page. */
export function describeTree(nodes: readonly AxNode[]): string {
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const lines: string[] = [];
  const visit = (node: AxNode | undefined, parentName: string): void => {
    if (!node) return;
    const role = textOf(node.role);
    const name = textOf(node.name);
    // Claude's own bubble: he knows what he said.
    if (role === 'complementary' && name === GUIDE_NAME) return;
    if (!node.ignored && INPUTS.has(role)) {
      lines.push(`${role} "${name}"${textOf(node.value) ? ' (filled in)' : ' (empty)'}`);
      return;
    }
    if (name && !node.ignored && !SILENT.has(role)) {
      if (role !== 'StaticText') lines.push(`${role} "${name}"`);
      // A button's own words are its name already.
      else if (!parentName.includes(name)) lines.push(name);
    }
    const children = node.childIds ?? [];
    for (const id of children) visit(byId.get(id), node.ignored ? parentName : name);
  };
  visit(nodes[0], '');
  return hideKeys(lines.join('\n')).slice(0, MAX_TEXT);
}

/** Sends one DevTools command to a page and resolves with its result. */
function command(address: string, method: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address, { handshakeTimeout: TIMEOUT_MS });
    const end = (settle: () => void) => {
      clearTimeout(timer);
      socket.terminate();
      settle();
    };
    const fail = (error: Error) => {
      end(() => {
        reject(error);
      });
    };
    const timer = setTimeout(() => {
      fail(new Error(`${method} took too long`));
    }, TIMEOUT_MS);
    socket.on('error', fail);
    socket.on('open', () => {
      socket.send(JSON.stringify({ id: 1, method }));
    });
    socket.on('message', (data: Buffer) => {
      const answer = JSON.parse(data.toString('utf8')) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (answer.id !== 1) return;
      if (answer.error) fail(new Error(`${method}: ${answer.error.message ?? 'failed'}`));
      else {
        end(() => {
          resolve(answer.result);
        });
      }
    });
  });
}

/** Reads the page the kiosk's Chromium shows; rejects when Chromium does not answer. */
export async function readPage(devtools = DEVTOOLS): Promise<PageView> {
  const response = await fetch(`${devtools}/json/list`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const targets = (await response.json()) as {
    type: string;
    url: string;
    title: string;
    webSocketDebuggerUrl?: string;
  }[];
  // The one used last comes first.
  const page = targets.find(target => target.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('Chromium has no page open');
  const { nodes } = (await command(page.webSocketDebuggerUrl, 'Accessibility.getFullAXTree')) as { nodes: AxNode[] };
  return { url: page.url.split(/[?#]/, 1)[0] ?? '', title: hideKeys(page.title), text: describeTree(nodes) };
}
