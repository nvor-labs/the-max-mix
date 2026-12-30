// The requests about the setup kept for testing the setup wizard (test-setup.ts); only the copy of the app this service
// serves itself, never a hosted one, as with the OAuth clients (403):
//   GET  /test-setup           {"on", "restoring", "joining", "people", "devices"}: whether it is on, whether a restore is
//                              under way and joining the kept network, and what of it the app keeps in the browser: the
//                              people with their Spotify sign-ins, and the device on each countdown-server
//   POST /test-setup           {"on": boolean}   keep the setup from now on, or delete what is kept: 204
//   POST /test-setup/save      {"people"?, "devices"?}   keep these, and what the Pi itself has: 204
//   POST /test-setup/restore   put back what the Pi has none of, and say "restoring" until /done: 204, or 404 with
//                              nothing kept
//   POST /test-setup/done      the app has everything: 204
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isFromApp, LOCAL_ORIGIN, parseJsonBody, sendJson } from '../http.ts';
import { MAX_SAVE, parseSaveRequest } from '../test-setup.ts';
import type { TestSetup } from '../test-setup.ts';

const PATH = '/test-setup';

type TestSetupRoutes = Pick<TestSetup, 'state' | 'setOn' | 'save' | 'restore' | 'done'>;

/** Whether the request is one of the above, which handleTestSetup answers. */
export function isTestSetupRequest(url: string | undefined): boolean {
  return url === PATH || url?.startsWith(`${PATH}/`) === true;
}

/** Carries out one of the POSTs; the status to answer with. */
async function postStatus(request: IncomingMessage, setup: TestSetupRoutes): Promise<number> {
  switch (request.url) {
    case PATH: {
      const isOn = ((await parseJsonBody(request)) as { on?: unknown } | null)?.on;
      if (typeof isOn !== 'boolean') return 400;
      await setup.setOn(isOn);
      return 204;
    }
    case `${PATH}/save`: {
      const save = parseSaveRequest(await parseJsonBody(request, MAX_SAVE));
      if (save === null) return 400;
      await setup.save(save);
      return 204;
    }
    case `${PATH}/restore`: {
      return (await setup.restore()) ? 204 : 404;
    }
    case `${PATH}/done`: {
      await setup.done();
      return 204;
    }
    default: {
      return 404;
    }
  }
}

export async function handleTestSetup(
  request: IncomingMessage,
  response: ServerResponse,
  origin: string,
  setup: TestSetupRoutes
): Promise<void> {
  if (origin !== LOCAL_ORIGIN || !isFromApp(request, origin)) response.writeHead(403).end();
  else if (request.method === 'GET' && request.url === PATH) sendJson(response, 200, await setup.state());
  else response.writeHead(request.method === 'POST' ? await postStatus(request, setup) : 404).end();
}
