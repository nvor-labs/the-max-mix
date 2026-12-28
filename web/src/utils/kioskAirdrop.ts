// AirDrop to the kiosk, through its service: a window in which an iPhone can send it one picture, here a screenshot of
// a Wi-Fi network's QR code. The kiosk has no Wi-Fi while a window is open, so whoever starts one stops it on leaving.

import type { ReadNetwork } from '../components/settings/WifiScanView';
import { KIOSK_SERVICE } from './kioskService';
import { parseWifiQr } from './wifiQr';

const STATES = ['idle', 'starting', 'waiting', 'received', 'failed'] as const;
const REASONS = ['radio', 'timeout'] as const;

/** Where AirDrop stands. `name` is what the kiosk is called in the phone's AirDrop sheet. */
export interface AirdropStatus {
  available: boolean;
  state: (typeof STATES)[number];
  name?: string;
  reason?: (typeof REASONS)[number];
}

/** What a received picture showed. */
export type AirdropPicture = { kind: 'network'; network: ReadNetwork } | { kind: 'not-wifi' | 'unsupported' };

function parseStatus(body: unknown): AirdropStatus | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const available = record['available'];
  const state = STATES.find(known => known === record['state']);
  if (typeof available !== 'boolean' || state === undefined) return undefined;
  const name = record['name'];
  const reason = REASONS.find(known => known === record['reason']);
  return {
    available,
    state,
    ...(typeof name === 'string' && name !== '' && { name }),
    ...(reason !== undefined && { reason })
  };
}

async function ask(path: string, init: RequestInit): Promise<AirdropStatus | undefined> {
  try {
    const response = await fetch(`${KIOSK_SERVICE}${path}`, init);
    return response.ok ? parseStatus(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

/** Undefined when the service does not answer, or is too old to know AirDrop. */
export function airdropStatus(signal: AbortSignal | null = null): Promise<AirdropStatus | undefined> {
  return ask('/airdrop', { signal });
}

// Each waits for the one before, so a stop never overtakes the start it ends.
let lastPost: Promise<unknown> = Promise.resolve();
function post(path: string): Promise<AirdropStatus | undefined> {
  const next = lastPost.then(() => ask(path, { method: 'POST' }));
  lastPost = next;
  return next;
}

/** Opens a window; undefined when the kiosk could not. */
export function startAirdrop(): Promise<AirdropStatus | undefined> {
  return post('/airdrop/start');
}

/** Ends the window, and the kiosk forgets any picture it got. */
export async function stopAirdrop(): Promise<void> {
  await post('/airdrop/stop');
}

async function textOfCode(picture: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const { decodeQr } = await import('./qrDecode');
    return await decodeQr(context.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    // The picture holds the Wi-Fi password, so nothing of it is kept.
    bitmap.close();
    canvas.width = 0;
  }
}

/** Fetches the received picture and reads its Wi-Fi code; undefined when there is no picture to fetch. */
export async function readAirdropPicture(signal: AbortSignal | null = null): Promise<AirdropPicture | undefined> {
  let picture: Blob;
  try {
    const response = await fetch(`${KIOSK_SERVICE}/airdrop/picture`, { signal, cache: 'no-store' });
    if (!response.ok) return undefined;
    picture = await response.blob();
  } catch {
    return undefined;
  }
  let text: string | null;
  try {
    text = await textOfCode(picture);
  } catch {
    text = null;
  }
  const network = text === null ? null : parseWifiQr(text);
  if (network === null) return { kind: 'not-wifi' };
  const { security } = network;
  return security === 'unsupported' ? { kind: 'unsupported' } : { kind: 'network', network: { ...network, security } };
}
