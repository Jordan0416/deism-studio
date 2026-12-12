/**
 * Threat hunt: looks for malware hiding in the places it usually hides,
 * which a signature scan can miss when the file is new:
 *
 *  - fake file types ("invoice.pdf.exe", right-to-left trick characters)
 *  - hidden or system-flagged programs in your user folders
 *  - unsigned programs dropped straight into AppData, Temp, ProgramData or Public
 *  - scripts and unsigned programs in the Startup folders
 *  - scheduled tasks that run hidden / encoded / downloaded commands, or
 *    unsigned programs from user folders
 *
 * Reading is done as the normal user: the folder walk in Node (no links
 * followed), file attributes, digital signatures and scheduled tasks through
 * one fixed PowerShell script that gets the file list from a JSON file (never
 * from a command line). Nothing is changed by a hunt. Quarantine moves a file
 * into Deism Studio's own folder (renamed so it can't run) and can be undone.
 */
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HuntFinding, HuntState, QuarantineItem } from '../../shared/types';

export type RootKind = 'temp' | 'appdata' | 'localappdata' | 'programdata' | 'public' | 'downloads' | 'startup';

export interface HuntRoot {
  kind: RootKind;
  label: string;
  dir: string;
  /** How many folder levels below the root to look (0 = only the root's own files). */
  depth: number;
}

const LABELS: Record<RootKind, string> = {
  temp: 'Temp',
  appdata: 'AppData (Roaming)',
  localappdata: 'AppData (Local)',
  programdata: 'ProgramData',
  public: 'Public folder',
  downloads: 'Downloads',
  startup: 'Startup folder',
};

/** The folders to hunt in. In test mode only a fixture folder (with Temp, Roaming, Local, … inside) is used. */
export function defaultHuntRoots(env: NodeJS.ProcessEnv, fixture: string | null): HuntRoot[] {
  if (fixture) {
    const sub: [RootKind, string, number][] = [['temp', 'Temp', 2], ['appdata', 'Roaming', 2], ['localappdata', 'Local', 2], ['programdata', 'ProgramData', 1], ['public', 'Public', 2], ['downloads', 'Downloads', 1], ['startup', 'Startup', 0]];
    return sub.map(([kind, name, depth]) => ({ kind, label: LABELS[kind], dir: path.join(fixture, name), depth }));
  }
  const out: HuntRoot[] = [];
  const add = (kind: RootKind, dir: string | undefined, depth: number) => {
    if (dir && path.isAbsolute(dir)) out.push({ kind, label: LABELS[kind], dir, depth });
  };
  const home = env.USERPROFILE;
  add('temp', env.TEMP, 2);
  add('appdata', env.APPDATA, 2);
  add('localappdata', env.LOCALAPPDATA, 2);
  add('programdata', env.ProgramData ?? env.PROGRAMDATA, 1);
  add('public', env.PUBLIC, 2);
  add('downloads', home && path.join(home, 'Downloads'), 1);
  add('startup', env.APPDATA && path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), 0);
  add('startup', (env.ProgramData ?? env.PROGRAMDATA) && path.join((env.ProgramData ?? env.PROGRAMDATA)!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'StartUp'), 0);
  return out;
}

