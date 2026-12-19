/**
 * Everything that reads or changes Windows state goes through SystemBackend.
 *  - RealBackend: reg.exe / powercfg.exe (fixed arguments, allow-listed keys),
 *    Win32 calls via native.ts. No admin rights needed for any of it.
 *  - DryRunBackend: reads real state but keeps every change in memory. Used in
 *    test mode and by automated tests so the PC is never modified.
 */
import { execFile } from 'node:child_process';
import type { DisplayInfo } from '../../shared/types';
import * as native from './native';

export interface PowerPlan {
  guid: string;
  name: string;
  active: boolean;
}

export interface SystemBackend {
  readonly dryRun: boolean;
  regGetDword(key: string, name: string): Promise<number | null>;
  regSetDword(key: string, name: string, value: number): Promise<void>;
  regDelete(key: string, name: string): Promise<void>;
  getAccessKeys(): Promise<boolean | null>;
  setAccessKeys(on: boolean): Promise<void>;
  powerPlans(): Promise<PowerPlan[]>;
  setPowerPlan(guid: string): Promise<void>;
  getMouseAccel(): Promise<boolean | null>;
  setMouseAccel(on: boolean): Promise<void>;
  displays(): DisplayInfo[];
  getRamp(device: string): Uint16Array | null;
  setRamp(device: string, ramp: Uint16Array): boolean;
  getVibrance(): { cur: number; max: number }[] | null;
  setVibrance(levels: number[]): boolean;
  /** NVIDIA hue angle per display (0..359), null when unsupported. */
  getHue(): number[] | null;
  setHue(angles: number[]): boolean;
  /** Every mode a display offers. Read-only. */
  screenModes(device: string): { width: number; height: number; hz: number }[];
  /** Temporary resolution change (gone after a restart); code 0 = done. */
  setScreenMode(device: string, m: { width: number; height: number; hz: number; stretch: boolean }): { code: number; stretched: boolean };
  /** Back to the resolution saved in Windows' display settings. */
  resetScreenMode(device: string): boolean;
}

/** The only registry keys Deism Studio may write (all per-user, HKCU). */
export const REG_ALLOW: readonly string[] = [
  'HKCU\\Software\\Microsoft\\GameBar',
  'HKCU\\System\\GameConfigStore',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize',
];
export const POWER_HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
export const POWER_BALANCED = '381b4222-f694-41f0-9685-ff5bb260df2e';
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

function checkReg(key: string, name: string): void {
  if (!REG_ALLOW.includes(key) || !NAME_RE.test(name)) throw new Error(`Registry location not allowed: ${key}\\${name}`);
}

export function parsePowerList(out: string): PowerPlan[] {
  const plans: PowerPlan[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\((.+?)\)\s*(\*)?\s*$/i.exec(line);
    if (m) plans.push({ guid: m[1]!.toLowerCase(), name: m[2]!, active: Boolean(m[3]) });
  }
  return plans;
}

export class RealBackend implements SystemBackend {
  readonly dryRun: boolean = false;

