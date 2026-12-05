/**
 * Updates for copies that weren't installed with the setup (an unzipped or
 * dev-built folder): electron-updater can't update those in place, so the
 * update button finds the newest GitHub release, downloads its installer,
 * checks it against the SHA-512 in the release's latest.yml, and runs it.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const UPDATE_REPO = { owner: 'Jordan0416', repo: 'deism-studio' };
export const GITHUB_API = 'https://api.github.com';

export interface LatestRelease {
  version: string;
  installerName: string;
  installerUrl: string;
  sha512: string;
  size: number | null;
}

/** True when `a` is a newer x.y.z version than `b`. */
export function isNewer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

/** The installer entry of electron-builder's latest.yml. */
export function parseLatestYml(text: string): { version: string; file: string; sha512: string; size: number | null } | null {
  const version = /^version:\s*['"]?([0-9][^\s'"]*)/m.exec(text)?.[1];
  const file = /^\s*-\s*url:\s*['"]?([^\s'"]+\.exe)/m.exec(text)?.[1] ?? /^path:\s*['"]?([^\s'"]+\.exe)/m.exec(text)?.[1];
  // The sha512 right after the file entry, else the top-level one.
  const sha512 = /-\s*url:[^\n]*\n\s*sha512:\s*['"]?([A-Za-z0-9+/=]{80,})/m.exec(text)?.[1] ?? /^sha512:\s*['"]?([A-Za-z0-9+/=]{80,})/m.exec(text)?.[1];
  const size = Number(/-\s*url:[^\n]*\n\s*sha512:[^\n]*\n\s*size:\s*(\d+)/m.exec(text)?.[1]);
  if (!version || !file || !sha512) return null;
  return { version, file, sha512, size: Number.isFinite(size) && size > 0 ? size : null };
}

const headers = { 'user-agent': 'deism-studio-updater', accept: 'application/vnd.github+json' };

export async function fetchLatestRelease(api = GITHUB_API, repo = UPDATE_REPO): Promise<LatestRelease> {
  const r = await fetch(`${api}/repos/${repo.owner}/${repo.repo}/releases/latest`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(r.status === 404 ? 'No published release found.' : `GitHub answered ${r.status}.`);
  const rel = (await r.json()) as { assets?: { name: string; browser_download_url: string; size: number }[] };
  const assets = rel.assets ?? [];
  const yml = assets.find((a) => a.name === 'latest.yml');
  if (!yml) throw new Error('The latest release has no latest.yml.');
  const y = await fetch(yml.browser_download_url, { headers: { 'user-agent': headers['user-agent'] }, signal: AbortSignal.timeout(15_000) });
  if (!y.ok) throw new Error(`Could not read latest.yml (${y.status}).`);
  const info = parseLatestYml(await y.text());
  if (!info) throw new Error('latest.yml could not be read.');
  const exe = assets.find((a) => a.name === info.file);
  if (!exe) throw new Error(`The release is missing ${info.file}.`);
  return { version: info.version, installerName: exe.name, installerUrl: exe.browser_download_url, sha512: info.sha512, size: info.size ?? exe.size ?? null };
}

/** Download to `dir`, verifying size and SHA-512 (base64, as in latest.yml). Returns the file path. */
export async function downloadInstaller(rel: LatestRelease, dir: string, onProgress: (pct: number) => void): Promise<string> {
  if (!/^[A-Za-z0-9._-]+\.exe$/.test(rel.installerName)) throw new Error('Unexpected installer name.');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, rel.installerName);
  const part = `${file}.part`;
  const r = await fetch(rel.installerUrl, { headers: { 'user-agent': headers['user-agent'] } });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}).`);
  const total = rel.size ?? (Number(r.headers.get('content-length')) || 0);
  const hash = createHash('sha512');
  const out = createWriteStream(part);
  let got = 0;
  let last = -1;
  try {
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.byteLength;
      if (!out.write(value)) await new Promise<void>((res) => out.once('drain', () => res()));
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== last) onProgress((last = pct));
    }
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
  } catch (e) {
    out.destroy();
    await fs.rm(part, { force: true });
    throw e;
  }
  if (rel.size && got !== rel.size) {
    await fs.rm(part, { force: true });
    throw new Error('The download was incomplete. Try again.');
  }
  if (hash.digest('base64') !== rel.sha512) {
    await fs.rm(part, { force: true });
    throw new Error('The downloaded installer failed its checksum, so it was deleted.');
  }
  await fs.rm(file, { force: true });
  await fs.rename(part, file);
  return file;
}
