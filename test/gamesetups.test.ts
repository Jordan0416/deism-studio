import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GAME_LIBRARY, type PcInfo, type SharedSetup, capFor, gameFor, gpuTier, pcInfoFrom, recommendSetup, setupsFor } from '../src/shared/gamelib';
import { NEUTRAL_COLOR, type BoostStatus, type GameProfile, type GamesSnapshot } from '../src/shared/types';
import { decodeShare, encodeShare } from '../src/main/games/sharecode';
import { cs2Items, parseIni, parseVdfValues, r6Items, readGameSettings, unrealItems } from '../src/main/games/gameconfig';
import { BELOW_NORMAL, BoostService, DryRunPriority, HIGH, NORMAL } from '../src/main/system/boost';
import { DryRunDrs, GraphicsService } from '../src/main/system/nvidia';
import { GameLibrary } from '../src/main/games/library';
import type { GameManager } from '../src/main/games/manager';

const VSYNC_OFF = 0x08416747;
const PC_4080: PcInfo = { gpuName: 'NVIDIA GeForce RTX 4080', refreshHz: 165, ramGb: 32, screen: { w: 1920, h: 1080 } };
const PC_3060: PcInfo = { ...PC_4080, gpuName: 'NVIDIA GeForce RTX 3060' };
const lib = (key: string) => GAME_LIBRARY.find((g) => g.key === key)!;

describe('game library and recommendations', () => {
  it('classes graphics cards by name', () => {
    expect(gpuTier('NVIDIA GeForce RTX 4080')).toBe('high');
    expect(gpuTier('NVIDIA GeForce RTX 3080 Ti')).toBe('high');
    expect(gpuTier('NVIDIA GeForce RTX 4070 SUPER')).toBe('high');
    expect(gpuTier('NVIDIA GeForce RTX 4060')).toBe('mid');
    expect(gpuTier('NVIDIA GeForce RTX 2060')).toBe('entry');
    expect(gpuTier('AMD Radeon RX 7800 XT')).toBe('high');
    expect(gpuTier('AMD Radeon RX 6700 XT')).toBe('mid');
    expect(gpuTier('Intel(R) UHD Graphics 770')).toBe('entry');
    expect(gpuTier(null)).toBe('unknown');
  });

  it('finds a game by any of its programs, case-insensitively', () => {
    expect(gameFor(['rainbowsix_vulkan.exe'])?.key).toBe('r6');
    expect(gameFor(['notepad.exe'])).toBeNull();
  });

  it('caps a little under the refresh rate', () => {
    expect(capFor(165)).toBe(162);
    expect(capFor(144)).toBe(141);
    expect(capFor(null)).toBeNull();
    expect(capFor(30)).toBeNull();
  });

  it('recommends competitive settings without a cap for CS2 on an RTX 4080 at 165 Hz', () => {
    const r = recommendSetup(lib('cs2'), PC_4080);
    expect(r.id).toBe('recommended');
    expect(r.nvidia.maxFps).toBeNull();
    expect(r.nvidia.power).toBe(1);
    expect(r.nvidia.vsync).toBe(VSYNC_OFF);
    // CS2 has Reflex, so the driver's low latency mode is left global.
    expect(r.nvidia.lowLatency).toBeNull();
    expect(r.color?.vibrance).toBe(80);
    expect(r.cpu).toBe('high');
    expect(r.powerPlan).toBe('high');
    expect(r.reasons.join(' ')).toMatch(/RTX 4080/);
    expect(r.reasons.join(' ')).toMatch(/Reflex/);
  });

  it('adds a frame cap for a mid-range card on a fast screen', () => {
    const r = recommendSetup(lib('valorant'), PC_3060);
    expect(r.nvidia.maxFps).toBe(162);
    expect(r.reasons.join(' ')).toMatch(/162 fps/);
  });

  it('turns on the driver low latency mode for games without Reflex', () => {
    const r = recommendSetup(lib('rocketleague'), PC_4080);
    expect(r.nvidia.lowLatency).toBe(1);
    expect(r.color).toBeNull(); // no common vibrance for this game
  });

  it('prefers smooth frame pacing for games it does not know', () => {
    const r = recommendSetup(null, PC_4080);
    expect(r.nvidia.maxFps).toBe(162);
    expect(r.cpu).toBe('above');
    expect(setupsFor(null, PC_4080)[0]!.id).toBe('smooth');
    expect(setupsFor(lib('cs2'), PC_4080).map((s) => s.id)).toEqual(['competitive', 'smooth', 'quality']);
  });

  it('reads the PC description from the specs', () => {
    expect(pcInfoFrom(null)).toEqual({ gpuName: null, refreshHz: null, ramGb: null, screen: null });
  });
});

