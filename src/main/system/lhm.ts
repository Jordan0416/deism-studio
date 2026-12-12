/**
 * Fans connect on their own. Deism Studio sets up LibreHardwareMonitor (LHM)
 * by itself the first time it starts (one Windows permission prompt, because
 * LHM reads the fan chip through a kernel driver), and from then on keeps it
 * running with no prompts.
 *
 * One-time setup (elevated):
 *  1. get LHM: the copy already on the PC if it sits in its own folder, else
 *     winget (LibreHardwareMonitor.LibreHardwareMonitor), else the pinned
 *     release zip from GitHub, checked against its SHA-256;
 *  2. LHM 0.9.5 and newer use the PawnIO driver: install it if it's missing
 *     (pinned PawnIO_setup.exe, SHA-256 checked, `-install -silent`);
 *  3. copy LHM into `%ProgramFiles%\Deism Studio Fan Helper`, which only
 *     administrators can change, next to a small launcher script;
 *  4. pick a free port (8085, or the next free one up to 8099);
 *  5. register a scheduled task that runs the launcher at sign-in with highest
 *     privileges, and run it.
 *
 * The launcher (elevated, no prompt, started with `schtasks /run` whenever fans
 * aren't connected) heals whatever broke: if LHM isn't answering it closes it,
 * puts its settings back (web server on 127.0.0.1:<port>, no sign-in, hidden in
 * the tray), starts it and waits for it to answer, then writes status.json.
 *
 * Because the elevated task only runs files in that admin-only folder, a
 * program running as the user can't swap them to gain administrator rights.
 *
 * Setting names verified against LHM's source (LibreHardwareMonitor.Windows.Forms:
 * UI/MainForm.cs, Utilities/PersistentSettings.cs, Utilities/HttpServer.cs).
 * Download hashes are the ones in winget's own manifests for these versions.
 * Test mode uses DryRunLhm only: no winget, downloads, schtasks, prompts or real files.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FanHelperState } from '../../shared/types';

export const LHM_TASK = 'Deism Studio - LibreHardwareMonitor';
export const LHM_WINGET_ID = 'LibreHardwareMonitor.LibreHardwareMonitor';
export const LHM_DEFAULT_PORT = 8085;
const HELPER_FOLDER = 'Deism Studio Fan Helper';

/** Fallback download when winget isn't there or fails: exact files, checked by hash. */
export const LHM_PINNED = Object.freeze({
  version: '0.9.6',
  url: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip',
  sha256: '086D9F1B5A99E643EDC2CFAAAC16051685B551E4C5AC0B32A57C58C0E529C001',
});
export const PAWNIO_PINNED = Object.freeze({
  version: '2.2.0',
  url: 'https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe',
  sha256: '1F519A22E47187F70A1379A48CA604981C4FCF694F4E65B734AAA74A9FBA3032',
});

/** The LHM settings Deism Studio needs (everything else in the file is kept). */
export const LHM_SETTINGS: Readonly<Record<string, string>> = Object.freeze({
  runWebServerMenuItem: 'true',
  listenerIp: '127.0.0.1',
  listenerPort: String(LHM_DEFAULT_PORT),
  authenticationEnabled: 'false',
  startMinMenuItem: 'true',
  minTrayMenuItem: 'true',
  minCloseMenuItem: 'true',
});

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Read LHM's `<add key value/>` pairs (pure; tolerant of a missing or broken file). */
export function readLhmConfig(xml: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of (xml ?? '').matchAll(/<add\b([^>]*)\/?>/gi)) {
    const key = /\skey\s*=\s*"([^"]*)"/i.exec(m[1]!)?.[1];
    const value = /\svalue\s*=\s*"([^"]*)"/i.exec(m[1]!)?.[1];
    if (key !== undefined && value !== undefined) out.set(xmlUnesc(key), xmlUnesc(value));
  }
  return out;
}

/** LHM's settings file with Deism Studio's settings applied (pure). */
export function buildLhmConfig(existing: string | null, port = LHM_DEFAULT_PORT): string {
  const map = readLhmConfig(existing);
  for (const [k, v] of Object.entries(LHM_SETTINGS)) map.set(k, k === 'listenerPort' ? String(port) : v);
  // No password: LHM only listens on this PC (127.0.0.1).
  map.delete('authenticationUserName');
  map.delete('authenticationPassword');
  const rows = [...map].map(([k, v]) => `    <add key="${xmlEsc(k)}" value="${xmlEsc(v)}" />`);
  return `<?xml version="1.0" encoding="utf-8"?>\r\n<configuration>\r\n  <appSettings>\r\n${rows.join('\r\n')}\r\n  </appSettings>\r\n</configuration>\r\n`;
}

