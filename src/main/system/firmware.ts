/**
 * BIOS / UEFI firmware: what Windows can read about it (read-only, no admin),
 * which settings are worth changing, where they are in this board's BIOS, and
 * a "Restart into BIOS" action.
 *
 * Consumer motherboards (MSI, ASUS, Gigabyte, ASRock) do not let Windows apps
 * change BIOS settings, so nothing here writes to the firmware. The restart
 * uses Windows' own `shutdown /r /fw`, which needs an administrator prompt.
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { kitSpeedFromPart } from '../../shared/system';
import type { FirmwareCheck, FirmwareCheckId, FirmwareInfo, FirmwareSnapshot, FirmwareVendor } from '../../shared/types';
import { AppError } from '../errors';

// Fixed script, no user input. Every value is read-only.
const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1
$sbKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State'
$sb = (Get-ItemProperty $sbKey).UEFISecureBootEnabled
$mode = ([string](& cmd.exe /d /c 'echo %firmware_type%')).Trim()
$mem = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [pscustomobject]@{ speed = [int]$_.Speed; configured = [int]$_.ConfiguredClockSpeed; part = ([string]$_.PartNumber).Trim(); type = [int]$_.SMBIOSMemoryType } })
$tpm = $null
$nl = [Environment]::NewLine
try { $tpm = (& tpmtool.exe getdeviceinformation 2>$null) -join $nl } catch {}
$smi = $null; $gpu = $null
$exe = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue).Source
if ($exe) { try { $smi = (& $exe -q -d MEMORY 2>$null) -join $nl; $gpu = [string](& $exe --query-gpu=name --format=csv,noheader 2>$null | Select-Object -First 1) } catch {} }
[pscustomobject]@{
  biosVendor = [string]$bios.Manufacturer; biosVersion = [string]$bios.SMBIOSBIOSVersion
  biosDate = $(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('o') } else { $null })
  boardMaker = [string]$bb.Manufacturer; boardModel = [string]$bb.Product
  cpuName = ([string]$cpu.Name).Trim(); cpuMaker = [string]$cpu.Manufacturer
  vt = $cpu.VirtualizationFirmwareEnabled; hv = [bool]$cs.HypervisorPresent
  secureBoot = $sb; secureBootKey = (Test-Path $sbKey); mode = $mode
  memory = $mem; tpm = $tpm; smi = $smi; gpu = $gpu
} | ConvertTo-Json -Depth 4 -Compress
`;

const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, max) : '');
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []) as Record<string, unknown>[];

/** tpmtool's "-TPM Present: True" lines. */
export function parseTpm(text: string): FirmwareInfo['tpm'] {
  const present = /TPM Present:\s*(True|False)/i.exec(text)?.[1];
  if (!present) return null;
  const version = /TPM Version:\s*([\d.]+)/i.exec(text)?.[1] ?? null;
  const ready = /Ready For Storage:\s*(True|False)/i.exec(text)?.[1];
  return { present: present.toLowerCase() === 'true', version, ready: ready ? ready.toLowerCase() === 'true' : null };
}

/** nvidia-smi -q -d MEMORY: Resizable BAR is on when BAR1 covers (about) the whole VRAM; off it is 256 MiB. */
export function parseRebar(text: string, gpu: string): FirmwareInfo['rebar'] {
  const fb = Number(/FB Memory Usage[\s\S]*?Total\s*:\s*(\d+)\s*MiB/i.exec(text)?.[1]);
  const bar1 = Number(/BAR1 Memory Usage[\s\S]*?Total\s*:\s*(\d+)\s*MiB/i.exec(text)?.[1]);
  if (!Number.isFinite(fb) || !Number.isFinite(bar1) || fb <= 0 || bar1 <= 0) return null;
  return { on: bar1 >= fb * 0.5 || bar1 > 2048, gpu: gpu || 'NVIDIA graphics card', bar1Mb: bar1, vramMb: fb };
}