describe('share codes', () => {
  const setup: SharedSetup = {
    name: 'Rainbow Six Siege',
    exes: ['RainbowSix.exe', 'RainbowSix_Vulkan.exe'],
    nvidia: { power: 1, vsync: VSYNC_OFF, maxFps: null },
    color: { ...NEUTRAL_COLOR, vibrance: 70 },
    cpu: 'high',
    powerPlan: 'high',
    eqPresetId: 'builtin:footstep',
  };

  it('round-trips a setup', () => {
    const code = encodeShare(setup);
    expect(code).toMatch(/^DSG1-[A-Za-z0-9_-]+-[0-9a-f]{6}$/);
    expect(code.length).toBeLessThan(400);
    const back = decodeShare(code);
    expect(back.name).toBe(setup.name);
    expect(back.exes).toEqual(setup.exes);
    expect(back.nvidia).toEqual({ power: 1, vsync: VSYNC_OFF }); // nulls are not carried
    expect(back.color).toEqual(setup.color);
    expect(back.cpu).toBe('high');
    expect(back.powerPlan).toBe('high');
    expect(back.eqPresetId).toBe('builtin:footstep');
  });

  it('accepts a code with spaces and line breaks from chat apps', () => {
    const code = encodeShare(setup);
    const mangled = `  ${code.slice(0, 20)}\n${code.slice(20)}  `;
    expect(decodeShare(mangled).name).toBe(setup.name);
  });

  it('rejects mistyped, foreign and oversized codes', () => {
    const code = encodeShare(setup);
    const i = 10;
    const tampered = code.slice(0, i) + (code[i] === 'A' ? 'B' : 'A') + code.slice(i + 1);
    expect(() => decodeShare(tampered)).toThrow(/check/);
    expect(() => decodeShare('hello')).toThrow(/DSG1/);
    expect(() => decodeShare(`DSG1-${'A'.repeat(3000)}-abcdef`)).toThrow(/too long/);
    expect(() => decodeShare(42)).toThrow();
  });

  const craft = (o: unknown) => {
    const payload = deflateRawSync(Buffer.from(JSON.stringify(o))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `DSG1-${payload}-${createHash('sha256').update(payload).digest('hex').slice(0, 6)}`;
  };

  it('says when a code is from a newer version', () => {
    expect(() => decodeShare(craft({ v: 2, n: 'X', x: ['x.exe'] }))).toThrow(/newer version/);
  });

  it('validates every field of a hand-made code', () => {
    expect(() => decodeShare(craft({ v: 1, n: 'X', x: ['..\\evil.bat'] }))).toThrow(/no game program/);
    expect(() => decodeShare(craft({ v: 1, n: 'X', x: ['x.exe'], nv: { power: 12345 } }))).toThrow();
    expect(() => decodeShare(craft({ v: 1, n: 'X', x: ['x.exe'], cpu: 'realtime' }))).toThrow();
    const s = decodeShare(craft({ v: 1, n: 'Bad\u0007Name', x: ['x.exe'], pp: 'turbo', eq: 'user:../../etc' }));
    expect(s.name).toBe('BadName');
    expect(s.powerPlan).toBe('unchanged');
    expect(s.eqPresetId).toBeNull();
  });

  it('refuses a compressed bomb', () => {
    expect(() => decodeShare(craft({ v: 1, n: 'X', x: ['x.exe'], pad: 'a'.repeat(100_000) }))).toThrow(/could not be read/);
  });
});

// Fixtures in the real file formats (values like the ones seen on a real PC).
const R6_INI = `[DISPLAY]
ResolutionWidth=1920
ResolutionHeight=1080
RefreshRate=164.917999
WindowMode=2
[GRAPHICS]
FPSLimit=0
VSync=0
[HARDWARE_INFO]
NVReflex=2
`;
const FORTNITE_INI = `[/Script/FortniteGame.FortGameUserSettings]
bUseVSync=False
bUseDynamicResolution=True
ResolutionSizeX=1920
ResolutionSizeY=1080
LastConfirmedFullscreenMode=1
PreferredFullscreenMode=1
FrameRateLimit=120.000000
bMotionBlur=False
LatencyTweak2=1
`;
const CS2_VIDEO = `"video.cfg"
{
\t"setting.defaultres"\t\t"1280"
\t"setting.defaultresheight"\t\t"960"
\t"setting.refreshrate_numerator"\t\t"144"
\t"setting.refreshrate_denominator"\t\t"1"
\t"setting.fullscreen"\t\t"1"
\t"setting.nowindowborder"\t\t"0"
\t"setting.mat_vsync"\t\t"0"
\t"setting.r_low_latency"\t\t"1"
}
`;
const VALORANT_INI = `[/Script/ShooterGame.ShooterGameUserSettings]
bUseVSync=True
FullscreenMode=0
FrameRateLimit=0.000000
`;

describe('in-game settings (read-only)', () => {
  const by = (items: { key: string; value: string; level: string }[], k: string) => items.find((i) => i.key === k);

  it('parses ini and Valve key/value files', () => {
    expect(parseIni('﻿[A]\nx = 1\n; c\n[B]\ny=2').get('B')?.get('y')).toBe('2');
    expect(parseVdfValues(CS2_VIDEO).get('setting.defaultres')).toBe('1280');
  });

  it('reads Rainbow Six Siege settings', () => {
    const items = r6Items(R6_INI, PC_4080);
    expect(by(items, 'refresh')).toMatchObject({ value: '165 Hz', level: 'ok' });
    expect(by(items, 'window')).toMatchObject({ value: 'Borderless window', level: 'tip' });
    expect(by(items, 'fpsCap')).toMatchObject({ value: 'Unlimited', level: 'ok' });
    expect(by(items, 'vsync')).toMatchObject({ value: 'Off', level: 'ok' });
    expect(by(items, 'reflex')).toMatchObject({ value: 'On + Boost', level: 'ok' });
  });

  it('warns when Fortnite is capped below the screen refresh rate', () => {
    const items = unrealItems(FORTNITE_INI, PC_4080, true);
    expect(by(items, 'fpsCap')).toMatchObject({ value: '120 fps', level: 'warn' });
    expect(by(items, 'reflex')).toMatchObject({ value: 'On', level: 'tip' });
    expect(by(items, 'dynamicRes')).toMatchObject({ value: 'On', level: 'tip' });
    expect(by(items, 'motionBlur')).toMatchObject({ level: 'ok' });
    expect(by(items, 'resolution')).toMatchObject({ value: '1920×1080', level: 'ok' });
  });

  it('reads CS2 video settings and spots a low refresh rate and stretched resolution', () => {
    const items = cs2Items(CS2_VIDEO, PC_4080);
    expect(by(items, 'refresh')).toMatchObject({ value: '144 Hz', level: 'warn' });
    expect(by(items, 'resolution')).toMatchObject({ value: '1280×960', level: 'tip' });
    expect(by(items, 'window')).toMatchObject({ value: 'Fullscreen', level: 'ok' });
    expect(by(items, 'reflex')).toMatchObject({ value: 'On', level: 'tip' });
  });

  it('flags V-Sync in a competitive game', () => {
    const items = unrealItems(VALORANT_INI, PC_4080, true);
    expect(by(items, 'vsync')).toMatchObject({ value: 'On', level: 'tip' });
    expect(by(items, 'window')).toMatchObject({ value: 'Fullscreen' });
  });

  describe('finding the files', () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(path.join(tmpdir(), 'deism-gamecfg-'));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const roots = () => ({ documents: path.join(root, 'Documents'), localAppData: path.join(root, 'LocalAppData'), steam: path.join(root, 'Steam') });
    const put = (rel: string, text: string) => {
      const f = path.join(root, rel);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, text);
    };

    it('finds each game in its usual place', async () => {
      put('Documents/My Games/Rainbow Six - Siege/abc123/GameSettings.ini', R6_INI);
      put('LocalAppData/FortniteGame/Saved/Config/WindowsClient/GameUserSettings.ini', FORTNITE_INI);
      put('LocalAppData/VALORANT/Saved/Config/acct-1/Windows/GameUserSettings.ini', VALORANT_INI);
      put('Steam/userdata/12345/730/local/cfg/cs2_video.txt', CS2_VIDEO);
      for (const key of ['r6', 'fortnite', 'valorant', 'cs2']) {
        const r = await readGameSettings(lib(key), PC_4080, roots());
        expect(r, key).not.toBeNull();
        expect(r!.items.length, key).toBeGreaterThan(2);
      }
    });

    it('returns nothing for missing files and games it cannot read', async () => {
      expect(await readGameSettings(lib('r6'), PC_4080, roots())).toBeNull();
      expect(await readGameSettings(lib('apex'), PC_4080, roots())).toBeNull();
      expect(await readGameSettings(lib('cs2'), PC_4080, { ...roots(), steam: null })).toBeNull();
    });
  });
});

