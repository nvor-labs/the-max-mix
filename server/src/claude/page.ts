// What is in the window over the kiosk's page (popup.ts), as text for Claude: its DevTools port answers the open page's
// accessibility tree, which is what a screen reader would say of it.
// It leaves the Pi, so nothing secret may be in it: what is typed into a box is never read, only that the box is filled
// in; the address goes without its query, where a sign-in puts its codes; and email addresses, anything set as code (as
// Spotify's page sets the Soloist key) and anything that looks like a key are hidden.
import { connect, openPage, plainAddress } from '../devtools.ts';

/** Longer than any page of a sign-in; a page that goes on for ever is cut here. */
const MAX_TEXT = 8000;

/** What a page shows. */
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

/** Hides email addresses, Soloist keys (spak_…), and anything long and unbroken with both letters and digits in it, as keys and tokens are. */
export function hideKeys(text: string): string {
  return text
    .replaceAll(/spak_\S*/gi, '[hidden]')
    .replaceAll(/\S+/g, word => (/.@./.test(word) ? '[hidden]' : word))
    .replaceAll(/[\w-]{20,}/g, word => (/\d/.test(word) && /[a-z]/i.test(word) ? '[hidden]' : word));
}

/** A code as people write one: six digits or more, whole, in threes, in twos, or one by one. */
const CODES = [
  /\d{6,}/g,
  /\b\d{3}[\s.-]\d{3}\b/g,
  /\b\d{2}[\s.-]\d{2}[\s.-]\d{2}\b/g,
  /\b\d[\s.,-]{1,2}\d[\s.,-]{1,2}\d[\s.,-]{1,2}\d[\s.,-]{1,2}\d[\s.,-]{1,2}\d\b/g
];
/** A latitude or a longitude: three decimals say where someone is to within a street. */
const COORDINATE = /-?\b\d{1,3}\.\d{3,}/g;
/** A UK postcode: the half that says the area, which several thousand homes share, and the half that says the street. */
const UK_POSTCODE = /\b([a-z]{1,2}\d[a-z\d]?)[\s-]*\d[a-z]{2}\b/gi;

/** What is hidden in full of all that Claude is told. A position first, as its decimals can look like a code. */
const SECRETS = [COORDINATE, ...CODES];

/** Hides what hideKeys does, and any code, position and the street half of a UK postcode: for all that Claude is told. */
export const hideSecrets = (text: string): string => {
  let hidden = hideKeys(text);
  for (const secret of SECRETS) hidden = hidden.replaceAll(secret, '[hidden]');
  return hidden.replaceAll(UK_POSTCODE, '$1 [hidden]');
};

const textOf = (field: { value?: unknown } | undefined) => (typeof field?.value === 'string' ? field.value.trim() : '');

/** The line for a node whose contents are never read, as they may be secret; null for any other. */
function describeClosed(node: AxNode): string | null {
  const role = textOf(node.role);
  // Spotify sets the Soloist key as code. A key can look like anything, so hideKeys may not know it for one.
  if (role === 'code') return '[hidden]';
  if (node.ignored || !INPUTS.has(role)) return null;
  return `${role} "${textOf(node.name)}"${textOf(node.value) ? ' (filled in)' : ' (empty)'}`;
}

/** The accessibility tree as lines, in the order they are on the page. */
export function describeTree(nodes: readonly AxNode[]): string {
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const lines: string[] = [];
  const visit = (node: AxNode | undefined, parentName: string): void => {
    if (!node) return;
    const role = textOf(node.role);
    const name = textOf(node.name);
    const closed = describeClosed(node);
    if (closed !== null) {
      lines.push(closed);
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

/** Reads the page the browser on this DevTools port shows; rejects when it does not answer. */
export async function readPage(devtools: string): Promise<PageView> {
  const page = await openPage(devtools);
  if (!page) throw new Error('Chromium has no page open');
  const connection = await connect(page.address);
  try {
    const { nodes } = (await connection.send('Accessibility.getFullAXTree')) as { nodes: AxNode[] };
    return { url: plainAddress(page.url), title: hideKeys(page.title), text: describeTree(nodes) };
  } finally {
    connection.close();
  }
}