/** Defensive conversion of the script's JSON. */
export function parseFirmware(json: string): FirmwareInfo | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json.replace(/^﻿/, '').trim() || 'null');
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const mods = arr(o.memory).filter((m) => typeof m.configured === 'number' && (m.configured as number) > 0);
  let memory: FirmwareInfo['memory'] = null;
  if (mods.length) {
    const running = Math.min(...mods.map((m) => m.configured as number));
    const kit = Math.max(0, ...mods.map((m) => Math.max(typeof m.speed === 'number' ? m.speed : 0, kitSpeedFromPart(str(m.part, 60)) ?? 0)));
    const type = mods[0]!.type;
    memory = { runningMts: running, kitMts: kit > 0 ? kit : null, ddr: type === 34 ? 5 : type === 26 ? 4 : null, part: str(mods[0]!.part, 60) };
  }
  const maker = `${str(o.cpuMaker)} ${str(o.cpuName)}`;
  const modeRaw = str(o.mode, 20).toUpperCase();
  const mode: FirmwareInfo['mode'] = modeRaw === 'UEFI' ? 'UEFI' : modeRaw === 'LEGACY' ? 'Legacy' : o.secureBootKey === true ? 'UEFI' : null;
  return {
    biosVendor: str(o.biosVendor),
    biosVersion: str(o.biosVersion, 60),
    biosDate: typeof o.biosDate === 'string' && !Number.isNaN(Date.parse(o.biosDate)) ? o.biosDate : null,
    boardMaker: str(o.boardMaker),
    boardModel: str(o.boardModel),
    mode,
    secureBoot: o.secureBoot === 1 || o.secureBoot === true ? true : o.secureBoot === 0 || o.secureBoot === false ? false : null,
    // With Hyper-V running, Windows reports the CPU flag as off even though it is on.
    virtualization: o.hv === true || o.vt === true ? true : o.vt === false ? false : null,
    cpuVendor: /intel/i.test(maker) ? 'intel' : /amd/i.test(maker) ? 'amd' : null,
    cpuName: str(o.cpuName),
    memory,
    tpm: typeof o.tpm === 'string' ? parseTpm(o.tpm) : null,
    rebar: typeof o.smi === 'string' ? parseRebar(o.smi, str(o.gpu)) : null,
  };
}

export function vendorOf(boardMaker: string): FirmwareVendor {
  if (/micro-star|\bmsi\b/i.test(boardMaker)) return 'msi';
  if (/asus/i.test(boardMaker)) return 'asus';
  if (/gigabyte/i.test(boardMaker)) return 'gigabyte';
  if (/asrock/i.test(boardMaker)) return 'asrock';
  return 'other';
}

const VENDOR: Record<FirmwareVendor, { name: string; key: string; advanced: string | null }> = {
  msi: { name: 'MSI Click BIOS', key: 'Delete', advanced: 'Press F7 if you see the simple (EZ) screen, to switch to Advanced mode.' },
  asus: { name: 'ASUS UEFI BIOS', key: 'Delete (or F2)', advanced: 'Press F7 if you see EZ Mode, to switch to Advanced Mode.' },
  gigabyte: { name: 'GIGABYTE BIOS', key: 'Delete', advanced: 'Press F2 if you see Easy Mode, to switch to Advanced Mode.' },
  asrock: { name: 'ASRock UEFI', key: 'F2 (or Delete)', advanced: 'Press F6 if you see Easy Mode, to switch to Advanced Mode.' },
  other: { name: 'BIOS', key: 'Delete or F2 (shown briefly when the PC starts)', advanced: null },
};

type Steps = Record<FirmwareCheckId, string[]>;

