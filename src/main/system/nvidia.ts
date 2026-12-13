/**
 * NVIDIA driver settings through NVAPI's driver-settings (DRS) functions in
 * nvapi64.dll (installed with every NVIDIA driver), via koffi, plus per-game
 * CPU priority (Windows' Image File Execution Options "PerfOptions").
 *
 * - Reading needs no admin rights.
 * - Saving tries without admin first; if the driver refuses (NVAPI_INVALID_USER_PRIVILEGE)
 *   the same job runs once through the Windows administrator prompt, by starting this app
 *   with --nvidia-apply <job file>. CPU priority always needs admin (it lives in HKLM).
 * - Only the setting ids in shared/nvidia.ts and their listed values can be written,
 *   and only DWORD settings. Test mode uses an in-memory driver (DryRunDrs).
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { type CpuPriority, type GameTuneView, NV_SETTINGS, type NvChange, type NvKey, type NvValue, type NvidiaState, nvDef, nvError, vCpuPriority, vNvChange } from '../../shared/nvidia';
import { isExeName } from '../../shared/system';
import type { GameProfile } from '../../shared/types';
import { AppError } from '../errors';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface DrsTarget {
  /** null = the global (base) profile. */
  exes: string[] | null;
  /** Name for a profile we have to create (programs NVIDIA doesn't know). */
  label: string;
}

export interface DrsBackend {
  readonly dryRun: boolean;
  status(): { ok: boolean; reason: string | null };
  read(target: DrsTarget): { profileName: string | null; values: NvValue[] };
  /** 0 on success, otherwise the NVAPI status code. */
  apply(target: DrsTarget, change: NvChange): number;
}

// ----- NVAPI via koffi --------------------------------------------------------------

const SETTING_SIZE = 12320; // NVDRS_SETTING_V1
const SETTING_VER = SETTING_SIZE | (1 << 16);
const PROFILE_SIZE = 4116; // NVDRS_PROFILE_V1
const PROFILE_VER = PROFILE_SIZE | (1 << 16);
const APP_SIZE = 12296; // NVDRS_APPLICATION_V1
const APP_VER = APP_SIZE | (1 << 16);
const OFF = { settingId: 4100, type: 4104, location: 4108, isCurrentPredefined: 4112, current: 8220 };
const NOT_FOUND = -160;
const EXE_NOT_FOUND = -166;
const PROFILE_NOT_FOUND = -163;

const FN = {
  init: 0x0150e828,
  createSession: 0x0694d52e,
  destroySession: 0xdad9cff8,
  load: 0x375dbd6b,
  save: 0xfcbc7e14,
  base: 0xda8466a0,
  findApp: 0xeee566b2,
  findProfile: 0x7e4a9a0b,
  createProfile: 0xcc176068,
  createApp: 0x4347a9de,
  set: 0x577dd202,
  get: 0x73bf8338,
  del: 0xe4a26362,
  info: 0x61cd6fd6,
  restore: 0x53f0381e,
} as const;

interface Nv {
  k: any;
  f: Record<keyof typeof FN, unknown>;
  p: Record<string, unknown>;
}
let nvCache: Nv | null | undefined;
let nvReason: string | null = null;

