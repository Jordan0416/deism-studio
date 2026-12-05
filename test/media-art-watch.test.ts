/**
 * Game pictures (fake Steam server), music state parsing and the pretend
 * player, the Watch service list, and the Logitech script library.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GameArt, namesMatch } from '../src/main/games/art';
import { DryRunMedia, parseMediaState } from '../src/main/audio/media';
import { WATCH_SERVICES, whereToWatchUrl } from '../src/shared/watch';
import { LOGI_SCRIPTS } from '../src/renderer/logitech';
import { vArtQuery, vMediaCommand, vOpenTarget, vSearchText } from '../src/shared/ipc';
import { parseGameProfile } from '../src/shared/system';

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-maw-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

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
        const items = /siege/i.test(term) ? [{ id: 359550, name: "Tom Clancy's Rainbow Six® Siege" }, { id: 1, name: 'Siege Simulator' }] : /valorant/i.test(term) ? [{ id: 2, name: 'Valorant Fan Tool' }] : [];
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ total: items.length, items }));
      }
      const m = /^\/cdn\/(\d+)\/header\.jpg$/.exec(u.pathname);
      if (m) {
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
    expect(url).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`);
    const before = hits.length;
    const again = new GameArt(path.join(tmp, 'art1'), null); // offline: cache still works
    expect(await again.get({ steamAppId: 730, name: 'Counter-Strike 2' })).toBe(url);
    expect(hits.length).toBe(before);
  });

  it('finds art by name only on a real match, and remembers misses', async () => {
    const art = new GameArt(path.join(tmp, 'art2'), { cdn: `${base}/cdn`, search: `${base}/search` });
    expect(await art.get({ name: "Tom Clancy's Rainbow Six Siege" })).toMatch(/^data:image\/jpeg/);
    expect(hits).toContain('/cdn/359550/header.jpg');
    expect(await art.get({ name: 'VALORANT' })).toBeNull(); // "Valorant Fan Tool" is not VALORANT
    const before = hits.length;
    expect(await new GameArt(path.join(tmp, 'art2'), { cdn: `${base}/cdn`, search: `${base}/search` }).get({ name: 'VALORANT' })).toBeNull();
    expect(hits.length).toBe(before); // the miss was remembered
  });

  it('a picture you choose wins, and only images are accepted', async () => {
    const art = new GameArt(path.join(tmp, 'art3'), null);
    const pic = path.join(tmp, 'mine.png');
    writeFileSync(pic, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const url = await art.setCustom('game:0123456789abcdef', pic);
    expect(url).toMatch(/^data:image\/png;base64,/);
    expect(await art.get({ profileId: 'game:0123456789abcdef', steamAppId: 730, name: 'x' })).toBe(url);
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
