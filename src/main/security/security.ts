/**
 * Security page: Windows security status, Microsoft Defender scans, a deeper
 * check of processes / startup entries / hosts / proxy, and the protection
 * switches (real-time protection, firewall, SmartScreen, UAC prompts).
 *
 *  - Reading is done as the normal user with fixed PowerShell scripts.
 *  - Scans use Defender's own scanner (MpCmdRun.exe), which needs no admin.
 *  - Every change runs a fixed script through the Windows administrator
 *    prompt (UAC). Nothing the renderer sends is ever put into a script: it
 *    only picks an operation id and on/off.
 *  - Deism Studio never works around Tamper Protection. If Windows keeps a
 *    setting, the app says so and shows where to change it.
 *  - DryRunSecurity reads the real state but keeps every change in memory
 *    (test mode and automated tests).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DeepCheck, DeepFinding, FixId, ProtectionId, ScanState, SecuritySnapshot } from '../../shared/types';
import { ENCODED_FLAG, windowsPowerShellEnv } from './hunt';

// ------------------------------------------------------------- reading ---

const STATUS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$o = [ordered]@{}
try {
  $m = Get-MpComputerStatus -ErrorAction Stop
  $o.defender = [ordered]@{ available = [bool]$m.AMServiceEnabled; realtime = [bool]$m.RealTimeProtectionEnabled; tamper = [bool]$m.IsTamperProtected;
    sig = $(if ($m.AntivirusSignatureLastUpdated) { $m.AntivirusSignatureLastUpdated.ToUniversalTime().ToString('o') } else { $null });
    quick = [int64]$m.QuickScanAge; full = [int64]$m.FullScanAge }
} catch { $o.defender = $null }
$o.av = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { [string]$_.displayName })
$o.fw = @(Get-NetFirewallProfile | ForEach-Object { [ordered]@{ name = [string]$_.Name; on = [bool]$_.Enabled } })
$u = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$o.uac = [ordered]@{ lua = $u.EnableLUA; consent = $u.ConsentPromptBehaviorAdmin; secure = $u.PromptOnSecureDesktop }
$o.smartscreen = [string](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer').SmartScreenEnabled
$o.smartscreenPolicy = (Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System').EnableSmartScreen
$o.secureBoot = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State').UEFISecureBootEnabled
$o.rdpDeny = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server').fDenyTSConnections
try { $o.smb1 = [bool](Get-SmbServerConfiguration -ErrorAction Stop).EnableSMB1Protocol } catch { $o.smb1 = $null }
$h = Get-HotFix | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1
$o.hotfix = $(if ($h) { [ordered]@{ id = [string]$h.HotFixID; date = $h.InstalledOn.ToUniversalTime().ToString('o') } } else { $null })
$o.threats = @(Get-MpThreatDetection | Select-Object -First 50 | ForEach-Object {
  $t = Get-MpThreat -ThreatID $_.ThreatID
  [ordered]@{ name = [string]$t.ThreatName; severity = [int]$t.SeverityID; detected = $(if ($_.InitialDetectionTime) { $_.InitialDetectionTime.ToUniversalTime().ToString('o') } else { $null });
    status = [int]$_.ThreatStatusID; path = [string](@($_.Resources) | Select-Object -First 1) } })
'DSJSON ' + ($o | ConvertTo-Json -Depth 5 -Compress)
`;

/** Read-only checks of processes, startup entries, hosts file and proxy. */
const DEEP_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$o = [ordered]@{}
$paths = @(Get-Process | ForEach-Object { $_.Path } | Where-Object { $_ } | Sort-Object -Unique | Select-Object -First 400)
$o.procs = @($paths | ForEach-Object {
  $s = Get-AuthenticodeSignature -LiteralPath $_
  [ordered]@{ path = $_; sig = [string]$s.Status; signer = $(if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo('SimpleName', $false) } else { '' }) } })
$st = @()
foreach ($k in @(@('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','user-run'), @('HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce','user-run'), @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run','machine-run'), @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run','machine-run'))) {
  $p = Get-ItemProperty $k[0]
  if ($p) { $p.PSObject.Properties | Where-Object { @('PSPath','PSParentPath','PSChildName','PSDrive','PSProvider') -notcontains $_.Name } | ForEach-Object { $st += [ordered]@{ name = $_.Name; cmd = [string]$_.Value; loc = $k[1] } } }
}
foreach ($d in @(@([Environment]::GetFolderPath('Startup'),'user-folder'), @([Environment]::GetFolderPath('CommonStartup'),'machine-folder'))) {
  Get-ChildItem -LiteralPath $d[0] -File | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
    $target = $_.FullName
    if ($_.Extension -eq '.lnk') { $target = (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath }
    $st += [ordered]@{ name = $_.BaseName; cmd = [string]$target; loc = $d[1] } }
}
$o.startup = @($st | ForEach-Object {
  $exe = $null
  if ($_.cmd -match '^\s*"([^"]+)"') { $exe = $Matches[1] } elseif ($_.cmd -match '^\s*([^\s]+\.(exe|bat|cmd|vbs|ps1|js))') { $exe = $Matches[1] }
  if ($exe) { $exe = [Environment]::ExpandEnvironmentVariables($exe) }
  # A bare program name (powershell.exe, ctfmon.exe) is found through PATH as Windows does, not in the current folder.
  if ($exe -and $exe -notmatch '[\\/]') {
    $c = Get-Command -Name $exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $s32 = Join-Path $env:SystemRoot "System32\$exe"
    if ($c) { $exe = $c.Path } elseif (Test-Path -LiteralPath $s32 -PathType Leaf) { $exe = $s32 }
  }
  $exists = $(if (-not $exe) { $null } elseif ($exe -notmatch '[\\/]') { $false } else { Test-Path -LiteralPath $exe })
  $sig = $(if ($exists) { [string](Get-AuthenticodeSignature -LiteralPath $exe).Status } else { '' })
  [ordered]@{ name = $_.name; cmd = $_.cmd; loc = $_.loc; exe = $exe; exists = $exists; sig = $sig } })
