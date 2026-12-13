/**
 * Game pictures for profiles:
 *  1. a picture the user chose for that profile,
 *  2. the game's Steam capsule picture in HD (1232x706, or 616x353 for older
 *     games): by Steam app id, or by a Steam store search on the name (only an
 *     exact/close name match is accepted, so a wrong game's art is never shown).
 *     Addresses come from Steam's store item assets, because newer games keep
 *     them under hashed paths. If that fails, the header image (from app
 *     details, then the classic path) is used instead.
 *     "Rust - Staging Branch" and other test builds use the main game's art,
 *  3. for Epic games, the launcher's own wide store picture (address read from the
 *     Epic launcher's catalog cache on this PC, picture from Epic's image server),
 *  4. otherwise the game's own logo (icon) from its install on this PC
 *     (see localart.ts), for games on neither store (VALORANT, League),
 *  5. otherwise nothing (the UI draws a title tile).
 * Images are cached in the profile folder and returned as data: URLs, so the
 * app's strict content policy (img-src 'self' data:) stays as it is.
 * Lookups that found nothing are remembered for a week (a day for icons).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface ArtSources {
  /** e.g. https://cdn.cloudflare.steamstatic.com/steam/apps */
  cdn: string;
  /** e.g. https://store.steampowered.com/api/storesearch */
  search: string;
  /** e.g. https://store.steampowered.com/api/appdetails (gives the real header address) */
  details?: string;
  /** e.g. https://api.steampowered.com/IStoreBrowseService/GetItems/v1/ (gives the HD picture addresses) */
  items?: string;
  /** e.g. https://shared.akamai.steamstatic.com/store_item_assets (where those addresses live) */
  assets?: string;
}

export const STEAM_SOURCES: ArtSources = {
  cdn: 'https://cdn.cloudflare.steamstatic.com/steam/apps',
  search: 'https://store.steampowered.com/api/storesearch',
  details: 'https://store.steampowered.com/api/appdetails',
  items: 'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/',
  assets: 'https://shared.akamai.steamstatic.com/store_item_assets',
};

/** Steam's store item assets (only the fields used here). */
interface SteamAssets {
  asset_url_format?: unknown;
  main_capsule?: unknown;
  main_capsule_2x?: unknown;
}

/**
 * HD capsule addresses from Steam's store item assets, sharpest first. Only file
 * names Steam itself uses are accepted (no "..", no other hosts).
 */
export function capsuleUrls(assets: SteamAssets | null | undefined, base: string): string[] {
  const fmt = assets?.asset_url_format;
  if (typeof fmt !== 'string' || !/^steam\/apps\/\d+\/\$\{FILENAME\}(\?t=\d+)?$/.test(fmt)) return [];
  const out: string[] = [];
  for (const f of [assets?.main_capsule_2x, assets?.main_capsule]) {
    if (typeof f === 'string' && /^([0-9a-f]{40}\/)?capsule_616x353(_alt_assets_\d{1,4})?(_2x)?\.jpg$/.test(f)) out.push(`${base.replace(/\/+$/, '')}/${fmt.replace('${FILENAME}', f)}`);
  }
  return out;
}

/** 'banner' = a wide picture that fills the card; 'icon' = a square logo shown on a plain backdrop. */
export interface GameArtView {
  url: string;
  kind: 'banner' | 'icon';
}

/** Returns the game's logo as PNG bytes (from its install on this PC), or null. */
export type LocalIcon = (name: string) => Promise<Buffer | null>;
/** Returns the address of the game's wide Epic store picture (an Epic image host), or null. */
export type EpicArt = (name: string) => Promise<string | null>;

const MAX_BYTES = 2_000_000;
const MISS_TTL = 7 * 86_400_000;
const ICON_MISS_TTL = 86_400_000;
const MISS = 'miss'; // misses from older versions (.none) are ignored, so they're tried again
const norm = (s: string) => s.toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');
const hashName = (s: string) => createHash('sha256').update(norm(s)).digest('hex').slice(0, 16);

/** Accept a store search hit only if the names really match. */
export function namesMatch(wanted: string, found: string): boolean {
  const a = norm(wanted);
  const b = norm(found);
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short) && short.length / long.length >= 0.6;
}

