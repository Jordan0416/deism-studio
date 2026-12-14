/**
 * Clean & optimize: junk-file cleanup, startup apps, drive space, live usage.
 *
 * Safety rules for cleanup:
 *  - Only fixed, known cache/temp locations; the renderer sends category ids,
 *    never paths. Every path is checked to be inside its category root.
 *  - Links and junctions are never followed or deleted.
 *  - Temp folders keep anything changed in the last 24 hours (installers and
 *    running apps use them). Files in use are skipped, not forced.
 *  - Browser cleanup removes caches only: never cookies, history, passwords.
 *  - Admin-only locations run a fixed script through the Windows prompt.
 *  - Test mode: either everything is redirected into a fixture folder, or
 *    cleaning is simulated (counted, nothing deleted).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CleanCategory, CleanResult, OptimizeSnapshot, StartupItem, UsageSample } from '../../shared/types';
import { runElevatedScript } from '../security/security';

const DAY = 86_400_000;

export interface CategoryDef {
  id: string;
  title: string;
  detail: string;
  admin: boolean;
  safe: boolean;
  /** Absolute folders. */
  roots: string[];
  /** Only files older than this are removed. */
  minAgeMs: number;
  /** Only remove files whose name matches (default: all). */
  match?: RegExp;
  /** Only descend into sub-folders with these names (e.g. browser cache folders inside profiles). */
  subdirs?: string[];
  /** Folder names at the top of a root to leave alone. */
  keep?: string[];
}

function browserCacheRoots(local: string, roaming: string): string[] {
  const out: string[] = [];
  for (const base of [
    path.join(local, 'Google', 'Chrome', 'User Data'),
    path.join(local, 'Microsoft', 'Edge', 'User Data'),
    path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    path.join(local, 'Vivaldi', 'User Data'),
    path.join(roaming, 'Opera Software', 'Opera GX Stable'),
    path.join(roaming, 'Opera Software', 'Opera Stable'),
  ])
    out.push(base);
  out.push(path.join(local, 'Mozilla', 'Firefox', 'Profiles'));
  return out;
}