$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$o.hosts = @(Get-Content -LiteralPath $hosts | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') } | Select-Object -First 100)
$i = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$o.proxy = [ordered]@{ enable = [int]$i.ProxyEnable; server = [string]$i.ProxyServer; pac = [string]$i.AutoConfigURL }
$o.temp = $env:TEMP
$o.home = $env:USERPROFILE
'DSJSON ' + ($o | ConvertTo-Json -Depth 4 -Compress)
`;

function runPs(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env: windowsPowerShellEnv() },
      (err, stdout) => {
        const line = String(stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
        if (line) resolve(line.slice(7));
        else reject(err ?? new Error('Windows did not return security information'));
      },
    );
  });
}

export interface RawStatus {
  defender: { available: boolean; realtime: boolean; tamper: boolean; sig: string | null; quick: number; full: number } | null;
  av: string[];
  fw: { name: string; on: boolean }[];
  uac: { lua?: number | null; consent?: number | null; secure?: number | null };
  smartscreen: string;
  smartscreenPolicy?: number | null;
  secureBoot?: number | null;
  rdpDeny?: number | null;
  smb1: boolean | null;
  hotfix: { id: string; date: string } | null;
  threats: { name: string; severity: number; detected: string | null; status: number; path: string }[];
}

export interface RawDeep {
  procs: { path: string; sig: string; signer: string }[];
  startup: { name: string; cmd: string; loc: string; exe: string | null; exists: boolean | null; sig: string }[];
  hosts: string[];
  proxy: { enable: number; server: string; pac: string };
  temp: string;
  home: string;
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v == null ? [] : [v as T]);
const days = (iso: string | null, now: number) => (iso ? Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000)) : null);
const DEFENDER_NAME = /windows defender|microsoft defender/i;

export function uacLevel(u: RawStatus['uac']): SecuritySnapshot['uac'] {
  if (u.lua === 0) return 'off';
  if (u.consent === 0) return 'never';
  if (u.consent === 5 && u.secure !== 0) return 'default';
  if (u.consent === 5) return 'custom';
  if (u.consent === 2) return 'always';
  return u.consent == null ? null : 'custom';
}

export function parseStatus(raw: RawStatus, now = Date.now()): Omit<SecuritySnapshot, 'dryRun' | 'choices' | 'error'> {
  const d = raw.defender;
  const fw = (n: string) => arr<{ name: string; on: boolean }>(raw.fw).find((p) => p.name.toLowerCase() === n)?.on ?? null;
  const SEV: Record<number, string> = { 1: 'low', 2: 'moderate', 4: 'high', 5: 'severe' };
  const STATUS: Record<number, string> = { 1: 'detected', 2: 'cleaned', 3: 'quarantined', 4: 'removed', 5: 'allowed', 6: 'blocked', 102: 'quarantine failed', 103: 'remove failed', 104: 'allow failed', 105: 'abandoned', 107: 'block failed' };
  const scanAge = (n: number | undefined) => (n === undefined || n < 0 || n >= 4294967295 || n > 100_000 ? null : n);
  return {
    checkedAt: new Date(now).toISOString(),
    defender: {
      available: d?.available ?? false,
      realtime: d ? d.realtime : null,
      tamperProtected: d ? d.tamper : null,
      signatureUpdated: d?.sig ?? null,
      signatureAgeDays: days(d?.sig ?? null, now),
      quickScanAgeDays: scanAge(d?.quick),
      fullScanAgeDays: scanAge(d?.full),
      otherAv: arr<string>(raw.av).filter((n) => n && !DEFENDER_NAME.test(n)),
    },
    firewall: { domain: fw('domain'), private: fw('private'), public: fw('public') },
    uac: uacLevel(raw.uac ?? {}),
    // Policy wins over the user setting; no value at all means Windows' default (on).
    smartscreen: raw.smartscreenPolicy === 0 ? false : raw.smartscreenPolicy === 1 ? true : !/^off$/i.test(raw.smartscreen ?? ''),
    secureBoot: raw.secureBoot == null ? null : raw.secureBoot === 1,
    rdp: raw.rdpDeny == null ? null : raw.rdpDeny === 0,
    smb1: raw.smb1 ?? null,
    lastUpdate: raw.hotfix ? { id: raw.hotfix.id, date: raw.hotfix.date, ageDays: days(raw.hotfix.date, now) } : null,
    threats: arr<RawStatus['threats'][number]>(raw.threats).map((t) => ({
      name: t.name || 'Unknown threat',
      severity: SEV[t.severity] ?? 'unknown',
      detected: t.detected,
      status: STATUS[t.status] ?? 'unknown',
      path: t.path ? t.path.replace(/^file:_/, '') : null,
    })),
  };
}

// ---------------------------------------------------------- deep check ---

const USER_WRITABLE = (p: string, raw: RawDeep) => {
  const l = p.toLowerCase();
  const home = raw.home.toLowerCase();
  return (raw.temp && l.startsWith(raw.temp.toLowerCase())) || l.startsWith(`${home}\\downloads`) || l.startsWith(`${home}\\desktop`) || l.includes('\\appdata\\local\\temp\\') || l.startsWith('c:\\users\\public\\');
};
const IN_APPDATA = (p: string) => /\\appdata\\(roaming|local)\\/i.test(p);
const unsigned = (sig: string) => sig === 'NotSigned' || sig === 'HashMismatch' || sig === 'NotTrusted' || sig === 'UnknownError';
// Startup entries only: a .bat/.cmd can't carry a signature (NotSupportedFileFormat). It is
// still flagged only from AppData / user-writable folders, like any unsigned startup file.
const unsignedStartup = (sig: string) => unsigned(sig) || sig === 'NotSupportedFileFormat';
/** A script host started with -EncodedCommand (or any prefix PowerShell accepts), or mshta running a URL/script. */
const STARTUP_ENCODED = new RegExp(String.raw`\b(powershell|pwsh|wscript|cscript|mshta)(\.exe)?\b.*\s${ENCODED_FLAG}(?=\s|$)`, 'i');
export const suspiciousStartupCommand = (cmd: string): boolean => STARTUP_ENCODED.test(cmd) || /\bmshta(\.exe)?"?\s+"?(http|vbscript|javascript):/i.test(cmd);

/** Turn status + raw deep-check data into plain-language findings. */
export function buildFindings(s: Omit<SecuritySnapshot, 'dryRun' | 'error'>, raw: RawDeep | null): DeepFinding[] {
  const f: DeepFinding[] = [];
  const chose = (id: ProtectionId) => s.choices[id] === false;
  if (s.threats.some((t) => t.status === 'detected' || t.status.endsWith('failed'))) f.push({ id: 'threats', severity: 'high', title: 'Active threats found', detail: 'Microsoft Defender found threats that are not cleaned up yet.', fix: 'remove-threats' });
  const otherAv = s.defender.otherAv.length > 0;
  if (s.defender.realtime === false && !otherAv)
    f.push({ id: 'realtime', severity: chose('realtime') ? 'medium' : 'high', title: 'Real-time protection is off', detail: chose('realtime') ? 'You turned this off in Deism Studio. Files are not scanned when they are opened or downloaded.' : 'Files are not scanned when they are opened or downloaded.', fix: 'realtime-on' });
  if (s.defender.signatureAgeDays !== null && s.defender.signatureAgeDays > 3 && !otherAv) f.push({ id: 'signatures', severity: 'medium', title: 'Virus definitions are out of date', detail: `Last updated ${s.defender.signatureAgeDays} days ago.`, fix: 'update-signatures' });
  const fwOff = (['domain', 'private', 'public'] as const).filter((k) => s.firewall[k] === false);
  if (fwOff.length) f.push({ id: 'firewall', severity: chose('firewall') ? 'medium' : 'high', title: 'Firewall is off', detail: `Off for: ${fwOff.join(', ')} networks.`, fix: 'firewall-on' });
  if (s.uac === 'never' || s.uac === 'off') f.push({ id: 'uac', severity: 'medium', title: s.uac === 'off' ? 'User Account Control is disabled' : 'Apps can get admin rights without asking', detail: 'Any program you run can change system settings without a prompt.', fix: 'uac-default' });
  if (s.smartscreen === false) f.push({ id: 'smartscreen', severity: 'low', title: 'SmartScreen is off', detail: 'Windows will not warn you about unknown downloaded apps.', fix: 'smartscreen-on' });
  if (s.smb1 === true) f.push({ id: 'smb1', severity: 'high', title: 'SMBv1 file sharing is on', detail: 'An old file-sharing protocol used by ransomware such as WannaCry.', fix: 'smb1-off' });
  if (s.rdp === true) f.push({ id: 'rdp', severity: 'medium', title: 'Remote Desktop is on', detail: 'Other computers can try to sign in to this PC remotely.', fix: 'rdp-off' });
  if (s.secureBoot === false) f.push({ id: 'secureboot', severity: 'low', title: 'Secure Boot is off', detail: 'Turn it on in your BIOS/UEFI settings. Some anti-cheats (e.g. Vanguard, FACEIT) also require it.', fix: null });
  if (s.lastUpdate?.ageDays != null && s.lastUpdate.ageDays > 45) f.push({ id: 'updates', severity: 'medium', title: 'Windows updates look overdue', detail: `The newest installed update is ${s.lastUpdate.ageDays} days old.`, fix: null });
  if (raw) {
    for (const p of arr<RawDeep['procs'][number]>(raw.procs)) {
      if (!unsigned(p.sig)) continue;
      if (USER_WRITABLE(p.path, raw)) f.push({ id: `proc:${p.path}`, severity: 'medium', title: `Unsigned program running from ${path.win32.basename(path.win32.dirname(p.path))}`, detail: `${p.path} has no valid publisher signature and runs from a folder anyone can write to. Scan it if you don't recognise it.`, fix: null });
      else if (IN_APPDATA(p.path)) f.push({ id: `proc:${p.path}`, severity: 'low', title: `Unsigned program: ${path.win32.basename(p.path)}`, detail: `${p.path} has no publisher signature. Many small tools are unsigned; scan it if you don't recognise it.`, fix: null });
    }
    for (const e of arr<RawDeep['startup'][number]>(raw.startup)) {
      // The command line is checked first: it matters even when the program path can't be resolved.
      if (suspiciousStartupCommand(e.cmd)) f.push({ id: `startup-script:${e.name}`, severity: 'high', title: `Suspicious startup script: ${e.name}`, detail: `Starts a hidden or encoded script at sign-in: ${e.cmd.slice(0, 160)}`, fix: null });
      else if (e.exe && e.exists === false) f.push({ id: `startup-missing:${e.name}`, severity: 'info', title: `Broken startup entry: ${e.name}`, detail: `Points to ${e.exe}, which no longer exists.`, fix: null });
      else if (e.exe && unsignedStartup(e.sig) && (USER_WRITABLE(e.exe, raw) || IN_APPDATA(e.exe))) f.push({ id: `startup:${e.name}`, severity: USER_WRITABLE(e.exe, raw) ? 'medium' : 'low', title: `Unsigned startup program: ${e.name}`, detail: `${e.exe} starts with Windows and has no publisher signature.`, fix: null });
    }
    const hosts = arr<string>(raw.hosts).filter((l) => !/^(127\.0\.0\.1|::1)\s+localhost\b/i.test(l));
    const redirects = hosts.filter((l) => !/^(0\.0\.0\.0|127\.0\.0\.1|::1?)\s/.test(l));
    if (redirects.length) f.push({ id: 'hosts', severity: 'medium', title: 'Hosts file redirects websites', detail: `${redirects.length} entr${redirects.length === 1 ? 'y sends' : 'ies send'} websites to other addresses, e.g. "${redirects[0]!.slice(0, 80)}".`, fix: null });
    else if (hosts.length) f.push({ id: 'hosts', severity: 'info', title: 'Hosts file blocks some sites', detail: `${hosts.length} entr${hosts.length === 1 ? 'y blocks' : 'ies block'} websites (often ad blockers or game tools).`, fix: null });
    if (raw.proxy?.enable === 1 && raw.proxy.server) f.push({ id: 'proxy', severity: 'medium', title: 'Internet traffic goes through a proxy', detail: `Proxy: ${raw.proxy.server}. If you didn't set this up (VPN or work network), malware may be reading your traffic.`, fix: 'proxy-off' });
    else if (raw.proxy?.pac) f.push({ id: 'proxy', severity: 'medium', title: 'A proxy script is configured', detail: `Script: ${raw.proxy.pac.slice(0, 120)}. Check you recognise it.`, fix: 'proxy-off' });
  }
  const order = { high: 0, medium: 1, low: 2, info: 3 };
  return f.sort((a, b) => order[a.severity] - order[b.severity]);
}

