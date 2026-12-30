// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appFiles, appHeaders, contentSecurityPolicy, countdownApiOrigin, fileFor } from './app-files.ts';

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

/** A release folder with an index.html, a hashed script and module, and a `current` link to it. */
async function release(): Promise<{ current: string; folder: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-files-'));
  folders.push(root);
  const folder = path.join(root, 'releases', 'abc1234');
  await mkdir(path.join(folder, 'assets'), { recursive: true });
  await writeFile(path.join(folder, 'index.html'), '<p>app</p>');
  await writeFile(path.join(folder, 'assets', 'index-1a2b3c.js'), 'console.log(1)');
  await writeFile(path.join(folder, 'assets', 'maplibre-gl-worker-4d5e6f.mjs'), 'export {}');
  await writeFile(path.join(folder, 'logo.svg'), '<svg/>');
  const current = path.join(root, 'current');
  await symlink(folder, current);
  return { current, folder };
}

describe('fileFor', () => {
  it('maps / to index.html and other paths into the folder', () => {
    expect(fileFor('/app', '/')).toBe('/app/index.html');
    expect(fileFor('/app', '/?kiosk=1&pi_ref=v1.2.3')).toBe('/app/index.html');
    expect(fileFor('/app', '/assets/index-1a2b3c.js')).toBe('/app/assets/index-1a2b3c.js');
  });

  it('refuses paths that leave the folder, hidden files and paths with no extension', () => {
    expect(fileFor('/app', '/../etc/passwd')).toBeNull();
    expect(fileFor('/app', '/%2e%2e/etc/passwd')).toBeNull();
    expect(fileFor('/app', '/.env')).toBeNull();
    expect(fileFor('/app', '/settings')).toBeNull();
    expect(fileFor('/app', '/%E0%A4%A')).toBeNull();
  });
});

describe('appFiles', () => {
  it('serves the files, hashed ones to keep and the rest to check again', async () => {
    const { current } = await release();
    const files = appFiles(current);
    const page = await files('/');
    expect(page?.type).toBe('text/html; charset=utf-8');
    expect(page?.cache).toBe('no-cache');
    expect(page?.body.toString()).toBe('<p>app</p>');
    const script = await files('/assets/index-1a2b3c.js');
    expect(script?.type).toBe('text/javascript; charset=utf-8');
    expect(script?.cache).toBe('public, max-age=31536000, immutable');
    expect((await files('/logo.svg'))?.type).toBe('image/svg+xml');
    // A module worker (MapLibre's) is refused unless it comes as JavaScript, which nosniff leaves no guessing about.
    expect((await files('/assets/maplibre-gl-worker-4d5e6f.mjs'))?.type).toBe('text/javascript; charset=utf-8');
    expect(await files('/assets/missing.js')).toBeNull();
  });

  it('keeps serving the release it started with when `current` moves', async () => {
    const { current, folder } = await release();
    const files = appFiles(current);
    expect(await files('/')).not.toBeNull();
    const next = path.join(path.dirname(folder), 'def5678');
    await mkdir(next);
    await writeFile(path.join(next, 'index.html'), '<p>new</p>');
    await rm(current);
    await symlink(next, current);
    expect((await files('/'))?.body.toString()).toBe('<p>app</p>');
  });

  it("puts a friend's kiosk's name in the page, and only in the page", async () => {
    const { folder, current } = await release();
    await writeFile(path.join(folder, 'index.html'), '<html><head><title></title></head><body></body></html>');
    const files = appFiles(current, `Jack's <Tracks>`);
    expect((await files('/'))?.body.toString()).toBe(
      '<html><head><title></title><meta name="kiosk-name" content="Jack&#39;s &#60;Tracks&#62;" /></head><body></body></html>'
    );
    expect((await appFiles(current)('/'))?.body.toString()).not.toContain('kiosk-name');
  });

  it('says in the page whether Claude guides the setup, as it is by then', async () => {
    const { folder, current } = await release();
    await writeFile(path.join(folder, 'index.html'), '<html><head></head></html>');
    let isOn = false;
    const files = appFiles(current, undefined, () => Promise.resolve(isOn));
    expect((await files('/'))?.body.toString()).toBe('<html><head></head></html>');
    isOn = true;
    expect((await files('/'))?.body.toString()).toBe(
      '<html><head><meta name="claude-setup" content="on" /></head></html>'
    );
  });

  it('serves nothing without a folder', async () => {
    expect(await appFiles('')('/')).toBeNull();
    expect(await appFiles('/nowhere/at/all')('/')).toBeNull();
  });
});

/** The policy's sources for each directive. */
function directivesOf(policy: string): (directive: string) => string[] {
  const directives = new Map(
    policy.split(';').map(part => {
      const [name = '', ...sources] = part.trim().split(/\s+/);
      return [name, sources] as const;
    })
  );
  return directive => directives.get(directive) ?? [];
}

