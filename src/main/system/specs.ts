/** Read-only PC specification query (fixed PowerShell script, no user input). */
import { execFile } from 'node:child_process';
import type { DisplayInfo, PcSpecs } from '../../shared/types';

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$mcRaw = (Get-ItemProperty 'HKLM:\HARDWARE\DESCRIPTION\System\CentralProcessor\0').'Update Revision'
$mc = $null; if ($mcRaw -and $mcRaw.Length -ge 8) { $mc = '{0:X}' -f [BitConverter]::ToUInt32($mcRaw, 4) }
$vram = @{}
Get-ChildItem 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.DriverDesc -and $p.'HardwareInformation.qwMemorySize') { $vram[[string]$p.DriverDesc] = [double]$p.'HardwareInformation.qwMemorySize' }
}
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  [pscustomobject]@{ name = [string]$_.Name; driverVersion = [string]$_.DriverVersion
    driverDate = $(if ($_.DriverDate) { $_.DriverDate.ToString('o') } else { $null })
    vram = $(if ($vram.ContainsKey([string]$_.Name)) { $vram[[string]$_.Name] } else { [double]$_.AdapterRAM }) }
})
$mem = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
  [pscustomobject]@{ capacity = [double]$_.Capacity; rated = [int]$_.Speed; configured = [int]$_.ConfiguredClockSpeed; part = ([string]$_.PartNumber).Trim() }
})
$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
$disks = @(Get-PhysicalDisk | ForEach-Object { [pscustomobject]@{ name = [string]$_.FriendlyName; type = [string]$_.MediaType; bus = [string]$_.BusType; size = [double]$_.Size } })
$sd = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $env:SystemDrive + "'")
$whea = $null
try { $whea = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = (Get-Date).AddDays(-30) } -ErrorAction Stop).Count } catch { if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { $whea = 0 } }
$hags = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers').HwSchMode
[pscustomobject]@{
  cpu = $(if ($cpu) { [pscustomobject]@{ name = ([string]$cpu.Name).Trim(); cores = [int]$cpu.NumberOfCores; threads = [int]$cpu.NumberOfLogicalProcessors; maxMhz = [int]$cpu.MaxClockSpeed; microcode = $mc } } else { $null })
  gpus = $gpus; memory = $mem
  board = $(if ($bb) { [pscustomobject]@{ maker = [string]$bb.Manufacturer; model = [string]$bb.Product; bios = [string]$bios.SMBIOSBIOSVersion; biosDate = $(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('o') } else { $null }) } } else { $null })
  os = $(if ($os) { [pscustomobject]@{ name = [string]$os.Caption; version = [string]$os.Version; build = [string]$os.BuildNumber } } else { $null })
  disks = $disks
  systemDrive = $(if ($sd) { [pscustomobject]@{ letter = [string]$sd.DeviceID; free = [double]$sd.FreeSpace; size = [double]$sd.Size } } else { $null })
  whea = $whea
  hags = $(if ($hags -eq 2) { $true } elseif ($hags -eq 1) { $false } else { $null })
} | ConvertTo-Json -Depth 4 -Compress
`;

const GB = 1024 ** 3;
const s = (v: unknown, max = 200) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, max) : '');
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []) as Record<string, unknown>[];

/** Defensive conversion of the script's JSON into PcSpecs. */
export function parseSpecs(json: string, displays: DisplayInfo[]): PcSpecs {
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(json.replace(/^﻿/, '').trim() || '{}');
  } catch {
    o = {};
  }
  const cpu = o.cpu as Record<string, unknown> | null;
  const board = o.board as Record<string, unknown> | null;
  const os = o.os as Record<string, unknown> | null;
  const sd = o.systemDrive as Record<string, unknown> | null;
  const modules = arr(o.memory).map((m) => ({ capacityGb: Math.round(n(m.capacity) / GB), ratedMhz: n(m.rated), configuredMhz: n(m.configured), part: s(m.part, 60) }));
  return {
    cpu: cpu ? { name: s(cpu.name), cores: n(cpu.cores), threads: n(cpu.threads), maxMhz: n(cpu.maxMhz), microcode: typeof cpu.microcode === 'string' && /^[0-9A-F]{1,8}$/.test(cpu.microcode) ? cpu.microcode : null } : null,
    gpus: arr(o.gpus)
      .filter((g) => s(g.name) && !/microsoft basic|remote display|virtual/i.test(s(g.name)))
      .map((g) => ({ name: s(g.name), driverVersion: s(g.driverVersion, 40), driverDate: typeof g.driverDate === 'string' ? g.driverDate : null, vramGb: n(g.vram) > 0 ? Math.round((n(g.vram) / GB) * 10) / 10 : null })),
    memory: { totalGb: modules.reduce((a, m) => a + m.capacityGb, 0), modules },
    board: board ? { maker: s(board.maker), model: s(board.model), bios: s(board.bios, 60), biosDate: typeof board.biosDate === 'string' ? board.biosDate : null } : null,
    os: os ? { name: s(os.name), version: s(os.version, 30), build: s(os.build, 20) } : null,
    disks: arr(o.disks).map((d) => ({ name: s(d.name), type: s(d.type, 20) === 'Unspecified' ? s(d.bus, 20) : s(d.type, 20), sizeGb: Math.round(n(d.size) / 1e9) })),
    systemDrive: sd ? { letter: s(sd.letter, 4), freeGb: n(sd.free) / GB, sizeGb: n(sd.size) / GB } : null,
    displays,
    wheaLast30Days: typeof o.whea === 'number' ? o.whea : null,
    hags: typeof o.hags === 'boolean' ? o.hags : null,
    collectedAt: new Date().toISOString(),
  };
}

export function collectSpecs(displays: DisplayInfo[]): Promise<PcSpecs> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 45_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (_err, stdout) => resolve(parseSpecs(String(stdout ?? ''), displays)),
    );
  });
}