/** Files that can run code when opened. */
export const EXEC_EXT = new Set(['exe', 'scr', 'com', 'pif', 'cpl', 'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'ps1', 'msi', 'dll', 'lnk']);
const SCRIPT_EXT = new Set(['bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'ps1']);
const DOC_EXT = 'pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|bmp|txt|rtf|csv|mp[34]|mov|avi|mkv|wav|zip|rar|7z';
const RUN_EXT = 'exe|scr|com|pif|bat|cmd|vbs|vbe|js|jse|wsf|hta|lnk|cpl';
const BIDI = /[‪-‮⁦-⁩‎‏]/;

const extOf = (name: string) => (/\.([^.\s]+)$/.exec(name)?.[1] ?? '').toLowerCase();

/** Name tricks that disguise a program as a document. */
export function nameTricks(name: string): string[] {
  const out: string[] = [];
  const dbl = new RegExp(`\\.(${DOC_EXT})(\\s*)\\.(${RUN_EXT})$`, 'i').exec(name);
  if (dbl) out.push(`Fake file type: named like a .${dbl[1]!.toLowerCase()} file, but it's a .${dbl[3]!.toLowerCase()} that runs code`);
  if (dbl && dbl[2]!.length >= 3) out.push('Long run of spaces hides the real file type');
  if (BIDI.test(name)) out.push('Contains a hidden direction character used to disguise the real file type');
  return out;
}

export interface Candidate {
  path: string;
  name: string;
  where: string;
  kind: RootKind;
  tricks: string[];
  /** A program directly in the root of AppData / Temp / ProgramData / Public. */
  oddLocation: boolean;
  /** A script or program in a Startup folder. */
  startup: boolean;
  size: number;
  mtimeMs: number;
}

/** Decide whether a file is worth inspecting. Returns null for ordinary files. */
export function candidateFor(root: HuntRoot, filePath: string, depth: number, size: number, mtimeMs: number): Candidate | null {
  const name = path.basename(filePath);
  const ext = extOf(name);
  const tricks = nameTricks(name);
  const exec = EXEC_EXT.has(ext);
  if (!exec && !tricks.length) return null;
  if (name.toLowerCase() === 'desktop.ini') return null;
  const oddLocation = exec && depth === 0 && ['temp', 'appdata', 'localappdata', 'programdata', 'public'].includes(root.kind) && ext !== 'lnk' && ext !== 'msi';
  // Shortcuts in Startup are checked (with their targets) by the deep check.
  const startup = root.kind === 'startup' && exec && ext !== 'lnk';
  // Deeper down, only look at real programs and scripts (hidden ones are reported); DLLs and shortcuts there are normal.
  if (!tricks.length && !oddLocation && !startup && (ext === 'dll' || ext === 'lnk' || ext === 'msi' || root.kind === 'downloads')) return null;
  return { path: filePath, name, where: root.label, kind: root.kind, tricks, oddLocation, startup, size, mtimeMs };
}

/** Whether a candidate needs its signature checked even when it isn't hidden. */
export const wantsSignature = (c: Candidate) => c.tricks.length > 0 || c.oddLocation || c.startup;

export interface Inspected {
  p: string;
  hidden: boolean;
  system: boolean;
  /** PowerShell's signature status ('Valid', 'NotSigned', …), or '' when not checked. */
  sig: string;
  signer: string;
}

export interface RawTask {
  name: string;
  folder: string;
  exe: string;
  args: string;
  sig: string;
  signer: string;
  exists: boolean;
}

export function signatureOf(status: string): HuntFinding['signature'] {
  switch (status) {
    case 'Valid':
      return 'valid';
    case 'NotSigned':
    case 'NotSupportedFileFormat':
      return 'unsigned';
    case 'HashMismatch':
    case 'NotTrusted':
    case 'Incompatible':
      return 'invalid';
    default:
      return 'unknown';
  }
}

const idFor = (s: string) => createHash('sha256').update(s.toLowerCase()).digest('hex').slice(0, 16);
const DAY = 86_400_000;

/** Turn an inspected candidate into a finding, or null when it turns out fine (e.g. properly signed). */
export function scoreFile(c: Candidate, i: Inspected | undefined, now = Date.now()): HuntFinding | null {
  const sig = signatureOf(i?.sig ?? '');
  const hidden = Boolean(i?.hidden || i?.system);
  const ext = extOf(c.name);
  const reasons = [...c.tricks];
  let severity: HuntFinding['severity'] | null = c.tricks.length ? 'high' : null;
  if (hidden && sig !== 'valid') {
    reasons.push(i?.system ? 'Marked as a hidden system file, so it doesn\'t show in File Explorer' : 'Hidden, so it doesn\'t show in File Explorer');
    severity = 'high';
  }
  if (c.oddLocation && sig !== 'valid') {
    reasons.push(`Program sitting directly in ${c.where}, where installed apps don't normally live`);
    severity = sig === 'invalid' ? 'high' : (severity ?? 'medium');
  }
  if (c.startup && sig !== 'valid') {
    reasons.push(SCRIPT_EXT.has(ext) ? 'Script that runs every time you sign in' : 'Runs every time you sign in');
    severity = severity ?? 'medium';
  }
  if (!severity) return null;
  if (sig === 'invalid') reasons.push('Its digital signature is broken or not trusted');
  else if (sig === 'unsigned') reasons.push('Not digitally signed by any publisher');
  if (now - c.mtimeMs < 7 * DAY) reasons.push('Appeared or changed in the last 7 days');
  return {
    id: idFor(`file:${c.path}`),
    kind: 'file',
    name: c.name,
    path: c.path,
    where: c.where,
    severity,
    reasons,
    signature: sig,
    signer: i?.signer || null,
    sizeBytes: c.size,
    modified: new Date(c.mtimeMs).toISOString(),
    command: null,
  };
}

const LOLBIN = /(^|\\)(powershell|pwsh|mshta|wscript|cscript|cmd|rundll32|regsvr32|certutil|bitsadmin|curl)(\.exe)?$/i;
const ENCODED = /(-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{16,}|frombase64string)/i;
const DOWNLOAD = /(\biex\b|invoke-expression|downloadstring|downloadfile|invoke-webrequest|\biwr\b|https?:\/\/|javascript:|vbscript:|-urlcache)/i;
const HIDDEN_WINDOW = /-w(indowstyle)?\s+h(idden)?\b/i;
const USER_DIR = /\\(appdata|temp|users\\public)\\|^[a-z]:\\programdata\\[^\\]+\.(exe|dll|bat|cmd|vbs|js|ps1)$/i;

export function scoreTask(t: RawTask): HuntFinding | null {
  const exe = t.exe || '';
  const reasons: string[] = [];
  let severity: HuntFinding['severity'] | null = null;
  const tool = path.basename(exe) || exe;
  if (LOLBIN.test(exe) && (ENCODED.test(t.args) || DOWNLOAD.test(t.args) || HIDDEN_WINDOW.test(t.args))) {
    if (ENCODED.test(t.args)) reasons.push(`Runs a scrambled (encoded) command through ${tool}`);
    if (DOWNLOAD.test(t.args)) reasons.push(`Downloads or runs code from the internet through ${tool}`);
    if (HIDDEN_WINDOW.test(t.args)) reasons.push(`Runs ${tool} with its window hidden`);
    if (/-executionpolicy\s+bypass/i.test(t.args)) reasons.push('Skips PowerShell\'s script safety setting');
    severity = ENCODED.test(t.args) || DOWNLOAD.test(t.args) ? 'high' : 'medium';
    if (/^\\Microsoft\\/i.test(t.folder) && severity === 'medium') return null; // Windows' own hidden helpers
  } else if (/^\\Microsoft\\/i.test(t.folder)) {
    return null; // Windows' own tasks: only the command check above applies
  } else if (USER_DIR.test(exe) && t.exists && signatureOf(t.sig) !== 'valid') {
    reasons.push('Runs a program from a user folder (AppData, Temp or Public)');
    reasons.push(signatureOf(t.sig) === 'invalid' ? 'Its digital signature is broken or not trusted' : 'Not digitally signed by any publisher');
    severity = 'medium';
  }
  if (!severity) return null;
  const full = `${t.folder}${t.name}`;
  // The file worth scanning is the script it runs (powershell.exe itself is Windows').
  const script = /-file\s+"?([a-z]:\\[^"]+?\.(ps1|vbs|vbe|js|jse|bat|cmd|hta|wsf))"?(\s|$)/i.exec(t.args)?.[1] ?? /"?([a-z]:\\[^"\s]+\.(ps1|vbs|vbe|js|jse|bat|cmd|hta|wsf|exe|dll))"?/i.exec(t.args)?.[1];
  return {
    id: idFor(`task:${full}:${exe}`),
    kind: 'task',
    name: t.name,
    path: script ?? exe,
    where: `Scheduled task (${t.folder || '\\'})`,
    severity,
    reasons,
    signature: signatureOf(t.sig),
    signer: t.signer || null,
    sizeBytes: null,
    modified: null,
    command: `${exe} ${t.args}`.trim().slice(0, 500),
  };
}

// ------------------------------------------------------------- walking ---

const MAX_ENTRIES = 120_000;
const MAX_PER_DIR = 8_000;
const MAX_INSPECT = 5_000;
const MAX_SIGNATURES = 500;

/** Walk the roots (links and junctions are never followed) and collect candidates. */
export async function collectCandidates(roots: HuntRoot[], skip: string[], shouldStop: () => boolean = () => false): Promise<{ candidates: Candidate[]; filesSeen: number }> {
  const seen = new Set<string>();
  const skipSet = new Set(skip.map((s) => s.toLowerCase()));
  const candidates: Candidate[] = [];
  let filesSeen = 0;
  const walk = async (root: HuntRoot, dir: string, depth: number): Promise<void> => {
    if (shouldStop() || filesSeen > MAX_ENTRIES) return;
    const key = dir.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable (permissions) or gone
    }
    const subdirs: string[] = [];
    for (const e of entries.slice(0, MAX_PER_DIR)) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < root.depth && !skipSet.has(p.toLowerCase())) subdirs.push(p);
        continue;
      }
      if (!e.isFile()) continue;
      filesSeen++;
      if (skipSet.has(p.toLowerCase())) continue;
      const ext = extOf(e.name);
      if (!EXEC_EXT.has(ext) && !BIDI.test(e.name) && !/\.\S+\s*\.\S+$/.test(e.name)) continue;
      try {
        const st = await fs.lstat(p);
        const c = candidateFor(root, p, depth, st.size, st.mtimeMs);
        if (c) candidates.push(c);
      } catch {
        /* vanished */
      }
    }
    for (const s of subdirs) await walk(root, s, depth + 1);
  };
  for (const r of roots) await walk(r, r.dir, 0);
  // Unique by path (Temp is also inside AppData\Local).
  const uniq = new Map(candidates.map((c) => [c.path.toLowerCase(), c]));
  return { candidates: [...uniq.values()], filesSeen };
}

