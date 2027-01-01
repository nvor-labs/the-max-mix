// @vitest-environment node
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { describeTree, hideKeys, hideSecrets, readPage } from './page.ts';
import type { AxNode } from './page.ts';

const node = (nodeId: string, role: string, name: string, childIds: string[] = [], value = ''): AxNode => ({
  nodeId,
  role: { value: role },
  name: { value: name },
  childIds,
  ...(value && { value: { value } })
});

const TREE: AxNode[] = [
  node('1', 'RootWebArea', 'The Max Mix', ['2', '3', '5']),
  node('5', 'textbox', 'API key', ['6'], 'typed-secret'),
  node('6', 'StaticText', 'typed-secret'),
  { nodeId: '2', ignored: true, childIds: ['4'] },
  node('3', 'button', 'Start', ['7']),
  node('7', 'StaticText', 'Start'),
  node('4', 'StaticText', 'Scan to proceed.')
];

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** A DevTools port with one page open, or none, that answers every command with `answer`. */
async function devtools(answer: object, hasPage = true): Promise<string> {
  const server = createServer((_request, response) => {
    const { port } = server.address() as AddressInfo;
    const worker = { type: 'service_worker', url: 'https://example.com/sw.js', title: '' };
    const page = {
      type: 'page',
      url: 'http://127.0.0.1:7341/setup?code=secret#here',
      title: 'The Max Mix',
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/1`
    };
    response.end(JSON.stringify(hasPage ? [worker, page] : [worker]));
  });
  new WebSocketServer({ server }).on('connection', socket => {
    socket.on('message', () => {
      socket.send(JSON.stringify({ method: 'Some.event' }));
      socket.send(JSON.stringify({ id: 1, ...answer }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('describeTree', () => {
  it('says what is on the page in its order, and that a box is filled in but never with what', () => {
    expect(describeTree(TREE)).toBe('Scan to proceed.\nbutton "Start"\ntextbox "API key" (filled in)');
    expect(describeTree([node('1', 'textbox', 'Postcode')])).toBe('textbox "Postcode" (empty)');
    expect(describeTree([])).toBe('');
  });

  it('never says a key set as code, whatever it looks like', () => {
    const page = [
      node('1', 'RootWebArea', 'Soloist', ['2', '3', '5']),
      node('2', 'StaticText', 'Your API key'),
      node('3', 'code', '', ['4']),
      node('4', 'StaticText', 'AbC1.dE2f+gH3'),
      node('5', 'button', 'Copy')
    ];
    expect(describeTree(page)).toBe('Your API key\n[hidden]\nbutton "Copy"');
  });
});

describe('hideKeys', () => {
  it('hides what looks like a key and leaves words alone', () => {
    expect(hideKeys('Your key: a1b2c3d4e5f6a7b8c9d0e1f2.')).toBe('Your key: [hidden].');
    expect(hideKeys('We sent a code to max@example.com, to log in')).toBe('We sent a code to [hidden] to log in');
    expect(hideKeys('Soloist: spak_AbCd (copied)')).toBe('Soloist: [hidden] (copied)');
    expect(hideKeys('The internationalisation of The Max Mix 4')).toBe('The internationalisation of The Max Mix 4');
  });
});

describe('hideSecrets', () => {
  it('hides a code however it is written, and the street half of a UK postcode, and leaves buses and stops alone', () => {
    expect(hideSecrets('It says 492057, or 492 057, or 492-057, or 4 9 2 0 5 7!')).toBe(
      'It says [hidden], or [hidden], or [hidden], or [hidden]!'
    );
    expect(hideSecrets('I live at se17 2pu or N1C4AG')).toBe('I live at se17 [hidden] or N1C [hidden]');
    expect(hideSecrets('51.4928, -0.0987')).toBe('[hidden], [hidden]');
    const fine = 'The 12, 148 and N68 from Stop K, 10 minutes to E1, 2.5 miles. ZIP 10036, code 0184';
    expect(hideSecrets(fine)).toBe(fine);
    expect(hideSecrets('max@example.com')).toBe('[hidden]');
  });
});

describe('readPage', () => {
  it('reads the open page, without the query of its address', async () => {
    expect(await readPage(await devtools({ result: { nodes: TREE } }))).toEqual({
      url: 'http://127.0.0.1:7341/setup',
      title: 'The Max Mix',
      text: 'Scan to proceed.\nbutton "Start"\ntextbox "API key" (filled in)'
    });
  });

  it('rejects when Chromium has no page or refuses', async () => {
    await expect(readPage(await devtools({}, false))).rejects.toThrow('no page open');
    await expect(readPage(await devtools({ error: { message: 'gone' } }))).rejects.toThrow('gone');
  });
});
