/**
 * Real pictures for things that otherwise get a letter tile:
 *  - websites (Watch services, quick links): the site's own high-resolution
 *    icon — web-app manifest icons, apple-touch-icon, sized <link rel=icon>,
 *    then /apple-touch-icon.png and /favicon.ico as a last resort;
 *  - programs (fan/RGB apps, mixer apps, startup entries): the icon Windows
 *    shows for the .exe.
 * Nothing is bundled with the app. Site icons are downloaded from the site
 * itself (no third-party icon service), cached on disk and returned as data:
 * URLs so the renderer's content policy (img-src 'self' data:) stays as is.
 * Only fixed keys are accepted from the renderer; URLs come from the app's own lists.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const MAX_PAGE = 1_500_000;
const MAX_IMAGE = 1_000_000;
const MISS_TTL = 3 * 86_400_000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export type Fetcher = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; url?: string; headers: { get(n: string): string | null }; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;

export interface IconCandidate {
  url: string;
  /** Largest side in pixels (SVG counts as 1024, unknown as 0). */
  size: number;
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
};

const sizeOf = (sizes: string | null, type: string | null, href: string): number => {
  if ((type && /svg/i.test(type)) || /\.svg(\?|$)/i.test(href) || /any/i.test(sizes ?? '')) return 1024;
  let best = 0;
  for (const m of (sizes ?? '').matchAll(/(\d+)\s*x\s*(\d+)/gi)) best = Math.max(best, Number(m[1]), Number(m[2]));
  return best;
};

function resolve(href: string, base: string): string | null {
  try {
    const u = new URL(href.replace(/&amp;/g, '&'), base);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Icon links in a page, plus the manifest URL if there is one (pure). */
export function iconLinks(html: string, base: string): { icons: IconCandidate[]; manifest: string | null } {
  const head = html.slice(0, 400_000);
  const icons: IconCandidate[] = [];
  let manifest: string | null = null;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attr(tag, 'rel') ?? '').toLowerCase();
    const href = attr(tag, 'href');
    if (!href) continue;
    const url = resolve(href, base);
    if (!url) continue;
    if (rel.split(/\s+/).includes('manifest')) {
      manifest ??= url;
      continue;
    }
    if (rel.includes('mask-icon')) continue; // single-colour outline, not a logo
    if (!/(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed)(\s|$)/.test(rel) && rel !== 'shortcut icon') continue;
    let size = sizeOf(attr(tag, 'sizes'), attr(tag, 'type'), url);
    if (!size && rel.startsWith('apple-touch-icon')) size = 180;
    icons.push({ url, size });
  }
  return { icons, manifest };
}

/** Icons listed in a web-app manifest (pure). */
export function manifestIcons(json: string, base: string): IconCandidate[] {
  try {
    const j = JSON.parse(json) as { icons?: { src?: unknown; sizes?: unknown; type?: unknown; purpose?: unknown }[] };
    const out: IconCandidate[] = [];
    for (const i of Array.isArray(j.icons) ? j.icons : []) {
      if (typeof i.src !== 'string') continue;
      if (typeof i.purpose === 'string' && /monochrome/.test(i.purpose) && !/any/.test(i.purpose)) continue;
      const url = resolve(i.src, base);
      if (url) out.push({ url, size: sizeOf(typeof i.sizes === 'string' ? i.sizes : null, typeof i.type === 'string' ? i.type : null, url) });
    }
    return out;
  } catch {
    return [];
  }
}

/** Best first: big raster icons (≥ 64 px) beat SVG (which can be a plain outline), then smaller ones. */
export function rankIcons(list: IconCandidate[]): IconCandidate[] {
  const seen = new Set<string>();
  const uniq = list.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
  const score = (c: IconCandidate) => (c.size === 1024 ? 300 : c.size >= 64 ? 1000 + Math.min(c.size, 512) : c.size);
  return uniq.sort((a, b) => score(b) - score(a));
}

type Kind = 'png' | 'jpg' | 'webp' | 'svg' | 'ico' | 'gif';
const MIME: Record<Kind, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', gif: 'image/gif' };

/** What kind of picture these bytes are (by content, not by the server's header). */
export function sniff(b: Buffer): Kind | null {
  if (b.length < 8) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'ico';
  const head = b.toString('utf8', 0, Math.min(b.length, 512)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
  return null;
}

/** Pull the .exe path out of a command line like `"C:\x\app.exe" --min` or `C:\x\app.exe -s`. */
export function exeFromCommand(cmd: string): string | null {
  const s = cmd.trim().replace(/%([a-z_]+)%/gi, (all, v: string) => process.env[v] ?? all);
  const m = /^"([^"]+\.exe)"/i.exec(s) ?? /^([a-z]:\\.+?\.exe)(?=\s|$)/i.exec(s);
  return m ? path.normalize(m[1]!) : null;
}