/** The categories for this PC. `remap` redirects every root into a fixture folder (tests). */
export function defaultCategories(env: NodeJS.ProcessEnv = process.env, remap: string | null = null): CategoryDef[] {
  const local = env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const roaming = env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const win = env.SystemRoot ?? 'C:\\Windows';
  const pd = env.ProgramData ?? 'C:\\ProgramData';
  const temp = env.TEMP ?? os.tmpdir();
  const defs: CategoryDef[] = [
    { id: 'user-temp', title: 'Temporary files', detail: 'Your temp folder. Files from the last 24 hours are kept.', admin: false, safe: true, roots: [temp], minAgeMs: DAY, keep: ['deism-studio'] },
    { id: 'browser-cache', title: 'Browser caches', detail: 'Chrome, Edge, Brave, Vivaldi, Opera and Firefox caches. Cookies, history, logins and passwords are never touched.', admin: false, safe: true, roots: browserCacheRoots(local, roaming), minAgeMs: 0, subdirs: ['Cache', 'Code Cache', 'GPUCache', 'cache2', 'Service Worker\\CacheStorage'] },
    { id: 'app-cache', title: 'App caches', detail: 'Discord, Spotify, Steam web and Microsoft Teams caches. They rebuild on their own.', admin: false, safe: true, roots: [path.join(roaming, 'discord', 'Cache'), path.join(roaming, 'discord', 'Code Cache'), path.join(roaming, 'discord', 'GPUCache'), path.join(local, 'Spotify', 'Data'), path.join(local, 'Steam', 'htmlcache'), path.join(roaming, 'Microsoft', 'Teams', 'Cache')], minAgeMs: 0 },
    { id: 'crash-dumps', title: 'Crash dumps & error reports', detail: 'Memory dumps and Windows Error Reporting files left by crashed apps.', admin: false, safe: true, roots: [path.join(local, 'CrashDumps'), path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportArchive'), path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportQueue')], minAgeMs: 0 },
    { id: 'thumbnails', title: 'Thumbnail cache', detail: 'Explorer picture previews. Rebuilt as you browse folders; files in use are skipped.', admin: false, safe: false, roots: [path.join(local, 'Microsoft', 'Windows', 'Explorer')], minAgeMs: 0, match: /^thumbcache_.*\.db$/i },
    { id: 'shader-cache', title: 'GPU shader caches', detail: 'DirectX, NVIDIA and AMD shader caches. Games rebuild them, so the first launch after cleaning can stutter. Best after a driver update.', admin: false, safe: false, roots: [path.join(local, 'D3DSCache'), path.join(local, 'NVIDIA', 'DXCache'), path.join(local, 'NVIDIA', 'GLCache'), path.join(`${local}Low`, 'NVIDIA', 'PerDriverVersion', 'DXCache'), path.join(local, 'AMD', 'DxCache'), path.join(local, 'AMD', 'DxcCache'), path.join(local, 'AMD', 'GLCache'), path.join(local, 'AMD', 'VkCache')], minAgeMs: 0 },
    { id: 'recycle-bin', title: 'Recycle Bin', detail: 'Permanently deletes what is in the Recycle Bin.', admin: false, safe: false, roots: [], minAgeMs: 0 },
    { id: 'windows-temp', title: 'Windows temp files', detail: 'C:\\Windows\\Temp. Files from the last 24 hours are kept.', admin: true, safe: false, roots: [path.join(win, 'Temp')], minAgeMs: DAY },
    { id: 'update-cache', title: 'Windows Update downloads', detail: 'Already-installed update files. Windows downloads again anything it still needs.', admin: true, safe: false, roots: [path.join(win, 'SoftwareDistribution', 'Download')], minAgeMs: 0 },
    { id: 'system-reports', title: 'System error reports', detail: 'Windows Error Reporting files kept for all users.', admin: true, safe: false, roots: [path.join(pd, 'Microsoft', 'Windows', 'WER', 'ReportArchive'), path.join(pd, 'Microsoft', 'Windows', 'WER', 'ReportQueue')], minAgeMs: 0 },
  ];
  if (remap) {
    for (const d of defs) d.roots = (d.id === 'recycle-bin' ? [''] : d.roots).map((_r, i) => path.join(remap, d.id, String(i)));
  }
  return defs;
}

function inside(root: string, p: string): boolean {
  const r = path.resolve(root).toLowerCase();
  const q = path.resolve(p).toLowerCase();
  return q === r || q.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

interface WalkStats {
  /** The root exists but could not be listed (e.g. needs admin). */
  unreadable?: boolean;
  bytes: number;
  files: number;
  removed: number;
  freed: number;
  skipped: number;
}

/**
 * Walk a category root. With `remove`, delete eligible files (and folders
 * left empty), otherwise only measure. Never follows links.
 */
async function walk(def: CategoryDef, root: string, remove: boolean, now: number, budget: { entries: number; until: number; stop?: () => boolean }): Promise<WalkStats> {
  const st: WalkStats = { bytes: 0, files: 0, removed: 0, freed: 0, skipped: 0 };
  const rootStat = await fs.lstat(root).catch(() => null);
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return st;
  try {
    await fs.readdir(root);
  } catch {
    return { ...st, unreadable: true };
  }

  const visit = async (dir: string, depth: number, eligible: boolean): Promise<boolean> => {
    if (depth > 24 || budget.entries <= 0 || Date.now() > budget.until || budget.stop?.()) return false;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let empty = true;
    for (const e of entries) {
      if (budget.stop?.()) return false;
      budget.entries--;
      const p = path.join(dir, e.name);
      if (!inside(root, p)) {
        empty = false;
        continue;
      }
      if (e.isSymbolicLink()) {
        empty = false;
        continue;
      }
      if (depth === 0 && def.keep?.some((k) => k.toLowerCase() === e.name.toLowerCase())) {
        empty = false;
        continue;
      }
      if (e.isDirectory()) {
        // Browser profiles: only files inside the cache sub-folders are eligible.
        const childEligible = eligible || (def.subdirs?.some((s) => p.toLowerCase().endsWith(`\\${s.toLowerCase()}`)) ?? false);
        const childEmpty = await visit(p, depth + 1, childEligible);
        // Remove folders emptied by cleaning, but never a cache folder itself.
        if (childEmpty && remove && eligible) await fs.rmdir(p).catch(() => (empty = false));
        else empty = false;
        continue;
      }      if (!e.isFile()) {
        empty = false;
        continue;
      }
      const ok = eligible && (!def.match || def.match.test(e.name));
      if (!ok) {
        empty = false;
        continue;
      }
      const s = await fs.lstat(p).catch(() => null);
      if (!s) continue;
      if (now - s.mtimeMs < def.minAgeMs) {
        empty = false;
        continue;
      }
      st.bytes += s.size;
      st.files++;
      if (remove) {
        try {
          await fs.unlink(p);
          st.removed++;
          st.freed += s.size;
        } catch {
          st.skipped++;
          empty = false;
        }
      } else empty = false;
    }
    return empty;
  };
  await visit(root, 0, !def.subdirs);
  return st;
}

function ps(script: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (_e, out) => resolve(String(out ?? '')));
  });
}