/** config.json as image/build.sh's app_config writes it for `countdown` (dev or production). */
function appConfig(countdown: 'dev' | 'production'): string {
  const script = new URL('../../image/build.sh', import.meta.url).pathname;
  const build = readFileSync(script, 'utf8');
  const at = build.indexOf('app_config() {');
  const end = build.indexOf('\n}\n', at);
  return execFileSync(
    '/bin/bash',
    ['-c', `${build.slice(at, end + 2)}\napp_config "$1" v1.2.3`, 'app_config', countdown],
    {
      encoding: 'utf8'
    }
  );
}

describe('appHeaders', () => {
  const policy = contentSecurityPolicy(['https://api.countdown.run']);
  const sources = directivesOf(policy);

  it('sends the Content-Security-Policy report-only, with where to report, beside the other security headers', () => {
    const headers = appHeaders(['https://api.countdown.run']);
    expect(headers['Content-Security-Policy-Report-Only']).toBe(policy);
    expect(headers).not.toHaveProperty('Content-Security-Policy');
    expect(headers).toMatchObject({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Reporting-Endpoints': 'csp="http://127.0.0.1:7341/csp-report"'
    });
    expect(sources('report-to')).toEqual(['csp']);
    expect(sources('report-uri')).toEqual(['http://127.0.0.1:7341/csp-report']);
  });

  it('allows nothing by default: scripts and styles only from the app, with WebAssembly but no eval or inline code', () => {
    expect(sources('default-src')).toEqual(["'none'"]);
    expect(sources('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(sources('style-src')).toEqual(["'self'"]);
    expect(sources('font-src')).toEqual(["'self'"]);
    expect(sources('worker-src')).toEqual(["'self'"]);
    expect(policy).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("'unsafe-eval'");
    for (const directive of ['object-src', 'base-uri', 'form-action', 'frame-ancestors']) {
      expect(sources(directive)).toEqual(["'none'"]);
    }
  });

  it("covers the kiosk server, countdown-server, Spotify's images and NRK's audio", () => {
    expect(sources('connect-src')).toEqual(
      expect.arrayContaining([
        'http://127.0.0.1:7341',
        'ws://127.0.0.1:7341',
        'https://api.countdown.run',
        'https://api.spotify.com',
        'https://accounts.spotify.com',
        'https://*.nrk.no',
        'https://nrk-pod-pd.telenorcdn.net'
      ])
    );
    expect(sources('img-src')).toEqual(
      expect.arrayContaining(['http://127.0.0.1:7341', 'https://api.countdown.run', 'https://*.scdn.co', 'blob:'])
    );
    expect(sources('media-src')).toEqual(['blob:', 'https://*.nrk.no', 'https://nrk-pod-pd.telenorcdn.net']);
    // The settings site is only ever a QR code.
    expect(policy).not.toContain('app.countdown');
  });

  it("lets a beta app ask production for the Pi's OAuth client, and load nothing else from there", () => {
    const beta = directivesOf(contentSecurityPolicy(['https://api.countdown.build']));
    expect(beta('connect-src')).toEqual(
      expect.arrayContaining(['https://api.countdown.build', 'https://api.countdown.run'])
    );
    expect(beta('img-src')).not.toContain('https://api.countdown.run');
  });

  it('names both countdown-servers when the config names none', () => {
    const fallback = directivesOf(contentSecurityPolicy());
    for (const directive of ['connect-src', 'img-src']) {
      expect(fallback(directive)).toEqual(
        expect.arrayContaining(['https://api.countdown.build', 'https://api.countdown.run'])
      );
    }
  });
});

describe('countdownApiOrigin', () => {
  it('reads the countdown-server API origin from the dev and the production config.json', async () => {
    expect(countdownApiOrigin(appConfig('dev'))).toBe('https://api.countdown.build');
    expect(countdownApiOrigin(appConfig('production'))).toBe('https://api.countdown.run');
    const local = await readFile(new URL('../../web/public/config.json', import.meta.url), 'utf8');
    expect(countdownApiOrigin(local)).toBe('https://api.countdown.build');
  });

  it('reads nothing from a config without one', () => {
    expect(countdownApiOrigin('{}')).toBeNull();
    expect(countdownApiOrigin('not json')).toBeNull();
    expect(countdownApiOrigin('{"countdownApi": "javascript:alert(1)"}')).toBeNull();
  });

  it("puts the release's countdown-server in the policy its files go out with", async () => {
    const { folder, current } = await release();
    await writeFile(path.join(folder, 'config.json'), appConfig('production'));
    const page = await appFiles(current)('/');
    const sources = directivesOf(page?.headers['Content-Security-Policy-Report-Only'] ?? '');
    expect(sources('connect-src')).toContain('https://api.countdown.run');
    expect(sources('img-src')).toContain('https://api.countdown.run');
    expect(page?.headers['Content-Security-Policy-Report-Only']).not.toContain('countdown.build');
  });
});