export class IconService {
  private mem = new Map<string, Promise<string | null>>();

  constructor(
    private readonly dir: string,
    /** null = no downloads (test mode); cached icons still work. */
    private readonly fetcher: Fetcher | null,
    /** Electron's app.getFileIcon → data URL, or null when not available. */
    private readonly fileIcon: ((exe: string) => Promise<string | null>) | null,
  ) {}

  private file(key: string, ext: string) {
    return path.join(this.dir, `${key}.${ext}`);
  }

  private async cached(key: string): Promise<string | null | undefined> {
    for (const k of Object.keys(MIME) as Kind[]) {
      try {
        const b = await fs.readFile(this.file(key, k));
        return `data:${MIME[k]};base64,${b.toString('base64')}`;
      } catch {
        /* next */
      }
    }
    try {
      if (Date.now() - (await fs.stat(this.file(key, 'none'))).mtimeMs < MISS_TTL) return null;
    } catch {
      /* not looked up yet */
    }
    return undefined;
  }

  private async get(url: string, max: number): Promise<{ bytes: Buffer; finalUrl: string } | null> {
    if (!this.fetcher) return null;
    try {
      const r = await this.fetcher(url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': UA, accept: '*/*' } });
      if (!r.ok) return null;
      const len = Number(r.headers.get('content-length') ?? 0);
      if (len > max) return null;
      const bytes = Buffer.from(await r.arrayBuffer());
      return bytes.length && bytes.length <= max ? { bytes, finalUrl: r.url || url } : null;
    } catch {
      return null;
    }
  }

  /** Download the best icon for a web page. */
  private async lookupSite(pageUrl: string): Promise<{ bytes: Buffer; kind: Kind } | null> {
    const origin = new URL(pageUrl).origin;
    const candidates: IconCandidate[] = [];
    for (const page of pageUrl === `${origin}/` ? [pageUrl] : [pageUrl, `${origin}/`]) {
      const got = await this.get(page, MAX_PAGE);
      if (!got) continue;
      const { icons, manifest } = iconLinks(got.bytes.toString('utf8'), got.finalUrl);
      candidates.push(...icons);
      if (manifest) {
        const mj = await this.get(manifest, 200_000);
        if (mj) candidates.push(...manifestIcons(mj.bytes.toString('utf8'), mj.finalUrl));
      }
      if (candidates.some((c) => c.size >= 64)) break;
    }
    // Well-known spots, for sites whose pages don't list their icons (or refuse to serve the page).
    candidates.push({ url: `${origin}/apple-touch-icon.png`, size: 180 }, { url: `${origin}/apple-touch-icon-precomposed.png`, size: 179 }, { url: `${origin}/favicon.png`, size: 20 }, { url: `${origin}/favicon.ico`, size: 16 });
    for (const c of rankIcons(candidates).slice(0, 7)) {
      const img = await this.get(c.url, MAX_IMAGE);
      const kind = img ? sniff(img.bytes) : null;
      if (img && kind) return { bytes: img.bytes, kind };
    }
    return null;
  }

  /** A website's icon as a data: URL, or null. `pageUrl` must come from the app's own lists. */
  site(pageUrl: string): Promise<string | null> {
    const u = new URL(pageUrl);
    if (u.protocol !== 'https:') return Promise.resolve(null);
    const key = `site-${createHash('sha256').update(u.host + u.pathname).digest('hex').slice(0, 20)}`;
    if (!this.mem.has(key)) {
      this.mem.set(
        key,
        (async () => {
          const c = await this.cached(key);
          if (c !== undefined) return c;
          if (!this.fetcher) return null;
          const img = await this.lookupSite(pageUrl);
          await fs.mkdir(this.dir, { recursive: true });
          if (!img) {
            await fs.writeFile(this.file(key, 'none'), '');
            this.mem.delete(key); // try again after the miss marker expires
            return null;
          }
          await fs.writeFile(this.file(key, img.kind), img.bytes);
          return `data:${MIME[img.kind]};base64,${img.bytes.toString('base64')}`;
        })().catch(() => null),
      );
    }
    return this.mem.get(key)!;
  }

  /** The icon Windows shows for a program, or null. */
  program(exe: string | null): Promise<string | null> {
    if (!exe || !/\.exe$/i.test(exe) || !this.fileIcon) return Promise.resolve(null);
    const key = `exe:${exe.toLowerCase()}`;
    if (!this.mem.has(key)) this.mem.set(key, existsSync(exe) ? this.fileIcon(exe).catch(() => null) : Promise.resolve(null));
    return this.mem.get(key)!;
  }
}