/** "Rust - Staging Branch" → ["Rust - Staging Branch", "Rust"]: test builds use the main game's picture. */
export function nameVariants(name: string): string[] {
  const base = name
    .replace(/\s*[-–—:(]\s*(staging branch|staging|test server|public test( server| realm)?|pts|playtest|beta|experimental|dev(elopment)? build)\)?\s*$/i, '')
    .trim();
  return base && base !== name.trim() ? [name, base] : [name];
}

/** Only Steam's own image hosts are trusted for header addresses from app details. */
export function steamImageUrl(u: unknown, extraHost: string | null = null): string | null {
  if (typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    const host = url.hostname.toLowerCase();
    const ok = (url.protocol === 'https:' && (host.endsWith('.steamstatic.com') || host === 'steamcdn-a.akamaihd.net')) || (extraHost !== null && url.host === extraHost);
    return ok ? url.toString() : null;
  } catch {
    return null;
  }
}

export class GameArt {
  private mem = new Map<string, GameArtView | null>();

  constructor(
    private readonly dir: string,
    /** null = online lookups off (test mode); cached and custom pictures still work. */
    private readonly sources: ArtSources | null,
    /** null = no logos from installed games (test mode). */
    private readonly local: LocalIcon | null = null,
    /** null = no Epic pictures (test mode). */
    private readonly epic: EpicArt | null = null,
  ) {}

  private file(key: string, ext: string): string {
    return path.join(this.dir, `${key}.${ext}`);
  }

  /** Connections that failed outright (offline, timeout), as opposed to a picture not found. */
  private netFailures = 0;

  private async readCached(key: string, missTtl = MISS_TTL): Promise<string | null | undefined> {
    for (const [ext, mime] of [['jpg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']] as const) {
      try {
        const b = await fs.readFile(this.file(key, ext));
        return `data:${mime};base64,${b.toString('base64')}`;
      } catch {
        /* next */
      }
    }
    try {
      const st = await fs.stat(this.file(key, MISS));
      if (Date.now() - st.mtimeMs < missTtl) return null;
    } catch {
      /* no miss marker */
    }
    return undefined;
  }