/** Where each setting lives. Menu names can differ slightly between BIOS versions. */
function stepsFor(v: FirmwareVendor, cpu: 'intel' | 'amd' | null, board: string): Steps {
  const amd = cpu === 'amd';
  const profile = amd ? 'EXPO' : 'XMP';
  const boardName = board || 'your exact motherboard';
  const legacyWarn = 'Only switch to UEFI if Windows is on a GPT disk (convert it first with Windows\' mbr2gpt tool), otherwise Windows will not start.';
  switch (v) {
    case 'msi':
      return {
        memory: [`Click the ${amd ? 'EXPO' : 'XMP'} button at the top of the EZ screen and pick Profile 1, or in Advanced mode go to OC → ${amd ? 'AMD EXPO' : 'Extreme Memory Profile (XMP)'} → Profile 1.`],
        rebar: ['Settings → Advanced → PCI Subsystem Settings.', 'Set "Above 4G memory/Crypto Currency mining" to Enabled, then "Re-Size BAR Support" to Enabled.'],
        secureBoot: ['Settings → Security → Secure Boot.', 'Set Secure Boot to Enabled (Secure Boot Mode: Standard).'],
        tpm: ['Settings → Security → Trusted Computing.', `Set Security Device Support to Enable and choose ${amd ? 'AMD fTPM' : 'PTT'}.`],
        virtualization: amd ? ['OC → Advanced CPU Configuration → SVM Mode → Enabled.'] : ['OC → CPU Features (on newer BIOS versions: Advanced CPU Configuration).', 'Set Intel Virtualization Tech to Enabled.'],
        biosAge: [`On another device, download the newest BIOS for ${boardName} from MSI's support page and copy the unzipped file to a FAT32 USB stick.`, 'In the BIOS, open M-FLASH (left side) and choose the file.', 'Don\'t turn the PC off while it updates. BIOS settings such as XMP go back to default afterwards, so set them again.'],
        mode: ['Settings → Advanced → Windows OS Configuration → BIOS UEFI/CSM Mode.', legacyWarn],
      };
    case 'asus':
      return {
        memory: [`On the EZ Mode screen set ${amd ? 'EXPO' : 'X.M.P.'} to Profile 1, or in Advanced Mode go to Ai Tweaker → Ai Overclock Tuner → ${amd ? 'EXPO I' : 'XMP I'}.`],
        rebar: ['Advanced → PCI Subsystem Settings.', 'Set Above 4G Decoding to Enabled and Re-Size BAR Support to Enabled (or Auto).'],
        secureBoot: ['Boot → Secure Boot.', 'Set OS Type to "Windows UEFI mode". If Secure Boot State still says Disabled, open Key Management → Install default Secure Boot keys.'],
        tpm: amd ? ['Advanced → AMD fTPM configuration → TPM Device Selection → Firmware TPM.'] : ['Advanced → PCH-FW Configuration → PTT → Enable.'],
        virtualization: amd ? ['Advanced → CPU Configuration → SVM Mode → Enabled.'] : ['Advanced → CPU Configuration → Intel (VMX) Virtualization Technology → Enabled.'],
        biosAge: [`Download the newest BIOS for ${boardName} from ASUS support and copy it to a USB stick.`, 'Tool → ASUS EZ Flash 3 Utility, then choose the file.', 'Don\'t turn the PC off while it updates. Settings such as XMP go back to default afterwards.'],
        mode: ['Boot → CSM (Compatibility Support Module) → Launch CSM → Disabled.', legacyWarn],
      };
    case 'gigabyte':
      return {
        memory: [`Tweaker → Extreme Memory Profile (X.M.P.)${amd ? ' / EXPO' : ''} → Profile 1.`],
        rebar: ['Settings → IO Ports.', 'Set Above 4G Decoding to Enabled and Re-Size BAR Support to Auto or Enabled.'],
        secureBoot: ['Boot → Secure Boot → Enabled (CSM Support must be Disabled).'],
        tpm: amd ? ['Settings → Miscellaneous → AMD CPU fTPM → Enabled.'] : ['Settings → Miscellaneous → Intel Platform Trust Technology (PTT) → Enabled.'],
        virtualization: amd ? ['Tweaker → Advanced CPU Settings → SVM Mode → Enabled.'] : ['Tweaker → Advanced CPU Settings → Intel Virtualization Technology → Enabled.'],
        biosAge: [`Download the newest BIOS for ${boardName} from GIGABYTE support and copy it to a USB stick.`, 'Open Q-Flash (F8) and choose the file.', 'Don\'t turn the PC off while it updates. Settings such as XMP go back to default afterwards.'],
        mode: ['Boot → CSM Support → Disabled.', legacyWarn],
      };
    case 'asrock':
      return {
        memory: [`OC Tweaker → DRAM Configuration → Load ${profile} Setting → Profile 1.`],
        rebar: ['Advanced → Chipset Configuration.', 'Set Above 4G Decoding to Enabled and Re-Size BAR Support to Enabled.'],
        secureBoot: ['Security → Secure Boot → Enabled.'],
        tpm: amd ? ['Advanced → CPU Configuration → AMD fTPM switch → AMD CPU fTPM.'] : ['Security → Intel Platform Trust Technology → Enabled.'],
        virtualization: amd ? ['Advanced → CPU Configuration → SVM Mode → Enabled.'] : ['Advanced → CPU Configuration → Intel Virtualization Technology → Enabled.'],
        biosAge: [`Download the newest BIOS for ${boardName} from ASRock support and copy it to a USB stick.`, 'Tool → Instant Flash, then choose the file.', 'Don\'t turn the PC off while it updates. Settings such as XMP go back to default afterwards.'],
        mode: ['Boot → CSM → Disabled.', legacyWarn],
      };
    default:
      return {
        memory: [`Look for ${amd ? 'EXPO or DOCP' : 'XMP'} (often on the first screen, or under an "OC", "Tweaker" or "Memory" menu) and choose Profile 1.`],
        rebar: ['Look under Advanced / PCI settings for "Above 4G Decoding" and "Re-Size BAR Support" and enable both.'],
        secureBoot: ['Look under Boot or Security for "Secure Boot" and enable it.'],
        tpm: [`Look under Security or Advanced for ${amd ? '"AMD fTPM"' : '"PTT" / "Intel Platform Trust Technology"'} and enable it.`],
        virtualization: [`Look under Advanced → CPU for ${amd ? '"SVM Mode"' : '"Intel Virtualization Technology" (VT-x)'} and enable it.`],
        biosAge: ['Download the newest BIOS for your exact motherboard from its maker\'s support page and use the BIOS\'s built-in flash tool.', 'Don\'t turn the PC off while it updates.'],
        mode: ['Look under Boot for "CSM" or "Boot mode" and set UEFI.', legacyWarn],
      };
  }
}

