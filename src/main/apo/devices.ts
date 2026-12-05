/**
 * Read-only discovery of Windows playback endpoints and whether Equalizer
 * APO's Configurator has registered its APO on each one. Source: the
 * MMDevices registry keys that Windows and the Configurator maintain.
 * Nothing is written. Runs a fixed PowerShell script (no user input).
 */
import { execFile } from 'node:child_process';
import type { AudioDevice } from '../../shared/types';

/** CLSID of Equalizer APO's audio processing object. */
export const EQUALIZER_APO_CLSID = '{EACD2258-FCAC-4FF4-B36D-419E924A6D79}';

const SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  "$base = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render'",
  '$out = @()',
  'foreach ($k in Get-ChildItem -LiteralPath $base) {',
  '  $p = Get-ItemProperty -LiteralPath $k.PSPath',
  "  $pr = Get-ItemProperty -LiteralPath (Join-Path $k.PSPath 'Properties')",
  "  $fx = Get-ItemProperty -LiteralPath (Join-Path $k.PSPath 'FxProperties')",
  '  $fxv = @()',
  "  if ($fx) { $fxv = @($fx.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' -and $_.Value -is [string] } | ForEach-Object { $_.Value }) }",
  '  $out += [pscustomobject]@{',
  '    guid = $k.PSChildName; state = [int64]$p.DeviceState',
  "    name = [string]$pr.'{a45c254e-df1c-4efd-8020-67d146a850e0},2'",
  "    adapter = [string]$pr.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6'",
  '    fx = $fxv }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Depth 3 -Compress',
].join('\n');

const GUID_RE = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;

export function isDeviceGuid(v: unknown): v is string {
  return typeof v === 'string' && GUID_RE.test(v);
}

function stateName(state: number): AudioDevice['state'] {
  switch (state & 0xf) {
    case 1:
      return 'active';
    case 2:
      return 'disabled';
    case 4:
      return 'not present';
    case 8:
      return 'unplugged';
    default:
      return 'unknown';
  }
}

// eslint-disable-next-line no-control-regex
const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200) : '');

/** Parse the script's JSON. Invalid entries are dropped, never guessed. */
export function parseDeviceJson(text: string): AudioDevice[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, '').trim() || '[]');
  } catch {
    return [];
  }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: AudioDevice[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (!isDeviceGuid(o.guid)) continue;
    const fx = Array.isArray(o.fx) ? o.fx.filter((v): v is string => typeof v === 'string') : [];
    out.push({
      guid: o.guid.toLowerCase(),
      name: clean(o.name) || '(unnamed endpoint)',
      adapter: clean(o.adapter),
      state: typeof o.state === 'number' ? stateName(o.state) : 'unknown',
      apoEnabled: fx.some((v) => v.trim().toUpperCase() === EQUALIZER_APO_CLSID),
    });
  }
  const rank = (d: AudioDevice) => (d.state === 'active' ? 0 : 1) + (d.apoEnabled ? 0 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function listAudioDevices(): Promise<AudioDevice[] | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : parseDeviceJson(stdout)),
    );
  });
}
