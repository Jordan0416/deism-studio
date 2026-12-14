/**
 * Why the PC crashed: turns Windows' own crash records (event log) into plain
 * English. Pure logic; the main process reads the events (crashes.ts).
 *
 * Sources, all readable without admin rights:
 *  - System 1001 (WER-SystemErrorReporting / BugCheck): a blue screen and its stop code
 *  - System 41 (Kernel-Power): the PC came back without shutting down; a stop code if it was a blue screen,
 *    the power-button time if the button was held
 *  - System 6008 (EventLog): when the PC was last alive before that
 *  - System 6006: clean shutdowns (for comparison)
 *  - System 4101 (Display) and Application 1001 LiveKernelEvent: the graphics driver stopped responding
 *  - WHEA-Logger: hardware errors reported by the CPU, memory or PCIe
 *  - disk / Ntfs / volmgr errors: storage problems
 *  - Application 1000 / 1002: apps and games that crashed or hung
 */

import type { AlertDraft } from './types';

export type CrashCause = 'driver' | 'gpu' | 'cpu' | 'memory' | 'storage' | 'power' | 'software' | 'unknown';
export type CrashKind = 'bluescreen' | 'sudden-restart' | 'forced-off' | 'gpu-reset' | 'hardware-error' | 'disk';

export interface CrashEvent {
  id: string;
  /** Best estimate of when it happened (ISO). */
  at: string;
  kind: CrashKind;
  title: string;
  detail: string;
  /** Stop code like 0x000000D1, for blue screens and GPU resets. */
  code: string | null;
  cause: CrashCause;
}

export interface CrashCauseView {
  cause: CrashCause;
  label: string;
  why: string;
  steps: string[];
}

export interface AppCrashSummary {
  name: string;
  crashes: number;
  hangs: number;
  /** Faulting modules (DLLs), most common first, with a plain hint when known. */
  modules: { name: string; hint: string | null; count: number }[];
  last: string;
}

export interface CrashReport {
  collectedAt: string;
  days: number;
  verdict: { level: 'ok' | 'warn' | 'bad'; title: string; detail: string };
  causes: CrashCauseView[];
  events: CrashEvent[];
  counts: { bluescreens: number; suddenRestarts: number; forcedOff: number; gpuResets: number; hardwareErrors: number; diskErrors: number; appCrashes: number; cleanShutdowns: number };
  apps: AppCrashSummary[];
  dumps: { enabled: boolean | null; autoReboot: boolean | null };
  error: string | null;
  dryRun: boolean;
}

/** One event as the read script reports it. */
export interface RawCrashEvent {
  /** ISO time (UTC). */
  t: string;
  log: 'System' | 'Application';
  id: number;
  p: string;
  /** Event properties as text (byte arrays as space-separated numbers). */
  v: string[];
  /** First part of the message (English on English Windows; used only as a fallback). */
  m: string;
}

export interface RawCrashData {
  events: RawCrashEvent[];
  cleanShutdowns: number;
  dumpEnabled: number | null;
  autoReboot: number | null;
}

export interface CrashContext {
  cpuName: string | null;
  microcode: string | null;
  gpuNames: string[];
  /** Memory runs below the kit's rating (XMP off). */
  memoryBelowRated: boolean | null;
}

// ----- stop codes ----------------------------------------------------------------

interface StopInfo {
  name: string;
  cause: CrashCause;
  plain: string;
}