  private async download(url: string): Promise<{ bytes: Buffer; ext: 'jpg' | 'png' | 'webp' } | null> {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r) this.netFailures++;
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
      await fs.writeFile(this.file(key, MISS), '');
      return null;
    }
    await fs.writeFile(this.file(key, img.ext), img.bytes);
    await fs.rm(this.file(key, MISS), { force: true });
    const mime = img.ext === 'jpg' ? 'image/jpeg' : `image/${img.ext}`;
    return `data:${mime};base64,${img.bytes.toString('base64')}`;
  }

  /** Steam app id for a game name via the store search, or null. */
  async findSteamId(name: string): Promise<number | null> {
    if (!this.sources) return null;
    const r = await fetch(`${this.sources.search}/?term=${encodeURIComponent(name.slice(0, 80))}&l=english&cc=US`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r) this.netFailures++;
    if (!r || !r.ok) return null;
    const j = (await r.json().catch(() => null)) as { items?: { id?: unknown; name?: unknown }[] } | null;
    const hit = (j?.items ?? []).find((i) => typeof i.id === 'number' && typeof i.name === 'string' && namesMatch(name, i.name));
    return hit ? (hit.id as number) : null;
  }

  /** The HD capsule picture (616:353), else the header image. */
  private async steamPicture(id: number): Promise<{ bytes: Buffer; ext: string } | null> {
    const src = this.sources!;
    if (src.items && src.assets) {
      const input = JSON.stringify({ ids: [{ appid: id }], context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true } });
      const r = await fetch(`${src.items}?input_json=${encodeURIComponent(input)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      const j = r?.ok ? ((await r.json().catch(() => null)) as { response?: { store_items?: { appid?: unknown; assets?: SteamAssets }[] } } | null) : null;
      const item = j?.response?.store_items?.find((i) => i.appid === id);
      for (const u of capsuleUrls(item?.assets, src.assets)) {
        const ok = steamImageUrl(u, /^https:/.test(src.assets) ? null : new URL(src.assets).host);
        const img = ok ? await this.download(ok) : null;
        if (img) return img;
      }
    }
    return this.steamHeader(id);
  }

  /** The header image: the address Steam reports for the app, else the classic path. */
  private async steamHeader(id: number): Promise<{ bytes: Buffer; ext: string } | null> {
    const src = this.sources!;
    if (src.details) {
      const r = await fetch(`${src.details}?appids=${id}&filters=basic`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      const j = r?.ok ? ((await r.json().catch(() => null)) as Record<string, { success?: boolean; data?: { header_image?: unknown } }> | null) : null;
      const extra = (() => {
        try {
          return new URL(src.details).host;
        } catch {
          return null;
        }
      })();
      const u = steamImageUrl(j?.[String(id)]?.data?.header_image, /^https:/.test(src.details) ? null : extra);
      if (u) {
        const img = await this.download(u);
        if (img) return img;
      }
    }
    return this.download(`${src.cdn}/${id}/header.jpg`);
  }

  private async steamArt(appId: number | null, name: string): Promise<string | null> {
    let id = appId;
    // "hd-" keys: pictures cached by versions before the HD capsules are fetched again once.
    const nameKey = `hd-name-${hashName(name)}`;
    // A failed connection (offline, timeout) isn't "no picture": nothing is remembered then,
    // so it's tried again next time instead of hiding the picture for a week.
    const failuresBefore = this.netFailures;
    if (!id) {
      const cachedByName = await this.readCached(nameKey);
      if (cachedByName !== undefined) return cachedByName;
      if (!this.sources) return null;
      id = await this.findSteamId(name);
      if (!id) {
        if (this.netFailures === failuresBefore) await this.store(nameKey, null);
        return null;
      }
    }
    const key = `hd-steam-${id}`;
    const legacy = `steam-${id}`;
    const cached = await this.readCached(key);
    if (cached !== undefined) return cached;
    if (!this.sources) return (await this.readCached(legacy)) ?? null;
    const img = await this.steamPicture(id);
    if (!img && this.netFailures > failuresBefore) return (await this.readCached(legacy)) ?? null;
    const url = await this.store(key, img);
    if (!appId) await this.store(nameKey, img); // remember the name lookup too
    // The picture saved by versions before HD pictures isn't needed any more.
    if (img) for (const ext of ['jpg', 'png', 'webp', MISS]) await fs.rm(this.file(legacy, ext), { force: true }).catch(() => undefined);
    return url;
  }

  /** The game's wide picture from the Epic store (only for games the Epic launcher knows). */
  private async epicArt(name: string): Promise<string | null> {
    const key = `epic-${hashName(name)}`;
    const cached = await this.readCached(key, ICON_MISS_TTL);
    if (cached !== undefined) return cached;
    if (!this.epic) return null;
    const url = await this.epic(name).catch(() => null);
    return this.store(key, url ? await this.download(url) : null);
  }

  private async iconArt(name: string): Promise<string | null> {
    const key = `icon-${hashName(name)}`;
    const cached = await this.readCached(key, ICON_MISS_TTL);
    if (cached !== undefined) return cached;
    if (!this.local) return null;
    const png = await this.local(name).catch(() => null);
    return this.store(key, png && png.length <= MAX_BYTES ? { bytes: png, ext: 'png' } : null);
  }

  async get(q: { profileId?: string | null; steamAppId?: number | null; name: string }): Promise<GameArtView | null> {
    // 1) the user's own picture
    if (q.profileId) {
      const custom = await this.readCached(`custom-${q.profileId.replace(/[^a-z0-9:]/gi, '').replace(':', '-')}`);
      if (custom) return { url: custom, kind: 'banner' };
    }
    const memKey = `${q.steamAppId ?? ''}|${norm(q.name)}`;
    if (this.mem.has(memKey)) return this.mem.get(memKey)!;
    // 2) Steam (by id, else by name and the main game's name)
    let url: string | null = null;
    if (q.steamAppId) url = await this.steamArt(q.steamAppId, q.name);
    for (const n of url ? [] : nameVariants(q.name)) {
      url = await this.steamArt(null, n);
      if (url) break;
    }
    // 3) Epic's store picture, for Epic games
    if (!url) url = await this.epicArt(q.name);
    // 4) the game's own logo from this PC
    const view: GameArtView | null = url ? { url, kind: 'banner' } : await this.iconArt(q.name).then((u) => (u ? { url: u, kind: 'icon' as const } : null));
    this.mem.set(memKey, view);
    return view;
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
