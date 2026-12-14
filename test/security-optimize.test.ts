/**
 * Security status parsing, deep-check findings, the fixed elevated scripts,
 * the security service on the dry-run backend, and the cleaner's safety rules
 * against a temp fixture folder. Nothing here changes the real PC.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DryRunSecurity,
  FAKE_DEEP,
  FAKE_STATUS,
  type RawDeep,
  type RawStatus,
  RealSecurity,
  SecurityService,
  buildFindings,
  elevatedScript,
  parseScanOutput,
  parseStatus,
  suspiciousStartupCommand,
  uacLevel,
} from '../src/main/security/security';
import { Optimizer, adminCleanScript, defaultCategories, parseStartup, startupId } from '../src/main/optimize/optimizer';
import { cleanName, cleanNotes, cleanWidgets, vCleanIds, vFix, vProtectionSet, vScanKind, vSettingsPatch, vStartupToggle } from '../src/shared/ipc';
import { sanitizeData } from '../src/main/store';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const tmp = mkdtempSync(path.join(tmpdir(), 'deism-secopt-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const status = (over: Partial<RawStatus> = {}): RawStatus => ({ ...structuredClone(FAKE_STATUS), ...over });

describe('security status', () => {
  it('parses Defender, firewall, UAC and threats', () => {
    const s = parseStatus(
      status({
        defender: { available: true, realtime: false, tamper: true, sig: '2026-12-01T12:00:00Z', quick: 3, full: 4294967295 },
        av: ['Windows Defender', 'Bitdefender Antivirus'],
        fw: [{ name: 'Domain', on: true }, { name: 'Private', on: false }, { name: 'Public', on: true }],
        uac: { lua: 1, consent: 0, secure: 0 },
        smartscreen: 'Off',
        threats: [{ name: 'Trojan:Win32/Test', severity: 5, detected: '2026-12-02T00:00:00Z', status: 1, path: 'file:_C:\\x.exe' }],
      }),
      NOW,
    );
    expect(s.defender).toMatchObject({ realtime: false, tamperProtected: true, signatureAgeDays: 4, quickScanAgeDays: 3, fullScanAgeDays: null, otherAv: ['Bitdefender Antivirus'] });
    expect(s.firewall).toEqual({ domain: true, private: false, public: true });
    expect(s.uac).toBe('never');
    expect(s.smartscreen).toBe(false);
    expect(s.threats[0]).toEqual({ name: 'Trojan:Win32/Test', severity: 'severe', detected: '2026-12-02T00:00:00Z', status: 'detected', path: 'C:\\x.exe' });
  });

  it('reads UAC levels and SmartScreen policy', () => {
    expect(uacLevel({ lua: 0, consent: 5 })).toBe('off');
    expect(uacLevel({ lua: 1, consent: 5, secure: 1 })).toBe('default');
    expect(uacLevel({ lua: 1, consent: 2, secure: 1 })).toBe('always');
    expect(uacLevel({ lua: 1, consent: 5, secure: 0 })).toBe('custom');
    expect(parseStatus(status({ smartscreen: '' })).smartscreen).toBe(true); // Windows default
    expect(parseStatus(status({ smartscreen: 'Warn', smartscreenPolicy: 0 })).smartscreen).toBe(false); // policy wins
  });
});

describe('deep-check findings', () => {
  const base = { ...parseStatus(status(), NOW), choices: {} };
  const deep = (over: Partial<RawDeep>): RawDeep => ({ ...structuredClone(FAKE_DEEP), ...over });

  it('is quiet on a healthy PC', () => {
    expect(buildFindings(base, deep({}))).toEqual([]);
  });

  it('flags settings with the right fix', () => {
    const s = { ...base, defender: { ...base.defender, realtime: false, signatureAgeDays: 9 }, firewall: { domain: true, private: false, public: true }, smb1: true, rdp: true, uac: 'never' as const };
    const f = buildFindings(s, null);
    expect(f.map((x) => [x.id, x.severity, x.fix])).toEqual([
      ['realtime', 'high', 'realtime-on'],
      ['firewall', 'high', 'firewall-on'],
      ['smb1', 'high', 'smb1-off'],
      ['signatures', 'medium', 'update-signatures'],
      ['uac', 'medium', 'uac-default'],
      ['rdp', 'medium', 'rdp-off'],
    ]);
    // A deliberate choice is still reported, but as medium.
    expect(buildFindings({ ...s, choices: { realtime: false } }, null).find((x) => x.id === 'realtime')?.severity).toBe('medium');
    // Another antivirus covers real-time protection.
    expect(buildFindings({ ...s, defender: { ...s.defender, otherAv: ['Bitdefender'] } }, null).some((x) => x.id === 'realtime')).toBe(false);
  });

  it('finds unsigned programs in risky places, broken/suspicious startup entries, hosts and proxy', () => {
    const f = buildFindings(
      base,
      deep({
        procs: [
          { path: 'C:\\Users\\x\\AppData\\Local\\Temp\\evil.exe', sig: 'NotSigned', signer: '' },
          { path: 'C:\\Users\\x\\AppData\\Roaming\\tool\\tool.exe', sig: 'NotSigned', signer: '' },
          { path: 'C:\\Program Files\\Good\\good.exe', sig: 'NotSigned', signer: '' },
          { path: 'C:\\Users\\x\\Downloads\\signed.exe', sig: 'Valid', signer: 'Someone' },
        ],
        startup: [
          { name: 'Gone', cmd: '"C:\\old\\gone.exe"', loc: 'user-run', exe: 'C:\\old\\gone.exe', exists: false, sig: '' },
          { name: 'Updater', cmd: 'powershell.exe -w hidden -enc SQBFAFgA', loc: 'user-run', exe: null, exists: null, sig: '' },
        ],
        hosts: ['127.0.0.1 localhost', '0.0.0.0 ads.example.com', '203.0.113.5 login.bank.example'],
        proxy: { enable: 1, server: '127.0.0.1:8888', pac: '' },
      }),
    );
    const ids = f.map((x) => `${x.id}:${x.severity}`);
    expect(ids).toContain('proc:C:\\Users\\x\\AppData\\Local\\Temp\\evil.exe:medium');
    expect(ids).toContain('proc:C:\\Users\\x\\AppData\\Roaming\\tool\\tool.exe:low');
    expect(ids.some((i) => i.includes('good.exe') || i.includes('signed.exe'))).toBe(false);
    expect(ids).toContain('startup-missing:Gone:info');
    expect(ids).toContain('startup-script:Updater:high');
    expect(ids).toContain('hosts:medium');
    expect(f.find((x) => x.id === 'proxy')?.fix).toBe('proxy-off');
    expect(f[0]!.severity).toBe('high'); // sorted most serious first
  });

  it('checks the startup command before the "missing" branch, and resolves nothing as broken by name alone', () => {
    const f = buildFindings(
      base,
      deep({
        startup: [
          // Bare names: the encoded command wins even if the program could not be resolved.
          { name: 'Enc', cmd: 'powershell.exe -w hidden -ec SQBFAFgA', loc: 'user-run', exe: 'powershell.exe', exists: false, sig: '' },
          { name: 'Hta', cmd: 'mshta.exe javascript:close()', loc: 'user-run', exe: 'mshta.exe', exists: false, sig: '' },
          { name: 'Ctf', cmd: 'ctfmon.exe', loc: 'user-run', exe: 'C:\\Windows\\System32\\ctfmon.exe', exists: true, sig: 'Valid' },
          // A batch file can't be signed: flagged only from AppData / user-writable folders.
          { name: 'Bat', cmd: 'C:\\Users\\x\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\go.bat', loc: 'user-folder', exe: 'C:\\Users\\x\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\go.bat', exists: true, sig: 'NotSupportedFileFormat' },
          { name: 'TempBat', cmd: 'C:\\Users\\x\\AppData\\Local\\Temp\\a.cmd', loc: 'user-run', exe: 'C:\\Users\\x\\AppData\\Local\\Temp\\a.cmd', exists: true, sig: 'NotSupportedFileFormat' },
          { name: 'VendorBat', cmd: 'C:\\Program Files\\Vendor\\start.bat', loc: 'machine-run', exe: 'C:\\Program Files\\Vendor\\start.bat', exists: true, sig: 'NotSupportedFileFormat' },
        ],
      }),
    );
    const ids = f.map((x) => `${x.id}:${x.severity}`);
    expect(ids).toEqual(['startup-script:Enc:high', 'startup-script:Hta:high', 'startup:TempBat:medium', 'startup:Bat:low']);
  });

  it('recognises every -EncodedCommand spelling PowerShell accepts, but not -ExecutionPolicy', () => {
    for (const flag of ['-e', '-ec', '-en', '-enc', '-enco', '-encod', '-EncodedComm', '-EncodedCommand', '/enc', '/e', '-EC'])
      expect(suspiciousStartupCommand(`powershell.exe -NoP ${flag} SQBFAFgA`), flag).toBe(true);
    expect(suspiciousStartupCommand('"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -enc')).toBe(true);
    for (const cmd of [
      'powershell.exe -ExecutionPolicy Bypass -File C:\\x.ps1',
      'powershell.exe -Exec Bypass -File C:\\x.ps1',
      'powershell.exe -ex bypass -File C:\\x.ps1',
      'powershell.exe -NoProfile -File C:\\enc\\x.ps1',
      'powershell.exe -encx foo',
      'C:\\Tools\\app.exe -enc SQBFAFgA',
    ])
      expect(suspiciousStartupCommand(cmd), cmd).toBe(false);
  });

  it('treats a failed block (status 107) as an active threat', () => {
    const s = parseStatus(status({ threats: [{ name: 'Trojan:Win32/Test', severity: 5, detected: null, status: 107, path: '' }] }), NOW);
    expect(s.threats[0]!.status).toBe('block failed');
    expect(buildFindings({ ...s, choices: {} }, null).map((x) => x.id)).toContain('threats');
    expect(parseStatus(status({ threats: [{ name: 'T', severity: 5, detected: null, status: 6, path: '' }] }), NOW).threats[0]!.status).toBe('blocked');
  });
});

describe('elevated scripts', () => {
  it('contain only fixed commands and verify real-time protection', () => {
    const off = elevatedScript({ kind: 'protection', id: 'realtime', on: false });
    expect(off).toContain('Set-MpPreference -DisableRealtimeMonitoring $true');
    expect(off).toContain('Tamper Protection');
    expect(off).toContain("Set-Content -LiteralPath $out");
    expect(elevatedScript({ kind: 'protection', id: 'uac', on: false })).toMatch(/ConsentPromptBehaviorAdmin -Value 0[\s\S]*PromptOnSecureDesktop -Value 0/);
    expect(elevatedScript({ kind: 'protection', id: 'uac', on: true })).toContain('EnableLUA -Value 1');
    expect(elevatedScript({ kind: 'protection', id: 'firewall', on: false })).toContain('-Enabled False');
    expect(elevatedScript({ kind: 'fix', id: 'smb1-off' })).toContain('EnableSMB1Protocol $false');
    expect(elevatedScript({ kind: 'fix', id: 'firewall-on' })).toBe(elevatedScript({ kind: 'protection', id: 'firewall', on: true }));
    expect(() => elevatedScript({ kind: 'fix', id: 'proxy-off' })).toThrow();
    // Never an encoded command, never a download.
    for (const id of ['realtime', 'firewall', 'smartscreen', 'uac'] as const) expect(elevatedScript({ kind: 'protection', id, on: false })).not.toMatch(/-(e|enc|encodedcommand)\s|Invoke-Expression|\biex\b|DownloadString|Invoke-WebRequest|\biwr\b/i);
  });

  it('admin cleanup only touches its fixed folders, skipping links', () => {
    const s = adminCleanScript(['windows-temp', 'update-cache']);
    expect(s).toContain("Join-Path $env:SystemRoot 'Temp'");
    expect(s).toContain('SoftwareDistribution\\Download');
    expect(s).not.toContain('WER');
    // Never -Recurse (Windows PowerShell follows folder links with it); links are skipped by hand,
    // and nothing outside the starting folder is touched.
    expect(s).not.toContain('-Recurse');
    expect(s.match(/ReparsePoint/g)?.length).toBeGreaterThanOrEqual(3);
    expect(s).toContain('StartsWith($root');
    expect(s).toContain("TrimEnd('\\') + '\\'");
  });

  it('reads Defender scan output', () => {
    expect(parseScanOutput('Scan starting...\nScan finished.\nScanning C:\\ found no threats.', 0)).toMatchObject({ ok: true, threats: 0 });
    expect(parseScanOutput('Scanning C:\\ found 2 threats.', 2)).toMatchObject({ ok: true, threats: 2 });
    expect(parseScanOutput('Scan cancelled', 1).ok).toBe(false);
    expect(parseScanOutput('Scan starting...\nScan was canceled by the user.', 1).ok).toBe(false);
    // A scanned path that contains "cancel" is not a cancelled scan.
    expect(parseScanOutput('Scan starting...\nScan finished.\nScanning D:\\cancelled-orders found no threats.', 0)).toMatchObject({ ok: true, threats: 0 });
    expect(parseScanOutput('CmdTool: Failed with hr = 0x80508023', 2147500037)).toMatchObject({ ok: false, threats: null });
  });
});

describe('security service (dry run)', () => {
  it('switches protection, remembers the choice, detects drift and fixes', async () => {
    const be = new DryRunSecurity(null, { status: status(), deep: FAKE_DEEP, scanMs: 30 });
    const svc = new SecurityService(be, path.join(tmp, 'sec', 'security-state.json'));
    let s = await svc.setProtection('realtime', false);
    expect(s.defender.realtime).toBe(false);
    expect(s.choices).toEqual({ realtime: false });
    expect(be.ops).toEqual(['realtime=false']);
    // Windows turns it back on: drift is reported, and not re-applied while UAC would prompt.
    await be.elevated({ kind: 'protection', id: 'realtime', on: true });
    s = await svc.snapshot();
    expect(svc.drift(s)).toEqual(['realtime']);
    expect(await svc.reapply()).toEqual(['realtime']);
    expect(be.ops.at(-1)).toBe('realtime=true');
    // With admin prompts off it re-applies silently.
    await svc.setProtection('uac', false);
    await be.elevated({ kind: 'protection', id: 'realtime', on: true });
    expect(await svc.reapply()).toEqual([]);
    expect((await svc.snapshot()).defender.realtime).toBe(false);
    // Fixing it clears the remembered "off" choice.
    s = await svc.fix('realtime-on');
    expect(s.defender.realtime).toBe(true);
    expect(s.choices.realtime).toBeUndefined();
    // Choices survive a restart.
    const again = new SecurityService(be, path.join(tmp, 'sec', 'security-state.json'));
    expect((await again.snapshot()).choices).toEqual({ uac: false });
  });

  it('proxy-off also clears a proxy script, so the finding goes away', async () => {
    const be = new DryRunSecurity(null, { status: status(), deep: { ...structuredClone(FAKE_DEEP), proxy: { enable: 0, server: '', pac: 'http://wpad.example/proxy.pac' } } });
    const svc = new SecurityService(be, path.join(tmp, 'sec4', 's.json'));
    expect((await svc.deep(true)).findings.find((x) => x.id === 'proxy')?.fix).toBe('proxy-off');
    await svc.fix('proxy-off');
    expect(be.ops).toEqual(['proxy-off']);
    expect((await svc.deep(true)).findings.some((x) => x.id === 'proxy')).toBe(false);
  });

  it('runs and cancels a scan', async () => {
    const be = new DryRunSecurity(null, { status: status(), deep: FAKE_DEEP, scanMs: 40 });
    const svc = new SecurityService(be, path.join(tmp, 'sec2', 's.json'));
    expect(svc.startScan('quick', null).running).toBe(true);
    expect(() => svc.startScan('full', null)).toThrow('already running');
    await new Promise((r) => setTimeout(r, 120));
    expect(svc.scan()).toMatchObject({ running: false, ok: true, threatsFound: 0 });
    const be2 = new DryRunSecurity(null, { status: status(), deep: FAKE_DEEP, scanMs: 5000 });
    const svc2 = new SecurityService(be2, path.join(tmp, 'sec3', 's.json'));
    svc2.startScan('full', null);
    svc2.cancelScan();
    await new Promise((r) => setTimeout(r, 30));
    expect(svc2.scan()).toMatchObject({ running: false, ok: false, result: 'Scan cancelled.' });
  });
});

describe('cleaner', () => {
  const root = path.join(tmp, 'clean');
  const old = (p: string, content = 'x'.repeat(1000)) => {
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
    const t = (NOW - 3 * 86_400_000) / 1000;
    utimesSync(p, t, t);
  };
  const fresh = (p: string) => {
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, 'new');
  };
  const defs = defaultCategories({}, root);
  const dir = (id: string, i = 0) => path.join(root, id, String(i));

  it('measures, then cleans only eligible files', async () => {
    old(path.join(dir('user-temp'), 'a.tmp'));
    old(path.join(dir('user-temp'), 'sub', 'b.tmp'));
    fresh(path.join(dir('user-temp'), 'installer-in-progress.tmp')); // < 24 h: kept
    old(path.join(dir('user-temp'), 'deism-studio', 'audio-helper.ps1')); // our own folder: kept
    // Browser: only cache folders inside profiles; cookies/history stay.
    old(path.join(dir('browser-cache'), 'Default', 'Cache', 'Cache_Data', 'f_000001'));
    old(path.join(dir('browser-cache'), 'Default', 'Code Cache', 'js', 'x'));
    old(path.join(dir('browser-cache'), 'Default', 'Cookies'));
    old(path.join(dir('browser-cache'), 'Default', 'History'));
    old(path.join(dir('browser-cache'), 'Default', 'Login Data'));
    // Thumbnails: only thumbcache_*.db
    old(path.join(dir('thumbnails'), 'thumbcache_256.db'));
    old(path.join(dir('thumbnails'), 'iconcache_32.db'));
    // A junction/symlink pointing outside must never be followed.
    const outside = path.join(tmp, 'outside');
    old(path.join(outside, 'precious.txt'));
    let linked = false;
    try {
      symlinkSync(outside, path.join(dir('user-temp'), 'link'), 'junction');
      linked = true;
    } catch {
      /* not permitted on this machine */
    }

    const opt = new Optimizer(defs, { dryRun: false, fixture: true });
    const a = await opt.analyze();
    const cat = (id: string) => a.categories.find((c) => c.id === id)!;
    expect(cat('user-temp').files).toBe(2);
    expect(cat('browser-cache').files).toBe(2);
    expect(cat('thumbnails').files).toBe(1);

    const { result } = await opt.clean(['user-temp', 'browser-cache', 'thumbnails']);
    expect(result.removedFiles).toBe(5);
    expect(result.freedBytes).toBe(5000);
    expect(existsSync(path.join(dir('user-temp'), 'a.tmp'))).toBe(false);
    expect(existsSync(path.join(dir('user-temp'), 'sub'))).toBe(false); // emptied folder removed
    expect(existsSync(path.join(dir('user-temp'), 'installer-in-progress.tmp'))).toBe(true);
    expect(existsSync(path.join(dir('user-temp'), 'deism-studio', 'audio-helper.ps1'))).toBe(true);
    expect(existsSync(path.join(dir('browser-cache'), 'Default', 'Cookies'))).toBe(true);
    expect(existsSync(path.join(dir('browser-cache'), 'Default', 'History'))).toBe(true);
    expect(existsSync(path.join(dir('browser-cache'), 'Default', 'Login Data'))).toBe(true);
    expect(existsSync(path.join(dir('browser-cache'), 'Default', 'Cache'))).toBe(true); // cache folder itself kept
    expect(existsSync(path.join(dir('thumbnails'), 'iconcache_32.db'))).toBe(true);
    expect(existsSync(path.join(outside, 'precious.txt'))).toBe(true);
    if (linked) expect(existsSync(path.join(dir('user-temp'), 'link'))).toBe(true);
    expect(opt.snapshot().categories.find((c) => c.id === 'user-temp')?.files).toBe(0);
  });

  it('dry run counts but deletes nothing, and refuses unknown categories', async () => {
    old(path.join(dir('crash-dumps'), 'app.dmp'));
    const opt = new Optimizer(defs, { dryRun: true, fixture: true });
    await opt.analyze();
    const { result } = await opt.clean(['crash-dumps']);
    expect(result).toMatchObject({ dryRun: true, removedFiles: 1, freedBytes: 1000 });
    expect(existsSync(path.join(dir('crash-dumps'), 'app.dmp'))).toBe(true);
    await expect(opt.clean(['../../etc'])).rejects.toThrow('Unknown cleanup category');
  });

  it('Cancel stops a running cleanup and reports what was deleted so far', async () => {
    for (let i = 0; i < 400; i++) old(path.join(dir('app-cache'), `f${i}.bin`));
    old(path.join(dir('shader-cache'), 'later.bin'));
    const opt = new Optimizer(defs, { dryRun: false, fixture: true });
    await opt.analyze();
    expect(opt.cancel()).toBe(false); // nothing running yet
    const running = opt.clean(['app-cache', 'shader-cache']);
    // A second cleanup while one runs is refused.
    await expect(opt.clean(['app-cache'])).rejects.toThrow();
    expect(opt.cancel()).toBe(true);
    const { result } = await running;
    expect(result.cancelled).toBe(true);
    expect(result.removedFiles).toBeLessThan(400);
    // The category after the stop was never started.
    expect(existsSync(path.join(dir('shader-cache'), 'later.bin'))).toBe(true);
    expect(opt.snapshot().lastClean?.cancelled).toBe(true);
    // The next cleanup runs normally.
    const { result: again } = await opt.clean(['app-cache', 'shader-cache']);
    expect(again.cancelled).toBeUndefined();
    expect(existsSync(path.join(dir('shader-cache'), 'later.bin'))).toBe(false);
  });

  it('real categories point only at cache and temp folders', () => {
    const real = defaultCategories({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local', APPDATA: 'C:\\Users\\x\\AppData\\Roaming', TEMP: 'C:\\Users\\x\\AppData\\Local\\Temp', SystemRoot: 'C:\\Windows', ProgramData: 'C:\\ProgramData' });
    for (const d of real) for (const r of d.roots) expect(r).toMatch(/temp|cache|crashdumps|wer\\report|explorer|user data|profiles|opera|softwaredistribution\\download|spotify\\data|d3dscache|dxcache|glcache|vkcache|dxccache/i);
    expect(real.find((d) => d.id === 'browser-cache')!.subdirs).not.toContain('Cookies');
    expect(real.filter((d) => d.safe).every((d) => !d.admin)).toBe(true);
  });
});