function nvapi(): Nv | null {
  if (nvCache !== undefined) return nvCache;
  nvCache = null;
  if (process.platform !== 'win32') {
    nvReason = 'NVIDIA settings are only available on Windows.';
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const k = require('koffi');
    let lib: any;
    try {
      lib = k.load('nvapi64.dll');
    } catch {
      nvReason = 'No NVIDIA graphics driver was found on this PC.';
      return null;
    }
    const qi = lib.func('void * __cdecl nvapi_QueryInterface(uint32 id)');
    const f = {} as Record<keyof typeof FN, unknown>;
    for (const [name, id] of Object.entries(FN)) {
      const ptr = qi(id);
      if (!ptr) {
        nvReason = 'This NVIDIA driver does not offer the settings interface. Update the driver.';
        return null;
      }
      f[name as keyof typeof FN] = ptr;
    }
    const p = {
      init: k.proto('int __cdecl DSN_Init()'),
      sess: k.proto('int __cdecl DSN_Sess(_Out_ void **h)'),
      h: k.proto('int __cdecl DSN_H(void *h)'),
      base: k.proto('int __cdecl DSN_Base(void *h, _Out_ void **p)'),
      findApp: k.proto('int __cdecl DSN_FindApp(void *h, void *name, _Out_ void **p, void *app)'),
      findProfile: k.proto('int __cdecl DSN_FindProf(void *h, void *name, _Out_ void **p)'),
      createProfile: k.proto('int __cdecl DSN_CreateProf(void *h, void *info, _Out_ void **p)'),
      createApp: k.proto('int __cdecl DSN_CreateApp(void *h, void *p, void *app)'),
      get: k.proto('int __cdecl DSN_Get(void *h, void *p, uint32 id, void *s)'),
      set: k.proto('int __cdecl DSN_Set(void *h, void *p, void *s)'),
      del: k.proto('int __cdecl DSN_Del(void *h, void *p, uint32 id)'),
      info: k.proto('int __cdecl DSN_Info(void *h, void *p, void *info)'),
    };
    const rc = k.call(f.init, p.init);
    if (rc !== 0) {
      nvReason = `The NVIDIA driver did not start its settings interface (${nvError(rc)}).`;
      return null;
    }
    nvCache = { k, f, p };
  } catch (e) {
    nvReason = `NVIDIA settings could not be loaded: ${(e as Error).message}`;
  }
  return nvCache;
}

const u16 = (s: string): Buffer => {
  const b = Buffer.alloc(4096);
  b.write(s.slice(0, 2000), 0, 'utf16le');
  return b;
};
const readU16 = (b: Buffer, off: number): string => {
  const s = b.toString('utf16le', off, off + 4096);
  const i = s.indexOf('\0');
  return i < 0 ? s : s.slice(0, i);
};

/** One open, loaded DRS session; always destroyed (unsaved changes are discarded). */
function withSession<T>(fn: (nv: Nv, h: unknown) => T): T {
  const nv = nvapi();
  if (!nv) throw new AppError('VALIDATION', nvReason ?? 'NVIDIA settings are not available.');
  const hs: unknown[] = [null];
  let rc = nv.k.call(nv.f.createSession, nv.p.sess, hs);
  if (rc !== 0) throw new Error(`NVIDIA settings: ${nvError(rc)}`);
  const h = hs[0];
  try {
    rc = nv.k.call(nv.f.load, nv.p.h, h);
    if (rc !== 0) throw new Error(`NVIDIA settings could not be loaded: ${nvError(rc)}`);
    return fn(nv, h);
  } finally {
    nv.k.call(nv.f.destroySession, nv.p.h, h);
  }
}

function profileName(nv: Nv, h: unknown, prof: unknown): string | null {
  const b = Buffer.alloc(PROFILE_SIZE);
  b.writeUInt32LE(PROFILE_VER, 0);
  return nv.k.call(nv.f.info, nv.p.info, h, prof, b) === 0 ? readU16(b, 4) : null;
}

function findApp(nv: Nv, h: unknown, exe: string): unknown | null {
  const app = Buffer.alloc(APP_SIZE + 8);
  app.writeUInt32LE(APP_VER, 0);
  const pp: unknown[] = [null];
  const rc = nv.k.call(nv.f.findApp, nv.p.findApp, h, u16(exe), pp, app);
  return rc === 0 ? pp[0] : null;
}

function readSetting(nv: Nv, h: unknown, prof: unknown, id: number): { value: number; predefined: boolean; here: boolean } | null {
  const b = Buffer.alloc(SETTING_SIZE);
  b.writeUInt32LE(SETTING_VER, 0);
  const rc = nv.k.call(nv.f.get, nv.p.get, h, prof, id, b);
  if (rc !== 0) return null;
  if (b.readUInt32LE(OFF.type) !== 0) return null; // only DWORD settings
  return { value: b.readUInt32LE(OFF.current), predefined: b.readUInt32LE(OFF.isCurrentPredefined) !== 0, here: b.readUInt32LE(OFF.location) === 0 };
}

function valuesOf(nv: Nv, h: unknown, prof: unknown): NvValue[] {
  return NV_SETTINGS.map((d) => {
    const s = readSetting(nv, h, prof, d.id);
    return s && s.here ? { key: d.key, value: s.value, nvidiaDefault: s.predefined } : { key: d.key, value: null, nvidiaDefault: false };
  });
}