function monthsSince(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : (now.getTime() - t) / (30.44 * 24 * 3600 * 1000);
}

const SAVE_STEP = 'Press F10 and choose Yes to save and restart.';

/** Which BIOS settings are set well and which are worth changing. Readings only, nothing guessed. */
export function firmwareChecks(info: FirmwareInfo, now = new Date()): FirmwareCheck[] {
  const v = vendorOf(info.boardMaker);
  const st = stepsFor(v, info.cpuVendor, info.boardModel);
  const adv = VENDOR[v].advanced;
  const withSave = (s: string[]) => [...(adv ? [adv] : []), ...s, SAVE_STEP];
  // The memory profile has a button on the simple screen too, so it needs no "switch to Advanced" step.
  const memSteps = [...st.memory, SAVE_STEP];
  const out: FirmwareCheck[] = [];
  const profile = info.cpuVendor === 'amd' ? 'EXPO' : 'XMP';

  const m = info.memory;
  if (m) {
    const ddr = m.ddr ? `DDR${m.ddr} ` : '';
    if (m.kitMts && m.runningMts < m.kitMts * 0.92) {
      out.push({
        id: 'memory',
        title: `Memory speed (${profile})`,
        status: 'change',
        reading: `${ddr}running at ${m.runningMts} MT/s, but the kit is rated ${m.kitMts} MT/s`,
        why: `Your RAM runs at its safe default speed. Turning on ${profile} runs it at the speed it was sold at, which usually adds a few percent FPS in CPU-heavy games. If the PC becomes unstable afterwards, set it back to Auto.`,
        steps: memSteps,
      });
    } else {
      out.push({
        id: 'memory',
        title: `Memory speed (${profile})`,
        status: m.kitMts ? 'good' : 'info',
        reading: m.kitMts ? `${ddr}running at ${m.runningMts} MT/s, its rated speed` : `${ddr}running at ${m.runningMts} MT/s (the kit's rated speed couldn't be read)`,
        why: m.kitMts ? `${profile} is on.` : `If your kit is sold as faster than this, turn on ${profile} in the BIOS.`,
        steps: m.kitMts ? [] : memSteps,
      });
    }
  }

  const r = info.rebar;
  out.push(
    r
      ? {
          id: 'rebar',
          title: 'Resizable BAR',
          status: r.on ? 'good' : 'change',
          reading: r.on ? `On: ${r.gpu} exposes all ${Math.round(r.vramMb / 1024)} GB to the CPU` : `Off: ${r.gpu} exposes only ${r.bar1Mb} MB at a time`,
          why: r.on ? 'The CPU can reach all of the graphics card\'s memory at once.' : 'Lets the CPU reach all of the graphics card\'s memory at once, which helps some games. Needs UEFI mode (CSM off).',
          steps: r.on ? [] : withSave(st.rebar),
        }
      : {
          id: 'rebar',
          title: 'Resizable BAR',
          status: 'unknown',
          reading: 'Windows can\'t report this for your graphics card (only NVIDIA cards can be checked)',
          why: 'Lets the CPU reach all of the graphics card\'s memory at once. Worth enabling on RTX 30-series / RX 6000 and newer.',
          steps: withSave(st.rebar),
        },
  );

  if (info.mode === 'Legacy') {
    out.push({ id: 'mode', title: 'Boot mode', status: 'info', reading: 'Legacy (CSM)', why: 'Secure Boot and Resizable BAR need UEFI mode.', steps: withSave(st.mode) });
  }

  out.push(
    info.secureBoot === true
      ? { id: 'secureBoot', title: 'Secure Boot', status: 'good', reading: 'On', why: 'Required by some anti-cheats (e.g. Valorant on Windows 11, Battlefield 6, recent Call of Duty).', steps: [] }
      : info.secureBoot === false
        ? {
            id: 'secureBoot',
            title: 'Secure Boot',
            status: info.mode === 'Legacy' ? 'info' : 'change',
            reading: 'Off',
            why: info.mode === 'Legacy' ? 'Needs UEFI mode first (see Boot mode).' : 'Blocks malware that loads before Windows, and some anti-cheats (e.g. Valorant on Windows 11, Battlefield 6, recent Call of Duty) won\'t start without it.',
            steps: info.mode === 'Legacy' ? [] : withSave(st.secureBoot),
          }
        : { id: 'secureBoot', title: 'Secure Boot', status: 'unknown', reading: 'Couldn\'t be read', why: '', steps: withSave(st.secureBoot) },
  );

  const t = info.tpm;
  out.push(
    t?.present
      ? { id: 'tpm', title: 'TPM', status: t.version?.startsWith('2') ? 'good' : 'info', reading: `On${t.version ? ` (TPM ${t.version})` : ''}`, why: 'Needed by Windows 11, BitLocker and some anti-cheats.', steps: [] }
      : t
        ? { id: 'tpm', title: 'TPM', status: 'change', reading: 'Off', why: 'Windows 11 and some anti-cheats need TPM 2.0. Modern CPUs have one built in; it only has to be switched on.', steps: withSave(st.tpm) }
        : { id: 'tpm', title: 'TPM', status: 'unknown', reading: 'Couldn\'t be read', why: '', steps: withSave(st.tpm) },
  );

  out.push(
    info.virtualization === true
      ? { id: 'virtualization', title: 'CPU virtualization', status: 'good', reading: 'On', why: 'Used by WSL, Android emulators, Windows Sandbox and memory integrity.', steps: [] }
      : info.virtualization === false
        ? { id: 'virtualization', title: 'CPU virtualization', status: 'info', reading: 'Off', why: 'Optional. Turn it on if you use WSL, Docker, Android emulators or Windows Sandbox.', steps: withSave(st.virtualization) }
        : { id: 'virtualization', title: 'CPU virtualization', status: 'unknown', reading: 'Couldn\'t be read', why: '', steps: withSave(st.virtualization) },
  );

  const age = monthsSince(info.biosDate, now);
  if (age !== null) {
    const date = new Date(info.biosDate!).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    out.push(
      age > 12
        ? {
            id: 'biosAge',
            title: 'BIOS version',
            status: 'info',
            reading: `${info.biosVersion || 'Unknown'} from ${date} (${Math.floor(age)} months old)`,
            why: 'Newer BIOS versions bring stability fixes and support for newer CPUs. Update if you have a reason to (new CPU, crashes, a security fix).',
            steps: st.biosAge,
          }
        : { id: 'biosAge', title: 'BIOS version', status: 'good', reading: `${info.biosVersion || 'Unknown'} from ${date}`, why: 'Recent.', steps: [] },
    );
  }
  return out;
}