// ----------------------------------------------------------- changes ---

export type ElevatedOp = { kind: 'protection'; id: ProtectionId; on: boolean } | { kind: 'fix'; id: FixId };

/** The fixed PowerShell for each operation. Inputs are only enum values and booleans. */
export function elevatedScript(op: ElevatedOp): string {
  const b = (v: boolean) => (v ? '$true' : '$false');
  let body: string;
  if (op.kind === 'protection') {
    switch (op.id) {
      case 'realtime':
        body = `Set-MpPreference -DisableRealtimeMonitoring ${b(!op.on)}
Start-Sleep -Milliseconds 800
if ((Get-MpComputerStatus).RealTimeProtectionEnabled -ne ${b(op.on)}) { throw 'Windows kept real-time protection ${op.on ? 'off' : 'on'}. ${op.on ? 'A policy or another antivirus may be controlling it.' : 'Turn off Tamper Protection in Windows Security first.'}' }`;
        break;
      case 'firewall':
        body = `Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled ${op.on ? 'True' : 'False'}`;
        break;
      case 'smartscreen':
        body = `Set-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer' -Name SmartScreenEnabled -Value '${op.on ? 'Warn' : 'Off'}' -Type String`;
        break;
      case 'uac':
        body = `$k = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System'
Set-ItemProperty -LiteralPath $k -Name ConsentPromptBehaviorAdmin -Value ${op.on ? 5 : 0} -Type DWord
Set-ItemProperty -LiteralPath $k -Name PromptOnSecureDesktop -Value ${op.on ? 1 : 0} -Type DWord${op.on ? `\nSet-ItemProperty -LiteralPath $k -Name EnableLUA -Value 1 -Type DWord` : ''}`;
        break;
    }
  } else {
    switch (op.id) {
      case 'firewall-on':
        return elevatedScript({ kind: 'protection', id: 'firewall', on: true });
      case 'realtime-on':
        return elevatedScript({ kind: 'protection', id: 'realtime', on: true });
      case 'smartscreen-on':
        return elevatedScript({ kind: 'protection', id: 'smartscreen', on: true });
      case 'uac-default':
        return elevatedScript({ kind: 'protection', id: 'uac', on: true });
      case 'rdp-off':
        body = `Set-ItemProperty -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server' -Name fDenyTSConnections -Value 1 -Type DWord`;
        break;
      case 'smb1-off':
        body = 'Set-SmbServerConfiguration -EnableSMB1Protocol $false -Force -Confirm:$false';
        break;
      case 'update-signatures':
        body = 'Update-MpSignature';
        break;
      case 'remove-threats':
        body = 'Remove-MpThreat';
        break;
      case 'offline-scan':
        // Microsoft Defender Offline: restarts the PC and scans before Windows (and any rootkit) loads.
        body = 'Start-MpWDOScan';
        break;
      case 'proxy-off':
        throw new Error('proxy-off runs without elevation');
    }
  }
  return `$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'result.json'
try {
${body!}
  '{"ok":true}' | Set-Content -LiteralPath $out -Encoding UTF8
  exit 0
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 2
}
`;
}

