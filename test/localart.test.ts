/**
 * Game logos from games installed on this PC: the Windows installed-programs
 * list, Epic manifests, and the .exe icon reader. Fixtures only, except one
 * read-only look at C:\Windows\explorer.exe on Windows.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { epicArtFromLauncher, epicArtUrl, epicImageUrl, exeIconIco, fileReader, findExeIn, findGameIconFile, iconPath, parseUninstall, type ReadAt } from '../src/main/games/localart';

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-localart-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const REG = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Riot Game valorant.live
    DisplayName    REG_SZ    VALORANT
    DisplayIcon    REG_SZ    C:/ProgramData/Riot Games/Metadata/valorant.live/valorant.live.ico
    InstallLocation    REG_SZ    C:/Riot Games/VALORANT/live

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Some Game
    DisplayName    REG_SZ    Some Game
    DisplayIcon    REG_SZ    "C:\\Games\\Some Game\\unins000.exe",0
    InstallLocation    REG_SZ    ${tmp}\\somegame
    EstimatedSize    REG_DWORD    0x1234

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NoName
    Publisher    REG_SZ    Nobody
`;

describe('installed programs list', () => {
  it('parses reg query output', () => {
    expect(parseUninstall(REG)).toEqual([
      { name: 'VALORANT', icon: 'C:/ProgramData/Riot Games/Metadata/valorant.live/valorant.live.ico', location: 'C:/Riot Games/VALORANT/live' },
      { name: 'Some Game', icon: '"C:\\Games\\Some Game\\unins000.exe",0', location: `${tmp}\\somegame` },
    ]);
  });

  it('accepts only a real .exe/.ico icon, never an uninstaller', () => {
    expect(iconPath('"C:\\Games\\X\\game.exe",0')).toBe(path.normalize('C:\\Games\\X\\game.exe'));
    expect(iconPath('C:/X/y.ico')).toBe(path.normalize('C:/X/y.ico'));
    expect(iconPath('"C:\\Games\\X\\unins000.exe",0')).toBeNull();
    expect(iconPath('C:\\X\\Uninstall.exe')).toBeNull();
    expect(iconPath('C:\\X\\readme.txt')).toBeNull();
    expect(iconPath('%SystemRoot%\\x.exe')).toBeNull();
    expect(iconPath(null)).toBeNull();
  });

  it('finds the icon by name: DisplayIcon first, else the game\'s .exe in its folder, else Epic', async () => {
    mkdirSync(path.join(tmp, 'somegame', 'Binaries', 'Win64'), { recursive: true });
    writeFileSync(path.join(tmp, 'somegame', 'Binaries', 'Win64', 'SomeGame.exe'), 'x');
    const epicDir = path.join(tmp, 'epic');
    mkdirSync(path.join(tmp, 'Fortnite', 'FortniteGame', 'Binaries', 'Win64'), { recursive: true });
    writeFileSync(path.join(tmp, 'Fortnite', 'FortniteGame', 'Binaries', 'Win64', 'FortniteBootstrapper.exe'), 'x');
    mkdirSync(epicDir, { recursive: true });
    writeFileSync(path.join(epicDir, 'a.item'), JSON.stringify({ DisplayName: 'LEGO® Fortnite Content', InstallLocation: path.join(tmp, 'Fortnite') }));
    writeFileSync(path.join(epicDir, 'b.item'), JSON.stringify({ DisplayName: 'Fortnite', InstallLocation: path.join(tmp, 'Fortnite'), LaunchExecutable: 'FortniteGame/Binaries/Win64/FortniteBootstrapper.exe' }));
    const real = new Set([path.normalize('C:/ProgramData/Riot Games/Metadata/valorant.live/valorant.live.ico')]);
    const deps = { uninstall: async () => REG, epicDir, exists: async (p: string) => real.has(p) || existsSync(p) };
    expect(await findGameIconFile('VALORANT', ['VALORANT-Win64-Shipping.exe'], deps)).toBe(path.normalize('C:/ProgramData/Riot Games/Metadata/valorant.live/valorant.live.ico'));
    expect(await findGameIconFile('Some Game', ['SomeGame.exe'], deps)).toBe(path.join(tmp, 'somegame', 'Binaries', 'Win64', 'SomeGame.exe'));
    expect(await findGameIconFile('Fortnite', ['FortniteClient-Win64-Shipping.exe'], deps)).toBe(path.join(tmp, 'Fortnite', 'FortniteGame/Binaries/Win64/FortniteBootstrapper.exe'));
    expect(await findGameIconFile('League of Legends', ['League of Legends.exe'], deps)).toBeNull();
  });

  it('looks for the .exe only a few folders deep', async () => {
    mkdirSync(path.join(tmp, 'deep', 'a', 'b', 'c', 'd', 'e'), { recursive: true });
    writeFileSync(path.join(tmp, 'deep', 'a', 'b', 'c', 'd', 'e', 'Far.exe'), 'x');
    expect(await findExeIn(path.join(tmp, 'deep'), ['Far.exe'])).toBeNull();
    expect(await findExeIn(path.join(tmp, 'deep'), ['far.EXE'], 5)).toBe(path.join(tmp, 'deep', 'a', 'b', 'c', 'd', 'e', 'Far.exe'));
    expect(await findExeIn(path.join(tmp, 'missing'), ['x.exe'])).toBeNull();
  });
});

/** A minimal 64-bit .exe with one icon group holding one 256×256 PNG image. */
function fakeExe(png: Buffer): Buffer {
  const dirHdr = (ids: number) => {
    const b = Buffer.alloc(16);
    b.writeUInt16LE(ids, 14);
    return b;
  };
  const ent = (id: number, target: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(id, 0);
    b.writeUInt32LE(target >>> 0, 4);
    return b;
  };
  const RVA = 0x1000;
  const D = 0x80000000;
  const grp = Buffer.alloc(20);
  grp.writeUInt16LE(1, 2);
  grp.writeUInt16LE(1, 4);
  grp[6] = 0; // 256
  grp[7] = 0;
  grp.writeUInt16LE(1, 10);
  grp.writeUInt16LE(32, 12);
  grp.writeUInt32LE(png.length, 14);
  grp.writeUInt16LE(1, 18);
  const dataEnt = (off: number, size: number) => {
    const b = Buffer.alloc(16);
    b.writeUInt32LE(RVA + off, 0);
    b.writeUInt32LE(size, 4);
    return b;
  };
  const rsrc = Buffer.concat([
    dirHdr(2), ent(3, D | 32), ent(14, D | 56), // root
    dirHdr(1), ent(1, D | 80), // RT_ICON
    dirHdr(1), ent(1, D | 104), // RT_GROUP_ICON
    dirHdr(1), ent(1033, 128), // icon 1, language
    dirHdr(1), ent(1033, 144), // group 1, language
    dataEnt(160, png.length),
    dataEnt(160 + png.length, grp.length),
    png,
    grp,
  ]);
  const head = Buffer.alloc(0x200);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(0x40, 0x3c);
  head.write('PE\0\0', 0x40, 'latin1');
  head.writeUInt16LE(0x8664, 0x44);
  head.writeUInt16LE(1, 0x46); // one section
  head.writeUInt16LE(240, 0x54); // optional header size
  const opt = 0x58;
  head.writeUInt16LE(0x20b, opt); // PE32+
  head.writeUInt32LE(RVA, opt + 112 + 16); // resource directory
  head.writeUInt32LE(rsrc.length, opt + 112 + 20);
  const sec = opt + 240;
  head.write('.rsrc', sec, 'latin1');
  head.writeUInt32LE(rsrc.length, sec + 8);
  head.writeUInt32LE(RVA, sec + 12);
  head.writeUInt32LE(rsrc.length, sec + 16);
  head.writeUInt32LE(0x200, sec + 20);
  return Buffer.concat([head, rsrc]);
}