// ---------------------------------------------------------- inspection ---

export type Inspector = (files: { p: string; s: boolean }[], tasks: boolean) => Promise<{ files: Inspected[]; tasks: RawTask[] }>;

const INSPECT_SCRIPT = (listFile: string) => String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$in = Get-Content -LiteralPath '${listFile}' -Raw -Encoding UTF8 | ConvertFrom-Json
$files = @(foreach ($e in @($in.files)) {
  $it = Get-Item -LiteralPath $e.p -Force
  if (-not $it) { continue }
  $a = $it.Attributes
  $h = [bool]($a -band [IO.FileAttributes]::Hidden); $s = [bool]($a -band [IO.FileAttributes]::System)
  $sig = ''; $signer = ''
  if ($e.s -or $h -or $s) {
    $g = Get-AuthenticodeSignature -LiteralPath $e.p
    $sig = if ($g) { [string]$g.Status } else { 'UnknownError' }
    if ($g.SignerCertificate) { $signer = $g.SignerCertificate.GetNameInfo('SimpleName', $false) }
  }
  [ordered]@{ p = [string]$e.p; hidden = $h; system = $s; sig = $sig; signer = [string]$signer }
})
$tasks = @()
if ($in.tasks) {
  $tasks = @(Get-ScheduledTask | ForEach-Object { $t = $_; foreach ($a in @($t.Actions)) { if ($a.Execute) {
    $exe = [Environment]::ExpandEnvironmentVariables(([string]$a.Execute).Trim().Trim('"'))
    $exists = [bool](Test-Path -LiteralPath $exe)
    $sig = ''; $signer = ''
    if ($exists -and $exe -match '\\(AppData|Temp|ProgramData|Users\\Public)\\') {
      $g = Get-AuthenticodeSignature -LiteralPath $exe; $sig = if ($g) { [string]$g.Status } else { 'UnknownError' }
      if ($g.SignerCertificate) { $signer = $g.SignerCertificate.GetNameInfo('SimpleName', $false) }
    }
    [ordered]@{ name = [string]$t.TaskName; folder = [string]$t.TaskPath; exe = $exe; args = [string]$a.Arguments; sig = $sig; signer = [string]$signer; exists = $exists } } } })
}
'DSJSON ' + ([ordered]@{ files = $files; tasks = $tasks } | ConvertTo-Json -Depth 4 -Compress)
`;

/**
 * Environment for powershell.exe (Windows PowerShell 5.1) without an inherited
 * PSModulePath: PowerShell 7 shells set it to their own modules, and 5.1 then
 * fails to load cmdlets such as Get-AuthenticodeSignature and Get-WinEvent.
 */
export function windowsPowerShellEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
  return env;
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v == null ? [] : [v as T]);

/** Real inspector: one PowerShell run, file list passed in a temp JSON file. */
export const powershellInspector: Inspector = async (files, tasks) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deism-hunt-'));
  if (/['"`$]/.test(dir)) throw new Error('Unsupported temp folder path');
  const listFile = path.join(dir, 'list.json');
  try {
    await fs.writeFile(listFile, JSON.stringify({ files, tasks }), 'utf8');
    const out = await new Promise<string>((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', INSPECT_SCRIPT(listFile)], { windowsHide: true, timeout: 300_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: windowsPowerShellEnv() }, (err, stdout) => {
        const line = String(stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
        if (line) resolve(line.slice(7));
        else reject(err ?? new Error('Windows did not return file information'));
      });
    });
    const o = JSON.parse(out) as { files?: unknown; tasks?: unknown };
    return { files: arr<Inspected>(o.files), tasks: arr<RawTask>(o.tasks) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
};