/** Run a fixed script through the Windows administrator prompt. */
/** Runs a script with one administrator prompt; returns what it wrote to result.json (if anything). */
export async function runElevatedScript(script: string, timeoutMs = 180_000): Promise<Record<string, unknown> | undefined> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deism-sec-'));
  if (/['"`$]/.test(dir)) throw new Error('Unsupported temp folder path');
  const file = path.join(dir, 'op.ps1');
  try {
    await fs.writeFile(file, `\ufeff${script}`, 'utf8');
    const launcher = `try { $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','"${file}"'; exit $p.ExitCode } catch { exit 1223 }`;
    const code = await new Promise<number>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', launcher], { windowsHide: true, timeout: timeoutMs, env: windowsPowerShellEnv() }, (err) =>
        resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0),
      );
    });
    if (code === 1223) throw new Error('You cancelled the Windows permission prompt, so nothing was changed.');
    const res = await fs.readFile(path.join(dir, 'result.json'), 'utf8').catch(() => null);
    if (res) {
      const r = JSON.parse(res.replace(/^\ufeff/, '')) as { ok: boolean; error?: string } & Record<string, unknown>;
      if (!r.ok) throw new Error(r.error ?? 'Windows refused the change.');
      return r;
    }
    if (code !== 0) throw new Error(`The change did not complete (code ${code}).`);
    return undefined;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- scans ---