const bufReader = (b: Buffer): ReadAt => async (o, l) => b.subarray(o, o + l);

describe('.exe icon reader', () => {
  it('turns the largest image of the first icon group into an .ico', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
    const ico = (await exeIconIco(bufReader(fakeExe(png))))!;
    expect(ico.readUInt16LE(2)).toBe(1); // icon
    expect(ico.readUInt16LE(4)).toBe(1); // one image
    expect(ico[6]).toBe(0); // 256 px
    expect(ico.readUInt32LE(14)).toBe(png.length);
    expect(ico.readUInt32LE(18)).toBe(22);
    expect(ico.subarray(22).equals(png)).toBe(true);
  });

  it('returns null for anything that isn\'t a PE file with an icon', async () => {
    expect(await exeIconIco(bufReader(Buffer.from('not an exe at all, just text')))).toBeNull();
    const noRes = fakeExe(Buffer.alloc(8));
    noRes.writeUInt32LE(0, 0x58 + 112 + 16);
    expect(await exeIconIco(bufReader(noRes))).toBeNull();
    // A corrupt resource table doesn't throw.
    const bad = fakeExe(Buffer.alloc(8));
    bad.fill(0xff, 0x200, 0x220);
    expect(await exeIconIco(bufReader(bad))).toBeNull();
  });

  it.runIf(process.platform === 'win32' && existsSync('C:\\Windows\\explorer.exe'))('reads a real Windows program\'s icon (read-only)', async () => {
    const r = await fileReader('C:\\Windows\\explorer.exe');
    const ico = await exeIconIco(r.read).finally(() => r.close());
    expect(ico).not.toBeNull();
    expect(ico!.readUInt16LE(2)).toBe(1);
    expect(ico![6] === 0 || ico![6]! >= 48).toBe(true); // a large image
  });
});