describe('startup apps', () => {
  it('parses StartupApproved state and only lets per-user items be switched', () => {
    const r = parseStartup(JSON.stringify({
      startup: [
        { name: 'Discord', cmd: '"C:\\Users\\x\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe', loc: 'user-run', state: 2 },
        { name: 'Spotify', cmd: 'C:\\Spotify.exe', loc: 'user-run', state: 3 },
        { name: 'RtkAudUService', cmd: 'C:\\Windows\\rtk.exe', loc: 'machine-run', state: 6 },
        { name: 'OneNote.lnk', cmd: 'C:\\x\\OneNote.lnk', loc: 'user-folder', state: 7 },
      ],
      drives: { letter: 'C:', label: 'OS', size: 1000, free: 250 },
    }));
    expect(r.startup.map((s) => [s.name, s.enabled, s.canToggle])).toEqual([
      ['Discord', true, true],
      ['RtkAudUService', true, false],
      ['OneNote', false, true],
      ['Spotify', false, true],
    ]);
    expect(r.startup[0]!.id).toBe(startupId('user-run', 'Discord'));
    expect(r.drives).toEqual([{ letter: 'C:', label: 'OS', sizeBytes: 1000, freeBytes: 250 }]);
  });
});

describe('validation', () => {
  it('names, notes and widgets', () => {
    expect(cleanName('  Jo\u202edan \n\t  ')).toBe('Jodan');
    expect(cleanName('x'.repeat(50))).toHaveLength(24);
    expect(cleanNotes('line 1\nline 2\u0007')).toBe('line 1\nline 2');
    expect(cleanWidgets(['health', 'nope', 'health', 'usage'])).toEqual(['health', 'usage']);
    expect(vSettingsPatch({ userName: ' Alex ', dashWidgets: ['notes', 'links'], clock24: true })).toEqual({ userName: 'Alex', dashWidgets: ['notes', 'links'], clock24: true });
    expect(() => vSettingsPatch({ userName: 5 })).toThrow();
    expect(() => vSettingsPatch({ dashWidgets: 'health' })).toThrow();
    const d = sanitizeData({ settings: { userName: 'Sam\u0000', dashWidgets: ['bogus', 'notes'], notes: 'hi' } }, []);
    expect(d.settings).toMatchObject({ userName: 'Sam', dashWidgets: ['notes'], notes: 'hi' });
    expect(sanitizeData({}, []).settings.dashWidgets.length).toBeGreaterThan(3);
  });

  it('security and optimize requests', () => {
    expect(vProtectionSet({ id: 'realtime', on: false })).toEqual({ id: 'realtime', on: false });
    expect(() => vProtectionSet({ id: 'tamper', on: false })).toThrow();
    expect(() => vProtectionSet({ id: 'realtime', on: 'no' })).toThrow();
    expect(vFix('smb1-off')).toBe('smb1-off');
    expect(() => vFix('format-c')).toThrow();
    expect(vScanKind('custom')).toBe('custom');
    expect(() => vScanKind('C:\\')).toThrow();
    expect(vCleanIds(['user-temp', 'user-temp'])).toEqual(['user-temp']);
    expect(() => vCleanIds(['C:\\Windows'])).toThrow();
    expect(() => vCleanIds([])).toThrow();
    expect(vStartupToggle({ id: 'user-run:0123456789abcdef', enabled: false }).enabled).toBe(false);
    expect(() => vStartupToggle({ id: 'Discord', enabled: false })).toThrow();
  });
});