/** The DRS profiles a game's programs belong to (creating ours for unknown programs when `create`). */
function profilesFor(nv: Nv, h: unknown, t: DrsTarget, create: boolean): { handles: unknown[]; names: string[]; rc: number } {
  if (t.exes === null) {
    const pp: unknown[] = [null];
    const rc = nv.k.call(nv.f.base, nv.p.base, h, pp);
    return { handles: rc === 0 ? [pp[0]] : [], names: rc === 0 ? ['Base Profile'] : [], rc };
  }
  const handles: unknown[] = [];
  const names: string[] = [];
  const missing: string[] = [];
  for (const exe of t.exes) {
    const p = findApp(nv, h, exe);
    if (!p) {
      missing.push(exe);
      continue;
    }
    const n = profileName(nv, h, p) ?? exe;
    if (!names.includes(n)) {
      names.push(n);
      handles.push(p);
    }
  }
  if (missing.length && create) {
    const label = `Deism Studio - ${t.label}`.slice(0, 120);
    const pp: unknown[] = [null];
    let rc = nv.k.call(nv.f.findProfile, nv.p.findProfile, h, u16(label), pp);
    if (rc === PROFILE_NOT_FOUND) {
      const info = Buffer.alloc(PROFILE_SIZE);
      info.writeUInt32LE(PROFILE_VER, 0);
      info.write(label, 4, 'utf16le');
      info.writeUInt32LE(1, 4100); // GeForce
      rc = nv.k.call(nv.f.createProfile, nv.p.createProfile, h, info, pp);
    }
    if (rc !== 0) return { handles, names, rc };
    for (const exe of missing) {
      const app = Buffer.alloc(APP_SIZE + 8);
      app.writeUInt32LE(APP_VER, 0);
      app.write(exe, 8, 'utf16le');
      rc = nv.k.call(nv.f.createApp, nv.p.createApp, h, pp[0], app);
      if (rc !== 0) return { handles, names, rc };
    }
    if (!names.includes(label)) {
      names.push(label);
      handles.push(pp[0]);
    }
  }
  return { handles, names, rc: 0 };
}

export class NvapiDrs implements DrsBackend {
  readonly dryRun = false;
  /** With commit: false, apply() reads the result back in the same session and never saves (used to verify on a real PC). */
  lastProbe: { profileName: string; values: NvValue[] }[] | null = null;
  constructor(private readonly opts: { commit?: boolean } = {}) {}
  status(): { ok: boolean; reason: string | null } {
    return nvapi() ? { ok: true, reason: null } : { ok: false, reason: nvReason };
  }
  read(t: DrsTarget): { profileName: string | null; values: NvValue[] } {
    return withSession((nv, h) => {
      const { handles, names } = profilesFor(nv, h, t, false);
      if (!handles.length) return { profileName: null, values: NV_SETTINGS.map((d) => ({ key: d.key, value: null, nvidiaDefault: false })) };
      return { profileName: names[0]!, values: valuesOf(nv, h, handles[0]) };
    });
  }
  apply(t: DrsTarget, change: NvChange): number {
    return withSession((nv, h) => {
      const { handles, rc } = profilesFor(nv, h, t, Object.values(change).some((v) => v !== null));
      if (rc !== 0) return rc;
      if (!handles.length) return 0; // nothing set for these programs, nothing to reset
      for (const prof of handles) {
        for (const [key, value] of Object.entries(change) as [NvKey, number | null][]) {
          const def = nvDef(key);
          // The setting, plus the one that must go with it (set together, removed together).
          const writes: [number, number | null][] = [[def.id, value]];
          if (def.companion) writes.push([def.companion.id, value === null ? null : def.companion.value]);
          for (const [id, v] of writes) {
            if (v === null) {
              // Back to NVIDIA's value for this game (or remove our override).
              let r = nv.k.call(nv.f.restore, nv.p.del, h, prof, id);
              if (r !== 0 && r !== NOT_FOUND) r = nv.k.call(nv.f.del, nv.p.del, h, prof, id);
              if (r !== 0 && r !== NOT_FOUND) return r;
            } else {
              const s = Buffer.alloc(SETTING_SIZE);
              s.writeUInt32LE(SETTING_VER, 0);
              s.writeUInt32LE(id, OFF.settingId);
              s.writeUInt32LE(0, OFF.type); // NVDRS_DWORD_TYPE
              s.writeUInt32LE(v >>> 0, OFF.current);
              const r = nv.k.call(nv.f.set, nv.p.set, h, prof, s);
              if (r !== 0) return r;
            }
          }
        }
      }
      if (this.opts.commit === false) {
        this.lastProbe = handles.map((p) => ({ profileName: profileName(nv, h, p) ?? '?', values: valuesOf(nv, h, p) }));
        return 0; // session destroyed unsaved
      }
      return nv.k.call(nv.f.save, nv.p.h, h) as number;
    });
  }
}

