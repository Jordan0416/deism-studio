/**
 * Reads Windows' crash records (read-only, no admin) and explains them
 * (analysis in shared/crash.ts). Test mode uses a fixed sample instead of
 * the real event log.
 */
import { execFile } from 'node:child_process';
import { windowsPowerShellEnv } from '../security/hunt';
import { type CrashContext, type CrashReport, type RawCrashData, type RawCrashEvent, analyzeCrashes } from '../../shared/crash';

/** Fixed, read-only script: event log queries and two registry reads. */
export const CRASH_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$since = (Get-Date).AddDays(-90)
$q = @(
  @{ LogName = 'System'; Id = 41, 1001, 6008, 4101; StartTime = $since },
  @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since },
  @{ LogName = 'System'; ProviderName = 'disk', 'Ntfs', 'stornvme', 'storahci'; Level = 1, 2, 3; StartTime = $since },
  @{ LogName = 'Application'; ProviderName = 'Application Error', 'Application Hang', 'Windows Error Reporting'; Id = 1000, 1001, 1002; StartTime = $since }
)
$ev = foreach ($f in $q) { Get-WinEvent -FilterHashtable $f -MaxEvents 400 }
$out = foreach ($e in $ev) {
  if ($e.LogName -eq 'Application' -and $e.Id -eq 1001) {
    $n = "$($e.Properties[2].Value)"
    if ($n -ne 'LiveKernelEvent' -and $n -ne 'BlueScreen') { continue }
  }
  $v = @($e.Properties | Select-Object -First 20 | ForEach-Object { if ($_.Value -is [byte[]]) { $_.Value -join ' ' } else { "$($_.Value)" } })
  $m = "$($e.Message)" -replace '\\s+', ' '
  if ($m.Length -gt 400) { $m = $m.Substring(0, 400) }
  [ordered]@{ t = $e.TimeCreated.ToUniversalTime().ToString('o'); log = $e.LogName; id = $e.Id; p = $e.ProviderName; v = $v; m = $m }
}
$clean = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 6006; StartTime = $since } -MaxEvents 2000).Count
$cc = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CrashControl'
[Console]::Out.WriteLine('DSJSON ' + ([ordered]@{ events = @($out); cleanShutdowns = $clean; dumpEnabled = $cc.CrashDumpEnabled; autoReboot = $cc.AutoReboot } | ConvertTo-Json -Depth 4 -Compress))
`;

export function parseCrashJson(text: string): RawCrashData {
  const o = JSON.parse(text) as Partial<RawCrashData> & { events?: unknown };
  const events: RawCrashEvent[] = [];
  for (const e of Array.isArray(o.events) ? o.events : o.events ? [o.events] : []) {
    const x = e as Partial<RawCrashEvent> & { v?: unknown };
    if (typeof x.t !== 'string' || typeof x.id !== 'number' || (x.log !== 'System' && x.log !== 'Application')) continue;
    const v = Array.isArray(x.v) ? x.v.map(String) : x.v === undefined || x.v === null ? [] : [String(x.v)];
    events.push({ t: x.t, log: x.log, id: x.id, p: String(x.p ?? ''), v, m: String(x.m ?? '') });
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { events, cleanShutdowns: num(o.cleanShutdowns) ?? 0, dumpEnabled: num(o.dumpEnabled), autoReboot: num(o.autoReboot) };
}

export function readCrashData(): Promise<RawCrashData> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', CRASH_SCRIPT],
      { windowsHide: true, timeout: 90_000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', env: windowsPowerShellEnv() },
      (err, stdout) => {
        const line = String(stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
        if (!line) return reject(err ?? new Error('Windows did not return its crash records'));
        try {
          resolve(parseCrashJson(line.slice(7)));
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

const iso = (now: number, daysAgo: number, h = 21, m = 14) => {
  const d = new Date(now - daysAgo * 86_400_000);
  d.setUTCHours(h, m, 0, 0);
  return d.toISOString();
};
/** SYSTEMTIME (local then UTC) bytes, as the 6008 event stores them. */
function systemTimeBytes(isoUtc: string): string {
  const d = new Date(isoUtc);
  const st = (y: number, mo: number, dw: number, day: number, h: number, mi: number, s: number) => [y, mo, dw, day, h, mi, s, 0].flatMap((n) => [n & 255, n >> 8]);
  const u = st(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
  return [...u, ...u].join(' ');
}

/** Test mode: a fixed, realistic sample (two sudden restarts, a blue screen, a GPU reset, a game crash). */
export function sampleCrashData(now = Date.now()): RawCrashData {
  const r1 = iso(now, 2, 22, 40), r1alive = iso(now, 2, 22, 2);
  const r2 = iso(now, 9, 19, 5), r2alive = iso(now, 9, 18, 50);
  const b1 = iso(now, 20, 17, 30);
  const k41 = (t: string, code = '0', button = '0'): RawCrashEvent => ({ t, log: 'System', id: 41, p: 'Microsoft-Windows-Kernel-Power', v: [code, '0', '0', '0', '0', '0', button, '0', '0', 'False', '0', '0', 'False', '0', '0', 'False'], m: 'The system has rebooted without cleanly shutting down first.' });
  const e6008 = (t: string, alive: string): RawCrashEvent => ({ t, log: 'System', id: 6008, p: 'EventLog', v: ['', '', '', '', '0', '', '', systemTimeBytes(alive)], m: 'The previous system shutdown was unexpected.' });
  const later = (t: string, s: number) => new Date(Date.parse(t) + s * 1000).toISOString();
  return {
    events: [
      k41(r1), e6008(later(r1, 10), r1alive),
      k41(r2), e6008(later(r2, 9), r2alive),
      k41(b1, '209'), { t: later(b1, 40), log: 'System', id: 1001, p: 'Microsoft-Windows-WER-SystemErrorReporting', v: ['0x000000d1 (0x0000000000000010, 0x0000000000000002, 0x0000000000000000, 0xfffff80512345678)', 'C:\\Windows\\MEMORY.DMP', 'report'], m: 'The computer has rebooted from a bugcheck.' },
      { t: iso(now, 5, 20, 12), log: 'System', id: 4101, p: 'Display', v: ['nvlddmkm', ''], m: 'Display driver nvlddmkm stopped responding and has successfully recovered.' },
      { t: iso(now, 4, 23, 1), log: 'Application', id: 1000, p: 'Application Error', v: ['DeismFakeGame.exe', '1.0.0.0', '0', 'nvwgf2umx.dll', '31.0.15.0', '0', 'c0000005'], m: 'Faulting application name: DeismFakeGame.exe' },
      { t: iso(now, 3, 23, 9), log: 'Application', id: 1000, p: 'Application Error', v: ['DeismFakeGame.exe', '1.0.0.0', '0', 'nvwgf2umx.dll', '31.0.15.0', '0', 'c0000005'], m: 'Faulting application name: DeismFakeGame.exe' },
    ],
    cleanShutdowns: 24,
    dumpEnabled: 7,
    autoReboot: 1,
  };
}

export class CrashService {
  private last: CrashReport | null = null;
  private running: Promise<CrashReport> | null = null;

  constructor(private readonly opts: { read: () => Promise<RawCrashData>; context: () => Promise<CrashContext>; dryRun: boolean }) {}

  get cached(): CrashReport | null {
    return this.last;
  }

  report(refresh = false): Promise<CrashReport> {
    if (this.last && !refresh) return Promise.resolve(this.last);
    if (this.running) return this.running;
    this.running = (async () => {
      const ctx = await this.opts.context().catch((): CrashContext => ({ cpuName: null, microcode: null, gpuNames: [], memoryBelowRated: null }));
      try {
        this.last = analyzeCrashes(await this.opts.read(), ctx, Date.now(), 90, this.opts.dryRun);
      } catch (e) {
        const empty = analyzeCrashes({ events: [], cleanShutdowns: 0, dumpEnabled: null, autoReboot: null }, ctx, Date.now(), 90, this.opts.dryRun);
        this.last = { ...empty, verdict: { level: 'warn', title: 'Could not read the crash records', detail: (e as Error).message }, error: (e as Error).message };
      }
      return this.last;
    })().finally(() => (this.running = null));
    return this.running;
  }
}
