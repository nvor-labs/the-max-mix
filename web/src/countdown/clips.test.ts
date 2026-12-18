import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../vendor/countdown-api/src/countdown_api/fixtures/clips.json';
import { clipInbox, clipMedia, clipRecipients, deleteClip, markClipHeard, sendClip } from './clips';
import { serverClient } from './config';

vi.mock('./config', () => ({ serverClient: vi.fn() }));

const SECRET = 'not-a-real-secret';
const BASE = 'https://countdown.build';
const [FIRST] = fixture.inbox.clips;

function answer(status: number, body?: unknown, contentType = 'application/json') {
  type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  let text: string | null = null;
  if (body !== undefined && status !== 204) text = typeof body === 'string' ? body : JSON.stringify(body);
  const fetch = vi.fn<Fetch>(() =>
    Promise.resolve(new Response(text, { status, headers: { 'Content-Type': contentType } }))
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function unreachable() {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
  );
}

/** The request a fetch was called with, but for its signal and body (jsdom's, which Node's Request doesn't take). */
function requestOf(fetch: ReturnType<typeof answer>): Request {
  const [input, init] = fetch.mock.calls[0] ?? [''];
  return new Request(input, { ...init, signal: null, body: null });
}

/** The form a fetch was called with. */
function formOf(fetch: ReturnType<typeof answer>): FormData {
  const body = fetch.mock.calls[0]?.[1]?.body;
  if (!(body instanceof FormData)) throw new TypeError('fetch was not given a form');
  return body;
}

beforeEach(() => {
  vi.mocked(serverClient).mockReturnValue({ baseUrl: BASE, secret: SECRET });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('clipRecipients', () => {
  it('lists the other tablets, with the device secret', async () => {
    const fetch = answer(200, fixture.recipients);
    await expect(clipRecipients()).resolves.toEqual([
      { deviceId: '3d4e5f607182', name: 'hallway' },
      { deviceId: '1b2c3d4e5f60', name: 'Kitchen' },
      { deviceId: '2c3d4e5f6071', name: 'Screen 2c3d4e' }
    ]);
    const request = requestOf(fetch);
    expect(request.url).toBe(`${BASE}/api/devices/clips/recipients`);
    expect(request.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
  });

  it('says why there is no answer', async () => {
    answer(409, { error: 'not paired' });
    await expect(clipRecipients()).resolves.toBe('unpaired');
    answer(503, { error: 'off' });
    await expect(clipRecipients(new AbortController().signal)).resolves.toBe('off');
    answer(401);
    await expect(clipRecipients()).resolves.toBeNull();
    unreachable();
    await expect(clipRecipients()).resolves.toBeNull();
    vi.mocked(serverClient).mockReturnValue(null);
    await expect(clipRecipients()).resolves.toBeNull();
  });
});

describe('clipInbox', () => {
  it('lists the clips sent here, newest first', async () => {
    answer(200, fixture.inbox);
    const clips = await clipInbox(new AbortController().signal);
    expect(clips).toEqual([
      {
        id: FIRST?.id,
        from: { deviceId: '1b2c3d4e5f60', name: 'Kitchen' },
        kind: 'video',
        durationMs: 42_850,
        sentAt: FIRST?.sent_at,
        expiresAt: FIRST?.expires_at,
        heard: false
      },
      expect.objectContaining({ kind: 'audio', heard: true })
    ]);
  });

  it('says when the server has no clips, and nothing when it cannot be asked', async () => {
    answer(404);
    await expect(clipInbox()).resolves.toBe('off');
    unreachable();
    await expect(clipInbox()).resolves.toBeNull();
    vi.mocked(serverClient).mockReturnValue(null);
    await expect(clipInbox()).resolves.toBeNull();
  });
});

describe('clipMedia', () => {
  it('fetches a clip’s bytes with the device secret', async () => {
    const fetch = answer(200, 'webm', 'video/webm');
    const blob = await clipMedia('c1', new AbortController().signal);
    expect(blob?.type).toBe('video/webm');
    const request = requestOf(fetch);
    expect(request.url).toBe(`${BASE}/api/devices/clips/c1/media`);
    expect(request.headers.get('Authorization')).toBe(`Bearer ${SECRET}`);
  });

  it('has none for a clip that is gone or cannot be had', async () => {
    answer(404, { error: 'gone' });
    await expect(clipMedia('c1')).resolves.toBeNull();
    unreachable();
    await expect(clipMedia('c1')).resolves.toBeNull();
    vi.mocked(serverClient).mockReturnValue(null);
    await expect(clipMedia('c1')).resolves.toBeNull();
  });
});

describe('sendClip', () => {
  const clip = {
    blob: new Blob(['webm'], { type: 'audio/webm;codecs=opus' }),
    kind: 'audio' as const,
    durationMs: 8320.4,
    recipients: ['1b2c3d4e5f60', '2c3d4e5f6071']
  };

  it('sends the file as WebM with its kind, length and a part per recipient', async () => {
    const fetch = answer(201, fixture.sent);
    await expect(sendClip(clip)).resolves.toEqual({ sentTo: fixture.sent.sent_to });
    const request = requestOf(fetch);
    expect(request.method).toBe('POST');
    expect(request.url).toBe(`${BASE}/api/devices/clips`);
    const form = formOf(fetch);
    expect(form.get('kind')).toBe('audio');
    expect(form.get('duration_ms')).toBe('8320');
    expect(form.getAll('recipients')).toEqual(clip.recipients);
    expect((form.get('file') as Blob).type).toBe('audio/webm');
  });

  it('says why a clip did not go', async () => {
    answer(413, { error: 'too big' });
    await expect(sendClip(clip)).resolves.toEqual({ error: 'too-big' });
    answer(400, { error: 'unknown recipient' });
    await expect(sendClip(clip)).resolves.toEqual({ error: 'rejected' });
    answer(502, { error: 'matrix' });
    await expect(sendClip(clip)).resolves.toEqual({ error: 'failed' });
    unreachable();
    await expect(sendClip(clip)).resolves.toEqual({ error: 'failed' });
    vi.mocked(serverClient).mockReturnValue(null);
    await expect(sendClip(clip)).resolves.toEqual({ error: 'failed' });
  });

  it('names a file without a type by its kind', async () => {
    const fetch = answer(201, fixture.sent);
    await sendClip({ ...clip, kind: 'video', blob: new Blob(['webm']) });
    const form = formOf(fetch);
    expect((form.get('file') as Blob).type).toBe('video/webm');
  });
});

describe('markClipHeard and deleteClip', () => {
  it('tell the server, and answer whether it took it', async () => {
    const fetch = answer(204);
    await expect(markClipHeard('c1')).resolves.toBe(true);
    expect(requestOf(fetch).url).toBe(`${BASE}/api/devices/clips/c1/heard`);
    const deleted = answer(204);
    await expect(deleteClip('c1')).resolves.toBe(true);
    expect(requestOf(deleted).method).toBe('DELETE');
    answer(401);
    await expect(markClipHeard('c1')).resolves.toBe(false);
    await expect(deleteClip('c1')).resolves.toBe(false);
    unreachable();
    await expect(markClipHeard('c1')).resolves.toBe(false);
    await expect(deleteClip('c1')).resolves.toBe(false);
    vi.mocked(serverClient).mockReturnValue(null);
    await expect(markClipHeard('c1')).resolves.toBe(false);
    await expect(deleteClip('c1')).resolves.toBe(false);
  });
});

describe('a build that mocks the server', () => {
  it('answers from countdown-api’s example clips, and remembers heard and deleted ones', async () => {
    vi.stubEnv('VITE_COUNTDOWN_CONFIG', 'mock');
    const fetch = answer(500);
    await expect(clipRecipients()).resolves.toHaveLength(3);
    const inbox = await clipInbox();
    expect(inbox).toHaveLength(2);
    await expect(markClipHeard(FIRST?.id ?? '')).resolves.toBe(true);
    await expect(clipInbox()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: FIRST?.id, heard: true })])
    );
    await expect(deleteClip(FIRST?.id ?? '')).resolves.toBe(true);
    await expect(clipInbox()).resolves.toHaveLength(1);
    await expect(clipMedia('x')).resolves.toBeNull();
    await expect(sendClip({ blob: new Blob([]), kind: 'audio', durationMs: 1, recipients: ['a'] })).resolves.toEqual({
      sentTo: ['a']
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