/** Does this settings file already have everything Deism Studio needs? */
export function lhmConfigReady(xml: string | null, port = LHM_DEFAULT_PORT): boolean {
  const m = readLhmConfig(xml);
  return m.get('runWebServerMenuItem') === 'true' && m.get('authenticationEnabled') !== 'true' && (m.get('listenerPort') ?? '8085') === String(port);
}

/** Deism Studio's admin-only helper folder. */
export function lhmHelperDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.ProgramFiles ?? 'C:\\Program Files', HELPER_FOLDER);
}

/** Where LHM usually lives (Deism Studio's helper copy first, then winget, Program Files, unzipped downloads). */
export function lhmSearchDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.USERPROFILE ?? os.homedir();
  const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const pf = env.ProgramFiles ?? 'C:\\Program Files';
  return [
    path.join(lhmHelperDir(env), 'LibreHardwareMonitor'),
    path.join(local, 'Microsoft', 'WinGet', 'Packages'),
    path.join(pf, 'WinGet', 'Packages'),
    path.join(pf, 'LibreHardwareMonitor'),
    path.join(local, 'Programs', 'LibreHardwareMonitor'),
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    'C:\\LibreHardwareMonitor',
  ];
}

/** Find LibreHardwareMonitor.exe up to two folders deep in the usual places. */
export function findLhm(dirs: string[] = lhmSearchDirs(), exists: (p: string) => boolean = existsSync, list: (d: string) => string[] = (d) => readdirSync(d)): string | null {
  const exe = 'LibreHardwareMonitor.exe';
  for (const d of dirs) {
    if (exists(path.join(d, exe))) return path.join(d, exe);
    let subs: string[] = [];
    try {
      subs = list(d).filter((s) => /libre|hardware|lhm/i.test(s));
    } catch {
      continue;
    }
    for (const s of subs) {
      const p = path.join(d, s, exe);
      if (exists(p)) return p;
      try {
        for (const s2 of list(path.join(d, s))) if (exists(path.join(d, s, s2, exe))) return path.join(d, s, s2, exe);
      } catch {
        /* not a folder */
      }
    }
  }
  return null;
}

const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** PowerShell that puts Deism Studio's settings into LHM's settings file ($cfg, $port). */
function configPs(): string {
  const keys = Object.entries(LHM_SETTINGS)
    .filter(([k]) => k !== 'listenerPort')
    .map(([k, v]) => `    ${psq(k)} = ${psq(v)}`)
    .join('\n');
  return `function Set-LhmConfig([string]$cfg, [int]$port) {
  $doc = New-Object Xml.XmlDocument
  if (Test-Path -LiteralPath $cfg) { try { $doc.Load($cfg) } catch { $doc = New-Object Xml.XmlDocument } }
  if (-not $doc.DocumentElement) { $null = $doc.AppendChild($doc.CreateXmlDeclaration('1.0', 'utf-8', $null)); $null = $doc.AppendChild($doc.CreateElement('configuration')) }
  $app = $doc.DocumentElement.SelectSingleNode('appSettings')
  if (-not $app) { $app = $doc.DocumentElement.AppendChild($doc.CreateElement('appSettings')) }
  $want = [ordered]@{
${keys}
    'listenerPort' = [string]$port
  }
  foreach ($k in $want.Keys) {
    $node = $app.SelectSingleNode("add[@key='$k']")
    if (-not $node) { $node = $app.AppendChild($doc.CreateElement('add')); $node.SetAttribute('key', $k) }
    $node.SetAttribute('value', $want[$k])
  }
  foreach ($k in @('authenticationUserName', 'authenticationPassword')) { $n = $app.SelectSingleNode("add[@key='$k']"); if ($n) { $null = $app.RemoveChild($n) } }
  $doc.Save($cfg)
}`;
}

/**
 * The launcher the sign-in task runs (pure). `__DEISM_PORT__` is replaced by
 * the port setup picked. ASCII only: Windows PowerShell 5.1 reads it as-is.
 */