describe('Gaming Boost', () => {
  let dir: string;
  let procs: { name: string; pid: number }[];
  let prio: DryRunPriority;
  let nvPower: number | null | undefined;
  let nvResult: 'ok' | 'admin' | 'unavailable';
  let nvWrites: (number | null)[];
  let events: BoostStatus[];

  const make = () =>
    new BoostService(prio, {
      file: path.join(dir, 'boost.json'),
      games: () => ['cs2.exe'],
      nvidia: {
        power: () => nvPower,
        setPower: async (v) => {
          nvWrites.push(v);
          if (nvResult === 'ok') nvPower = v;
          return nvResult;
        },
      },
      onChange: (s) => events.push(s),
      intervalMs: 60_000,
      selfPid: 999,
    });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'deism-boost-'));
    procs = [{ name: 'explorer.exe', pid: 10 }, { name: 'chrome.exe', pid: 11 }, { name: 'OneDrive.exe', pid: 12 }, { name: 'Discord.exe', pid: 13 }];
    prio = new DryRunPriority(async () => procs);
    nvPower = null;
    nvResult = 'ok';
    nvWrites = [];
    events = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('raises the game, slows background apps, and puts everything back when the game closes', async () => {
    const b = make();
    await b.enable();
    expect(b.status()).toMatchObject({ on: true, game: null, lowered: [] });
    expect(prio.log).toEqual([]); // nothing touched without a game

    procs.push({ name: 'cs2.exe', pid: 20 });
    await b.tick();
    expect(prio.get(20)).toBe(HIGH);
    expect(prio.get(11)).toBe(BELOW_NORMAL);
    expect(prio.get(12)).toBe(BELOW_NORMAL);
    expect(prio.get(13)).toBe(NORMAL); // Discord is left alone (voice chat)
    expect(prio.get(10)).toBe(NORMAL);
    expect(b.status()).toMatchObject({ game: 'cs2.exe', gamePriority: true, lowered: ['OneDrive.exe', 'chrome.exe'] });
    expect(events.at(-1)?.game).toBe('cs2.exe');

    procs = procs.filter((p) => p.pid !== 20);
    await b.tick();
    expect(prio.get(11)).toBe(NORMAL);
    expect(prio.get(12)).toBe(NORMAL);
    expect(b.status()).toMatchObject({ game: null, lowered: [] });
  });

  it('leaves alone processes someone else changed meanwhile', async () => {
    procs.push({ name: 'cs2.exe', pid: 20 });
    const b = make();
    await b.enable();
    expect(prio.get(11)).toBe(BELOW_NORMAL);
    prio.set(11, 0x8000); // the user raised Chrome themselves
    await b.disable();
    expect(prio.get(11)).toBe(0x8000);
    expect(prio.get(12)).toBe(NORMAL);
    expect(prio.get(20)).toBe(NORMAL);
  });

  it('never touches apps that were not at Normal, nor its own process', async () => {
    procs.push({ name: 'cs2.exe', pid: 20 }, { name: 'msedge.exe', pid: 999 });
    prio.set(12, 0x4000);
    prio.log.length = 0;
    const b = make();
    await b.enable();
    expect(prio.log).not.toContain(`12=${BELOW_NORMAL.toString(16)}`);
    expect(prio.classes.has(999)).toBe(false);
    expect(b.status().lowered).toEqual(['chrome.exe']);
  });

  it('sets NVIDIA to maximum performance and restores the old value when turned off', async () => {
    nvPower = 0;
    const b = make();
    await b.load();
    expect((await b.enable()).nvidia).toBe('set');
    expect(nvPower).toBe(1);
    // A restart while Boost is on remembers the value from before Boost.
    const b2 = make();
    await b2.load();
    expect((await b2.enable()).nvidia).toBe('set');
    expect((await b2.disable()).nvidia).toBe('off');
    expect(nvPower).toBe(0);
    expect(nvWrites).toEqual([1, 0]);
  });

  it('leaves NVIDIA alone when it is already at maximum, and reports admin or no driver', async () => {
    nvPower = 1;
    let b = make();
    await b.enable();
    await b.disable();
    expect(nvWrites).toEqual([]);

    nvPower = null;
    nvResult = 'admin';
    b = make();
    expect((await b.enable()).nvidia).toBe('needs-admin');
    await b.disable();
    expect(nvWrites).toEqual([1]); // nothing to restore

    nvPower = undefined;
    b = make();
    expect((await b.enable()).nvidia).toBe('unavailable');
  });
});