describe('Epic store pictures (launcher catalog cache)', () => {
  const item = (title: string, images: { type: string; url: string; width: number; height: number }[]) => ({ title, keyImages: images });
  const cache = (items: unknown[]) => Buffer.from(JSON.stringify(items)).toString('base64');
  const wide = (u: string) => ({ type: 'DieselGameBox', url: u, width: 2560, height: 1440 });
  const sample = cache([
    item('Fortnite Save the World Content', [{ type: 'OfferImageWide', url: 'https://cdn1.epicgames.com/item/fn/stw-wide', width: 2560, height: 1440 }]),
    item('Fortnite', [
      { type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/item/fn/tall', width: 1200, height: 1600 },
      { type: 'AndroidIcon', url: 'https://cdn1.epicgames.com/item/fn/icon', width: 512, height: 512 },
      wide('https://cdn1.epicgames.com/item/fn/wide?x=1'),
    ]),
    item('Rocket League®', [wide('https://cdn1.epicgames.com/item/rl/wide')]),
    item('Evil Game', [wide('https://evil.example.com/wide.jpg')]),
    item('Plain Http', [wide('http://cdn1.epicgames.com/item/x/wide')]),
  ]);

  it('picks the wide launcher picture of the exact game, scaled by Epic to 1280x720', () => {
    expect(epicArtUrl(sample, 'Fortnite')).toBe('https://cdn1.epicgames.com/item/fn/wide?resize=1&w=1280&h=720');
    expect(epicArtUrl(sample, 'Rocket League')).toBe('https://cdn1.epicgames.com/item/rl/wide?resize=1&w=1280&h=720');
  });

  it('never uses an add-on, a tall picture, another host or plain http', () => {
    expect(epicArtUrl(sample, 'Fortnite')).not.toContain('stw');
    expect(epicArtUrl(cache([item('Tall Only', [{ type: 'DieselGameBox', url: 'https://cdn1.epicgames.com/t', width: 1200, height: 1600 }])]), 'Tall Only')).toBeNull();
    expect(epicArtUrl(sample, 'Evil Game')).toBeNull();
    expect(epicArtUrl(sample, 'Plain Http')).toBeNull();
    expect(epicImageUrl('https://cdn1.epicgames.com.evil.com/x')).toBeNull();
    expect(epicImageUrl('https://cdn2.unrealengine.com/x?a=1')).toBe('https://cdn2.unrealengine.com/x');
  });

  it('survives a broken or missing cache', async () => {
    expect(epicArtUrl('not base64 json', 'Fortnite')).toBeNull();
    expect(epicArtUrl(Buffer.from('{"a":1}').toString('base64'), 'Fortnite')).toBeNull();
    expect(await epicArtFromLauncher('Fortnite', path.join(tmp, 'nope', 'catcache.bin'))).toBeNull();
    const f = path.join(tmp, 'catcache.bin');
    writeFileSync(f, sample);
    expect(await epicArtFromLauncher('Fortnite', f)).toContain('/item/fn/wide?resize=1');
  });
});