const RECYCLE_SIZE = `$ErrorActionPreference='SilentlyContinue'; $b=(New-Object -ComObject Shell.Application).Namespace(10); $items=@($b.Items()); $sum=($items | Measure-Object -Property Size -Sum).Sum; 'DSJSON ' + (@{ bytes = [double]$sum; files = $items.Count } | ConvertTo-Json -Compress)`;

const ADMIN_CLEAN = (ids: string[]) => `$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'result.json'
try {
  $cut = (Get-Date).AddDays(-1)
  $freed = 0
  # Walks folders itself: Windows PowerShell's recursive listing goes into folder links (junctions), which
  # anyone can make in Windows\\Temp, so a link could point this admin cleanup at any folder.
  function Remove-Old($dir, $cutoff) {
    if (-not (Test-Path -LiteralPath $dir)) { return }
    $top = Get-Item -LiteralPath $dir -Force
    if ($top.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
    $root = $top.FullName.TrimEnd('\\') + '\\'
    $todo = New-Object System.Collections.Stack
    $todo.Push($top.FullName)
    while ($todo.Count -gt 0) {
      $d = $todo.Pop()
      $di = Get-Item -LiteralPath $d -Force -ErrorAction SilentlyContinue
      if (-not $di -or ($di.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
      foreach ($e in @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)) {
        if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if (-not $e.FullName.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ($e.PSIsContainer) { $todo.Push($e.FullName); continue }
        if ($e.LastWriteTime -lt $cutoff) {
          $len = $e.Length
          try { Remove-Item -LiteralPath $e.FullName -Force -ErrorAction Stop; $script:freed += $len } catch {}
        }
      }
    }
  }
${ids.includes('windows-temp') ? "  Remove-Old (Join-Path $env:SystemRoot 'Temp') $cut\n" : ''}${ids.includes('update-cache') ? "  Remove-Old (Join-Path $env:SystemRoot 'SoftwareDistribution\\Download') (Get-Date)\n" : ''}${ids.includes('system-reports') ? "  Remove-Old (Join-Path $env:ProgramData 'Microsoft\\Windows\\WER\\ReportArchive') (Get-Date)\n  Remove-Old (Join-Path $env:ProgramData 'Microsoft\\Windows\\WER\\ReportQueue') (Get-Date)\n" : ''}  @{ ok = $true; freed = $freed } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 0
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress | Set-Content -LiteralPath $out -Encoding UTF8
  exit 2
}
`;
export const adminCleanScript = ADMIN_CLEAN;

// --------------------------------------------------------------- startup ---