export function mpCmdRunPath(): string | null {
  const pd = process.env.ProgramData ?? 'C:\\ProgramData';
  const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  const candidates = [path.join(pf, 'Windows Defender', 'MpCmdRun.exe')];
  try {
    const plat = path.join(pd, 'Microsoft', 'Windows Defender', 'Platform');
    // Newest platform first.
    const vers = readdirSync(plat);
    for (const v of vers.sort().reverse()) candidates.unshift(path.join(plat, v, 'MpCmdRun.exe'));
  } catch {
    /* no platform folder */
  }
  return candidates.find((c) => existsSync(c)) ?? null;
}

/** "found 2 threats" / "found no threats" from MpCmdRun output. */
export function parseScanOutput(out: string, code: number): { ok: boolean; threats: number | null; message: string } {
  const m = /found (no|\d+) threats?/i.exec(out);
  const threats = m ? (m[1]!.toLowerCase() === 'no' ? 0 : Number(m[1])) : code === 2 ? null : code === 0 ? 0 : null;
  // Only MpCmdRun's own cancel message / ERROR_CANCELLED code, not a scanned path that contains "cancel".
  if (/^\s*Scan (?:was )?cancell?ed\b/im.test(out) || /\b0x800704c7\b/i.test(out)) return { ok: false, threats, message: 'Scan cancelled.' };
  if (code !== 0 && code !== 2 && threats === null) return { ok: false, threats, message: (out.trim().split(/\r?\n/).pop() ?? '').slice(0, 200) || `Scan failed (code ${code}).` };
  return { ok: true, threats, message: threats === 0 ? 'No threats found.' : threats ? `${threats} threat${threats === 1 ? '' : 's'} found: Microsoft Defender is handling ${threats === 1 ? 'it' : 'them'}.` : 'Scan finished; threats were reported.' };
}