/** Common stop codes and what they usually mean (from Microsoft's bug check reference). */
export const STOP_CODES: Readonly<Record<number, StopInfo>> = {
  0x0a: { name: 'IRQL_NOT_LESS_OR_EQUAL', cause: 'driver', plain: 'A driver touched memory it was not allowed to. Usually a faulty or outdated driver, sometimes unstable memory.' },
  0x1a: { name: 'MEMORY_MANAGEMENT', cause: 'memory', plain: 'Windows found memory corruption. Often unstable RAM (XMP/EXPO or overclock), sometimes a driver.' },
  0x1e: { name: 'KMODE_EXCEPTION_NOT_HANDLED', cause: 'driver', plain: 'A driver crashed in a way Windows could not recover from.' },
  0x24: { name: 'NTFS_FILE_SYSTEM', cause: 'storage', plain: 'A problem reading or writing the NTFS file system. Check the drive.' },
  0x3b: { name: 'SYSTEM_SERVICE_EXCEPTION', cause: 'driver', plain: 'A driver or system component crashed while handling a request. Graphics and anti-cheat drivers are common.' },
  0x4e: { name: 'PFN_LIST_CORRUPT', cause: 'memory', plain: 'Windows\' list of memory pages was corrupted. Often RAM or a driver.' },
  0x50: { name: 'PAGE_FAULT_IN_NONPAGED_AREA', cause: 'memory', plain: 'Code used memory that does not exist. Faulty RAM, a bad driver or antivirus.' },
  0x7a: { name: 'KERNEL_DATA_INPAGE_ERROR', cause: 'storage', plain: 'Windows could not read data back from the drive. Check the drive and its cable.' },
  0x7e: { name: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', cause: 'driver', plain: 'A driver crashed in a system thread.' },
  0x7f: { name: 'UNEXPECTED_KERNEL_MODE_TRAP', cause: 'cpu', plain: 'The CPU hit an error it could not handle. Often an unstable overclock or hardware fault.' },
  0x9c: { name: 'MACHINE_CHECK_EXCEPTION', cause: 'cpu', plain: 'The CPU reported a hardware error.' },
  0x9f: { name: 'DRIVER_POWER_STATE_FAILURE', cause: 'driver', plain: 'A driver did not respond while the PC was going to sleep or waking up.' },
  0xa0: { name: 'INTERNAL_POWER_ERROR', cause: 'driver', plain: 'A power management error, usually around sleep or hibernation.' },
  0xc2: { name: 'BAD_POOL_CALLER', cause: 'driver', plain: 'A driver misused memory.' },
  0xc4: { name: 'DRIVER_VERIFIER_DETECTED_VIOLATION', cause: 'driver', plain: 'Driver Verifier caught a driver breaking the rules. Turn Driver Verifier off when you are done testing.' },
  0xc5: { name: 'DRIVER_CORRUPTED_EXPOOL', cause: 'driver', plain: 'A driver corrupted shared memory.' },
  0xd1: { name: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', cause: 'driver', plain: 'A driver touched memory it was not allowed to. Network, audio and graphics drivers are common causes.' },
  0xef: { name: 'CRITICAL_PROCESS_DIED', cause: 'software', plain: 'A core Windows process stopped. Can be system file damage, a drive problem or malware.' },
  0xf4: { name: 'CRITICAL_OBJECT_TERMINATION', cause: 'storage', plain: 'A critical process ended, often because the drive stopped responding.' },
  0xfc: { name: 'ATTEMPTED_EXECUTE_OF_NOEXECUTE_MEMORY', cause: 'driver', plain: 'A driver tried to run code from protected memory.' },
  0x101: { name: 'CLOCK_WATCHDOG_TIMEOUT', cause: 'cpu', plain: 'A CPU core stopped responding. Very often CPU instability (overclock, voltage, or the Intel 13th/14th Gen issue).' },
  0x109: { name: 'CRITICAL_STRUCTURE_CORRUPTION', cause: 'memory', plain: 'Protected kernel data was changed. Faulty RAM, a bad driver or cheat/anti-cheat software.' },
  0x113: { name: 'VIDEO_DXGKRNL_FATAL_ERROR', cause: 'gpu', plain: 'The Windows graphics kernel hit a fatal error. Usually the graphics driver.' },
  0x116: { name: 'VIDEO_TDR_FAILURE', cause: 'gpu', plain: 'The graphics card stopped responding and could not be reset. Graphics driver, GPU overclock/undervolt, power or heat.' },
  0x117: { name: 'VIDEO_TDR_TIMEOUT_DETECTED', cause: 'gpu', plain: 'The graphics card stopped responding for too long.' },
  0x119: { name: 'VIDEO_SCHEDULER_INTERNAL_ERROR', cause: 'gpu', plain: 'The graphics scheduler failed. Usually the graphics driver.' },
  0x124: { name: 'WHEA_UNCORRECTABLE_ERROR', cause: 'cpu', plain: 'The hardware reported an error it could not fix: usually CPU (overclock, voltage, Intel 13th/14th Gen), sometimes RAM or PCIe.' },
  0x133: { name: 'DPC_WATCHDOG_VIOLATION', cause: 'driver', plain: 'A driver took too long. Storage (SSD firmware) and older drivers are common causes.' },
  0x139: { name: 'KERNEL_SECURITY_CHECK_FAILURE', cause: 'driver', plain: 'A driver corrupted a protected data structure. Sometimes RAM.' },
  0x13a: { name: 'KERNEL_MODE_HEAP_CORRUPTION', cause: 'driver', plain: 'A driver corrupted kernel memory.' },
  0x141: { name: 'VIDEO_ENGINE_TIMEOUT_DETECTED', cause: 'gpu', plain: 'Part of the graphics card stopped responding (the driver recovered).' },
  0x154: { name: 'UNEXPECTED_STORE_EXCEPTION', cause: 'storage', plain: 'Windows\' memory compression store failed. Often the drive or RAM.' },
  0x15f: { name: 'CONNECTED_STANDBY_WATCHDOG_TIMEOUT_LIVEDUMP', cause: 'driver', plain: 'A driver kept the PC from going to sleep.' },
  0x1a8: { name: 'BUGCODE_ID_DRIVER', cause: 'gpu', plain: 'The graphics driver reported an internal problem (the driver recovered).' },
  0x1d8: { name: 'BUGCODE_NDIS_DRIVER', cause: 'driver', plain: 'A network driver failed.' },
};

export const codeHex = (n: number): string => `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

export function stopInfo(code: number): StopInfo {
  return STOP_CODES[code >>> 0] ?? { name: `Stop code ${codeHex(code)}`, cause: 'unknown', plain: 'Look this stop code up in Microsoft\'s bug check reference.' };
}

/** "0x0000009f (0x0000000000000003, ...)" -> 0x9f */
export function parseBugcheckText(s: string): number | null {
  const m = /0x([0-9a-f]{1,16})/i.exec(s);
  if (!m) return null;
  const n = Number.parseInt(m[1]!.slice(-8), 16);
  return Number.isFinite(n) ? n : null;
}

/** 6008's binary property: SYSTEMTIME local then SYSTEMTIME UTC (16 bytes each) -> UTC ISO. */
export function lastAliveFrom6008(bytes: string | undefined): string | null {
  if (!bytes) return null;
  const b = bytes.trim().split(/\s+/).map(Number);
  if (b.length < 32 || b.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  const w = (i: number) => b[i]! | (b[i + 1]! << 8);
  const y = w(16), mo = w(18), d = w(22), h = w(24), mi = w(26), s = w(28);
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s)).toISOString();
}

/** Plain hints for modules that show up in app crash reports. */
export function moduleHint(mod: string): string | null {
  const m = mod.toLowerCase();
  if (/^nv(wgf2umx|d3dumx|oglv|ldumd|warp|api|gpucomp|lddmkm)|^nvcuda/.test(m)) return 'NVIDIA graphics driver';
  if (/^(atiumd|amdxx|atidxx|amdvlk|aticfx|amdihk)/.test(m)) return 'AMD graphics driver';
  if (/^(igd|igc|intelocl|igxelp)/.test(m)) return 'Intel graphics driver';
  if (/^(d3d11|d3d12|dxgi|d3d9)\.dll$/.test(m)) return 'DirectX (Windows graphics)';
  if (m === 'ntdll.dll' || m === 'kernelbase.dll') return 'Windows core (the real cause is usually the app itself or something injected into it)';
  if (/^(ucrtbase|msvcp|vcruntime)/.test(m)) return 'Visual C++ runtime (reinstall the Microsoft Visual C++ Redistributable)';
  if (/^(clr|coreclr|mscorlib)\.dll$/.test(m) || /^system\..*\.dll$/.test(m)) return '.NET runtime';
  if (/(overlay|rtss|rtsshooks|gameoverlayrenderer|discordhook|obs-vulkan|graphics-hook)/.test(m)) return 'An overlay (Steam, Discord, RivaTuner, OBS): try turning it off for this game';
  if (/^(easyanticheat|beclient|vgk|faceit|eac)/.test(m)) return 'Anti-cheat';
  if (m === 'unknown' || !m) return null;
  return null;
}

// ----- analysis --------------------------------------------------------------------

const eid = (e: RawCrashEvent, extra = '') => `${e.log[0]}${e.id}-${Date.parse(e.t).toString(36)}${extra}`;

/**
 * Intel 13th/14th Gen desktop CPUs on the Raptor Lake die (the "Vmin shift" instability):
 * i7/i9-13xxx/14xxx and i5-13500/13600/14500/14600, with or without K/KF/KS/F/T.
 * Laptop chips (H, HX, U, P) and the i5-13400/14400 (mostly the older Alder Lake die) are not.
 */
export function isIntelRaptor(cpu: string | null | undefined): boolean {
  return Boolean(cpu && /\b(?:i[79]-1[34]\d{3}|i5-1[34][56]00)(?:ks|kf|k|f|t)?(?![a-z0-9])/i.test(cpu));
}

/** CPU temperature sensors by name (LibreHardwareMonitor), leaving out "Distance to TjMax" (degrees below the limit). */
export function isCpuTempSensor(t: { hardware: string; name: string }): boolean {
  return /cpu|package|tctl|tdie|core max|core average/i.test(`${t.hardware} ${t.name}`) && !/distance|tjmax/i.test(t.name);
}

export function analyzeCrashes(raw: RawCrashData, ctx: CrashContext, now = Date.now(), days = 90, dryRun = false): CrashReport {
  const since = now - days * 86_400_000;
  const evs = raw.events.filter((e) => Number.isFinite(Date.parse(e.t)) && Date.parse(e.t) >= since).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const out: CrashEvent[] = [];
  const bugchecks = evs.filter((e) => e.log === 'System' && e.id === 1001 && /bugcheck|systemerrorreporting/i.test(e.p));
  const usedBug = new Set<RawCrashEvent>();

  // Kernel-Power 41: one per time the PC came back without a clean shutdown.
  for (const e of evs.filter((x) => x.log === 'System' && x.id === 41 && /kernel-power/i.test(x.p))) {
    const t = Date.parse(e.t);
    const code = Number(e.v[0] ?? 0) >>> 0;
    const button = Number(e.v[6] ?? 0) !== 0 || /^true$/i.test(e.v[15] ?? '');
    // 6008 logged just after boot says when the PC was last alive.
    const ev6008 = evs.find((x) => x.log === 'System' && x.id === 6008 && Math.abs(Date.parse(x.t) - t) < 5 * 60_000);
    const alive = lastAliveFrom6008(ev6008?.v[7]) ?? null;
    const at = alive && Date.parse(alive) <= t ? alive : e.t;
    // A matching 1001 (logged at the same boot) carries the stop code too.
    const bug = bugchecks.find((b) => !usedBug.has(b) && Math.abs(Date.parse(b.t) - t) < 10 * 60_000);
    const bugCode = bug ? parseBugcheckText(bug.v[0] ?? bug.m) : null;
    if (bug) usedBug.add(bug);
    const stop = code || bugCode || 0;
    if (stop) {
      const s = stopInfo(stop);
      out.push({ id: eid(e), at, kind: 'bluescreen', title: `Blue screen: ${s.name}`, detail: s.plain, code: codeHex(stop), cause: s.cause });
    } else if (button) {
      out.push({ id: eid(e), at, kind: 'forced-off', title: 'The power button was held to turn the PC off', detail: 'The PC had probably frozen (no response), or it was switched off on purpose.', code: null, cause: 'unknown' });
    } else {
      out.push({
        id: eid(e),
        at,
        kind: 'sudden-restart',
        title: 'Restarted or lost power without warning',
        detail: 'No blue screen was recorded: the PC reset or lost power instantly. Typical causes are CPU instability, the power supply, overheating or a power cut.',
        code: null,
        cause: 'power',
      });
    }
  }
  // Blue screens that have no matching Kernel-Power event (e.g. with automatic restart off).
  for (const b of bugchecks) {
    if (usedBug.has(b)) continue;
    const code = parseBugcheckText(b.v[0] ?? b.m);
    if (code === null) continue;
    const s = stopInfo(code);
    out.push({ id: eid(b), at: b.t, kind: 'bluescreen', title: `Blue screen: ${s.name}`, detail: s.plain, code: codeHex(code), cause: s.cause });
  }
  // Graphics driver resets.
  for (const e of evs) {
    if (e.log === 'System' && e.id === 4101 && /display/i.test(e.p)) {
      const drv = (e.v[0] ?? '').trim();
      out.push({ id: eid(e), at: e.t, kind: 'gpu-reset', title: `Graphics driver stopped responding${drv ? ` (${drv})` : ''}`, detail: 'The screen froze or went black for a moment and Windows reset the graphics driver.', code: null, cause: 'gpu' });
    } else if (e.log === 'Application' && e.id === 1001 && /windows error reporting/i.test(e.p) && /^livekernelevent$/i.test(e.v[2] ?? '')) {
      const code = Number.parseInt(e.v[5] ?? '', 16);
      if (!Number.isFinite(code)) continue;
      const s = stopInfo(code);
      if (s.cause !== 'gpu') continue; // other live dumps (e.g. USB) are not crashes
      out.push({ id: eid(e), at: e.t, kind: 'gpu-reset', title: `Graphics hang recovered: ${s.name}`, detail: s.plain, code: codeHex(code), cause: 'gpu' });
    } else if (e.log === 'System' && /whea-logger/i.test(e.p)) {
      const comp = /component:\s*([^\r\n.]+?)(?:\s{2,}|\s*error source|$)/i.exec(e.m)?.[1]?.trim();
      const fatal = e.id === 18 || e.id === 20 || e.id === 1;
      const c: CrashCause = comp && /memory/i.test(comp) ? 'memory' : comp && /pci/i.test(comp) ? 'gpu' : 'cpu';
      out.push({
        id: eid(e),
        at: e.t,
        kind: 'hardware-error',
        title: `${fatal ? 'Fatal' : 'Corrected'} hardware error${comp ? `: ${comp}` : ''}`,
        detail: fatal ? 'The hardware reported an error it could not fix. This normally comes with a crash.' : 'The hardware fixed an error by itself. A few are harmless; many point to instability (overclock, voltage, a failing part).',
        code: null,
        cause: c,
      });
    } else if (e.log === 'System' && ((/^disk$/i.test(e.p) && [7, 11, 51, 153].includes(e.id)) || (/^ntfs$/i.test(e.p) && [55, 98, 137, 140].includes(e.id)) || (/stornvme|storahci/i.test(e.p) && [11, 129].includes(e.id)))) {
      out.push({ id: eid(e), at: e.t, kind: 'disk', title: e.id === 7 ? 'Drive reported a bad block' : e.id === 153 || e.id === 129 ? 'Drive stopped responding and was reset' : /ntfs/i.test(e.p) ? 'File system problem found' : 'Drive read/write error', detail: 'Back up important files, check the drive\'s health (SMART) and its cable.', code: null, cause: 'storage' });
    }
  }
  // Apps and games.
  const apps = new Map<string, AppCrashSummary>();
  for (const e of evs) {
    if (e.log !== 'Application') continue;
    const crash = e.id === 1000 && /^application error$/i.test(e.p);
    const hang = e.id === 1002 && /^application hang$/i.test(e.p);
    if (!crash && !hang) continue;
    const name = (e.v[0] ?? '').trim();
    if (!/\.exe$/i.test(name)) continue;
    const a = apps.get(name.toLowerCase()) ?? { name, crashes: 0, hangs: 0, modules: [], last: e.t };
    if (crash) {
      a.crashes++;
      const mod = (e.v[3] ?? '').trim();
      if (mod) {
        const m = a.modules.find((x) => x.name.toLowerCase() === mod.toLowerCase());
        if (m) m.count++;
        else a.modules.push({ name: mod, hint: moduleHint(mod), count: 1 });
      }
    } else a.hangs++;
    a.last = e.t;
    apps.set(name.toLowerCase(), a);
  }
  const appList = [...apps.values()].map((a) => ({ ...a, modules: a.modules.sort((x, y) => y.count - x.count).slice(0, 3) })).sort((a, b) => b.crashes + b.hangs - (a.crashes + a.hangs)).slice(0, 8);

  out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const n = (k: CrashKind) => out.filter((e) => e.kind === k).length;
  const counts = {
    bluescreens: n('bluescreen'),
    suddenRestarts: n('sudden-restart'),
    forcedOff: n('forced-off'),
    gpuResets: n('gpu-reset'),
    hardwareErrors: n('hardware-error'),
    diskErrors: n('disk'),
    appCrashes: appList.reduce((s, a) => s + a.crashes, 0),
    cleanShutdowns: raw.cleanShutdowns,
  };
  const { verdict, causes } = verdictFor(out, counts, ctx, days);
  return {
    collectedAt: new Date(now).toISOString(),
    days,
    verdict,
    causes,
    events: out.slice(0, 80),
    counts,
    apps: appList,
    dumps: { enabled: raw.dumpEnabled === null ? null : raw.dumpEnabled !== 0, autoReboot: raw.autoReboot === null ? null : raw.autoReboot !== 0 },
    error: null,
    dryRun,
  };
}

/** Notification-center items for crashes in the last two weeks: one per kind, newest event decides the id. */
export function crashAlerts(r: CrashReport, now = Date.now()): AlertDraft[] {
  const recent = r.events.filter((e) => now - Date.parse(e.at) < 14 * 86_400_000);
  const out: AlertDraft[] = [];
  const kinds: CrashKind[] = ['bluescreen', 'sudden-restart', 'forced-off', 'hardware-error', 'disk', 'gpu-reset'];
  for (const kind of kinds) {
    const list = recent.filter((e) => e.kind === kind);
    if (!list.length) continue;
    const n = list.length;
    const latest = list[0]!;
    const times = n > 1 ? ` (${n} times in 2 weeks)` : '';
    const title = {
      bluescreen: n > 1 ? `${n} blue screens in the last 2 weeks` : latest.title,
      'sudden-restart': `Your PC restarted without warning${times}`,
      'forced-off': `Your PC froze and was switched off${times}`,
      'hardware-error': `${n} hardware error${n === 1 ? '' : 's'} reported`,
      disk: `Drive error${n === 1 ? '' : 's'} logged`,
      'gpu-reset': `Graphics driver stopped responding${times}`,
    }[kind];
    const cause = r.causes.find((c) => c.cause === latest.cause) ?? r.causes[0];
    out.push({
      id: `crash:${kind}:${latest.id}`,
      level: kind === 'gpu-reset' ? 'warn' : 'bad',
      source: 'crash',
      title,
      detail: cause ? `Most likely: ${cause.label.toLowerCase()}. ${cause.steps[0] ?? ''}`.trim() : latest.detail,
      at: latest.at,
      action: { label: 'See why', page: 'system', section: 'sys-crash' },
    });
  }
  return out;
}

function verdictFor(events: CrashEvent[], c: CrashReport['counts'], ctx: CrashContext, days: number): { verdict: CrashReport['verdict']; causes: CrashCauseView[] } {
  // Each cause collects weight from the events that point at it; the list is shown heaviest first.
  const weighted: { v: CrashCauseView; w: number }[] = [];
  const raptor = isIntelRaptor(ctx.cpuName);
  const micro = ctx.microcode ? Number.parseInt(ctx.microcode, 16) : NaN;
  const microOld = Number.isFinite(micro) && micro < 0x12b;
  const microText = Number.isFinite(micro) ? `0x${micro.toString(16).toUpperCase()}` : null;
  const nvidia = ctx.gpuNames.some((g) => /nvidia/i.test(g));
  const add = (v: CrashCauseView, w: number) => {
    const have = weighted.find((x) => x.v.label === v.label);
    if (have) have.w += w;
    else weighted.push({ v, w });
  };

  const cpuSteps = () => [
    ...(raptor
      ? [
          microOld
            ? `Update the motherboard BIOS: your CPU microcode is ${microText}, older than Intel's 0x12B fix for 13th/14th Gen instability.`
            : `Keep the BIOS current${microText ? ` (microcode ${microText} already includes Intel's 0x12B fix, but newer BIOS versions keep improving stability)` : ''}.`,
          'In the BIOS, choose the "Intel Default Settings" (Intel Baseline) power profile instead of the board\'s unlimited/auto-overclock profile.',
        ]
      : ['Remove any CPU overclock or undervolt and load the BIOS defaults to test.']),
    'Watch CPU temperatures while gaming (Fans card on this page). Over about 95 °C means a cooling problem.',
  ];
  const powerSteps = [
    'Check the power supply: it should comfortably cover the CPU and graphics card (an RTX 4080 needs a good 750 W or more).',
    'Push the graphics card power cable (12VHPWR / 12V-2x6) in fully, and plug the PC straight into the wall, not an overloaded power strip.',
    'Rule out the outlet and power cuts: do other devices on the same circuit flicker or reset?',
  ];

  // Blue screens: group by what they point at.
  if (c.bluescreens) {
    const byCause = new Map<CrashCause, CrashEvent[]>();
    for (const e of events.filter((x) => x.kind === 'bluescreen')) byCause.set(e.cause, [...(byCause.get(e.cause) ?? []), e]);
    const ranked = [...byCause.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [cause, list] of ranked) {
      const names = [...new Set(list.map((e) => e.title.replace('Blue screen: ', '')))].slice(0, 3).join(', ');
      if (cause === 'gpu') add({ cause, label: 'Graphics driver or graphics card', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}) point at the graphics card.`, steps: [`Do a clean reinstall of the ${nvidia ? 'NVIDIA' : 'graphics'} driver (the installer's "Clean installation" option).`, 'Remove any GPU overclock or undervolt (MSI Afterburner etc.).', ...powerSteps.slice(1, 2)] }, list.length);
      else if (cause === 'memory') add({ cause, label: 'Memory (RAM)', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}) point at memory.`, steps: [ctx.memoryBelowRated === false ? 'Turn XMP/EXPO off in the BIOS and see if the crashes stop. If they do, the kit is unstable at its rated speed.' : 'Run Windows Memory Diagnostic (button below), or MemTest86 for a deeper test.', 'Reseat the RAM sticks and try one stick at a time to find a bad one.'] }, list.length);
      else if (cause === 'cpu') add({ cause, label: raptor ? 'CPU instability (Intel 13th/14th Gen)' : 'CPU instability', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}) come from the CPU reporting errors.`, steps: cpuSteps() }, list.length);
      else if (cause === 'storage') add({ cause, label: 'Drive or storage driver', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}) point at storage.`, steps: ['Back up important files.', 'Update the SSD\'s firmware with the maker\'s tool (Samsung Magician, WD Dashboard, etc.).', 'Check the drive\'s health and reseat or replace its cable.'] }, list.length);
      else if (cause === 'driver') add({ cause, label: 'A driver', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}) are typical of a faulty driver.`, steps: ['Update the chipset, network, audio and graphics drivers from the motherboard and GPU makers\' sites.', 'Think about what you installed just before the crashes started (new hardware, RGB/fan tools, anti-cheat, VPN) and remove it to test.', 'Advanced: the crash dump in C:\\Windows\\Minidump names the driver (open it with WinDbg).'] }, list.length);
      else add({ cause, label: 'Windows or software', why: `${list.length} blue screen${list.length === 1 ? '' : 's'} (${names}).`, steps: ['Run "sfc /scannow" in an administrator terminal to repair Windows files.', 'Run a full Microsoft Defender scan (Security page).'] }, list.length);
    }
  }
  if (c.suddenRestarts) {
    const why = `${c.suddenRestarts} time${c.suddenRestarts === 1 ? '' : 's'} the PC restarted or lost power with no blue screen and no warning.`;
    if (raptor) add({ cause: 'cpu', label: 'CPU instability (Intel 13th/14th Gen)', why: `${why} On an ${ctx.cpuName}, instant resets like this are a known symptom of Intel's 13th/14th Gen instability.`, steps: cpuSteps() }, c.suddenRestarts + 0.5);
    add({ cause: 'power', label: 'Power supply or power cable', why: raptor ? 'An instant reset with nothing logged is also what a struggling power supply looks like.' : `${why} An instant reset with nothing logged usually means power: the power supply, a cable, or the outlet.`, steps: powerSteps }, raptor ? c.suddenRestarts : c.suddenRestarts + 0.5);
    if (!raptor) add({ cause: 'cpu', label: 'Overheating or CPU instability', why: 'CPUs and some motherboards cut power instantly when they overheat or become unstable.', steps: cpuSteps() }, c.suddenRestarts * 0.5);
  }
  if (c.forcedOff) add({ cause: 'unknown', label: 'Freezes', why: `${c.forcedOff} time${c.forcedOff === 1 ? '' : 's'} the power button was held to turn the PC off, which usually means it had frozen.`, steps: ['If the screen froze while gaming, check the graphics driver and temperatures first.', 'If it froze when idle or waking from sleep, update the chipset and storage drivers and the BIOS.'] }, c.forcedOff * 0.5);
  if (c.gpuResets) add({ cause: 'gpu', label: 'Graphics driver timeouts', why: `${c.gpuResets} time${c.gpuResets === 1 ? '' : 's'} the graphics driver stopped responding and Windows reset it (black screen or freeze for a moment).`, steps: [`Do a clean reinstall of the ${nvidia ? 'NVIDIA' : 'graphics'} driver.`, 'Remove any GPU overclock/undervolt and check GPU temperatures.', 'Make sure the graphics card power cable is pushed in fully.'] }, c.gpuResets * 0.7);
  if (c.hardwareErrors) {
    const mem = events.filter((e) => e.kind === 'hardware-error' && e.cause === 'memory').length;
    add(mem > c.hardwareErrors / 2
      ? { cause: 'memory', label: 'Memory errors', why: `${c.hardwareErrors} hardware error${c.hardwareErrors === 1 ? '' : 's'} reported, mostly by memory.`, steps: ['Turn XMP/EXPO off to test, or loosen memory timings.', 'Run Windows Memory Diagnostic (button below).'] }
      : { cause: 'cpu', label: raptor ? 'CPU instability (Intel 13th/14th Gen)' : 'Hardware errors (CPU/PCIe)', why: `${c.hardwareErrors} hardware error${c.hardwareErrors === 1 ? '' : 's'} (WHEA) reported by the CPU or PCIe.`, steps: cpuSteps() }, c.hardwareErrors * 0.5);
  }
  if (c.diskErrors) add({ cause: 'storage', label: 'Drive errors', why: `${c.diskErrors} drive error${c.diskErrors === 1 ? '' : 's'} logged.`, steps: ['Back up important files now.', 'Check the drive\'s health (SMART) with the maker\'s tool or CrystalDiskInfo.', 'Reseat or replace the drive\'s cable.'] }, c.diskErrors * 0.6);

  const causes = weighted.sort((a, b) => b.w - a.w).map((x) => x.v);
  const system = c.bluescreens + c.suddenRestarts + c.forcedOff;
  const parts: string[] = [];
  if (c.bluescreens) parts.push(`${c.bluescreens} blue screen${c.bluescreens === 1 ? '' : 's'}`);
  if (c.suddenRestarts) parts.push(`${c.suddenRestarts} sudden restart${c.suddenRestarts === 1 ? '' : 's'}`);
  if (c.forcedOff) parts.push(`${c.forcedOff} freeze${c.forcedOff === 1 ? '' : 's'}`);
  if (c.gpuResets) parts.push(`${c.gpuResets} graphics driver reset${c.gpuResets === 1 ? '' : 's'}`);
  if (c.hardwareErrors) parts.push(`${c.hardwareErrors} hardware error${c.hardwareErrors === 1 ? '' : 's'}`);
  if (c.diskErrors) parts.push(`${c.diskErrors} drive error${c.diskErrors === 1 ? '' : 's'}`);
  if (!parts.length) {
    return { verdict: { level: 'ok', title: `No crashes in the last ${days} days`, detail: 'Windows recorded no blue screens, sudden restarts, graphics driver resets or hardware errors.' }, causes };
  }
  const top = causes[0];
  // "CPU instability (Intel …)" -> "CPU instability (Intel …)"; "A driver" -> "a driver".
  const likely = top ? `: most likely ${/^[A-Z][a-z]/.test(top.label) ? top.label[0]!.toLowerCase() + top.label.slice(1) : top.label}` : '';
  const crashes = c.bluescreens + c.suddenRestarts;
  const title = c.bluescreens && c.suddenRestarts
    ? `Your PC crashed ${crashes} times in ${days} days${likely}`
    : c.bluescreens
    ? `${c.bluescreens} blue screen${c.bluescreens === 1 ? '' : 's'} in ${days} days${likely}`
    : c.suddenRestarts
      ? `Your PC restarted without warning ${c.suddenRestarts} time${c.suddenRestarts === 1 ? '' : 's'} in ${days} days`
      : `${parts[0]![0]!.toUpperCase()}${parts[0]!.slice(1)} in ${days} days`;
  const detail = `${parts.join(', ')}.${c.suddenRestarts && !c.bluescreens ? ' None of them was a blue screen, so Windows had no chance to record an error: the PC reset or lost power instantly.' : ''}${c.cleanShutdowns ? ` For comparison: ${c.cleanShutdowns} normal shutdown${c.cleanShutdowns === 1 ? '' : 's'}.` : ''}`;
  return { verdict: { level: system >= 3 || c.bluescreens ? 'bad' : 'warn', title, detail }, causes };
}