/** Human-readable differences between two readings (e.g. after changing something in the BIOS). */
export function firmwareChanges(prev: FirmwareInfo, next: FirmwareInfo): string[] {
  const out: string[] = [];
  const onOff = (b: boolean) => (b ? 'on' : 'off');
  if (prev.memory && next.memory && prev.memory.runningMts !== next.memory.runningMts) out.push(`Memory now runs at ${next.memory.runningMts} MT/s (was ${prev.memory.runningMts}).`);
  if (prev.rebar && next.rebar && prev.rebar.on !== next.rebar.on) out.push(`Resizable BAR is now ${onOff(next.rebar.on)}.`);
  if (prev.secureBoot !== null && next.secureBoot !== null && prev.secureBoot !== next.secureBoot) out.push(`Secure Boot is now ${onOff(next.secureBoot)}.`);
  if (prev.tpm && next.tpm && prev.tpm.present !== next.tpm.present) out.push(`TPM is now ${onOff(next.tpm.present)}.`);
  if (prev.virtualization !== null && next.virtualization !== null && prev.virtualization !== next.virtualization) out.push(`CPU virtualization is now ${onOff(next.virtualization)}.`);
  if (prev.biosVersion && next.biosVersion && prev.biosVersion !== next.biosVersion) out.push(`BIOS updated from ${prev.biosVersion} to ${next.biosVersion}.`);
  if (prev.mode && next.mode && prev.mode !== next.mode) out.push(`Boot mode is now ${next.mode}.`);
  return out;
}