// -------------------------------------------------------------- backend ---

export interface SecurityBackend {
  readonly dryRun: boolean;
  status(): Promise<RawStatus>;
  deep(): Promise<RawDeep>;
  elevated(op: ElevatedOp): Promise<void>;
  proxyOff(): Promise<void>;
  /** Resolves when the scan ends. */
  scan(kind: 'quick' | 'full' | 'custom', target: string | null): Promise<{ code: number; output: string }>;
  cancelScan(): void;
  updateSignatures(): Promise<void>;
}

export class RealSecurity implements SecurityBackend {
  readonly dryRun = false;
  private child: ChildProcess | null = null;

  async status(): Promise<RawStatus> {
    return JSON.parse(await runPs(STATUS_SCRIPT, 45_000)) as RawStatus;
  }
  async deep(): Promise<RawDeep> {
    const raw = JSON.parse(await runPs(DEEP_SCRIPT, 120_000)) as RawDeep;
    // Don't report Deism Studio's own (unsigned) executable as a finding.
    const self = process.execPath.toLowerCase();
    raw.procs = arr<RawDeep['procs'][number]>(raw.procs).filter((p) => p.path.toLowerCase() !== self);
    raw.startup = arr<RawDeep['startup'][number]>(raw.startup).filter((e) => (e.exe ?? '').toLowerCase() !== self);
    return raw;
  }
  async elevated(op: ElevatedOp): Promise<void> {
    await runElevatedScript(elevatedScript(op));
  }
  async proxyOff(): Promise<void> {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const reg = (args: string[]) => new Promise<Error | null>((resolve) => execFile('reg.exe', args, { windowsHide: true, timeout: 10_000 }, (e) => resolve(e)));
    const e = await reg(['add', key, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f']);
    if (e) throw e;
    // A proxy script (PAC) is used even with ProxyEnable 0, so remove it too.
    // reg.exe also fails when the value isn't there: only a value that is still set is an error.
    if ((await reg(['delete', key, '/v', 'AutoConfigURL', '/f'])) && !(await reg(['query', key, '/v', 'AutoConfigURL']))) {
      throw new Error('Windows kept the proxy script setting.');
    }
  }
  scan(kind: 'quick' | 'full' | 'custom', target: string | null): Promise<{ code: number; output: string }> {
    const exe = mpCmdRunPath();
    if (!exe) return Promise.reject(new Error('Microsoft Defender is not available on this PC.'));
    const args = ['-Scan', '-ScanType', kind === 'quick' ? '1' : kind === 'full' ? '2' : '3'];
    if (kind === 'custom') {
      if (!target || !path.isAbsolute(target)) return Promise.reject(new Error('Choose a folder or file to scan.'));
      args.push('-File', target);
    }
    return new Promise((resolve, reject) => {
      let output = '';
      const c = spawn(exe, args, { windowsHide: true });
      this.child = c;
      c.stdout.on('data', (d) => (output += String(d)));
      c.stderr.on('data', (d) => (output += String(d)));
      c.on('error', reject);
      c.on('close', (code) => {
        this.child = null;
        resolve({ code: code ?? 1, output });
      });
    });
  }
  cancelScan(): void {
    const exe = mpCmdRunPath();
    if (exe) execFile(exe, ['-Scan', '-Cancel'], { windowsHide: true, timeout: 15_000 }, () => undefined);
    this.child?.kill();
  }
  updateSignatures(): Promise<void> {
    const exe = mpCmdRunPath();
    if (!exe) return Promise.reject(new Error('Microsoft Defender is not available on this PC.'));
    return new Promise((resolve, reject) =>
      execFile(exe, ['-SignatureUpdate'], { windowsHide: true, timeout: 300_000 }, (e, out) => (e ? reject(new Error(String(out).trim().split(/\r?\n/).pop() || 'Update failed')) : resolve())),
    );
  }
}

/** Reads the real state (if given), keeps every change in memory. */
export class DryRunSecurity implements SecurityBackend {
  readonly dryRun = true;
  readonly ops: string[] = [];
  private over: Partial<{ realtime: boolean; firewall: boolean; smartscreen: string; uac: number; rdpDeny: number; smb1: boolean; sig: string; proxy: number; threats: boolean }> = {};
  private cancel: (() => void) | null = null;

  constructor(
    private readonly base: SecurityBackend | null,
    private readonly fake: { status?: RawStatus; deep?: RawDeep; scanMs?: number } = {},
  ) {}

  async status(): Promise<RawStatus> {
    const r: RawStatus = structuredClone(this.fake.status ?? (this.base ? await this.base.status() : FAKE_STATUS));
    const o = this.over;
    if (r.defender && o.realtime !== undefined) r.defender.realtime = o.realtime;
    if (r.defender && o.sig) r.defender.sig = o.sig;
    if (o.firewall !== undefined) r.fw = arr<{ name: string; on: boolean }>(r.fw).map((p) => ({ ...p, on: o.firewall! }));
    if (o.smartscreen !== undefined) {
      r.smartscreen = o.smartscreen;
      r.smartscreenPolicy = null;
    }
    if (o.uac !== undefined) r.uac = { lua: 1, consent: o.uac, secure: o.uac ? 1 : 0 };
    if (o.rdpDeny !== undefined) r.rdpDeny = o.rdpDeny;
    if (o.smb1 !== undefined) r.smb1 = o.smb1;
    if (o.threats === false) r.threats = [];
    return r;
  }
  async deep(): Promise<RawDeep> {
    const r = structuredClone(this.fake.deep ?? (this.base ? await this.base.deep() : FAKE_DEEP));
    if (this.over.proxy === 0) r.proxy = { enable: 0, server: r.proxy?.server ?? '', pac: '' };
    return r;
  }
  async elevated(op: ElevatedOp): Promise<void> {
    elevatedScript(op); // same validation as the real path
    this.ops.push(op.kind === 'protection' ? `${op.id}=${op.on}` : op.id);
    const id = op.kind === 'protection' ? `${op.id}:${op.on}` : op.id;
    switch (id) {
      case 'realtime:true':
      case 'realtime-on':
        this.over.realtime = true;
        break;
      case 'realtime:false':
        this.over.realtime = false;
        break;
      case 'firewall:true':
      case 'firewall-on':
        this.over.firewall = true;
        break;
      case 'firewall:false':
        this.over.firewall = false;
        break;
      case 'smartscreen:true':
      case 'smartscreen-on':
        this.over.smartscreen = 'Warn';
        break;
      case 'smartscreen:false':
        this.over.smartscreen = 'Off';
        break;
      case 'uac:true':
      case 'uac-default':
        this.over.uac = 5;
        break;
      case 'uac:false':
        this.over.uac = 0;
        break;
      case 'rdp-off':
        this.over.rdpDeny = 1;
        break;
      case 'smb1-off':
        this.over.smb1 = false;
        break;
      case 'update-signatures':
        this.over.sig = new Date().toISOString();
        break;
      case 'remove-threats':
        this.over.threats = false;
        break;
    }
  }
  async proxyOff(): Promise<void> {
    this.ops.push('proxy-off');
    this.over.proxy = 0;
  }
  scan(kind: 'quick' | 'full' | 'custom', target: string | null): Promise<{ code: number; output: string }> {
    this.ops.push(`scan ${kind}${target ? ` ${target}` : ''}`);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.cancel = null;
        resolve({ code: 0, output: 'Scan starting...\nScan finished.\nScanning found no threats. (simulated)' });
      }, this.fake.scanMs ?? 1200);
      this.cancel = () => {
        clearTimeout(t);
        resolve({ code: 1, output: 'Scan cancelled.' });
      };
    });
  }
  cancelScan(): void {
    this.cancel?.();
    this.cancel = null;
  }
  async updateSignatures(): Promise<void> {
    this.ops.push('update-signatures');
    this.over.sig = new Date().toISOString();
  }
}

