// cspell:ignore podkast
// Serves the web app that is part of the Pi's image (KIOSK_APP_DIR, /opt/the-max-mix/app), so the kiosk starts the app
// with no internet. The folder is Vite's build (dist/) at the image's commit; a new one arrives only with a reboot into
// a new slot, so a page that is already open never asks for files that a newer release removed.
//   GET /                 index.html (the app takes everything else it needs from the query: ?kiosk=1&pi_ref=…), with
//                         a friend's kiosk's own name in <meta name="kiosk-name"> (web/src/brand.ts), and whether
//                         Claude guides the setup in <meta name="claude-setup"> (web/src/utils/claudeSetup.ts)
//   GET /assets/…         the built scripts, styles and images, whose names carry a hash of their content
//   GET /<file>           anything else at the top of the build (public/)
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { REGISTRY_API } from './registry.ts';

/** A file of the app: its media type, its bytes, how long the browser may keep it and its security headers. */
export interface AppFile {
  type: string;
  body: Buffer;
  cache: string;
  headers: Readonly<Record<string, string>>;
}

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

/** A hashed file never changes under its name; everything else is checked again on each load. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

/** This server, where the app is served from and which it calls for everything on the Pi (web/src/utils/kioskService.ts). */
const KIOSK = '127.0.0.1:7341';
/** Where Chromium sends the policy's violation reports (routes/system.ts, POST /csp-report). */
const CSP_REPORT_URL = `http://${KIOSK}/csp-report`;
/**
 * countdown-server's screens' API when the release's config.json names none that can be read: both servers' (the dev
 * one, countdown.build, that check builds and beta use, and the production one, countdown.run, that stable uses).
 */
export const COUNTDOWN_APIS = ['https://api.countdown.build', 'https://api.countdown.run'];
/** Spotify's Web API and the token endpoint the app signs in with (web/src/spotify). */
const SPOTIFY_API = ['https://api.spotify.com', 'https://accounts.spotify.com'];
/**
 * Cover art, playlist mosaics, generated playlist covers and profile pictures, from Spotify's CDNs (and Facebook's, for
 * older linked accounts).
 */
const SPOTIFY_IMAGES = ['https://*.scdn.co', 'https://*.spotifycdn.com', 'https://platform-lookaside.fbsbx.com'];
/**
 * NRK's podcast audio, via countdown-server's links: podkast.nrk.no (read by hls.js for HLS, or played as MP3), whose
 * MP3s redirect to Telenor's CDN, which the policy checks too.
 */
const NRK_AUDIO = ['https://*.nrk.no', 'https://nrk-pod-pd.telenorcdn.net'];
/** NRK's podcast covers. */
const NRK_IMAGES = 'https://gfx.nrk.no';

/**
 * The Content-Security-Policy for the app: what the app itself loads, with `countdownApis` the countdown-server API
 * origins its config.json names (the same code runs on beta and stable, whose config.json alone differs). The page talks
 * to Home Assistant and the lyrics services only through this server's /lights and /lyrics, so their hosts are not here.
 * No inline script or style: React's `style` props and MapLibre's go through the CSSOM, which the policy does not cover.
 * Report-only until it has been checked on a Pi: Chromium then blocks nothing and sends each violation to POST
 * /csp-report, which writes it to the journal, and fires `securitypolicyviolation`, which the debug console logs with
 * source "csp" (web/src/utils/debugLog.ts).
 */