export function lhmLauncherScript(): string {
  return `# Deism Studio fan helper: keeps LibreHardwareMonitor running with its local web server on.
# Run by the scheduled task "${LHM_TASK}". Only administrators can change this folder.
$ErrorActionPreference = 'Stop'
$port = __DEISM_PORT__
$exe = Join-Path $PSScriptRoot 'LibreHardwareMonitor\\LibreHardwareMonitor.exe'
$statusFile = Join-Path $PSScriptRoot 'status.json'
function Save-Status([bool]$ok, [string]$err) {
  try { @{ ok = $ok; error = $err; port = $port; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $statusFile -Encoding UTF8 } catch { }
}
function Test-Lhm {
  try {
    $q = [Net.WebRequest]::Create("http://127.0.0.1:$port/data.json")
    $q.Proxy = $null
    $q.Timeout = 3000
    $r = $q.GetResponse()
    $s = New-Object IO.StreamReader($r.GetResponseStream())
    $t = $s.ReadToEnd()
    $r.Close()
    return ($t -match '"Children"')
  } catch { return $false }
}
${configPs()}
try {
  if (-not (Test-Path -LiteralPath $exe)) { throw 'LibreHardwareMonitor is missing from the Deism Studio Fan Helper folder.' }
  if (Test-Lhm) { Save-Status $true ''; exit 0 }
  # Just started (for example at sign-in)? Give it time before deciding it's stuck.
  $young = Get-Process -Name 'LibreHardwareMonitor' -ErrorAction SilentlyContinue | Where-Object { $_.StartTime -gt (Get-Date).AddSeconds(-45) }
  if ($young) { for ($i = 0; $i -lt 45; $i++) { Start-Sleep -Seconds 1; if (Test-Lhm) { Save-Status $true ''; exit 0 } } }
  # Not answering: close it (it saves its settings when it exits), fix the settings, start it again.
  Get-Process -Name 'LibreHardwareMonitor' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 1500
  Set-LhmConfig ([IO.Path]::ChangeExtension($exe, '.config')) $port
  Start-Process -FilePath $exe -WorkingDirectory (Split-Path -LiteralPath $exe)
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 500; if (Test-Lhm) { Save-Status $true ''; exit 0 } }
  throw "LibreHardwareMonitor started, but its web server didn't answer on port $port."
} catch {
  Save-Status $false $_.Exception.Message
  exit 2
}
`;
}