// -------------------------------------------------------------- service ---

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

export interface HuntOptions {
  roots: HuntRoot[];
  inspector: Inspector;
  /** Include scheduled tasks (off in test mode). */
  tasks: boolean;
  quarantineDir: string;
  dryRun: boolean;
  /** Files never reported (Deism Studio itself). */
  skip: string[];
  onChange?: (s: HuntState) => void;
}

export class HuntService {
  private st: HuntState;
  private stop = false;

  constructor(private readonly o: HuntOptions) {
    this.st = { running: false, startedAt: null, finishedAt: null, phase: '', filesChecked: 0, tasksChecked: 0, findings: [], error: null, dryRun: o.dryRun };
  }

  state(): HuntState {
    return { ...this.st, findings: this.st.findings.map((f) => ({ ...f, reasons: [...f.reasons] })) };
  }

  private set(p: Partial<HuntState>): void {
    this.st = { ...this.st, ...p };
    this.o.onChange?.(this.state());
  }

  /** Start a hunt in the background. Resolves when it is done (callers may ignore that). */
  start(): Promise<HuntState> {
    if (this.st.running) return Promise.resolve(this.state());
    this.stop = false;
    this.set({ running: true, startedAt: new Date().toISOString(), finishedAt: null, phase: 'Looking through folders', filesChecked: 0, tasksChecked: 0, error: null });
    return this.run()
      .then((findings) => this.set({ running: false, finishedAt: new Date().toISOString(), phase: this.stop ? 'Stopped' : 'Done', findings }))
      .catch((e: unknown) => this.set({ running: false, finishedAt: new Date().toISOString(), phase: 'Failed', error: e instanceof Error ? e.message : String(e) }))
      .then(() => this.state());
  }

