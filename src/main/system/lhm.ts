/**
 * Fans connect on their own: Deism Studio sets up LibreHardwareMonitor (LHM)
 * once, after one explicit click and one Windows permission prompt, and from
 * then on starts it silently whenever fans aren't connected.
 *
 * One-time setup (elevated, because LHM itself requires administrator):
 *  1. install LHM with winget if it isn't on the PC (package
 *     LibreHardwareMonitor.LibreHardwareMonitor, a portable zip; winget also
 *     installs its PawnIO driver dependency);
 *  2. close LHM if it runs (it rewrites its settings file when it exits);
 *  3. write its settings file (`<exe name>.config`, `<configuration><appSettings>
 *     <add key value/>`): web server on at 127.0.0.1:8085 without a password,
 *     start minimised to the tray;
 *  4. register a scheduled task that starts LHM at sign-in with highest
 *     privileges, and run it.
 * Afterwards `schtasks /run` starts that task without any prompt.
 *
 * Setting names verified against LHM's source (LibreHardwareMonitor.Windows.Forms:
 * UI/MainForm.cs, Utilities/PersistentSettings.cs, Utilities/HttpServer.cs).
 * Test mode uses DryRunLhm only: no winget, schtasks, prompts or real files.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FanHelperState } from '../../shared/types';

export const LHM_TASK = 'Deism Studio - LibreHardwareMonitor';
export const LHM_WINGET_ID = 'LibreHardwareMonitor.LibreHardwareMonitor';

/** The LHM settings Deism Studio needs (everything else in the file is kept). */
export const LHM_SETTINGS: Readonly<Record<string, string>> = Object.freeze({
  runWebServerMenuItem: 'true',
  listenerIp: '127.0.0.1',
  listenerPort: '8085',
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
export function buildLhmConfig(existing: string | null, port = 8085): string {
  const map = readLhmConfig(existing);
  for (const [k, v] of Object.entries(LHM_SETTINGS)) map.set(k, k === 'listenerPort' ? String(port) : v);
  // No password: LHM only listens on this PC (127.0.0.1).
  map.delete('authenticationUserName');
  map.delete('authenticationPassword');
  const rows = [...map].map(([k, v]) => `    <add key="${xmlEsc(k)}" value="${xmlEsc(v)}" />`);
  return `<?xml version="1.0" encoding="utf-8"?>\r\n<configuration>\r\n  <appSettings>\r\n${rows.join('\r\n')}\r\n  </appSettings>\r\n</configuration>\r\n`;
}

/** Does this settings file already have everything Deism Studio needs? */
export function lhmConfigReady(xml: string | null, port = 8085): boolean {
  const m = readLhmConfig(xml);
  return m.get('runWebServerMenuItem') === 'true' && m.get('authenticationEnabled') !== 'true' && (m.get('listenerPort') ?? '8085') === String(port);
}

/** Where LHM usually lives (winget per-user and machine installs, Program Files, unzipped downloads). */
export function lhmSearchDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.USERPROFILE ?? os.homedir();
  const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const pf = env.ProgramFiles ?? 'C:\\Program Files';
  return [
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

/** The elevated one-time setup script (pure, so it can be checked in tests). */
export function lhmSetupScript(opts: { exe: string | null; user: string; port: number }): string {
  const keys = Object.entries(LHM_SETTINGS)
    .map(([k, v]) => `  ${psq(k)} = ${psq(k === 'listenerPort' ? String(opts.port) : v)}`)
    .join('\n');
  return `$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'result.json'
try {
  $exe = ${psq(opts.exe ?? '')}
  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
    $wg = (Get-Command winget.exe -ErrorAction SilentlyContinue).Source
    if (-not $wg) { throw 'winget (App Installer) is not available on this PC, so LibreHardwareMonitor could not be installed automatically.' }
    & $wg install --id ${psq(LHM_WINGET_ID)} -e --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
    $roots = @((Join-Path $env:ProgramFiles 'WinGet\\Packages'), (Join-Path $env:LOCALAPPDATA 'Microsoft\\WinGet\\Packages')) | Where-Object { Test-Path -LiteralPath $_ }
    $exe = Get-ChildItem -LiteralPath $roots -Filter 'LibreHardwareMonitor.exe' -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    if (-not $exe) { throw 'LibreHardwareMonitor did not install. Check your internet connection and try again.' }
  }
  # LHM saves its settings when it exits, so close it before editing them.
  Get-Process -Name 'LibreHardwareMonitor' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 800
  $cfg = [IO.Path]::ChangeExtension($exe, '.config')
  $doc = New-Object Xml.XmlDocument
  if (Test-Path -LiteralPath $cfg) { try { $doc.Load($cfg) } catch { $doc = New-Object Xml.XmlDocument } }
  if (-not $doc.DocumentElement) { $null = $doc.AppendChild($doc.CreateXmlDeclaration('1.0', 'utf-8', $null)); $null = $doc.AppendChild($doc.CreateElement('configuration')) }
  $app = $doc.DocumentElement.SelectSingleNode('appSettings')
  if (-not $app) { $app = $doc.DocumentElement.AppendChild($doc.CreateElement('appSettings')) }
  $want = [ordered]@{
${keys}
  }
  foreach ($k in $want.Keys) {
    $node = $app.SelectSingleNode("add[@key='$k']")
    if (-not $node) { $node = $app.AppendChild($doc.CreateElement('add')); $node.SetAttribute('key', $k) }
    $node.SetAttribute('value', $want[$k])
  }
  foreach ($k in @('authenticationUserName', 'authenticationPassword')) { $n = $app.SelectSingleNode("add[@key='$k']"); if ($n) { $null = $app.RemoveChild($n) } }
  $doc.Save($cfg)
  $user = ${psq(opts.user)}
  $action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory (Split-Path -LiteralPath $exe)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName ${psq(LHM_TASK)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Starts LibreHardwareMonitor hidden in the tray so Deism Studio can read and set fan speeds. Set up by Deism Studio.' -Force | Out-Null
  Start-ScheduledTask -TaskName ${psq(LHM_TASK)}
  '{"ok":true}' | Set-Content -LiteralPath $out -Encoding UTF8
  exit 0
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 2
}
`;
}

export interface LhmBackend {
  readonly dryRun: boolean;
  locate(): string | null;
  taskExists(): Promise<boolean>;
  /** Start the sign-in task now (no prompt). */
  startTask(): Promise<boolean>;
  running(): Promise<boolean>;
  /** The one-time elevated setup. Throws with a readable message. */
  setup(exe: string | null): Promise<void>;
}

const run = (file: string, args: string[], timeout = 15_000) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, encoding: 'utf8' }, (err, out) =>
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, out: String(out ?? '') }),
    );
  });