export type RestartTarget = 'firmware' | 'advanced';

export interface FirmwareBackend {
  readonly dryRun: boolean;
  read(): Promise<FirmwareInfo | null>;
  /** Restart into the BIOS (or Windows' Advanced startup menu). Resolves 'cancelled' if the admin prompt was declined. */
  restart(target: RestartTarget): Promise<'restarting' | 'cancelled'>;
}

function runPs(command: string, timeout: number): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout ?? '') });
    });
  });
}

const RESTART_NOTE = 'Restarting into the BIOS (Deism Studio)';

export class RealFirmware implements FirmwareBackend {
  readonly dryRun = false;

  async read(): Promise<FirmwareInfo | null> {
    const r = await runPs(SCRIPT, 45_000);
    return parseFirmware(r.stdout);
  }

  async restart(target: RestartTarget): Promise<'restarting' | 'cancelled'> {
    if (target === 'advanced') {
      // Windows' Advanced startup menu (Troubleshoot → Advanced options → UEFI Firmware Settings). No admin needed.
      const r = await runPs(`& shutdown.exe /r /o /t 5 /c '${RESTART_NOTE}'; exit $LASTEXITCODE`, 20_000);
      if (r.code !== 0) throw new AppError('IO_ERROR', `Windows refused to restart (code ${r.code}).`);
      return 'restarting';
    }
    // shutdown /fw needs administrator rights: Windows shows its own prompt.
    const script = `try { $p = Start-Process -FilePath shutdown.exe -ArgumentList '/r','/fw','/t','5','/c','"${RESTART_NOTE}"' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode } catch { exit 1223 }`;
    const r = await runPs(script, 120_000);
    if (r.code === 1223) return 'cancelled';
    if (r.code !== 0) throw new AppError('IO_ERROR', 'Windows couldn\'t restart straight into the BIOS on this PC. Use "Advanced startup" instead, or press the BIOS key while the PC starts.');
    return 'restarting';
  }
}