  cancel(): HuntState {
    if (this.st.running) this.stop = true;
    return this.state();
  }

  private async run(): Promise<HuntFinding[]> {
    const { candidates, filesSeen } = await collectCandidates(this.o.roots, this.o.skip, () => this.stop);
    this.set({ filesChecked: filesSeen, phase: `Checking ${candidates.length} program${candidates.length === 1 ? '' : 's'} and scheduled tasks` });
    if (this.stop) return [];
    // Newest first, so the cap keeps what's most likely to matter.
    const sorted = [...candidates].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_INSPECT);
    let sigs = 0;
    const list = sorted.map((c) => ({ p: c.path, s: wantsSignature(c) && sigs++ < MAX_SIGNATURES }));
    const res = list.length || this.o.tasks ? await this.o.inspector(list, this.o.tasks) : { files: [], tasks: [] };
    const byPath = new Map(res.files.map((i) => [i.p.toLowerCase(), i]));
    const findings: HuntFinding[] = [];
    for (const c of sorted) {
      const f = scoreFile(c, byPath.get(c.path.toLowerCase()));
      if (f) findings.push(f);
    }
    for (const t of res.tasks) {
      const f = scoreTask(t);
      if (f && !findings.some((x) => x.id === f.id)) findings.push(f);
    }
    this.set({ tasksChecked: res.tasks.length });
    return findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.name.localeCompare(b.name));
  }

  finding(id: string): HuntFinding | null {
    return this.st.findings.find((f) => f.id === id) ?? null;
  }

  /** Hide a finding the user says is fine (until the next hunt). */
  dismiss(id: string): HuntState {
    this.set({ findings: this.st.findings.filter((f) => f.id !== id) });
    return this.state();
  }

  // ----- quarantine -----

  /** Move a found file into quarantine (renamed so it can't run). */
  async quarantine(id: string): Promise<QuarantineItem> {
    const f = this.finding(id);
    if (!f || f.kind !== 'file') throw new Error('That file is no longer in the list. Run the hunt again.');
    const st = await fs.lstat(f.path).catch(() => null);
    if (!st?.isFile()) throw new Error('The file is already gone.');
    const qid = randomBytes(8).toString('hex');
    const box = path.join(this.o.quarantineDir, qid);
    await fs.mkdir(box, { recursive: true });
    const dest = path.join(box, 'file.quarantined');
    try {
      await fs.rename(f.path, dest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EXDEV') {
        await fs.copyFile(f.path, dest);
        await fs.rm(f.path);
      } else {
        await fs.rm(box, { recursive: true, force: true });
        throw new Error(code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? 'Windows won\'t let go of the file: it may be running, or need administrator rights. Scan it with Microsoft Defender instead.' : `Couldn't move the file (${code ?? 'error'}).`);
      }
    }
    const item: QuarantineItem = { id: qid, name: f.name, originalPath: f.path, quarantinedAt: new Date().toISOString(), sizeBytes: st.size };
    await fs.writeFile(path.join(box, 'item.json'), JSON.stringify(item, null, 2));
    this.set({ findings: this.st.findings.filter((x) => x.id !== id) });
    return item;
  }

  async quarantined(): Promise<QuarantineItem[]> {
    let dirs: string[] = [];
    try {
      dirs = await fs.readdir(this.o.quarantineDir);
    } catch {
      return [];
    }
    const out: QuarantineItem[] = [];
    for (const d of dirs) {
      if (!/^[0-9a-f]{16}$/.test(d)) continue;
      try {
        const it = JSON.parse(await fs.readFile(path.join(this.o.quarantineDir, d, 'item.json'), 'utf8')) as QuarantineItem;
        if (it.id === d && typeof it.originalPath === 'string' && path.isAbsolute(it.originalPath)) out.push(it);
      } catch {
        /* incomplete entry */
      }
    }
    return out.sort((a, b) => b.quarantinedAt.localeCompare(a.quarantinedAt));
  }

  private async item(qid: string): Promise<QuarantineItem> {
    const it = (await this.quarantined()).find((x) => x.id === qid);
    if (!it) throw new Error('That item is no longer in quarantine.');
    return it;
  }

  /** Put a quarantined file back where it was. */
  async restore(qid: string): Promise<QuarantineItem[]> {
    const it = await this.item(qid);
    if (await fs.lstat(it.originalPath).catch(() => null)) throw new Error('A file with that name is already back in its folder.');
    await fs.mkdir(path.dirname(it.originalPath), { recursive: true });
    const src = path.join(this.o.quarantineDir, qid, 'file.quarantined');
    try {
      await fs.rename(src, it.originalPath);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      await fs.copyFile(src, it.originalPath);
    }
    await fs.rm(path.join(this.o.quarantineDir, qid), { recursive: true, force: true });
    return this.quarantined();
  }

  /** Delete a quarantined file for good. */
  async purge(qid: string): Promise<QuarantineItem[]> {
    await this.item(qid);
    await fs.rm(path.join(this.o.quarantineDir, qid), { recursive: true, force: true });
    return this.quarantined();
  }
}