// ----- test mode -----------------------------------------------------------------------

/** In-memory driver: NVIDIA "knows" cs2.exe; everything else gets our own profile. */
export class DryRunDrs implements DrsBackend {
  readonly dryRun = true;
  readonly applied: { target: string; change: NvChange }[] = [];
  private profiles = new Map<string, { name: string; values: Map<NvKey, { v: number; predefined: boolean }> }>([
    ['base', { name: 'Base Profile', values: new Map([['refresh', { v: 0, predefined: false }]]) }],
    ['cs2.exe', { name: 'Counter-strike 2', values: new Map() }],
  ]);
  constructor(private readonly opts: { available?: boolean } = {}) {}
  status(): { ok: boolean; reason: string | null } {
    return this.opts.available === false ? { ok: false, reason: 'No NVIDIA graphics driver was found on this PC.' } : { ok: true, reason: null };
  }
  private find(t: DrsTarget, create: string | null) {
    if (t.exes === null) return this.profiles.get('base')!;
    for (const e of t.exes) {
      const p = this.profiles.get(e.toLowerCase());
      if (p) return p;
    }
    if (!create) return null;
    const p = { name: create, values: new Map<NvKey, { v: number; predefined: boolean }>() };
    for (const e of t.exes) this.profiles.set(e.toLowerCase(), p);
    return p;
  }
  read(t: DrsTarget): { profileName: string | null; values: NvValue[] } {
    if (!this.status().ok) throw new AppError('VALIDATION', this.status().reason!);
    const p = this.find(t, null);
    return { profileName: p?.name ?? null, values: NV_SETTINGS.map((d) => { const x = p?.values.get(d.key); return { key: d.key, value: x?.v ?? null, nvidiaDefault: x?.predefined ?? false }; }) };
  }
  apply(t: DrsTarget, change: NvChange): number {
    const p = this.find(t, `Deism Studio - ${t.label}`)!;
    for (const [k, v] of Object.entries(change) as [NvKey, number | null][]) {
      if (v === null) p.values.delete(k);
      else p.values.set(k, { v, predefined: false });
    }
    this.applied.push({ target: t.exes?.join(',') ?? 'global', change });
    return 0;
  }
}

// ----- CPU priority (Image File Execution Options) ---------------------------------

const IFEO = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options';
const PRIORITY_VALUE: Record<'high' | 'above', number> = { high: 3, above: 6 };

function reg(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => execFile('reg.exe', args, { windowsHide: true, timeout: 10_000 }, (err, out) => resolve({ code: err ? 1 : 0, out: String(out ?? '') })));
}

export async function readCpuPriority(exe: string): Promise<CpuPriority> {
  if (!isExeName(exe)) return null;
  const r = await reg(['query', `${IFEO}\\${exe}\\PerfOptions`, '/v', 'CpuPriorityClass']);
  const m = /CpuPriorityClass\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.out);
  const v = m ? Number.parseInt(m[1]!, 16) : null;
  return v === 3 ? 'high' : v === 6 ? 'above' : null;
}

/** Runs elevated (or in tests against a fake). Only PerfOptions\CpuPriorityClass is ever written or removed. */
export async function writeCpuPriority(exe: string, p: CpuPriority): Promise<void> {
  if (!isExeName(exe)) throw new Error(`Not a program name: ${exe}`);
  const key = `${IFEO}\\${exe}\\PerfOptions`;
  if (p === null) {
    await reg(['delete', key, '/v', 'CpuPriorityClass', '/f']);
    return;
  }
  const r = await reg(['add', key, '/v', 'CpuPriorityClass', '/t', 'REG_DWORD', '/d', String(PRIORITY_VALUE[p]), '/f']);
  if (r.code !== 0) throw new Error(`Windows refused the CPU priority for ${exe}`);
}