export class RealLhm implements LhmBackend {
  readonly dryRun = false;

  constructor(
    private readonly elevate: (script: string, timeoutMs: number) => Promise<void>,
    private readonly port = 8085,
  ) {}

  locate(): string | null {
    return findLhm();
  }

  async taskExists(): Promise<boolean> {
    return (await run('schtasks.exe', ['/query', '/tn', LHM_TASK])).code === 0;
  }

  async startTask(): Promise<boolean> {
    return (await run('schtasks.exe', ['/run', '/tn', LHM_TASK])).code === 0;
  }

  async running(): Promise<boolean> {
    const r = await run('tasklist.exe', ['/fi', 'IMAGENAME eq LibreHardwareMonitor.exe', '/fo', 'csv', '/nh']);
    return /librehardwaremonitor\.exe/i.test(r.out);
  }

  async setup(exe: string | null): Promise<void> {
    const user = `${process.env.USERDOMAIN ?? os.hostname()}\\${process.env.USERNAME ?? os.userInfo().username}`;
    // Installing can take a few minutes on a slow connection.
    await this.elevate(lhmSetupScript({ exe, user, port: this.port }), 10 * 60_000);
  }
}

/** Test mode: remembers what would have happened; never touches the PC. */
export class DryRunLhm implements LhmBackend {
  readonly dryRun = true;
  installed: boolean;
  task = false;
  isRunning = false;
  log: string[] = [];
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
    this.isRunning = true;
    this.onStart?.();
    return true;
  }

  async running(): Promise<boolean> {
    return this.isRunning;
  }

  async setup(exe: string | null): Promise<void> {
    this.log.push(exe ? 'setup' : 'install+setup');
    this.installed = true;
    this.task = true;
    this.isRunning = true;
    this.onStart?.();
  }
}

/**
 * Keeps LHM available: starts the sign-in task when fans aren't connected
 * (at most once a minute), and runs the one-time setup on request.
 */
export class LhmManager {
  private lastKick = 0;
  private state: FanHelperState;

  constructor(
    private readonly backend: LhmBackend,
    private readonly opts: { minKickGapMs?: number } = {},
  ) {
    this.state = { installed: false, autoStart: false, phase: 'idle', error: null, dryRun: backend.dryRun };
  }

  async refresh(): Promise<FanHelperState> {
    const [autoStart] = await Promise.all([this.backend.taskExists().catch(() => false)]);
    this.state = { ...this.state, installed: this.backend.locate() !== null || autoStart, autoStart };
    return this.status();
  }

  status(): FanHelperState {
    return { ...this.state };
  }

  /** Fans aren't connected: start LHM through its task if it's set up and not running. */
  async kick(): Promise<boolean> {
    const gap = this.opts.minKickGapMs ?? 60_000;
    if (this.state.phase !== 'idle' && this.state.phase !== 'starting') return false;
    if (Date.now() - this.lastKick < gap) return false;
    this.lastKick = Date.now();
    if (!(await this.backend.taskExists().catch(() => false))) {
      this.state = { ...this.state, autoStart: false };
      return false;
    }
    this.state = { ...this.state, autoStart: true, installed: true };
    if (await this.backend.running().catch(() => false)) return false;
    this.state = { ...this.state, phase: 'starting' };
    const ok = await this.backend.startTask().catch(() => false);
    setTimeout(() => {
      if (this.state.phase === 'starting') this.state = { ...this.state, phase: 'idle' };
    }, 20_000).unref?.();
    return ok;
  }

  /** The one-time setup (needs the user's click and one Windows permission prompt). */
  async setup(): Promise<FanHelperState> {
    if (this.state.phase === 'setting-up') throw new Error('Fan setup is already running.');
    const exe = this.backend.locate();
    this.state = { ...this.state, phase: 'setting-up', error: null };
    try {
      await this.backend.setup(exe);
      this.state = { ...this.state, phase: 'starting', installed: true, autoStart: true };
      this.lastKick = Date.now();
      setTimeout(() => {
        if (this.state.phase === 'starting') this.state = { ...this.state, phase: 'idle' };
      }, 30_000).unref?.();
    } catch (e) {
      this.state = { ...this.state, phase: 'idle', error: e instanceof Error ? e.message : String(e) };
      throw e;
    }
    return this.status();
  }

  /** Connected again: nothing is in progress any more. */
  connected(): void {
    if (this.state.phase === 'starting') this.state = { ...this.state, phase: 'idle', error: null };
  }
}