// Read-only against this PC: nothing is changed, scanned or deleted.
describe.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('this PC (read-only)', () => {
  it('reads real security status and runs the deep check', async () => {
    const be = new RealSecurity();
    const s = parseStatus(await be.status());
    console.log('[real] defender', JSON.stringify(s.defender), 'firewall', JSON.stringify(s.firewall), 'uac', s.uac, 'smartscreen', s.smartscreen, 'secureBoot', s.secureBoot, 'rdp', s.rdp, 'smb1', s.smb1, 'lastUpdate', JSON.stringify(s.lastUpdate), 'threats', s.threats.length);
    expect(typeof s.defender.available).toBe('boolean');
    expect(s.firewall.public === null || typeof s.firewall.public === 'boolean').toBe(true);
    const raw = await be.deep();
    const f = buildFindings({ ...s, choices: {} }, raw);
    console.log('[real] deep:', raw.procs.length, 'programs,', raw.startup.length, 'startup entries,', f.length, 'findings:', f.map((x) => `${x.severity}:${x.title}`).join(' | '));
    expect(raw.procs.length).toBeGreaterThan(5);
  }, 180_000);

  it('measures junk and lists startup apps', async () => {
    const opt = new Optimizer(defaultCategories(), { dryRun: true, fixture: false });
    const a = await opt.analyze();
    console.log('[real] junk:', a.categories.map((c) => `${c.id}=${c.bytes === null ? '?' : Math.round(c.bytes / 1048576)}MB/${c.files}`).join(' '), '| startup:', a.startup.map((x) => `${x.name}${x.enabled ? '' : '(off)'}`).join(', '), '| drives:', a.drives.map((d) => `${d.letter} ${Math.round(d.freeBytes / 1e9)}GB free`).join(', '));
    expect(a.analyzedAt).not.toBeNull();
    expect(a.drives.length).toBeGreaterThan(0);
  }, 120_000);
});