// ----- jobs (run here, or elevated in a second copy of the app) --------------------------

export interface NvJob {
  nvidia: { target: DrsTarget; change: NvChange }[];
  cpu: { exe: string; priority: CpuPriority }[];
}

/** Validate a job read from disk by the elevated copy (it trusts nothing). */
export function parseJob(input: unknown): NvJob {
  const o = (input ?? {}) as { nvidia?: unknown; cpu?: unknown };
  const nvidia = (Array.isArray(o.nvidia) ? o.nvidia : []).slice(0, 8).map((j) => {
    const x = j as { target?: { exes?: unknown; label?: unknown }; change?: unknown };
    const exes = x.target?.exes === null ? null : Array.isArray(x.target?.exes) ? x.target!.exes.filter(isExeName).slice(0, 12) as string[] : [];
    const label = typeof x.target?.label === 'string' ? x.target.label.replace(/[^\w .()+\-&':]/g, '').slice(0, 60) : 'Game';
    return { target: { exes, label }, change: vNvChange(x.change) };
  });
  const cpu = (Array.isArray(o.cpu) ? o.cpu : []).slice(0, 12).map((c) => {
    const x = c as { exe?: unknown; priority?: unknown };
    if (!isExeName(x.exe)) throw new Error('Bad program name in job');
    return { exe: x.exe as string, priority: vCpuPriority(x.priority) };
  });
  return { nvidia, cpu };
}

/** Returns the first NVAPI error code (0 = all fine). */
export async function runJob(job: NvJob, drs: DrsBackend, cpu: (exe: string, p: CpuPriority) => Promise<void>): Promise<number> {
  for (const n of job.nvidia) {
    const rc = drs.apply(n.target, n.change);
    if (rc !== 0) return rc;
  }
  for (const c of job.cpu) await cpu(c.exe, c.priority);
  return 0;
}

/** Entry point for `--nvidia-apply <job.json>` (the elevated copy). Writes result.json next to the job. */
export async function runJobFile(file: string): Promise<void> {
  const out = path.join(path.dirname(file), 'result.json');
  try {
    const job = parseJob(JSON.parse(await fs.readFile(file, 'utf8')));
    const rc = await runJob(job, new NvapiDrs(), writeCpuPriority);
    await fs.writeFile(out, JSON.stringify(rc === 0 ? { ok: true } : { ok: false, error: `NVIDIA settings: ${nvError(rc)}` }));
  } catch (e) {
    await fs.writeFile(out, JSON.stringify({ ok: false, error: (e as Error).message })).catch(() => undefined);
  }
}

/** Start this app elevated with --nvidia-apply and wait for it. */
export async function runJobElevated(job: NvJob, self: { exe: string; args: string[] }): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deism-nv-'));
  const file = path.join(dir, 'job.json');
  const bad = (s: string) => /['"`$\r\n]/.test(s);
  if (bad(dir) || bad(self.exe) || self.args.some(bad)) throw new Error('Unsupported folder path for the administrator step');
  try {
    await fs.writeFile(file, JSON.stringify(job));
    const argList = [...self.args, '--nvidia-apply', file].map((a) => `'"${a}"'`).join(',');
    const launcher = `try { $p = Start-Process -FilePath '${self.exe}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList ${argList}; exit $p.ExitCode } catch { exit 1223 }`;
    const code = await new Promise<number>((resolve) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launcher], { windowsHide: true, timeout: 120_000 }, (err) =>
        resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0),
      ),
    );
    if (code === 1223) throw new AppError('ELEVATION_CANCELLED', 'You cancelled the Windows permission prompt, so nothing was changed.');
    const res = await fs.readFile(path.join(dir, 'result.json'), 'utf8').catch(() => null);
    if (!res) throw new Error(`The administrator step did not finish (code ${code}).`);
    const r = JSON.parse(res) as { ok: boolean; error?: string };
    if (!r.ok) throw new AppError('ELEVATION_FAILED', r.error ?? 'The change failed.');
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ----- service ----------------------------------------------------------------------------

export class GraphicsService {
  private cpuFake = new Map<string, CpuPriority>();

  constructor(
    private readonly drs: DrsBackend,
    private readonly opts: {
      /** Run a job with admin rights (real: a second copy of the app through the UAC prompt). */
      elevate: (job: NvJob) => Promise<void>;
      readCpu?: (exe: string) => Promise<CpuPriority>;
    },
  ) {}

  get dryRun(): boolean {
    return this.drs.dryRun;
  }

  state(): NvidiaState {
    const s = this.drs.status();
    if (!s.ok) return { available: false, reason: s.reason, dryRun: this.dryRun, global: [] };
    try {
      return { available: true, reason: null, dryRun: this.dryRun, global: this.drs.read({ exes: null, label: 'Global' }).values };
    } catch (e) {
      return { available: false, reason: (e as Error).message, dryRun: this.dryRun, global: [] };
    }
  }

  private async cpuOf(exe: string | undefined): Promise<CpuPriority> {
    if (!exe) return null;
    if (this.dryRun) return this.cpuFake.get(exe.toLowerCase()) ?? null;
    return (this.opts.readCpu ?? readCpuPriority)(exe);
  }

  async gameView(p: GameProfile): Promise<GameTuneView> {
    const st = this.state();
    let profileName: string | null = null;
    let values: NvValue[] = [];
    let reason = st.reason;
    if (st.available && p.exes.length) {
      try {
        ({ profileName, values } = this.drs.read({ exes: p.exes, label: p.name }));
      } catch (e) {
        reason = (e as Error).message;
      }
    }
    return { profileId: p.id, nvidia: { available: st.available && reason === null, reason, profileName, values, global: st.global }, cpuPriority: await this.cpuOf(p.exes[0]), dryRun: this.dryRun };
  }

  /** Apply in-process when the driver allows it; otherwise (and for CPU priority) one administrator prompt. */
  private async run(job: NvJob): Promise<void> {
    if (this.dryRun) {
      await runJob(job, this.drs, async (exe, pr) => void this.cpuFake.set(exe.toLowerCase(), pr));
      return;
    }
    const pending: NvJob = { nvidia: [], cpu: job.cpu };
    for (const n of job.nvidia) {
      const rc = this.drs.apply(n.target, n.change);
      if (rc === -137) pending.nvidia.push(n);
      else if (rc !== 0) throw new Error(`NVIDIA settings: ${nvError(rc)}`);
    }
    if (pending.nvidia.length || pending.cpu.length) await this.opts.elevate(pending);
  }

  async applyGame(p: GameProfile, change: NvChange, cpu: CpuPriority | undefined): Promise<GameTuneView> {
    if (!p.exes.length) throw new AppError('VALIDATION', 'Add the game\'s program name (.exe) to the profile first.');
    const job: NvJob = { nvidia: [], cpu: [] };
    if (Object.keys(change).length) {
      if (!this.drs.status().ok) throw new AppError('VALIDATION', this.drs.status().reason ?? 'NVIDIA settings are not available.');
      job.nvidia.push({ target: { exes: p.exes, label: p.name }, change });
    }
    if (cpu !== undefined && cpu !== (await this.cpuOf(p.exes[0]))) job.cpu = p.exes.map((exe) => ({ exe, priority: cpu }));
    if (job.nvidia.length || job.cpu.length) await this.run(job);
    return this.gameView(p);
  }

  /** Global power mode for Gaming Boost: undefined = no NVIDIA driver, null = driver default. */
  boostPower(): number | null | undefined {
    const st = this.state();
    if (!st.available) return undefined;
    return st.global.find((v) => v.key === 'power')?.value ?? null;
  }

  /** Set the global power mode without an administrator prompt (Boost runs in the background, so no prompts). */
  async setBoostPower(v: number | null): Promise<'ok' | 'admin' | 'unavailable'> {
    if (!this.drs.status().ok) return 'unavailable';
    try {
      const rc = this.drs.apply({ exes: null, label: 'Global' }, { power: v });
      return rc === 0 ? 'ok' : rc === -137 ? 'admin' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  async applyGlobal(change: NvChange): Promise<NvidiaState> {
    if (!this.drs.status().ok) throw new AppError('VALIDATION', this.drs.status().reason ?? 'NVIDIA settings are not available.');
    if (Object.keys(change).length) await this.run({ nvidia: [{ target: { exes: null, label: 'Global' }, change }], cpu: [] });
    return this.state();
  }
}