/** The elevated one-time setup script (pure, so it can be checked in tests). */
export function lhmSetupScript(opts: { exe: string | null; user: string; preferredPort?: number }): string {
  const launcher = Buffer.from(lhmLauncherScript(), 'utf8').toString('base64');
  const first = opts.preferredPort ?? LHM_DEFAULT_PORT;
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$out = Join-Path $PSScriptRoot 'result.json'
$work = Join-Path $env:TEMP ('deism-lhm-' + [Guid]::NewGuid().ToString('N'))
function Get-Pinned([string]$url, [string]$sha, [string]$file) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
  if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sha) {
    Remove-Item -LiteralPath $file -Force
    throw "A downloaded file didn't match its known fingerprint, so it wasn't used ($url)."
  }
}
try {
  New-Item -ItemType Directory -Path $work -Force | Out-Null
  $helper = Join-Path $env:ProgramFiles ${psq(HELPER_FOLDER)}
  $dest = Join-Path $helper 'LibreHardwareMonitor'
  $how = 'existing'
  $src = $null
  $found = ${psq(opts.exe ?? '')}
  # Use the copy already on the PC only if it sits in its own folder (not loose in Downloads).
  if ($found -and (Test-Path -LiteralPath $found)) {
    $dir = Split-Path -LiteralPath $found
    if ((Split-Path -Leaf $dir) -match 'libre|hardware|lhm') { $src = $dir }
  }
  if (-not $src) {
    $wgErr = 'winget (App Installer) is not on this PC'
    $wg = (Get-Command winget.exe -ErrorAction SilentlyContinue).Source
    if ($wg) {
      try {
        & $wg install --id ${psq(LHM_WINGET_ID)} -e --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
        $roots = @((Join-Path $env:ProgramFiles 'WinGet\\Packages'), (Join-Path $env:LOCALAPPDATA 'Microsoft\\WinGet\\Packages')) | Where-Object { Test-Path -LiteralPath $_ }
        $e = Get-ChildItem -LiteralPath $roots -Filter 'LibreHardwareMonitor.exe' -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
        if ($e) { $src = Split-Path -LiteralPath $e; $how = 'winget' } else { $wgErr = 'winget did not install it' }
      } catch { $wgErr = $_.Exception.Message }
    }
    if (-not $src) {
      try {
        $zip = Join-Path $work 'lhm.zip'
        Get-Pinned ${psq(LHM_PINNED.url)} ${psq(LHM_PINNED.sha256)} $zip
        $src = Join-Path $work 'lhm'
        Expand-Archive -LiteralPath $zip -DestinationPath $src -Force
        $how = 'download'
      } catch {
        throw "LibreHardwareMonitor couldn't be installed: $wgErr, and the download from GitHub failed ($($_.Exception.Message)). Check the internet connection; Deism Studio tries again on its own."
      }
    }
  }
  $srcExe = Join-Path $src 'LibreHardwareMonitor.exe'
  if (-not (Test-Path -LiteralPath $srcExe)) { throw 'LibreHardwareMonitor.exe was not found after installing.' }

  # LHM 0.9.5 and newer read the hardware through the PawnIO driver.
  $ver = [Version]'0.0'
  try { $ver = [Version](((Get-Item -LiteralPath $srcExe).VersionInfo.FileVersion -replace '[^0-9.]', '')) } catch { }
  $hasPawn = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO') -or [bool](Get-Service -Name 'PawnIO' -ErrorAction SilentlyContinue)
  $pawn = 'not needed'
  if ($hasPawn) { $pawn = 'present' }
  elseif ($ver -ge [Version]'0.9.5' -or $ver -eq [Version]'0.0') {
    $pe = Join-Path $work 'PawnIO_setup.exe'
    Get-Pinned ${psq(PAWNIO_PINNED.url)} ${psq(PAWNIO_PINNED.sha256)} $pe
    $p = Start-Process -FilePath $pe -ArgumentList '-install', '-silent' -Wait -PassThru
    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "PawnIO, the driver LibreHardwareMonitor uses, didn't install (code $($p.ExitCode))." }
    $pawn = 'installed'
  }

  # Close every copy of LHM (it saves its settings when it exits), then copy it into the helper folder.
  Get-Process -Name 'LibreHardwareMonitor' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 1500
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  if ((Resolve-Path -LiteralPath $src).Path.TrimEnd('\\') -ne (Resolve-Path -LiteralPath $dest).Path.TrimEnd('\\')) {
    Copy-Item -Path (Join-Path $src '*') -Destination $dest -Recurse -Force
  }

  # A free port: 8085 unless another program already listens there.
  $port = 0
  foreach ($p in ${first}..8099) {
    if (-not (Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue)) { $port = $p; break }
  }
  if (-not $port) { throw 'Ports 8085 to 8099 are all in use by other programs.' }

  $launch = Join-Path $helper 'launch.ps1'
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${launcher}')).Replace('__DEISM_PORT__', [string]$port)
  [IO.File]::WriteAllText($launch, $text, (New-Object Text.UTF8Encoding $true))
  Remove-Item -LiteralPath (Join-Path $helper 'status.json') -Force -ErrorAction SilentlyContinue

  $user = ${psq(opts.user)}
  $ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  $action = New-ScheduledTaskAction -Execute $ps -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $launch + '"') -WorkingDirectory $helper
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName ${psq(LHM_TASK)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Keeps LibreHardwareMonitor running hidden in the tray so Deism Studio can read and set fan speeds. Set up by Deism Studio.' -Force | Out-Null
  Start-ScheduledTask -TaskName ${psq(LHM_TASK)}
  @{ ok = $true; port = $port; how = $how; pawnio = $pawn; version = [string]$ver } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 0
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 2
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
`;
}

/** What the launcher wrote after its last run. */
export interface LaunchStatus {
  ok: boolean;
  error: string;
  port: number | null;
  at: string | null;
}

export function parseLaunchStatus(text: string | null): LaunchStatus | null {
  if (!text) return null;
  try {
    const o = JSON.parse(text.replace(/^\ufeff/, '')) as Record<string, unknown>;
    const port = Number(o.port);
    return {
      ok: o.ok === true,
      error: typeof o.error === 'string' ? o.error.slice(0, 300) : '',
      port: Number.isInteger(port) && port > 1024 && port < 65536 ? port : null,
      at: typeof o.at === 'string' ? o.at : null,
    };
  } catch {
    return null;
  }
}

export interface LhmBackend {
  readonly dryRun: boolean;
  locate(): string | null;
  taskExists(): Promise<boolean>;
  /** Run the sign-in task now (no prompt). */
  startTask(): Promise<boolean>;
  /** The one-time elevated setup. Throws with a readable message. */
  setup(exe: string | null): Promise<{ port: number | null }>;
  /** The launcher's last report, if any. */
  launchStatus(): LaunchStatus | null;
}

const run = (file: string, args: string[], timeout = 15_000) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, encoding: 'utf8' }, (err, out) =>
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, out: String(out ?? '') }),
    );
  });

export class RealLhm implements LhmBackend {
  readonly dryRun = false;

  constructor(private readonly elevate: (script: string, timeoutMs: number) => Promise<unknown>) {}

  locate(): string | null {
    return findLhm();
  }

  async taskExists(): Promise<boolean> {
    return (await run('schtasks.exe', ['/query', '/tn', LHM_TASK])).code === 0;
  }

  async startTask(): Promise<boolean> {
    return (await run('schtasks.exe', ['/run', '/tn', LHM_TASK])).code === 0;
  }

  launchStatus(): LaunchStatus | null {
    try {
      return parseLaunchStatus(readFileSync(path.join(lhmHelperDir(), 'status.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  async setup(exe: string | null): Promise<{ port: number | null }> {
    const user = `${process.env.USERDOMAIN ?? os.hostname()}\\${process.env.USERNAME ?? os.userInfo().username}`;
    // Installing can take a few minutes on a slow connection.
    const r = (await this.elevate(lhmSetupScript({ exe, user }), 10 * 60_000)) as { port?: unknown } | undefined;
    const port = Number(r?.port);
    return { port: Number.isInteger(port) && port > 1024 && port < 65536 ? port : null };
  }
}

/** Test mode: remembers what would have happened; never touches the PC. */
export class DryRunLhm implements LhmBackend {
  readonly dryRun = true;
  installed: boolean;
  task = false;
  log: string[] = [];
  /** What the next setup does: succeed, or fail like a cancelled prompt / no internet. */
  nextSetup: 'ok' | 'cancel' | 'offline' = 'ok';
  setupPort: number | null = null;
  status: LaunchStatus | null = null;
  /** Called when the pretend LHM "starts" (tests can start a fake web server here). */
  onStart: (() => void) | null = null;

  constructor(opts: { installed?: boolean } = {}) {
    this.installed = opts.installed ?? false;
  }

  locate(): string | null {
    return this.installed ? 'C:\\Fake\\LibreHardwareMonitor\\LibreHardwareMonitor.exe' : null;
  }

  async taskExists(): Promise<boolean> {
    return this.task;
  }

  async startTask(): Promise<boolean> {
    this.log.push('start-task');
    if (!this.task) return false;
    this.onStart?.();
    return true;
  }

  launchStatus(): LaunchStatus | null {
    return this.status;
  }

  async setup(exe: string | null): Promise<{ port: number | null }> {
    this.log.push(exe ? 'setup' : 'install+setup');
    if (this.nextSetup === 'cancel') throw new Error('You cancelled the Windows permission prompt, so nothing was changed.');
    if (this.nextSetup === 'offline') throw new Error("LibreHardwareMonitor couldn't be installed: the download from GitHub failed. Check the internet connection; Deism Studio tries again on its own.");
    this.installed = true;
    this.task = true;
    this.onStart?.();
    return { port: this.setupPort };
  }
}

export interface LhmManagerOptions {
  /** Shortest gap between two task runs (default 1 minute; 10× that after 3 runs that didn't connect). */
  minKickGapMs?: number;
  /** Set up on its own when fans aren't connected and the task is missing or broken. */
  auto?: boolean;
  /** Shortest gap between two automatic setups that failed for a reason other than "No" (default 10 minutes). */
  autoRetryGapMs?: number;
  /** Where the chosen port is remembered. */
  stateFile?: string;
  onChange?: (s: FanHelperState) => void;
}

const MAX_AUTO_PER_RUN = 3;

/**
 * Keeps LHM available: runs the sign-in task when fans aren't connected, and
 * sets everything up on its own (or on a click) when the task is missing or
 * the launcher can't fix things by itself.
 */
export class LhmManager {
  private lastKick = 0;
  private kicksWithoutConnect = 0;
  private armed = false;
  private autoTries = 0;
  private lastAutoAt = 0;
  private declined = false;
  private state: FanHelperState;

  constructor(
    private readonly backend: LhmBackend,
    private readonly opts: LhmManagerOptions = {},
  ) {
    this.state = { installed: false, autoStart: false, phase: 'idle', error: null, dryRun: backend.dryRun, auto: false, port: LHM_DEFAULT_PORT };
  }

  /** Read the remembered port. */
  async load(): Promise<void> {
    if (!this.opts.stateFile) return;
    try {
      const o = JSON.parse(await fs.readFile(this.opts.stateFile, 'utf8')) as { port?: unknown };
      const p = Number(o.port);
      if (Number.isInteger(p) && p > 1024 && p < 65536) this.state.port = p;
    } catch {
      /* first run */
    }
  }

  port(): number {
    return this.state.port;
  }

  private set(patch: Partial<FanHelperState>): void {
    const before = JSON.stringify(this.state);
    this.state = { ...this.state, ...patch };
    if (JSON.stringify(this.state) !== before) this.opts.onChange?.(this.status());
  }

  private async savePort(port: number): Promise<void> {
    this.set({ port });
    const f = this.opts.stateFile;
    if (!f) return;
    await fs.mkdir(path.dirname(f), { recursive: true }).catch(() => undefined);
    await fs.writeFile(f, JSON.stringify({ port }, null, 2)).catch(() => undefined);
  }

  async refresh(): Promise<FanHelperState> {
    const autoStart = await this.backend.taskExists().catch(() => false);
    const st = this.backend.launchStatus();
    if (st?.port && st.port !== this.state.port) await this.savePort(st.port);
    this.set({ installed: this.backend.locate() !== null || autoStart, autoStart });
    return this.status();
  }

  status(): FanHelperState {
    return { ...this.state };
  }

  /**
   * The app window is up: automatic setup may now ask Windows for permission.
   * (Asking before the window shows would be a prompt with no context.)
   */
  arm(): void {
    this.armed = true;
  }

  /** Fans aren't connected: run the task (it fixes and starts LHM), or set up if there's no task. */
  async kick(): Promise<boolean> {
    const base = this.opts.minKickGapMs ?? 60_000;
    const gap = this.kicksWithoutConnect >= 3 ? base * 10 : base;
    if (this.state.phase === 'setting-up') return false;
    if (Date.now() - this.lastKick < gap) return false;
    this.lastKick = Date.now();
    if (!(await this.backend.taskExists().catch(() => false))) {
      this.set({ autoStart: false });
      void this.autoSetup();
      return false;
    }
    this.set({ autoStart: true, installed: true });
    // The launcher checks whether LHM answers, and restarts it with fixed settings if not.
    this.kicksWithoutConnect++;
    this.set({ phase: 'starting' });
    const ok = await this.backend.startTask().catch(() => false);
    setTimeout(() => {
      if (this.state.phase === 'starting') this.set({ phase: 'idle' });
    }, 60_000).unref?.();
    if (this.kicksWithoutConnect >= 3 || !ok) {
      // The launcher couldn't fix it on its own (for example LHM was deleted): set up again.
      const st = this.backend.launchStatus();
      if (!ok || (st && !st.ok)) {
        if (st?.error) this.set({ error: st.error });
        void this.autoSetup();
      }
    }
    return ok;
  }

  /** Set up without a click: once the window is up, at most 3 times a run, never again this run after "No". */
  async autoSetup(): Promise<boolean> {
    if (!this.opts.auto || !this.armed || this.declined) return false;
    if (this.state.phase === 'setting-up' || this.autoTries >= MAX_AUTO_PER_RUN) return false;
    if (this.autoTries > 0 && Date.now() - this.lastAutoAt < (this.opts.autoRetryGapMs ?? 10 * 60_000)) return false;
    this.autoTries++;
    this.lastAutoAt = Date.now();
    try {
      await this.setup(true);
      return true;
    } catch (e) {
      if (/cancel/i.test(e instanceof Error ? e.message : String(e))) this.declined = true;
      return false;
    }
  }

  /** The setup: one Windows permission prompt. `auto` = started by Deism Studio, not a click. */
  async setup(auto = false): Promise<FanHelperState> {
    if (this.state.phase === 'setting-up') throw new Error('Fan setup is already running.');
    const exe = this.backend.locate();
    this.set({ phase: 'setting-up', error: null, auto });
    try {
      const r = await this.backend.setup(exe);
      if (r.port) await this.savePort(r.port);
      this.lastKick = Date.now();
      this.kicksWithoutConnect = 0;
      this.set({ phase: 'starting', installed: true, autoStart: true });
      setTimeout(() => {
        if (this.state.phase === 'starting') this.set({ phase: 'idle' });
      }, 60_000).unref?.();
    } catch (e) {
      this.set({ phase: 'idle', error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
    return this.status();
  }

  /** Connected: nothing is in progress any more. */
  connected(): void {
    this.kicksWithoutConnect = 0;
    if (this.state.phase !== 'setting-up') this.set({ phase: 'idle', error: null, installed: true });
  }
}