export const FAKE_STATUS: RawStatus = {
  defender: { available: true, realtime: true, tamper: true, sig: new Date().toISOString(), quick: 2, full: 4294967295 },
  av: ['Windows Defender'],
  fw: [{ name: 'Domain', on: true }, { name: 'Private', on: true }, { name: 'Public', on: true }],
  uac: { lua: 1, consent: 5, secure: 1 },
  smartscreen: '',
  secureBoot: 1,
  rdpDeny: 1,
  smb1: false,
  hotfix: { id: 'KB0000000', date: new Date().toISOString() },
  threats: [],
};
export const FAKE_DEEP: RawDeep = { procs: [], startup: [], hosts: [], proxy: { enable: 0, server: '', pac: '' }, temp: 'C:\\Users\\x\\AppData\\Local\\Temp', home: 'C:\\Users\\x' };

// -------------------------------------------------------------- service ---

const MAX_DEEP_AGE = 60_000;

export class SecurityService {
  private snap: SecuritySnapshot | null = null;
  private deepResult: DeepCheck | null = null;
  private scanState: ScanState = { kind: null, running: false, startedAt: null, finishedAt: null, target: null, result: null, ok: null, threatsFound: null };
  private choices: Partial<Record<ProtectionId, boolean>> = {};
  private loaded = false;
  private deepGen = 0;

  constructor(
    private readonly backend: SecurityBackend,
    private readonly stateFile: string,
    private readonly onScanChange: (s: ScanState) => void = () => undefined,
  ) {}

