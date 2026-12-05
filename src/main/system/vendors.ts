/**
 * Read-only detection of fan / RGB control software from the Windows
 * "installed programs" registry, so the System page works on any PC
 * (Lian Li, Corsair, NZXT, ASUS, MSI, Gigabyte, Razer, Logitech, ...).
 * Executable paths come only from this detection, never from the renderer.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import type { VendorApp } from '../../shared/types';

interface Known {
  id: string;
  name: string;
  kind: VendorApp['kind'];
  match: RegExp;
  proc: RegExp;
}

export const KNOWN_VENDORS: readonly Known[] = [
  { id: 'lconnect', name: 'Lian Li L-Connect', kind: 'fans + RGB', match: /^L-Connect/i, proc: /^l-connect/i },
  { id: 'icue', name: 'Corsair iCUE', kind: 'fans + RGB', match: /iCUE/i, proc: /^icue/i },
  { id: 'nzxt', name: 'NZXT CAM', kind: 'fans + RGB', match: /^NZXT CAM/i, proc: /^nzxt cam/i },
  { id: 'armoury', name: 'ASUS Armoury Crate', kind: 'fans + RGB', match: /Armoury Crate/i, proc: /armourycrate|asus_framework/i },
  { id: 'msicenter', name: 'MSI Center', kind: 'fans + RGB', match: /^MSI Center|Mystic Light|Dragon Center/i, proc: /^msi\.central|mystic|dragon center/i },
  { id: 'gigabyte', name: 'Gigabyte Control Center', kind: 'fans + RGB', match: /GIGABYTE Control Center|RGB Fusion/i, proc: /^gcc|rgbfusion/i },
  { id: 'signalrgb', name: 'SignalRGB', kind: 'RGB', match: /^SignalRGB/i, proc: /^signalrgb/i },
  { id: 'openrgb', name: 'OpenRGB', kind: 'RGB', match: /^OpenRGB/i, proc: /^openrgb/i },
  { id: 'fancontrol', name: 'FanControl', kind: 'fans', match: /^FanControl/i, proc: /^fancontrol/i },
  { id: 'synapse', name: 'Razer Synapse', kind: 'RGB', match: /Razer Synapse/i, proc: /^razer/i },
  { id: 'ghub', name: 'Logitech G HUB', kind: 'RGB', match: /Logitech G HUB/i, proc: /^lghub/i },
  { id: 'steelseries', name: 'SteelSeries GG', kind: 'RGB', match: /SteelSeries GG|SteelSeries Engine/i, proc: /^steelseries/i },
  { id: 'ttrgb', name: 'Thermaltake TT RGB Plus', kind: 'fans + RGB', match: /TT RGB Plus/i, proc: /^ttrgbplus/i },
  { id: 'masterplus', name: 'Cooler Master MasterPlus', kind: 'fans + RGB', match: /MasterPlus/i, proc: /^masterplus/i },
  { id: 'hyte', name: 'HYTE Nexus', kind: 'fans + RGB', match: /HYTE Nexus/i, proc: /^nexus/i },
  { id: 'alienware', name: 'Alienware Command Center', kind: 'fans + RGB', match: /Alienware Command Center/i, proc: /^awcc/i },
  { id: 'argus', name: 'Argus Monitor', kind: 'fans', match: /^Argus Monitor/i, proc: /^argusmonitor/i },
];

/** Audio mixer / interface control apps (shown on the Audio page). */
export const KNOWN_MIXERS: readonly Known[] = [
  { id: 'goxlr', name: 'GoXLR App', kind: 'RGB', match: /^GoXLR App/i, proc: /^goxlr app/i },
  { id: 'goxlr-utility', name: 'GoXLR Utility', kind: 'RGB', match: /GoXLR Utility/i, proc: /^goxlr-(daemon|utility)/i },
  { id: 'voicemeeter', name: 'Voicemeeter', kind: 'RGB', match: /Voicemeeter/i, proc: /^voicemeeter/i },
  { id: 'wavelink', name: 'Elgato Wave Link', kind: 'RGB', match: /Wave Link/i, proc: /^wavelink/i },
  { id: 'beacn', name: 'BEACN App', kind: 'RGB', match: /^BEACN/i, proc: /^beacn/i },
  { id: 'sonar', name: 'SteelSeries Sonar', kind: 'RGB', match: /SteelSeries GG/i, proc: /^steelseriessonar/i },
];

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$roots = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
@(Get-ItemProperty $roots | Where-Object { $_.DisplayName } | ForEach-Object { [pscustomobject]@{ name = [string]$_.DisplayName; icon = [string]$_.DisplayIcon; location = [string]$_.InstallLocation } }) | ConvertTo-Json -Compress
`;

export interface InstalledEntry {
  name: string;
  icon: string;
  location: string;
}

/** Turn a DisplayIcon value like `"C:\x\App.exe",0` into an exe path, if it is one. */
export function exeFromIcon(icon: string): string | null {
  const m = /^"?([a-z]:\\[^"]+?\.exe)"?(?:,\s*-?\d+)?$/i.exec(icon.trim());
  return m ? path.normalize(m[1]!) : null;
}

/** Match installed programs against the known vendor list (pure; exe existence checked by caller). */
export function matchVendors(
  entries: InstalledEntry[],
  running: string[],
  exists: (p: string) => boolean = existsSync,
  known: readonly Known[] = KNOWN_VENDORS,
): (VendorApp & { exe: string | null })[] {
  const procs = running.map((p) => p.toLowerCase());
  const out: (VendorApp & { exe: string | null })[] = [];
  for (const k of known) {
    const hit = entries.find((e) => k.match.test(e.name));
    if (!hit) continue;
    const exe = exeFromIcon(hit.icon);
    const usable = exe && exists(exe) ? exe : null;
    out.push({ id: k.id, name: k.name, kind: k.kind, running: procs.some((p) => k.proc.test(p)), canOpen: Boolean(usable), exe: usable });
  }
  return out;
}

export function listInstalled(): Promise<InstalledEntry[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (_e, out) => {
      try {
        const j = JSON.parse(String(out ?? '').replace(/^\uFEFF/, '').trim() || '[]');
        resolve((Array.isArray(j) ? j : [j]).filter((x) => x && typeof x.name === 'string').map((x) => ({ name: x.name, icon: String(x.icon ?? ''), location: String(x.location ?? '') })));
      } catch {
        resolve([]);
      }
    });
  });
}