/** Test mode: a fixed reading (an MSI board with XMP off) and a restart that only records the request. */
export class DryRunFirmware implements FirmwareBackend {
  readonly dryRun = true;
  readonly restarts: RestartTarget[] = [];
  constructor(private info: FirmwareInfo = DRY_RUN_INFO) {}
  async read(): Promise<FirmwareInfo | null> {
    return structuredClone(this.info);
  }
  async restart(target: RestartTarget): Promise<'restarting' | 'cancelled'> {
    this.restarts.push(target);
    return 'restarting';
  }
}

export const DRY_RUN_INFO: FirmwareInfo = {
  biosVendor: 'American Megatrends International, LLC.',
  biosVersion: 'H.I0',
  biosDate: '2026-03-17T00:00:00.000Z',
  boardMaker: 'Micro-Star International Co., Ltd.',
  boardModel: 'MAG Z790 TOMAHAWK WIFI (MS-7D91)',
  mode: 'UEFI',
  secureBoot: true,
  virtualization: true,
  cpuVendor: 'intel',
  cpuName: 'Test CPU',
  memory: { runningMts: 4800, kitMts: 6000, ddr: 5, part: 'F5-6000J3636F16G' },
  tpm: { present: true, version: '2.0', ready: true },
  rebar: { on: true, gpu: 'Test GPU', bar1Mb: 16384, vramMb: 16376 },
};

export class FirmwareService {
  private cache: FirmwareSnapshot | null = null;
  private reading: Promise<FirmwareSnapshot> | null = null;
  private changes: string[] = [];

  constructor(
    private readonly backend: FirmwareBackend,
    private readonly lastFile: string,
  ) {}

  snapshot(refresh = false): Promise<FirmwareSnapshot> {
    if (this.cache && !refresh) return Promise.resolve(this.cache);
    if (!this.reading) this.reading = this.read().finally(() => (this.reading = null));
    return this.reading;
  }

  private async read(): Promise<FirmwareSnapshot> {
    let info: FirmwareInfo | null = null;
    let error: string | null = null;
    try {
      info = await this.backend.read();
      if (!info) error = 'Windows didn\'t return any firmware information.';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    if (info) {
      // Compare with the last reading (saved on disk), so a visit to the BIOS shows what changed.
      try {
        const prev = JSON.parse(await fs.readFile(this.lastFile, 'utf8')) as FirmwareInfo;
        const found = firmwareChanges(prev, info);
        if (found.length) this.changes = found;
      } catch {
        /* first reading */
      }
      try {
        await fs.mkdir(path.dirname(this.lastFile), { recursive: true });
        await fs.writeFile(`${this.lastFile}.tmp`, JSON.stringify(info, null, 2));
        await fs.rename(`${this.lastFile}.tmp`, this.lastFile);
      } catch {
        /* not fatal */
      }
    }
    const vendor = vendorOf(info?.boardMaker ?? '');
    this.cache = {
      info,
      vendor,
      vendorName: VENDOR[vendor].name,
      bootKey: VENDOR[vendor].key,
      checks: info ? firmwareChecks(info) : [],
      changes: [...this.changes],
      dryRun: this.backend.dryRun,
      checkedAt: new Date().toISOString(),
      error,
    };
    return this.cache;
  }

  restart(target: RestartTarget): Promise<'restarting' | 'cancelled'> {
    return this.backend.restart(target);
  }
}