  get dryRun(): boolean {
    return this.backend.dryRun;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const o = JSON.parse(await fs.readFile(this.stateFile, 'utf8')) as { choices?: Record<string, unknown> };
      for (const k of ['realtime', 'firewall', 'smartscreen', 'uac'] as const) if (typeof o.choices?.[k] === 'boolean') this.choices[k] = o.choices[k] as boolean;
    } catch {
      /* first run */
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ choices: this.choices }, null, 2));
    await fs.rename(tmp, this.stateFile);
  }

  async snapshot(): Promise<SecuritySnapshot> {
    await this.load();
    try {
      const s = parseStatus(await this.backend.status());
      this.snap = { ...s, dryRun: this.backend.dryRun, error: null, choices: { ...this.choices } };
    } catch (e) {
      this.snap = {
        ...parseStatus(FAKE_EMPTY),
        dryRun: this.backend.dryRun,
        error: e instanceof Error ? e.message : String(e),
        choices: { ...this.choices },
      };
    }
    return this.snap;
  }

  /** Protection switches. Remembers the choice so it can be re-applied at start. */
  async setProtection(id: ProtectionId, on: boolean): Promise<SecuritySnapshot> {
    await this.load();
    await this.backend.elevated({ kind: 'protection', id, on });
    this.deepResult = null;
    this.choices[id] = on;
    await this.save();
    return this.snapshot();
  }

  async fix(id: FixId): Promise<SecuritySnapshot> {
    await this.load();
    if (id === 'proxy-off') await this.backend.proxyOff();
    else if (id === 'update-signatures') {
      // Defender can usually update as the normal user; fall back to the admin prompt.
      await this.backend.updateSignatures().catch(() => this.backend.elevated({ kind: 'fix', id }));
    } else await this.backend.elevated({ kind: 'fix', id });
    const back: Partial<Record<FixId, ProtectionId>> = { 'realtime-on': 'realtime', 'firewall-on': 'firewall', 'smartscreen-on': 'smartscreen', 'uac-default': 'uac' };
    const p = back[id];
    if (p && this.choices[p] === false) {
      delete this.choices[p];
      await this.save();
    }
    this.deepResult = null;
    return this.snapshot();
  }

  /** Settings Windows has turned back on since the user chose otherwise. */
  drift(s: SecuritySnapshot): ProtectionId[] {
    const now: Record<ProtectionId, boolean | null> = {
      realtime: s.defender.realtime,
      firewall: s.firewall.public === null ? null : Boolean(s.firewall.public && s.firewall.private && s.firewall.domain),
      smartscreen: s.smartscreen,
      uac: s.uac === null ? null : s.uac !== 'never' && s.uac !== 'off',
    };
    return (Object.keys(this.choices) as ProtectionId[]).filter((k) => now[k] !== null && now[k] !== this.choices[k]);
  }

  /**
   * At start, with "keep my choices" on: re-apply only when it won't show a
   * prompt (UAC set to never ask). Otherwise the page offers a button.
   */
  async reapply(): Promise<ProtectionId[]> {
    const s = await this.snapshot();
    const d = this.drift(s);
    if (!d.length || s.uac !== 'never') return d;
    const left: ProtectionId[] = [];
    for (const id of d) await this.backend.elevated({ kind: 'protection', id, on: this.choices[id]! }).catch(() => left.push(id));
    return left;
  }

  scan(): ScanState {
    return { ...this.scanState };
  }

  startScan(kind: 'quick' | 'full' | 'custom', target: string | null): ScanState {
    if (this.scanState.running) throw new Error('A scan is already running.');
    this.scanState = { kind, running: true, startedAt: new Date().toISOString(), finishedAt: null, target, result: null, ok: null, threatsFound: null };
    this.onScanChange(this.scan());
    void this.backend
      .scan(kind, target)
      .then(({ code, output }) => {
        const r = parseScanOutput(output, code);
        this.scanState = { ...this.scanState, running: false, finishedAt: new Date().toISOString(), result: r.message, ok: r.ok, threatsFound: r.threats };
      })
      .catch((e: unknown) => {
        this.scanState = { ...this.scanState, running: false, finishedAt: new Date().toISOString(), result: e instanceof Error ? e.message : String(e), ok: false, threatsFound: null };
      })
      .finally(() => this.onScanChange(this.scan()));
    return this.scan();
  }

  cancelScan(): ScanState {
    if (this.scanState.running) this.backend.cancelScan();
    return this.scan();
  }

  async deep(force = false): Promise<DeepCheck> {
    if (!force && this.deepResult && Date.now() - Date.parse(this.deepResult.checkedAt) < MAX_DEEP_AGE) return this.deepResult;
    const gen = ++this.deepGen;
    const [s, raw] = await Promise.all([this.snap && !force ? Promise.resolve(this.snap) : this.snapshot(), this.backend.deep().catch(() => null)]);
    const result: DeepCheck = {
      checkedAt: new Date().toISOString(),
      findings: buildFindings(s, raw),
      processesChecked: raw ? arr(raw.procs).length : 0,
      startupChecked: raw ? arr(raw.startup).length : 0,
    };
    // A newer check started meanwhile: don't let this older result replace it.
    if (gen === this.deepGen) this.deepResult = result;
    return result;
  }
}

const FAKE_EMPTY: RawStatus = { defender: null, av: [], fw: [], uac: {}, smartscreen: '', smb1: null, hotfix: null, threats: [] };