const STARTUP_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Approved($key) { $h = @{}; $p = Get-ItemProperty $key; if ($p) { $p.PSObject.Properties | Where-Object { $_.Name -notin @('PSPath','PSParentPath','PSChildName','PSDrive','PSProvider') } | ForEach-Object { $h[$_.Name] = [int]($_.Value[0]) } }; $h }
$out = @()
$sa = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
foreach ($r in @(@('HKCU','user-run'), @('HKLM','machine-run'))) {
  $ap = Approved ("$($r[0]):\$sa\Run")
  $p = Get-ItemProperty "$($r[0]):\Software\Microsoft\Windows\CurrentVersion\Run"
  if ($p) { $p.PSObject.Properties | Where-Object { $_.Name -notin @('PSPath','PSParentPath','PSChildName','PSDrive','PSProvider') } | ForEach-Object { $out += [ordered]@{ name = $_.Name; cmd = [string]$_.Value; loc = $r[1]; state = $(if ($ap.ContainsKey($_.Name)) { $ap[$_.Name] } else { 2 }) } } }
}
$ap = Approved ("HKCU:\$sa\StartupFolder")
Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('Startup')) -File | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { $out += [ordered]@{ name = $_.Name; cmd = $_.FullName; loc = 'user-folder'; state = $(if ($ap.ContainsKey($_.Name)) { $ap[$_.Name] } else { 2 }) } }
$ap = Approved ("HKLM:\$sa\StartupFolder")
Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('CommonStartup')) -File | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { $out += [ordered]@{ name = $_.Name; cmd = $_.FullName; loc = 'machine-folder'; state = $(if ($ap.ContainsKey($_.Name)) { $ap[$_.Name] } else { 2 }) } }
$d = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [ordered]@{ letter = [string]$_.DeviceID; label = [string]$_.VolumeName; size = [double]$_.Size; free = [double]$_.FreeSpace } })
'DSJSON ' + (@{ startup = @($out); drives = $d } | ConvertTo-Json -Depth 4 -Compress)
`;

export function startupId(loc: string, name: string): string {
  return `${loc}:${createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 16)}`;
}

export function parseStartup(json: string): { startup: StartupItem[]; drives: OptimizeSnapshot['drives'] } {
  const o = JSON.parse(json) as { startup?: unknown; drives?: unknown };
  const list = (Array.isArray(o.startup) ? o.startup : o.startup ? [o.startup] : []) as { name: string; cmd: string; loc: StartupItem['location']; state: number }[];
  const drives = (Array.isArray(o.drives) ? o.drives : o.drives ? [o.drives] : []) as { letter: string; label: string; size: number; free: number }[];
  return {
    startup: list
      .filter((s) => typeof s.name === 'string' && s.name)
      .map((s) => ({
        id: startupId(s.loc, s.name),
        name: s.loc.endsWith('folder') ? s.name.replace(/\.lnk$/i, '') : s.name,
        command: String(s.cmd ?? '').slice(0, 400),
        location: s.loc,
        // StartupApproved: even first byte = enabled (2, 6), odd = disabled (3, 7).
        enabled: s.state % 2 === 0,
        canToggle: s.loc === 'user-run' || s.loc === 'user-folder',
      }))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name)),
    drives: drives.map((d) => ({ letter: d.letter, label: d.label, sizeBytes: d.size, freeBytes: d.free })),
  };
}

// --------------------------------------------------------------- service ---

export class Optimizer {
  private sizes = new Map<string, { bytes: number | null; files: number | null }>();
  private analyzedAt: string | null = null;
  private startup: StartupItem[] = [];
  /** Raw value names behind startup ids (needed to toggle). */
  private startupNames = new Map<string, string>();
  private startupOverlay = new Map<string, boolean>();
  private drives: OptimizeSnapshot['drives'] = [];
  private lastClean: OptimizeSnapshot['lastClean'] = null;
  private cpuPrev = os.cpus();
  /** Cancel pressed while cleaning: stop after the file being deleted now. */
  private stopRequested = false;
  private cleaning = false;

  constructor(
    private readonly defs: CategoryDef[],
    private readonly opts: { dryRun: boolean; fixture: boolean; runElevated?: (script: string) => Promise<void> },
  ) {}

  get dryRun(): boolean {
    return this.opts.dryRun;
  }

  snapshot(): OptimizeSnapshot {
    return {
      dryRun: this.opts.dryRun,
      categories: this.defs.map((d) => ({ id: d.id, title: d.title, detail: d.detail, admin: d.admin, safe: d.safe, ...(this.sizes.get(d.id) ?? { bytes: null, files: null }) })) as CleanCategory[],
      analyzedAt: this.analyzedAt,
      startup: this.startup.map((s) => (this.startupOverlay.has(s.id) ? { ...s, enabled: this.startupOverlay.get(s.id)! } : s)),
      drives: this.drives,
      lastClean: this.lastClean,
    };
  }

  /** Measure every category (read-only). */
  async analyze(): Promise<OptimizeSnapshot> {
    const now = Date.now();
    const budget = { entries: 400_000, until: now + 25_000 };
    await Promise.all(
      this.defs.map(async (d) => {
        if (d.id === 'recycle-bin' && !this.opts.fixture) {
          const out = await ps(RECYCLE_SIZE);
          const line = out.split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
          const r = line ? (JSON.parse(line.slice(7)) as { bytes: number; files: number }) : null;
          this.sizes.set(d.id, { bytes: r ? r.bytes || 0 : null, files: r ? r.files : null });
          return;
        }
        let bytes = 0;
        let files = 0;
        let readable = d.roots.length === 0;
        for (const root of d.roots) {
          const s = await walk(d, root, false, now, budget);
          bytes += s.bytes;
          files += s.files;
          if (!s.unreadable) readable = true;
        }
        // Admin-only folders a normal user can't list: size unknown rather than 0.
        this.sizes.set(d.id, readable ? { bytes, files } : { bytes: null, files: null });
      }),
    );
    this.analyzedAt = new Date().toISOString();
    await this.refreshStartup();
    return this.snapshot();
  }

  async clean(ids: string[]): Promise<{ snapshot: OptimizeSnapshot; result: CleanResult }> {
    const defs = ids.map((id) => {
      const d = this.defs.find((x) => x.id === id);
      if (!d) throw new Error('Unknown cleanup category');
      return d;
    });
    if (this.cleaning) throw new Error('A cleanup is already running.');
    this.cleaning = true;
    this.stopRequested = false;
    try {
      return await this.cleanNow(defs);
    } finally {
      this.cleaning = false;
    }
  }

  /** Stop a running cleanup. Returns false when nothing is running. */
  cancel(): boolean {
    if (!this.cleaning) return false;
    this.stopRequested = true;
    return true;
  }

  private async cleanNow(defs: CategoryDef[]): Promise<{ snapshot: OptimizeSnapshot; result: CleanResult }> {
    const now = Date.now();
    const budget = { entries: 600_000, until: now + 90_000, stop: () => this.stopRequested };
    const result: CleanResult = { dryRun: this.opts.dryRun, freedBytes: 0, removedFiles: 0, skippedFiles: 0, perCategory: [] };
    const adminIds = defs.filter((d) => d.admin && !this.opts.fixture).map((d) => d.id);
    for (const d of defs) {
      if (this.stopRequested) break;
      if (d.admin && !this.opts.fixture) continue;
      const per = { id: d.id, freedBytes: 0, removedFiles: 0, skippedFiles: 0 };
      if (d.id === 'recycle-bin' && !this.opts.fixture) {
        const before = this.sizes.get(d.id);
        if (!this.opts.dryRun) await ps("Clear-RecycleBin -Force -ErrorAction SilentlyContinue; 'DSJSON {}'");
        per.freedBytes = before?.bytes ?? 0;
        per.removedFiles = before?.files ?? 0;
      } else {
        for (const root of d.roots) {
          const s = await walk(d, root, !this.opts.dryRun, now, budget);
          if (this.opts.dryRun) {
            per.freedBytes += s.bytes;
            per.removedFiles += s.files;
          } else {
            per.freedBytes += s.freed;
            per.removedFiles += s.removed;
            per.skippedFiles += s.skipped;
          }
        }
      }
      result.perCategory.push(per);
    }
    if (adminIds.length && !this.stopRequested) {
      const before = adminIds.reduce((n, id) => n + (this.sizes.get(id)?.bytes ?? 0), 0);
      if (!this.opts.dryRun) await (this.opts.runElevated ?? runElevatedScript)(adminCleanScript(adminIds));
      // The elevated script can't report back per file: dry-run shows what would go, a real run re-measures below.
      for (const id of adminIds) result.perCategory.push({ id, freedBytes: this.opts.dryRun ? (this.sizes.get(id)?.bytes ?? 0) : 0, removedFiles: this.opts.dryRun ? (this.sizes.get(id)?.files ?? 0) : 0, skippedFiles: 0 });
      void before;
    }
    // Re-measure what was cleaned so the numbers on screen are real.
    if (!this.opts.dryRun) {
      const beforeSizes = new Map(defs.map((d) => [d.id, this.sizes.get(d.id)?.bytes ?? 0]));
      await this.analyze();
      for (const p of result.perCategory) {
        if (adminIds.includes(p.id)) p.freedBytes = Math.max(0, (beforeSizes.get(p.id) ?? 0) - (this.sizes.get(p.id)?.bytes ?? 0));
      }
    }
    for (const p of result.perCategory) {
      result.freedBytes += p.freedBytes;
      result.removedFiles += p.removedFiles;
      result.skippedFiles += p.skippedFiles;
    }
    if (this.stopRequested) result.cancelled = true;
    this.lastClean = { ...result, at: new Date().toISOString() };
    return { snapshot: this.snapshot(), result };
  }

  /** Clear Windows' DNS cache (stale or poisoned entries). No admin needed. */
  async flushDns(): Promise<boolean> {
    if (this.opts.dryRun || process.platform !== 'win32') return true;
    return new Promise((resolve) => execFile('ipconfig.exe', ['/flushdns'], { windowsHide: true, timeout: 15_000 }, (e) => resolve(!e)));
  }

  async refreshStartup(): Promise<void> {
    if (process.platform !== 'win32') return;
    const out = await ps(STARTUP_SCRIPT);
    const line = out.split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
    if (!line) return;
    try {
      const raw = JSON.parse(line.slice(7)) as { startup?: { name: string; loc: string }[] | { name: string; loc: string } };
      const list = Array.isArray(raw.startup) ? raw.startup : raw.startup ? [raw.startup] : [];
      this.startupNames = new Map(list.map((s) => [startupId(s.loc, s.name), s.name]));
      const p = parseStartup(line.slice(7));
      this.startup = p.startup;
      this.drives = p.drives;
    } catch {
      /* keep the previous list */
    }
  }

  async setStartup(id: string, enabled: boolean): Promise<OptimizeSnapshot> {
    if (!this.startup.length) await this.refreshStartup();
    const item = this.startup.find((s) => s.id === id);
    const name = this.startupNames.get(id);
    if (!item || !name) throw new Error('That startup item was not found. Refresh and try again.');
    if (!item.canToggle) throw new Error('This item was installed for all users. Use Task Manager > Startup to change it.');
    if (this.opts.dryRun) {
      this.startupOverlay.set(id, enabled);
      return this.snapshot();
    }
    const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\${item.location === 'user-run' ? 'Run' : 'StartupFolder'}`;
    // Same format Task Manager writes: 02 = enabled, 03 = disabled, followed by 8 bytes.
    const data = enabled ? '020000000000000000000000' : '030000000000000000000000';
    await new Promise<void>((resolve, reject) =>
      execFile('reg.exe', ['add', key, '/v', name, '/t', 'REG_BINARY', '/d', data, '/f'], { windowsHide: true, timeout: 10_000 }, (e) => (e ? reject(new Error('Windows refused the startup change.')) : resolve())),
    );
    await this.refreshStartup();
    return this.snapshot();
  }

  usage(): UsageSample {
    const cur = os.cpus();
    let idle = 0;
    let total = 0;
    cur.forEach((c, i) => {
      const p = this.cpuPrev[i];
      if (!p) return;
      const t = (x: os.CpuInfo) => x.times.user + x.times.nice + x.times.sys + x.times.irq + x.times.idle;
      idle += c.times.idle - p.times.idle;
      total += t(c) - t(p);
    });
    this.cpuPrev = cur;
    return { cpu: total > 0 ? Math.round(Math.max(0, Math.min(100, (1 - idle / total) * 100))) : 0, ramUsedBytes: os.totalmem() - os.freemem(), ramTotalBytes: os.totalmem(), uptimeSec: Math.round(os.uptime()) };
  }
}
