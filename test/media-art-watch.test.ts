/**
 * Game pictures (fake Steam server), music state parsing and the pretend
 * player, the Watch service list, and the Logitech script library.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GameArt, capsuleUrls, nameVariants, namesMatch, steamImageUrl } from '../src/main/games/art';
import { DryRunMedia, parseMediaState } from '../src/main/audio/media';
import { WATCH_SERVICES, whereToWatchUrl } from '../src/shared/watch';
import { LOGI_SCRIPTS } from '../src/renderer/logitech';
import { vArtQuery, vMediaCommand, vOpenTarget, vSearchText } from '../src/shared/ipc';
import { parseGameProfile } from '../src/shared/system';

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-maw-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const HD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7, 7, 0xff, 0xd9]); // the HD capsule
const H40 = 'a'.repeat(40);

describe('game pictures (fake Steam)', () => {
  let srv: Server;
  let base = '';
  const hits: string[] = [];
  beforeAll(async () => {
    srv = createServer((req, res) => {
      hits.push(req.url ?? '');
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/search/') {
        const term = u.searchParams.get('term') ?? '';
        const items = /siege/i.test(term)
          ? [{ id: 359550, name: "Tom Clancy's Rainbow Six® Siege" }, { id: 1, name: 'Siege Simulator' }]
          : /valorant/i.test(term)
            ? [{ id: 2, name: 'Valorant Fan Tool' }]
            : /^rob run$/i.test(term)
              ? [{ id: 4262460, name: 'ROB RUN' }]
              : /^rust$/i.test(term)
                ? [{ id: 252490, name: 'Rust' }]
                : [];
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ total: items.length, items }));
      }
      // App details: a newer game keeps its header under a hashed path.
      if (u.pathname === '/details') {
        const id = u.searchParams.get('appids');
        res.setHeader('content-type', 'application/json');
        if (id === '4262460') return res.end(JSON.stringify({ [id]: { success: true, data: { header_image: `${base}/hashed/4262460/db8e0cf4/header.jpg?t=1` } } }));
        if (id === '666') return res.end(JSON.stringify({ [id]: { success: true, data: { header_image: 'https://evil.example/x.jpg' } } }));
        return res.end(JSON.stringify({ [id ?? '']: { success: false } }));
      }
      // Store item assets: where the HD capsule pictures live.
      if (u.pathname === '/items') {
        const id = (JSON.parse(u.searchParams.get('input_json') ?? '{}') as { ids?: { appid: number }[] }).ids?.[0]?.appid;
        res.setHeader('content-type', 'application/json');
        const assets =
          id === 730
            ? { asset_url_format: 'steam/apps/730/${FILENAME}?t=5', main_capsule: `${H40}/capsule_616x353.jpg`, main_capsule_2x: `${H40}/capsule_616x353_2x.jpg` }
            : id === 648800
              ? { asset_url_format: 'steam/apps/648800/${FILENAME}?t=5', main_capsule: 'capsule_616x353.jpg' } // older game: no 2x
              : id === 667
                ? { asset_url_format: 'steam/apps/667/${FILENAME}', main_capsule_2x: '../../evil/capsule_616x353_2x.jpg' }
                : null;
        return res.end(JSON.stringify({ response: { store_items: assets ? [{ appid: id, assets }] : [] } }));
      }
      if (u.pathname === `/assets/steam/apps/730/${H40}/capsule_616x353_2x.jpg` || u.pathname === '/assets/steam/apps/648800/capsule_616x353.jpg') {
        res.setHeader('content-type', 'image/jpeg');
        return res.end(HD);
      }
      if (u.pathname === '/hashed/4262460/db8e0cf4/header.jpg') {
        res.setHeader('content-type', 'image/jpeg');
        return res.end(JPEG);
      }
      const m = /^\/cdn\/(\d+)\/header\.jpg$/.exec(u.pathname);
      if (m && m[1] !== '4262460' && m[1] !== '666') {
        res.setHeader('content-type', 'image/jpeg');
        return res.end(JPEG);
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => srv.close(() => r())));

  it('matches names strictly', () => {
    expect(namesMatch("Tom Clancy's Rainbow Six Siege", "Tom Clancy's Rainbow Six® Siege")).toBe(true);
    expect(namesMatch('Counter-Strike 2', 'Counter-Strike 2')).toBe(true);
    expect(namesMatch('VALORANT', 'Valorant Fan Tool')).toBe(false);
    expect(namesMatch('Siege', 'Siege Simulator 2025 Deluxe')).toBe(false);
  });

  it('uses the Steam app id, then caches on disk', async () => {
    const art = new GameArt(path.join(tmp, 'art1'), { cdn: `${base}/cdn`, search: `${base}/search` });
    const url = await art.get({ steamAppId: 730, name: 'Counter-Strike 2' });
    expect(url).toEqual({ url: `data:image/jpeg;base64,${JPEG.toString('base64')}`, kind: 'banner' });
    const before = hits.length;
    const again = new GameArt(path.join(tmp, 'art1'), null); // offline: cache still works
    expect(await again.get({ steamAppId: 730, name: 'Counter-Strike 2' })).toEqual(url);
    expect(hits.length).toBe(before);
  });

  it('finds art by name only on a real match, and remembers misses', async () => {
    const art = new GameArt(path.join(tmp, 'art2'), { cdn: `${base}/cdn`, search: `${base}/search` });
    expect((await art.get({ name: "Tom Clancy's Rainbow Six Siege" }))?.url).toMatch(/^data:image\/jpeg/);
    expect(hits).toContain('/cdn/359550/header.jpg');
    expect(await art.get({ name: 'VALORANT' })).toBeNull(); // "Valorant Fan Tool" is not VALORANT
    const before = hits.length;
    expect(await new GameArt(path.join(tmp, 'art2'), { cdn: `${base}/cdn`, search: `${base}/search` }).get({ name: 'VALORANT' })).toBeNull();
    expect(hits.length).toBe(before); // the miss was remembered
  });

  it('newer games: uses the header address Steam reports (hashed path), and trusts only Steam hosts', async () => {
    const src = { cdn: `${base}/cdn`, search: `${base}/search`, details: `${base}/details` };
    const art = new GameArt(path.join(tmp, 'art4'), src);
    expect((await art.get({ name: 'ROB RUN' }))?.kind).toBe('banner');
    expect(hits).toContain('/hashed/4262460/db8e0cf4/header.jpg?t=1');
    expect(hits).not.toContain('/cdn/4262460/header.jpg');
    // An address on another host is ignored (and the classic path is tried instead).
    expect(await new GameArt(path.join(tmp, 'art4b'), src).get({ steamAppId: 666, name: 'Evil' })).toBeNull();
    expect(hits.some((h) => h.includes('evil'))).toBe(false);
    expect(steamImageUrl('https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/abc/header.jpg')).toMatch(/^https:\/\/shared\.akamai/);
    expect(steamImageUrl('http://shared.akamai.steamstatic.com/x.jpg')).toBeNull();
    expect(steamImageUrl('https://steamstatic.com.evil.example/x.jpg')).toBeNull();
    expect(steamImageUrl(42)).toBeNull();
  });

  it('HD: uses Steam\'s capsule picture (2x when there is one), and refetches pictures cached by older versions', async () => {
    const src = { cdn: `${base}/cdn`, search: `${base}/search`, items: `${base}/items`, assets: `${base}/assets` };
    const dir = path.join(tmp, 'art8');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'steam-730.jpg'), JPEG); // a 460 px header from an older version
    const hd = { url: `data:image/jpeg;base64,${HD.toString('base64')}`, kind: 'banner' };
    expect(await new GameArt(dir, src).get({ steamAppId: 730, name: 'Counter-Strike 2' })).toEqual(hd);
    expect(hits).toContain(`/assets/steam/apps/730/${H40}/capsule_616x353_2x.jpg?t=5`);
    // An older game with only the 1x capsule gets that.
    expect(await new GameArt(dir, src).get({ steamAppId: 648800, name: 'Raft' })).toEqual(hd);
    // A file name Steam doesn't use is refused; the header is used instead.
    expect(await new GameArt(dir, src).get({ steamAppId: 667, name: 'Odd' })).toEqual({ url: `data:image/jpeg;base64,${JPEG.toString('base64')}`, kind: 'banner' });
    expect(hits.some((h) => h.includes('evil'))).toBe(false);
    expect(capsuleUrls({ asset_url_format: 'steam/apps/1/${FILENAME}?t=2', main_capsule_2x: 'capsule_616x353_2x.jpg', main_capsule: 'capsule_616x353.jpg' }, 'https://x/a/')).toEqual([
      'https://x/a/steam/apps/1/capsule_616x353_2x.jpg?t=2',
      'https://x/a/steam/apps/1/capsule_616x353.jpg?t=2',
    ]);
    expect(capsuleUrls({ asset_url_format: 'https://evil/${FILENAME}', main_capsule: 'capsule_616x353.jpg' }, 'https://x')).toEqual([]);
    // Seasonal artwork (e.g. Rainbow Six Siege) has its own file names.
    expect(capsuleUrls({ asset_url_format: 'steam/apps/359550/${FILENAME}?t=1', main_capsule_2x: `${H40}/capsule_616x353_alt_assets_29_2x.jpg` }, 'https://x')).toEqual([`https://x/steam/apps/359550/${H40}/capsule_616x353_alt_assets_29_2x.jpg?t=1`]);
    expect(capsuleUrls({ asset_url_format: 'steam/apps/1/${FILENAME}', main_capsule: 'capsule_616x353_alt_assets_x.jpg' }, 'https://x')).toEqual([]);
    expect(capsuleUrls(null, 'https://x')).toEqual([]);
  });

  it('test builds use the main game\'s picture', async () => {
    expect(nameVariants('Rust - Staging Branch')).toEqual(['Rust - Staging Branch', 'Rust']);
    expect(nameVariants('Overwatch 2 (PTR)')).toEqual(['Overwatch 2 (PTR)']);
    expect(nameVariants('Some Game: Public Test Server')).toEqual(['Some Game: Public Test Server', 'Some Game']);
    expect(nameVariants('Rust')).toEqual(['Rust']);
    const art = new GameArt(path.join(tmp, 'art5'), { cdn: `${base}/cdn`, search: `${base}/search` });
    expect((await art.get({ name: 'Rust - Staging Branch' }))?.kind).toBe('banner');
    expect(hits).toContain('/cdn/252490/header.jpg');
  });

  it('games without Steam art use their own logo from this PC; misses from older versions are retried', async () => {
    const dir = path.join(tmp, 'art6');
    mkdirSync(dir, { recursive: true });
    // An old-style miss marker for VALORANT must not block the new lookup.
    writeFileSync(path.join(dir, 'name-0000000000000000.none'), '');
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
    const asked: string[] = [];
    const art = new GameArt(dir, { cdn: `${base}/cdn`, search: `${base}/search` }, async (name) => {
      asked.push(name);
      return name === 'VALORANT' ? PNG : null;
    });
    expect(await art.get({ name: 'VALORANT' })).toEqual({ url: `data:image/png;base64,${PNG.toString('base64')}`, kind: 'icon' });
    expect(await art.get({ name: 'League of Legends' })).toBeNull();
    // Cached on disk: a new run (even offline) needs no lookup.
    const offline = new GameArt(dir, null, null);
    expect((await offline.get({ name: 'VALORANT' }))?.kind).toBe('icon');
    expect(await offline.get({ name: 'League of Legends' })).toBeNull();
    expect(asked).toEqual(['VALORANT', 'League of Legends']);
    // Test mode (no sources, no local logos): nothing is looked up.
    expect(await new GameArt(path.join(tmp, 'art7'), null, null).get({ name: 'Fortnite' })).toBeNull();
  });
  it('a picture you choose wins, and only images are accepted', async () => {
    const art = new GameArt(path.join(tmp, 'art3'), null);
    const pic = path.join(tmp, 'mine.png');
    writeFileSync(pic, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const url = await art.setCustom('game:0123456789abcdef', pic);
    expect(url).toMatch(/^data:image\/png;base64,/);
    expect(await art.get({ profileId: 'game:0123456789abcdef', steamAppId: 730, name: 'x' })).toEqual({ url, kind: 'banner' });
    const txt = path.join(tmp, 'notes.txt');
    writeFileSync(txt, 'hi');
    await expect(art.setCustom('game:0123456789abcdef', txt)).rejects.toThrow('JPG, PNG or WebP');
  });

  it('validates requests and stores the Steam id on profiles', () => {
    expect(vArtQuery({ profileId: 'game:0123456789abcdef', steamAppId: 359550, name: ' Siege ' })).toEqual({ profileId: 'game:0123456789abcdef', steamAppId: 359550, name: 'Siege' });
    expect(vArtQuery({ profileId: '../x', steamAppId: -1, name: 'a' })).toEqual({ profileId: null, steamAppId: null, name: 'a' });
    expect(() => vArtQuery({ name: '' })).toThrow();
    const p = parseGameProfile({ id: 'game:0123456789abcdef', name: 'Siege', exes: ['RainbowSix.exe'], steamAppId: 359550 });
    expect(p.steamAppId).toBe(359550);
    expect(parseGameProfile({ id: 'game:0123456789abcdef', name: 'X', exes: [], steamAppId: 'evil' }).steamAppId).toBeNull();
  });
});

describe('music', () => {
  it('parses the media state defensively', () => {
    const s = parseMediaState({ found: true, app: 'Spotify.exe', title: 'Song', artist: 'Artist', album: 'Album', playing: true, position: 12.5, duration: 200, volume: 0.42, thumb: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(s).toMatchObject({ found: true, isSpotify: true, title: 'Song', playing: true, volume: 42, thumb: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(parseMediaState({ found: true, volume: -1, thumb: 'javascript:alert(1)' })).toMatchObject({ volume: null, thumb: null });
    expect(parseMediaState(null).found).toBe(false);
  });

  it('the pretend player (test mode) never touches real music', async () => {
    const m = new DryRunMedia();
    await m.command('toggle');
    expect((await m.state()).playing).toBe(true);
    await m.command('next');
    expect((await m.state()).title).toBe('Test Track 2');
    await m.setVolume(33);
    expect((await m.state()).volume).toBe(33);
    expect(m.ops).toEqual(['toggle', 'next', 'volume 33']);
  });

  it('validates commands and search text', () => {
    expect(vMediaCommand('next')).toBe('next');
    expect(() => vMediaCommand('shutdown')).toThrow();
    expect(vSearchText('  daft punk\n')).toBe('daft punk');
    expect(() => vSearchText('')).toThrow();
  });
});

describe('watch services', () => {
  it('lists official https services with unique ids', () => {
    const ids = new Set<string>();
    for (const s of WATCH_SERVICES) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.id).toMatch(/^[a-z0-9-]{1,30}$/);
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      if (!s.free) expect(s.drm).toBe(true); // subscriptions open in the full browser
    }
    expect(WATCH_SERVICES.filter((s) => s.kind === 'live').length).toBeGreaterThan(10);
    expect(WATCH_SERVICES.filter((s) => s.kind === 'stream').length).toBeGreaterThan(10);
    expect(vOpenTarget('watch:pluto')).toBe('watch:pluto');
    expect(() => vOpenTarget('watch:https://evil')).toThrow();
    expect(whereToWatchUrl('The Bear')).toBe('https://www.justwatch.com/us/search?q=The%20Bear');
  });
});

describe('Logitech scripts', () => {
  it('are complete G HUB scripts using only keyboard/mouse-button/scroll functions', () => {
    for (const s of LOGI_SCRIPTS) {
      expect(s.code).toMatch(/function OnEvent\(event, arg\)/);
      // Every block opener has a matching "end" (rough Lua balance check).
      // Lua comments are stripped first; \bif\b does not match inside "elseif".
      const code = s.code.replace(/--[^\n]*/g, '');
      const opens = (code.match(/\b(function|if|for|while)\b/g) ?? []).length;
      const repeats = (code.match(/\brepeat\b/g) ?? []).length;
      const ends = (code.match(/\bend\b/g) ?? []).length;
      const untils = (code.match(/\buntil\b/g) ?? []).length;
      expect(ends, s.id).toBe(opens);
      expect(untils, s.id).toBe(repeats);
      // No aim/recoil manipulation.
      expect(s.code).not.toMatch(/MoveMouseRelative|MoveMouseTo|PressMouseButton\(1\)/);
    }
  });
});
