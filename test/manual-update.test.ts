/**
 * Update button for copies not installed with the setup: finding the newest
 * release, and downloading its installer with size + SHA-512 checks
 * (against a fake GitHub on localhost).
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadInstaller, fetchLatestRelease, isNewer, parseLatestYml } from '../src/main/manualUpdate';

const REAL_YML = `version: 0.1.5
files:
  - url: Deism-Studio-Setup-0.1.5.exe
    sha512: EIjwcvI9L3ipTwwdDN6fHhv6PAi3XnNhPEkoRqAs1S1yA3ARz3U3BiJCh5EzQqr6k8jx97W0zt3bDxPo0AY7dQ==
    size: 122453252
path: Deism-Studio-Setup-0.1.5.exe
sha512: EIjwcvI9L3ipTwwdDN6fHhv6PAi3XnNhPEkoRqAs1S1yA3ARz3U3BiJCh5EzQqr6k8jx97W0zt3bDxPo0AY7dQ==
releaseDate: '2026-12-05T19:30:33.004Z'
`;

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-mu-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('versions and latest.yml', () => {
  it('compares versions', () => {
    expect(isNewer('0.1.5', '0.1.0')).toBe(true);
    expect(isNewer('0.2.0', '0.1.9')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.1.5', '0.1.5')).toBe(false);
    expect(isNewer('0.1.4', '0.1.5')).toBe(false);
    expect(isNewer('v0.1.10', '0.1.9')).toBe(true);
  });

  it('reads the installer entry of a real latest.yml', () => {
    expect(parseLatestYml(REAL_YML)).toEqual({
      version: '0.1.5',
      file: 'Deism-Studio-Setup-0.1.5.exe',
      sha512: 'EIjwcvI9L3ipTwwdDN6fHhv6PAi3XnNhPEkoRqAs1S1yA3ARz3U3BiJCh5EzQqr6k8jx97W0zt3bDxPo0AY7dQ==',
      size: 122453252,
    });
    expect(parseLatestYml('hello')).toBeNull();
  });
});

describe('fake GitHub release', () => {
  let srv: Server;
  let base = '';
  const installer = Buffer.from('MZ fake installer bytes '.repeat(5000));
  let serveBytes = installer;
  const sha = createHash('sha512').update(installer).digest('base64');
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = req.url ?? '';
      if (u === '/repos/Jordan0416/deism-studio/releases/latest') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ tag_name: 'v0.2.0', assets: [
          { name: 'latest.yml', browser_download_url: `${base}/dl/latest.yml`, size: 300 },
          { name: 'Deism-Studio-Setup-0.2.0.exe', browser_download_url: `${base}/dl/setup.exe`, size: installer.length },
          { name: 'Deism-Studio-Setup.exe', browser_download_url: `${base}/dl/setup.exe`, size: installer.length },
        ] }));
      }
      if (u === '/dl/latest.yml') return res.end(`version: 0.2.0\nfiles:\n  - url: Deism-Studio-Setup-0.2.0.exe\n    sha512: ${sha}\n    size: ${installer.length}\npath: Deism-Studio-Setup-0.2.0.exe\nsha512: ${sha}\n`);
      if (u === '/dl/setup.exe') return res.end(serveBytes);
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => srv.close(() => r())));

  it('finds the newest release and downloads a verified installer', async () => {
    const rel = await fetchLatestRelease(base);
    expect(rel).toMatchObject({ version: '0.2.0', installerName: 'Deism-Studio-Setup-0.2.0.exe', sha512: sha, size: installer.length });
    const steps: number[] = [];
    const file = await downloadInstaller(rel, path.join(tmp, 'ok'), (p) => steps.push(p));
    expect(path.basename(file)).toBe('Deism-Studio-Setup-0.2.0.exe');
    expect(steps.at(-1)).toBe(100);
  });

  it('deletes a tampered or truncated download instead of running it', async () => {
    const rel = await fetchLatestRelease(base);
    serveBytes = Buffer.from(installer);
    serveBytes[100] = serveBytes[100]! ^ 0xff; // same size, different bytes
    await expect(downloadInstaller(rel, path.join(tmp, 'bad'), () => undefined)).rejects.toThrow('checksum');
    expect(readdirSync(path.join(tmp, 'bad'))).toEqual([]);
    serveBytes = installer.subarray(0, 1000);
    await expect(downloadInstaller(rel, path.join(tmp, 'short'), () => undefined)).rejects.toThrow('incomplete');
    expect(existsSync(path.join(tmp, 'short', 'Deism-Studio-Setup-0.2.0.exe'))).toBe(false);
    serveBytes = installer;
  });

  it('refuses odd installer names', async () => {
    await expect(downloadInstaller({ version: '1', installerName: '..\\evil.exe', installerUrl: `${base}/dl/setup.exe`, sha512: sha, size: null }, tmp, () => undefined)).rejects.toThrow('Unexpected installer name');
  });
});