export function contentSecurityPolicy(countdownApis: readonly string[] = COUNTDOWN_APIS): string {
  const countdown = countdownApis.join(' ');
  // A beta app also asks production for the Pi's OAuth client there, for the updater (web/src/countdown/registration.ts).
  const connectable = [...new Set([...countdownApis, REGISTRY_API])].join(' ');
  return [
    "default-src 'none'",
    // WebAssembly for the QR code reader (zxing-wasm); no eval and no inline script.
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    // Vite inlines small images as data: URLs; blob: is a recorded clip's preview; the kiosk server's camera and Sonos
    // art; dashboard backgrounds from countdown-server.
    `img-src 'self' http://${KIOSK} data: blob: ${countdown} ${SPOTIFY_IMAGES.join(' ')} ${NRK_IMAGES}`,
    "font-src 'self'",
    // Clips play from object URLs; hls.js feeds podcasts through Media Source (blob:); MP3 podcasts play directly.
    `media-src blob: ${NRK_AUDIO.join(' ')}`,
    // The kiosk server's HTTP, server-sent events and WebSockets, countdown-server, Spotify, NRK's HLS.
    `connect-src 'self' http://${KIOSK} ws://${KIOSK} ${connectable} ${SPOTIFY_API.join(' ')} ${NRK_AUDIO.join(' ')}`,
    // MapLibre's module worker; hls.js's ESM build runs without one.
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_URL}`,
    'report-to csp'
  ].join('; ');
}

/** The headers every app file goes out with, for the countdown-server API origins the release's config.json names. */
export function appHeaders(countdownApis?: readonly string[]): Readonly<Record<string, string>> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    // Still report-only: rename this header to Content-Security-Policy once
    // `journalctl _SYSTEMD_USER_UNIT=kiosk-server.service | grep csp` comes back empty on a beta and a stable Pi
    // (SECURITY.md). Nothing in the repository shows that yet.
    'Content-Security-Policy-Report-Only': contentSecurityPolicy(countdownApis),
    'Reporting-Endpoints': `csp="${CSP_REPORT_URL}"`
  };
}

/** The origin of config.json's `countdownApi` (web/src/config/runtimeConfig.ts), or null when it names none. */
export function countdownApiOrigin(config: string): string | null {
  try {
    const api = (JSON.parse(config) as { countdownApi?: unknown } | null)?.countdownApi;
    if (typeof api !== 'string') return null;
    const url = new URL(api);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The headers for the release in `root`, from its config.json. */
async function headersFor(root: string): Promise<Readonly<Record<string, string>>> {
  let origin: string | null = null;
  try {
    origin = countdownApiOrigin(await readFile(path.join(root, 'config.json'), 'utf8'));
  } catch {
    // No config.json: the policy names both countdown-servers.
  }
  return appHeaders(origin ? [origin] : undefined);
}

/**
 * The file of the app in `folder` that a GET of `url` asks for, or null when there is none (or the URL is not a plain
 * path inside the folder). The folder's link is followed once it is there, so one service serves one release however
 * `current` moves.
 */
export function appFiles(
  folder: string,
  kioskName?: string,
  isClaudeSetup?: () => Promise<boolean>
): (url: string) => Promise<AppFile | null> {
  let root: string | null = null;
  let headers: Readonly<Record<string, string>> | null = null;
  return async url => {
    // Until the first release is installed there is no folder; it is looked for again on the next request.
    root ??= await resolved(folder);
    const base = root;
    if (!base) return null;
    headers ??= await headersFor(base);
    const file = fileFor(base, url);
    if (!file) return null;
    try {
      const relative = path.relative(base, file);
      const read = await readFile(file);
      const body =
        relative === 'index.html'
          ? withTags(read, {
              ...(kioskName && { [KIOSK_NAME_META]: kioskName }),
              ...((await isClaudeSetup?.()) && { [CLAUDE_SETUP_META]: 'on' })
            })
          : read;
      const cache = relative.startsWith(`assets${path.sep}`) ? IMMUTABLE : REVALIDATE;
      return { type: TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body, cache, headers };
    } catch {
      return null;
    }
  };
}

/** The meta tag web/src/brand.ts reads the kiosk's name from. */
const KIOSK_NAME_META = 'kiosk-name';
/** The one web/src/utils/claudeSetup.ts reads whether Claude guides the setup from. */
const CLAUDE_SETUP_META = 'claude-setup';

/** index.html with a meta tag at the end of its head for each of `tags`. */
function withTags(page: Buffer, tags: Readonly<Record<string, string>>): Buffer {
  const html = page.toString('utf8');
  const at = html.indexOf('</head>');
  const added = Object.entries(tags).map(([name, content]) => {
    const escaped = content.replaceAll(/[&<>"']/g, character => `&#${character.codePointAt(0)};`);
    return `<meta name="${name}" content="${escaped}" />`;
  });
  return at === -1 || added.length === 0
    ? page
    : Buffer.from(html.slice(0, at) + added.join('') + html.slice(at), 'utf8');
}

/** The folder with its links followed, or null when there is none (until the first release is installed). */
async function resolved(folder: string): Promise<string | null> {
  if (!folder) return null;
  try {
    return await realpath(folder);
  } catch {
    return null;
  }
}

/** The path in `base` for the URL, or null for one that would leave it, is hidden or has no extension. */
export function fileFor(base: string, url: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url, 'http://localhost').pathname);
  } catch {
    return null;
  }
  if (pathname === '/') pathname = '/index.html';
  if (
    pathname.includes('\0') ||
    pathname.split('/').some(part => part.startsWith('.')) ||
    !path.posix.extname(pathname)
  ) {
    return null;
  }
  const file = path.join(base, pathname);
  return file.startsWith(base + path.sep) ? file : null;
}