describe('game setups and codes, end to end (dry run)', () => {
  let profiles: GameProfile[];
  let drs: DryRunDrs;
  let graphics: GraphicsService;
  let library: GameLibrary;
  let n = 0;

  const games = {
    snapshot: (): GamesSnapshot => ({ profiles, autoSwitch: true, activeProfileId: null, activeReason: null, runningGame: null }),
    save: async (input: Partial<GameProfile>) => {
      const p = { ...input, id: input.id ?? `game:${(++n).toString(16).padStart(8, '0')}` } as GameProfile;
      const i = profiles.findIndex((x) => x.id === p.id);
      if (i >= 0) profiles[i] = p;
      else profiles.push(p);
      return p;
    },
  } as unknown as GameManager;

  const r6: GameProfile = {
    id: 'game:aaaaaaaa',
    name: 'Rainbow Six Siege',
    exes: ['RainbowSix.exe'],
    enabled: true,
    eqPresetId: 'builtin:footstep',
    rgb: { enabled: false, color: '#5ee1ff' },
    display: { enabled: false, ...NEUTRAL_COLOR },
    powerPlan: 'unchanged',
    resolution: { enabled: false, width: 1440, height: 1080, stretch: true },
    steamAppId: null,
  };

  beforeEach(() => {
    profiles = [structuredClone(r6)];
    drs = new DryRunDrs();
    graphics = new GraphicsService(drs, { elevate: async () => undefined });
    library = new GameLibrary(games, graphics, { specs: async () => null, roots: async () => null });
  });

  it('shows setups and a recommendation for a known game', async () => {
    const v = await library.view(r6.id);
    expect(v.game?.key).toBe('r6');
    expect(v.connected).toBe(true);
    expect(v.inGame).toBeNull();
    expect(v.setups.map((s) => s.id)).toEqual(['competitive', 'smooth', 'quality']);
    expect(v.recommended.reasons.length).toBeGreaterThan(1);
  });

  it('applies a setup to the profile and the driver', async () => {
    const r = await library.applySetup(r6.id, 'competitive');
    expect(r.profile.display).toMatchObject({ enabled: true, vibrance: 70 });
    expect(r.profile.powerPlan).toBe('high');
    expect(r.tune.cpuPriority).toBe('high');
    expect(r.tune.nvidia.values.find((x) => x.key === 'power')?.value).toBe(1);
    expect(r.tune.nvidia.values.find((x) => x.key === 'vsync')?.value).toBe(VSYNC_OFF);
    await expect(library.applySetup(r6.id, 'nope')).rejects.toThrow(/Unknown setup/);
  });

  it('shares a setup that a friend gets exactly', async () => {
    await library.applySetup(r6.id, 'competitive');
    const code = await library.share(r6.id);

    // The friend's PC: no profile for the game yet.
    profiles = [];
    const pv = library.preview(code);
    expect(pv.matchId).toBeNull();
    expect(pv.setup.exes).toEqual(['RainbowSix.exe']);
    // Same driver state here; clear it to stand in for a second PC.
    drs = new DryRunDrs();
    graphics = new GraphicsService(drs, { elevate: async () => undefined });
    library = new GameLibrary(games, graphics, { specs: async () => null, roots: async () => null });
    const r = await library.applyCode(code);
    expect(r.created).toBe(true);
    expect(profiles).toHaveLength(1);
    expect(r.profile.display).toMatchObject({ enabled: true, vibrance: 70 });
    expect(r.profile.powerPlan).toBe('high');
    expect(r.profile.eqPresetId).toBe('builtin:footstep');
    expect(r.tune.cpuPriority).toBe('high');
    expect(r.tune.nvidia.values.find((x) => x.key === 'vsync')?.value).toBe(VSYNC_OFF);
  });

  it('updates the matching profile instead of adding a second one', async () => {
    const code = encodeShare({ name: 'R6', exes: ['RainbowSix.exe', 'RainbowSix_Vulkan.exe'], nvidia: { maxFps: 141 }, color: null, cpu: null, powerPlan: 'unchanged', eqPresetId: null });
    expect(library.preview(code).matchName).toBe('Rainbow Six Siege');
    const r = await library.applyCode(code);
    expect(r.created).toBe(false);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.exes).toEqual(['RainbowSix.exe', 'RainbowSix_Vulkan.exe']);
    expect(r.tune.nvidia.values.find((x) => x.key === 'maxFps')?.value).toBe(141);
  });
});
