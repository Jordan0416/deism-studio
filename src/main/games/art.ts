/**
 * Game pictures for profiles:
 *  1. a picture the user chose for that profile,
 *  2. the game's Steam header image (by Steam app id),
 *  3. otherwise a Steam store search by name (only an exact/close name match
 *     is accepted, so a wrong game's art is never shown),
 *  4. otherwise nothing (the UI draws a letter tile).
 * Images are cached in the profile folder and returned as data: URLs, so the
 * app's strict content policy (img-src 'self' data:) stays as it is.
 * Lookups that found nothing are remembered for a week.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface ArtSources {
  /** e.g. https://cdn.cloudflare.steamstatic.com/steam/apps */
  cdn: string;
  /** e.g. https://store.steampowered.com/api/storesearch */
  search: string;
}

export const STEAM_SOURCES: ArtSources = {
  cdn: 'https://cdn.cloudflare.steamstatic.com/steam/apps',
  search: 'https://store.steampowered.com/api/storesearch',
};

const MAX_BYTES = 2_000_000;
const MISS_TTL = 7 * 86_400_000;
const norm = (s: string) => s.toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');

/** Accept a store search hit only if the names really match. */
export function namesMatch(wanted: string, found: string): boolean {
  const a = norm(wanted);
  const b = norm(found);
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short) && short.length / long.length >= 0.6;
}

export class GameArt {
  private mem = new Map<string, string | null>();

  constructor(
    private readonly dir: string,
    /** null = online lookups off (test mode); cached and custom pictures still work. */
    private readonly sources: ArtSources | null,
  ) {}

  private file(key: string, ext: string): string {
    return path.join(this.dir, `${key}.${ext}`);
  }

  private async readCached(key: string): Promise<string | null | undefined> {
    for (const [ext, mime] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
      try {
        const b = await fs.readFile(this.file(key, ext));
        return `data:${mime};base64,${b.toString('base64')}`;
      } catch {
        /* next */
      }
    }
    try {
      const st = await fs.stat(this.file(key, 'none'));
      if (Date.now() - st.mtimeMs < MISS_TTL) return null;
    } catch {
      /* no miss marker */
    }
    return undefined;
  }

  private async download(url: string): Promise<{ bytes: Buffer; ext: 'jpg' | 'png' | 'webp' } | null> {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r || !r.ok) return null;
    const type = r.headers.get('content-type') ?? '';
    const ext = /jpe?g/.test(type) ? 'jpg' : /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : null;
    if (!ext) return null;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
    return { bytes, ext };
  }

  private async store(key: string, img: { bytes: Buffer; ext: string } | null): Promise<string | null> {
    await fs.mkdir(this.dir, { recursive: true });
    if (!img) {
      await fs.writeFile(this.file(key, 'none'), '');
      return null;
    }
    await fs.writeFile(this.file(key, img.ext), img.bytes);
    const mime = img.ext === 'jpg' ? 'image/jpeg' : `image/${img.ext}`;
    return `data:${mime};base64,${img.bytes.toString('base64')}`;
  }

  /** Steam app id for a game name via the store search, or null. */
  async findSteamId(name: string): Promise<number | null> {
    if (!this.sources) return null;
    const r = await fetch(`${this.sources.search}/?term=${encodeURIComponent(name.slice(0, 80))}&l=english&cc=US`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r || !r.ok) return null;
    const j = (await r.json().catch(() => null)) as { items?: { id?: unknown; name?: unknown }[] } | null;
    const hit = (j?.items ?? []).find((i) => typeof i.id === 'number' && typeof i.name === 'string' && namesMatch(name, i.name));
    return hit ? (hit.id as number) : null;
  }

  async get(q: { profileId?: string | null; steamAppId?: number | null; name: string }): Promise<string | null> {
    // 1) the user's own picture
    if (q.profileId) {
      const custom = await this.readCached(`custom-${q.profileId.replace(/[^a-z0-9:]/gi, '').replace(':', '-')}`);
      if (custom) return custom;
    }
    // 2/3) Steam
    const memKey = `${q.steamAppId ?? ''}|${norm(q.name)}`;
    if (this.mem.has(memKey)) return this.mem.get(memKey)!;
    let id = q.steamAppId ?? null;
    const nameKey = `name-${createHash('sha256').update(norm(q.name)).digest('hex').slice(0, 16)}`;
    if (!id) {
      const cachedByName = await this.readCached(nameKey);
      if (cachedByName !== undefined) {
        this.mem.set(memKey, cachedByName);
        return cachedByName;
      }
      if (!this.sources) return null;
      id = await this.findSteamId(q.name);
      if (!id) {
        await this.store(nameKey, null);
        this.mem.set(memKey, null);
        return null;
      }
    }
    const key = `steam-${id}`;
    const cached = await this.readCached(key);
    if (cached !== undefined) {
      this.mem.set(memKey, cached);
      return cached;
    }
    if (!this.sources) return null;
    const img = await this.download(`${this.sources.cdn}/${id}/header.jpg`);
    const url = await this.store(key, img);
    if (!q.steamAppId) await this.store(nameKey, img); // remember the name lookup too
    this.mem.set(memKey, url);
    return url;
  }

  /** Save a picture the user picked for a profile. */
  async setCustom(profileId: string, sourceFile: string): Promise<string> {
    const ext = path.extname(sourceFile).toLowerCase().replace('.', '').replace('jpeg', 'jpg');
    if (!['jpg', 'png', 'webp'].includes(ext)) throw new Error('Choose a JPG, PNG or WebP picture.');
    const bytes = await fs.readFile(sourceFile);
    if (bytes.length > 8_000_000) throw new Error('That picture is too large (max 8 MB).');
    const key = `custom-${profileId.replace(/[^a-z0-9:]/gi, '').replace(':', '-')}`;
    for (const e of ['jpg', 'png', 'webp']) await fs.rm(this.file(key, e), { force: true });
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.file(key, ext), bytes);
    this.mem.clear();
    return `data:${ext === 'jpg' ? 'image/jpeg' : `image/${ext}`};base64,${bytes.toString('base64')}`;
  }
}