  async regGetDword(key: string, name: string): Promise<number | null> {
    checkReg(key, name);
    try {
      const out = await run('reg.exe', ['query', key, '/v', name]);
      const m = new RegExp(`${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(out);
      return m ? parseInt(m[1]!, 16) : null;
    } catch {
      return null; // value or key does not exist
    }
  }

  async regSetDword(key: string, name: string, value: number): Promise<void> {
    checkReg(key, name);
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new Error('Invalid DWORD');
    await run('reg.exe', ['add', key, '/v', name, '/t', 'REG_DWORD', '/d', String(value), '/f']);
  }

  async regDelete(key: string, name: string): Promise<void> {
    checkReg(key, name);
    await run('reg.exe', ['delete', key, '/v', name, '/f']).catch(() => undefined); // already gone is fine
  }

  async getAccessKeys(): Promise<boolean | null> {
    return native.getAccessibilityShortcuts();
  }

  async setAccessKeys(on: boolean): Promise<void> {
    if (!native.setAccessibilityShortcuts(on)) throw new Error('Windows did not accept the keyboard shortcut setting');
  }

  async powerPlans(): Promise<PowerPlan[]> {
    try {
      return parsePowerList(await run('powercfg.exe', ['/list']));
    } catch {
      return [];
    }
  }

  async setPowerPlan(guid: string): Promise<void> {
    if (!GUID_RE.test(guid)) throw new Error('Invalid power plan');
    await run('powercfg.exe', ['/setactive', guid]);
  }

  async getMouseAccel(): Promise<boolean | null> {
    return native.getMouseAccel();
  }

  async setMouseAccel(on: boolean): Promise<void> {
    if (!native.setMouseAccel(on)) throw new Error('Windows did not accept the mouse setting');
  }

  displays(): DisplayInfo[] {
    return native.listDisplays();
  }
  getRamp(device: string): Uint16Array | null {
    return native.getGammaRamp(device);
  }
  setRamp(device: string, ramp: Uint16Array): boolean {
    return native.setGammaRamp(device, ramp);
  }
  getVibrance(): { cur: number; max: number }[] | null {
    return native.getVibrance();
  }
  setVibrance(levels: number[]): boolean {
    return native.setVibranceLevels(levels);
  }
  getHue(): number[] | null {
    return native.getHue();
  }
  setHue(angles: number[]): boolean {
    return native.setHueAngles(angles);
  }
  screenModes(device: string): { width: number; height: number; hz: number }[] {
    return native.displayModes(device);
  }
  setScreenMode(device: string, m: { width: number; height: number; hz: number; stretch: boolean }): { code: number; stretched: boolean } {
    return native.setDisplayMode(device, m);
  }
  resetScreenMode(device: string): boolean {
    return native.resetDisplayMode(device);
  }
}

/** Reads from `base` (if given), records every write in memory instead of applying it. */
export class DryRunBackend implements SystemBackend {
  readonly dryRun = true;
  readonly writes: string[] = [];
  private reg = new Map<string, number>();
  private activePlan: string | null = null;
  private mouse: boolean | null = null;
  private ramps = new Map<string, Uint16Array>();
  private vib: number[] | null = null;

  constructor(
    private readonly base: SystemBackend | null = null,
    private readonly fake: { plans?: PowerPlan[]; displays?: DisplayInfo[]; vibrance?: { cur: number; max: number }[] | null; hue?: number[] | null; modes?: { width: number; height: number; hz: number }[] } = {},
  ) {}

  async regGetDword(key: string, name: string): Promise<number | null> {
    checkReg(key, name);
    const k = `${key}\\${name}`;
    if (this.reg.has(k)) return this.reg.get(k)!;
    if (this.deleted.has(k)) return null;
    return this.base ? this.base.regGetDword(key, name) : null;
  }
  async regSetDword(key: string, name: string, value: number): Promise<void> {
    checkReg(key, name);
    this.deleted.delete(`${key}\\${name}`);
    this.reg.set(`${key}\\${name}`, value);
    this.writes.push(`reg ${key}\\${name}=${value}`);
  }
  private deleted = new Set<string>();
  private access: boolean | null = null;
  async regDelete(key: string, name: string): Promise<void> {
    checkReg(key, name);
    this.reg.delete(`${key}\\${name}`);
    this.deleted.add(`${key}\\${name}`);
    this.writes.push(`reg delete ${key}\\${name}`);
  }
  async getAccessKeys(): Promise<boolean | null> {
    return this.access ?? (this.base ? this.base.getAccessKeys() : true);
  }
  async setAccessKeys(on: boolean): Promise<void> {
    this.access = on;
    this.writes.push(`accesskeys ${on}`);
  }
  async powerPlans(): Promise<PowerPlan[]> {
    const plans = this.fake.plans ?? (this.base ? await this.base.powerPlans() : [
      { guid: POWER_BALANCED, name: 'Balanced', active: true },
      { guid: POWER_HIGH, name: 'High performance', active: false },
    ]);
    return this.activePlan ? plans.map((p) => ({ ...p, active: p.guid === this.activePlan })) : plans;
  }
  async setPowerPlan(guid: string): Promise<void> {
    if (!GUID_RE.test(guid)) throw new Error('Invalid power plan');
    this.activePlan = guid.toLowerCase();
    this.writes.push(`power ${guid}`);
  }
  async getMouseAccel(): Promise<boolean | null> {
    return this.mouse ?? (this.base ? this.base.getMouseAccel() : true);
  }
  async setMouseAccel(on: boolean): Promise<void> {
    this.mouse = on;
    this.writes.push(`mouse ${on}`);
  }
  displays(): DisplayInfo[] {
    return this.fake.displays ?? this.base?.displays() ?? [];
  }
  getRamp(device: string): Uint16Array | null {
    return this.ramps.get(device) ?? this.base?.getRamp(device) ?? null;
  }
  setRamp(device: string, ramp: Uint16Array): boolean {
    this.ramps.set(device, ramp.slice());
    this.writes.push(`ramp ${device}`);
    return true;
  }
  getVibrance(): { cur: number; max: number }[] | null {
    const v = this.fake.vibrance !== undefined ? this.fake.vibrance : (this.base?.getVibrance() ?? null);
    return v && this.vib ? v.map((x, i) => ({ ...x, cur: this.vib![i] ?? x.cur })) : v;
  }
  setVibrance(levels: number[]): boolean {
    this.vib = [...levels];
    this.writes.push(`vibrance ${levels.join(',')}`);
    return true;
  }
  private hueNow: number[] | null = null;
  getHue(): number[] | null {
    const v = this.fake.hue !== undefined ? this.fake.hue : (this.base?.getHue() ?? null);
    return v && this.hueNow ? v.map((x, i) => this.hueNow![i] ?? x) : v;
  }
  setHue(angles: number[]): boolean {
    this.hueNow = [...angles];
    this.writes.push(`hue ${angles.join(',')}`);
    return true;
  }
  /** The mode a profile switched to, per display (in memory only). */
  readonly screen = new Map<string, { width: number; height: number; hz: number; stretch: boolean }>();
  screenModes(device: string): { width: number; height: number; hz: number }[] {
    return this.fake.modes ?? this.base?.screenModes(device) ?? [];
  }
  setScreenMode(device: string, m: { width: number; height: number; hz: number; stretch: boolean }): { code: number; stretched: boolean } {
    this.screen.set(device, { ...m });
    this.writes.push(`screen ${device} ${m.width}x${m.height}@${m.hz}${m.stretch ? ' stretch' : ''}`);
    return { code: 0, stretched: m.stretch };
  }
  resetScreenMode(device: string): boolean {
    this.screen.delete(device);
    this.writes.push(`screen ${device} reset`);
    return true;
  }
}
