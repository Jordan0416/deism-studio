import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeKey } from '../src/shared/access';
import { ValidationError } from '../src/shared/eq';
import {
  buildGammaRamp,
  isIdentityRamp,
  kitSpeedFromPart,
  levelToVibrance,
  parseDisplayColor,
  parseExeList,
  parseGameProfile,
  recommendations,
  vibranceToLevel,
} from '../src/shared/system';
import { NEUTRAL_COLOR, type PcSpecs, type TweakState } from '../src/shared/types';
import { AccessManager, DEV_TEST_KEY, keyDigest, type SecretBox } from '../src/main/access';
import { parseVdf, scanExes } from '../src/main/games/detect';
import { OpenRgbClient, PKT, header } from '../src/main/rgb/openrgb';
import { DryRunBackend, POWER_BALANCED, POWER_HIGH, parsePowerList } from '../src/main/system/backend';
import { parseTasklist } from '../src/main/system/processes';
import { SystemService } from '../src/main/system/service';
import { parseSpecs } from '../src/main/system/specs';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'deism-sys-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// ---------------------------------------------------------------- access ---

const fakeBox = (available = true): SecretBox => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${s}`),
  decryptString: (b) => b.toString().replace(/^enc:/, ''),
});

describe('access keys', () => {
  // Throwaway key used only by these tests (not in keys/access-keys.json).
  const KEY = 'DS-T3ST1-K3YAA-BBCCD-DEE11';
  const keys = [{ id: '1', label: 'Owner', sha256: keyDigest(KEY) }];

  it('normalises forgiving input and rejects malformed keys', () => {
    expect(normalizeKey('ds t3st1 k3yaa bbccd dee11')).toBe(KEY);
    expect(normalizeKey('T3ST1K3YAABBCCDDEE11')).toBe(KEY);
    expect(normalizeKey('DS-T3STI-K3YAA-BBCCD-DEEIL')).toBe(KEY); // I and L read as 1
    expect(normalizeKey('DS-T3ST1-K3YAA-BBCCD')).toBeNull();
    expect(normalizeKey('DS-T3ST1-K3YAA-BBCCD-DEE1U')).toBeNull(); // U not in alphabet
    expect(normalizeKey(42)).toBeNull();
    // Made-up keys whose 20 symbols themselves start with D, S: the prefix is only stripped when it is extra.
    expect(normalizeKey('DSA2B-C3D4E-F5G6H-J7K8M')).toBe('DS-DSA2B-C3D4E-F5G6H-J7K8M');
    expect(normalizeKey('DS-DSA2B-C3D4E-F5G6H-J7K8M')).toBe('DS-DSA2B-C3D4E-F5G6H-J7K8M');
    expect(normalizeKey('dsa2bc3d4ef5g6hj7k8m')).toBe('DS-DSA2B-C3D4E-F5G6H-J7K8M');
  });

  it('matches the hash format written by scripts/keygen.mjs', () => {
    expect(keyDigest(KEY)).toBe('326aa4094033eb2b63e02109c179d04362d73e33f40ac9e1a5eeac6dbb7f2280');
  });

  it('unlocks with a valid key, remembers it, and forgets it', async () => {
    const file = path.join(dir, 'access.bin');
    const a = new AccessManager(keys, file, fakeBox(), false);
    expect((await a.init()).unlocked).toBe(false);
    expect((await a.unlock('DS-00000-00000-00000-00000')).ok).toBe(false);
    const ok = await a.unlock(KEY.toLowerCase());
    expect(ok.ok).toBe(true);
    expect(ok.status.keyLabel).toBe('Owner');
    const again = new AccessManager(keys, file, fakeBox(), false);
    expect((await again.init()).unlocked).toBe(true); // remembered
    await again.forget();
    expect((await new AccessManager(keys, file, fakeBox(), false).init()).unlocked).toBe(false);
  });

  it('a revoked key no longer unlocks even if remembered', async () => {
    const file = path.join(dir, 'access.bin');
    await new AccessManager(keys, file, fakeBox(), false).unlock(KEY);
    expect((await new AccessManager([], file, fakeBox(), false).init()).unlocked).toBe(false);
  });

  it('locks out after repeated wrong keys', async () => {
    const a = new AccessManager(keys, path.join(dir, 'a.bin'), fakeBox(), false);
    for (let i = 0; i < 5; i++) await a.unlock('DS-00000-00000-00000-00000');
    const r = await a.unlock(KEY);
    expect(r.ok).toBe(false);
    expect(r.status.retryAfter).toBeGreaterThan(0);
  });

  it('accepts the development key only when allowed (never in packaged builds)', async () => {
    expect((await new AccessManager(keys, path.join(dir, 'b.bin'), fakeBox(), false).unlock(DEV_TEST_KEY)).ok).toBe(false);
    expect((await new AccessManager(keys, path.join(dir, 'c.bin'), fakeBox(), true).unlock(DEV_TEST_KEY)).ok).toBe(true);
  });
});

// ---------------------------------------------------------------- colour ---

describe('screen colour maths', () => {
  it('neutral settings produce an identity ramp', () => {
    expect(isIdentityRamp(buildGammaRamp(NEUTRAL_COLOR))).toBe(true);
  });
  it('ramps are monotonic and respond to brightness / temperature', () => {
    const bright = buildGammaRamp({ ...NEUTRAL_COLOR, brightness: 30 });
    expect(bright[128]!).toBeGreaterThan(buildGammaRamp(NEUTRAL_COLOR)[128]!);
    const warm = buildGammaRamp({ ...NEUTRAL_COLOR, temperature: -50 });
    expect(warm[512 + 200]!).toBeLessThan(warm[200]!); // blue below red when warm
    for (const r of [bright, warm, buildGammaRamp({ ...NEUTRAL_COLOR, contrast: 50, gamma: 200 })]) {
      for (let ch = 0; ch < 3; ch++) for (let i = 1; i < 256; i++) expect(r[ch * 256 + i]!).toBeGreaterThanOrEqual(r[ch * 256 + i - 1]!);
    }
  });
  it('maps NVIDIA vibrance like the control panel (50% = level 0)', () => {
    expect(vibranceToLevel(50, 63)).toBe(0);
    expect(vibranceToLevel(100, 63)).toBe(63);
    expect(vibranceToLevel(75, 63)).toBe(32);
    expect(levelToVibrance(63, 63)).toBe(100);
  });
  it('clamps and validates colour input', () => {
    expect(parseDisplayColor({ brightness: 999, contrast: -999, gamma: 1, temperature: 0, vibrance: 300 })).toEqual({ brightness: 50, contrast: -50, gamma: 50, temperature: 0, vibrance: 100, hue: null });
    // Hue is an angle: wraps into 0..359.
    expect(parseDisplayColor({ brightness: 0, contrast: 0, gamma: 100, temperature: 0, hue: 370 }).hue).toBe(10);
    expect(parseDisplayColor({ brightness: 0, contrast: 0, gamma: 100, temperature: 0, hue: -30 }).hue).toBe(330);
    expect(() => parseDisplayColor({ brightness: 0, contrast: 0, gamma: 100, temperature: 0, hue: 'red' })).toThrow(ValidationError);
    expect(() => parseDisplayColor({ brightness: '1', contrast: 0, gamma: 100, temperature: 0 })).toThrow(ValidationError);
  });
});

// ------------------------------------------------------- recommendations ---

const baseSpecs = (): PcSpecs => ({
  cpu: { name: 'Intel(R) Core(TM) i9-14900K', cores: 24, threads: 32, maxMhz: 3200, microcode: '133' },
  gpus: [{ name: 'NVIDIA GeForce RTX 4080', driverVersion: '32.0', driverDate: new Date(Date.now() - 400 * 864e5).toISOString(), vramGb: 16 }],
  memory: { totalGb: 32, modules: [{ capacityGb: 16, ratedMhz: 6000, configuredMhz: 4800, part: 'X' }] },
  board: null,
  os: null,
  disks: [],
  systemDrive: { letter: 'C:', freeGb: 20, sizeGb: 1000 },
  displays: [{ device: '\\\\.\\DISPLAY1', name: 'Display 1', primary: true, width: 1920, height: 1080, refreshHz: 120, maxRefreshHz: 240 }],
  wheaLast30Days: 2,
  hags: false,
  collectedAt: new Date().toISOString(),
});

describe('gaming recommendations', () => {
  it('flags real issues from real readings', () => {
    const tweaks: TweakState[] = [{ id: 'mouseAccel', title: 'Mouse acceleration', description: '', group: 'gaming', applies: 'now', recommended: false, recommendNote: '', on: true, available: true, original: null }];
    const r = recommendations(baseSpecs(), tweaks);
    const ids = r.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['refresh-\\\\.\\DISPLAY1', 'ram-xmp', 'whea', 'disk', 'hags', 'tweak-mouseAccel']));
    expect(r.find((x) => x.id.startsWith('refresh'))!.title).toContain('supports 240 Hz');
    expect(r.find((x) => x.id === 'intel-microcode')!.level).toBe('good'); // 0x133 >= 0x12B
    expect(r.find((x) => x.id === 'tweak-mouseAccel')!.action).toEqual({ kind: 'tweak', tweak: 'mouseAccel', on: false });
    expect(r[0]!.level).toBe('warn'); // warnings first
  });
  it('reads the kit speed from memory part numbers (Windows only reports JEDEC)', () => {
    expect(kitSpeedFromPart('F5-6000J3636F16G')).toBe(6000);
    expect(kitSpeedFromPart('CMK32GX5M2B6000C36')).toBe(6000);
    expect(kitSpeedFromPart('KF560C36BBE-16')).toBe(6000);
    expect(kitSpeedFromPart('KF432C16BB/8')).toBe(3200);
    expect(kitSpeedFromPart('M425R2GA3BB0-CQKOL')).toBeNull();
    const s = baseSpecs();
    s.memory.modules = [{ capacityGb: 16, ratedMhz: 4800, configuredMhz: 4800, part: 'F5-6000J3636F16G' }];
    const r = recommendations(s, []).find((x) => x.id === 'ram-xmp')!;
    expect(r.level).toBe('suggest');
    expect(r.title).toContain('rated 6000');
  });

  it('warns about old Intel 13th/14th Gen microcode and stays quiet when all is well', () => {
    const s = baseSpecs();
    s.cpu!.microcode = '129';
    expect(recommendations(s, []).find((x) => x.id === 'intel-microcode')!.level).toBe('warn');
    const good = { ...baseSpecs(), displays: [{ ...baseSpecs().displays[0]!, refreshHz: 240 }], wheaLast30Days: 0, hags: true, memory: { totalGb: 32, modules: [{ capacityGb: 16, ratedMhz: 6000, configuredMhz: 6000, part: '' }] }, systemDrive: null, gpus: [] };
    expect(recommendations(good, []).every((x) => x.level === 'good')).toBe(true);
  });
});

// ----------------------------------------------------------- game profiles ---

describe('game profile validation', () => {
  it('accepts program names and rejects paths or junk', () => {
    expect(parseExeList('VALORANT-Win64-Shipping.exe, cs2.exe;cs2.exe')).toEqual(['VALORANT-Win64-Shipping.exe', 'cs2.exe']);
    expect(() => parseExeList('C:\\Windows\\notepad.exe')).toThrow(ValidationError);
    expect(() => parseExeList('game.bat')).toThrow(ValidationError);
    // Names are only compared with running process names, never executed; still, no pipes/slashes/args.
    expect(() => parseExeList('evil|pipe.exe')).toThrow(ValidationError);
    expect(() => parseExeList('cmd.exe /c calc.exe')).toThrow(ValidationError);
  });
  it('normalises a profile and rejects bad colours/presets', () => {
    const p = parseGameProfile({ name: '  Valorant  ', exes: ['VALORANT-Win64-Shipping.exe'], eqPresetId: 'builtin:footstep', rgb: { enabled: true, color: '#FF0000' }, display: { enabled: true, vibrance: 80 }, powerPlan: 'high' }, 'game:0123456789abcdef');
    expect(p).toMatchObject({ id: 'game:0123456789abcdef', name: 'Valorant', eqPresetId: 'builtin:footstep', powerPlan: 'high', rgb: { enabled: true, color: '#ff0000' } });
    expect(p.display).toMatchObject({ enabled: true, vibrance: 80, gamma: 100 });
    const bad = parseGameProfile({ name: 'x', exes: [], eqPresetId: '../evil', rgb: { color: 'red' }, powerPlan: 'ultimate' }, 'game:0123456789abcdef');
    expect(bad).toMatchObject({ eqPresetId: null, powerPlan: 'unchanged', rgb: { color: '#5ee1ff' } });
  });
});

// ---------------------------------------------------- parsers (read-only) ---

describe('parsers', () => {
  it('parses Steam VDF/ACF', () => {
    const v = parseVdf('"libraryfolders"\n{\n "0"\n {\n  "path"  "C:\\\\Program Files (x86)\\\\Steam"\n  "apps" { "730" "123" }\n }\n}');
    expect(((v.libraryfolders as Record<string, unknown>)['0'] as Record<string, unknown>).path).toBe('C:\\Program Files (x86)\\Steam');
    expect((parseVdf('"AppState" { "appid" "730" "name" "Counter-Strike 2" "installdir" "Counter-Strike Global Offensive" }').AppState as Record<string, string>).name).toBe('Counter-Strike 2');
  });
  it('finds game executables and skips helpers', async () => {
    const g = path.join(dir, 'MyGame');
    mkdirSync(path.join(g, 'Binaries', 'Win64'), { recursive: true });
    mkdirSync(path.join(g, '_CommonRedist'), { recursive: true });
    for (const f of ['Binaries/Win64/MyGame-Win64-Shipping.exe', 'UnityCrashHandler64.exe', 'unins000.exe', '_CommonRedist/vc_redist.x64.exe', 'MyGame.exe']) writeFileSync(path.join(g, f), '');
    const exes = await scanExes(g, 'My Game');
    expect(exes).toEqual(expect.arrayContaining(['MyGame.exe', 'MyGame-Win64-Shipping.exe']));
    expect(exes.some((e) => /crash|unins|redist/i.test(e))).toBe(false);
  });
  it('parses tasklist and powercfg output', () => {
    expect(parseTasklist('"System Idle Process","0","Services","0","8 K"\r\n"VALORANT-Win64-Shipping.exe","1234","Console","1","2,000,000 K"')).toEqual(['System Idle Process', 'VALORANT-Win64-Shipping.exe']);
    const plans = parsePowerList(`Existing Power Schemes (* Active)\r\n-----------------------------------\r\nPower Scheme GUID: ${POWER_BALANCED}  (Balanced) *\r\nPower Scheme GUID: ${POWER_HIGH}  (High performance)\r\n`);
    expect(plans).toEqual([{ guid: POWER_BALANCED, name: 'Balanced', active: true }, { guid: POWER_HIGH, name: 'High performance', active: false }]);
  });
  it('parses the specs script output defensively', () => {
    const s = parseSpecs(JSON.stringify({ cpu: { name: ' i9 ', cores: 24, threads: 32, maxMhz: 3200, microcode: '133' }, gpus: { name: 'NVIDIA X', driverVersion: '1', driverDate: null, vram: 17179869184 }, memory: [{ capacity: 17179869184, rated: 6000, configured: 4800, part: 'P' }], whea: 0, hags: true }), []);
    expect(s.cpu!.name).toBe('i9');
    expect(s.gpus[0]!.vramGb).toBe(16);
    expect(s.memory.totalGb).toBe(16);
    expect(parseSpecs('not json', []).cpu).toBeNull();
  });
});

// ----------------------------------------------------- system service (dry) ---

function makeService(allow: { v: boolean }, backend = new DryRunBackend(null, { displays: [{ device: 'D1', name: 'Display 1', primary: true, width: 1920, height: 1080, refreshHz: 120, maxRefreshHz: 240 }], vibrance: [{ cur: 0, max: 63 }] })) {
  const svc = new SystemService(backend, path.join(dir, 'system-state.json'), {
    allow: () => allow.v,
    collectSpecs: async () => baseSpecs(),
    rgbFactory: () => { throw new Error('no rgb'); },
    processes: async () => ['L-Connect 3.exe'],
    installed: async () => [
      { name: 'L-Connect 3', icon: 'C:\\Program Files\\Lian-Li\\L-Connect 3\\L-Connect 3.exe,0', location: '' },
      { name: 'Corsair iCUE5 Software', icon: '', location: '' },
      { name: 'Some Game', icon: 'C:\\Games\\game.exe', location: '' },
    ],
    network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
    latency: async (host: string, label: string) => ({ host, label, sent: 10, received: 10, lossPct: 0, avgMs: 5, minMs: 4, maxMs: 6, jitterMs: 1 }),
  });
  return { svc, backend };
}

describe('system service (dry-run backend: nothing on this PC changes)', () => {
  it('refuses changes until "Allow system changes" is on', async () => {
    const { svc } = makeService({ v: false });
    await expect(svc.setTweak('gameDvr', false)).rejects.toThrow(/Allow system changes/);
    expect(() => svc.applyColor({ ...NEUTRAL_COLOR, brightness: 10 })).toThrow(/Allow system changes/);
  });

  it('changes tweaks, remembers originals and restores them', async () => {
    const allow = { v: true };
    const { svc, backend } = makeService(allow);
    const before = (await svc.tweaks()).find((t) => t.id === 'gameDvr')!;
    expect(before.on).toBe(true); // default when values are missing
    await svc.setTweak('gameDvr', false);
    await svc.setTweak('highPerformance', true);
    let t = await svc.tweaks();
    expect(t.find((x) => x.id === 'gameDvr')).toMatchObject({ on: false, original: true });
    expect(t.find((x) => x.id === 'highPerformance')).toMatchObject({ on: true, original: false });
    expect(backend.writes).toContain('reg HKCU\\System\\GameConfigStore\\GameDVR_Enabled=0');
    await svc.restoreTweaks();
    t = await svc.tweaks();
    expect(t.find((x) => x.id === 'gameDvr')!.on).toBe(true);
    expect(t.find((x) => x.id === 'highPerformance')!.on).toBe(false);
    expect(backend.writes.at(-1)).toBe(`power ${POWER_BALANCED}`);
  });

  it('applies screen colour + vibrance and resets to the captured originals', () => {
    const { svc, backend } = makeService({ v: true });
    svc.applyColor({ ...NEUTRAL_COLOR, brightness: 20, vibrance: 100 });
    expect(backend.getVibrance()![0]!.cur).toBe(63);
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(false);
    svc.resetColor();
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(true);
    expect(backend.getVibrance()![0]!.cur).toBe(0);
  });

  it('Gaming Boost off puts back only its own switches, not others the user changed', async () => {
    const { svc } = makeService({ v: true });
    const ext = (await svc.tweaks()).find((t) => t.id === 'fileExtensions')!;
    await svc.setTweak('fileExtensions', !ext.on);
    await svc.setBoost(true);
    await svc.setBoost(false);
    const after = await svc.tweaks();
    expect(after.find((t) => t.id === 'fileExtensions')!.on).toBe(!ext.on);
    expect(svc.chosenTweaks.fileExtensions).toBe(!ext.on);
    expect(after.find((t) => t.id === 'gameDvr')!.on).toBe(true);
    expect(after.find((t) => t.id === 'highPerformance')!.on).toBe(false);
  });

  it('Gaming Boost off leaves a Boost switch the user set differently since', async () => {
    const { svc } = makeService({ v: true });
    await svc.setBoost(true);
    await svc.setTweak('gameDvr', true); // Boost turned it off; the user turned it back on
    await svc.setBoost(false);
    expect(svc.chosenTweaks.gameDvr).toBe(true);
  });

  it('Gaming Boost turns on every recommended switch and off restores the originals', async () => {
    const allow = { v: true };
    const { svc } = makeService(allow);
    const before = await svc.tweaks();
    await svc.setBoost(true);
    expect(await svc.boostActive()).toBe(true);
    const on = await svc.tweaks();
    expect(on.find((t) => t.id === 'gameDvr')!.on).toBe(false);
    expect(on.find((t) => t.id === 'highPerformance')!.on).toBe(true);
    await svc.setBoost(false);
    const after = await svc.tweaks();
    expect(after.map((t) => [t.id, t.on])).toEqual(before.map((t) => [t.id, t.on]));
  });

  it('re-applies Boost, screen colour and keeps them across restarts', async () => {
    const allow = { v: true };
    const backend = new DryRunBackend(null, { displays: [{ device: 'D1', name: 'Display 1', primary: true, width: 1920, height: 1080, refreshHz: 120, maxRefreshHz: 240 }], vibrance: [{ cur: 0, max: 63 }] });
    const first = makeService(allow, backend).svc;
    await first.setBoost(true);
    first.applyColor({ ...NEUTRAL_COLOR, contrast: 20, vibrance: 80 }, true);
    await first.flush();
    // "Windows reset" one switch while the app was closed:
    await backend.regSetDword('HKCU\\System\\GameConfigStore', 'GameDVR_Enabled', 1);
    await backend.regSetDword('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled', 1);
    backend.setRamp('D1', buildGammaRamp(NEUTRAL_COLOR));
    backend.setVibrance([0]);
    // New app session reading the same state file:
    const second = makeService(allow, backend).svc;
    await second.load();
    expect(second.baseColor).toMatchObject({ contrast: 20, vibrance: 80 });
    await second.startup(true);
    expect((await second.tweaks()).find((t) => t.id === 'gameDvr')!.on).toBe(false);
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(false);
    expect(backend.getVibrance()![0]!.cur).toBe(vibranceToLevel(80, 63));
    // A game profile changes colour temporarily, then returns to the saved colour (not neutral).
    second.applyColor({ ...NEUTRAL_COLOR, brightness: 40, vibrance: 100 });
    second.restoreBaseColor();
    expect(backend.getVibrance()![0]!.cur).toBe(vibranceToLevel(80, 63));
    // Reset forgets the saved colour.
    second.resetColor();
    await second.flush();
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(true);
    expect(backend.getVibrance()![0]!.cur).toBe(0);
    const third = makeService(allow, backend).svc;
    await third.load();
    expect(third.baseColor).toBeNull();
  });

  it('detects fan/RGB software from any vendor and never exposes paths', async () => {
    const { svc } = makeService({ v: false });
    const v = await svc.vendors();
    expect(v.map((x) => [x.id, x.running])).toEqual([['lconnect', true], ['icue', false]]);
    expect(JSON.stringify(v)).not.toContain('Program Files');
    expect(svc.vendorPath('icue')).toBeNull(); // no executable recorded
  });
});

// ------------------------------------------------- OpenRGB (fake server) ---

function str(s: string): Buffer {
  const b = Buffer.from(`${s}\0`, 'utf8');
  const l = Buffer.alloc(2);
  l.writeUInt16LE(b.length);
  return Buffer.concat([l, b]);
}
/** Protocol-0 controller description with one mode, one zone and `leds` LEDs. */
function controllerBlob(name: string, type: number, leds: number): Buffer {
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const parts = [u32(0), u32(type), str(name), str('desc'), str('1.0'), str('SN'), str('USB'), u16(1), u32(0), str('Direct'), Buffer.alloc(32), u32(0), u16(0), u16(1), str('Fans'), Buffer.alloc(16), u16(0), u16(leds)];
  for (let i = 0; i < leds; i++) parts.push(str(`LED ${i}`), u32(i));
  parts.push(u16(leds));
  for (let i = 0; i < leds; i++) parts.push(Buffer.from([10, 20, 30, 0]));
  const body = Buffer.concat(parts);
  body.writeUInt32LE(body.length, 0);
  return body;
}

describe('OpenRGB client against a fake SDK server', () => {
  let server: Server;
  let port: number;
  const received: { device: number; id: number; data: Buffer }[] = [];
  beforeEach(async () => {
    received.length = 0;
    server = createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d as Buffer]);
        while (buf.length >= 16) {
          const device = buf.readUInt32LE(4);
          const id = buf.readUInt32LE(8);
          const size = buf.readUInt32LE(12);
          if (buf.length < 16 + size) return;
          const data = buf.subarray(16, 16 + size);
          buf = buf.subarray(16 + size);
          received.push({ device, id, data: Buffer.from(data) });
          const reply = (b: Buffer) => sock.write(Buffer.concat([header(device, id, b.length), b]));
          if (id === PKT.PROTOCOL_VERSION) reply(Buffer.from([3, 0, 0, 0]));
          if (id === PKT.CONTROLLER_COUNT) { const b = Buffer.alloc(4); b.writeUInt32LE(2); reply(b); }
          if (id === PKT.CONTROLLER_DATA) reply(device === 0 ? controllerBlob('Lian Li Uni Hub', 3, 4) : controllerBlob('Strip', 4, 2));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it('lists controllers and sets colours in custom mode', async () => {
    const c = new OpenRgbClient('127.0.0.1', port);
    await c.connect();
    expect(c.serverVersion).toBe(3);
    const d = await c.devices();
    expect(d.map((x) => [x.name, x.type, x.leds])).toEqual([['Lian Li Uni Hub', 'Cooler', 4], ['Strip', 'LED strip', 2]]);
    expect(d[0]!.colors[0]).toEqual([10, 20, 30]);
    c.setColors(0, [[255, 0, 0], [255, 0, 0], [255, 0, 0], [255, 0, 0]]);
    await new Promise((r) => setTimeout(r, 100));
    expect(received.find((p) => p.id === PKT.SET_CUSTOM_MODE)?.device).toBe(0);
    const upd = received.find((p) => p.id === PKT.UPDATE_LEDS)!;
    expect(upd.data.readUInt16LE(4)).toBe(4);
    expect([...upd.data.subarray(6, 9)]).toEqual([255, 0, 0]);
    c.close();
  });

  it('reports a clear error when OpenRGB is not running', async () => {
    const c = new OpenRgbClient('127.0.0.1', 1);
    await expect(c.connect(500)).rejects.toThrow(/OpenRGB/);
  });
});
