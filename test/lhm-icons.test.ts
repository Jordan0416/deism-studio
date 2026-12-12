/**
 * Fans connect on their own (LibreHardwareMonitor setup, dry run only) and
 * real pictures (site icons from a fake fetcher, program icons from a fake
 * Windows icon reader). Nothing here touches the real PC or the internet.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FanController } from '../src/main/system/fans';
import { buildLhmConfig, DryRunLhm, findLhm, LHM_PINNED, LHM_TASK, LhmManager, lhmConfigReady, lhmLauncherScript, lhmSetupScript, parseLaunchStatus, PAWNIO_PINNED, readLhmConfig } from '../src/main/system/lhm';
import { exeFromCommand, type Fetcher, IconService, iconLinks, manifestIcons, rankIcons, sniff } from '../src/main/icons';
import { vIconKey } from '../src/shared/ipc';

const dir = mkdtempSync(path.join(os.tmpdir(), 'ds-lhm-icons-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('LibreHardwareMonitor settings file', () => {
  it('writes a fresh file with the web server on, local only, no password, hidden in the tray', () => {
    const xml = buildLhmConfig(null);
    expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    const m = readLhmConfig(xml);
    expect(Object.fromEntries(m)).toEqual({
      runWebServerMenuItem: 'true',
      listenerIp: '127.0.0.1',
      listenerPort: '8085',
      authenticationEnabled: 'false',
      startMinMenuItem: 'true',
      minTrayMenuItem: 'true',
      minCloseMenuItem: 'true',
    });
    expect(lhmConfigReady(xml)).toBe(true);
  });

  it('keeps the user\'s other settings and removes the web sign-in', () => {
    const existing = '<?xml version="1.0" encoding="utf-8"?><configuration><appSettings><add key="mainForm.Width" value="470" /><add key="runWebServerMenuItem" value="false" /><add key="authenticationEnabled" value="true" /><add key="authenticationUserName" value="me" /><add key="authenticationPassword" value="abc" /><add key="note" value="a &amp; &quot;b&quot;" /></appSettings></configuration>';
    expect(lhmConfigReady(existing)).toBe(false);
    const m = readLhmConfig(buildLhmConfig(existing, 8099));
    expect(m.get('mainForm.Width')).toBe('470');
    expect(m.get('note')).toBe('a & "b"');
    expect(m.get('runWebServerMenuItem')).toBe('true');
    expect(m.get('authenticationEnabled')).toBe('false');
    expect(m.get('listenerPort')).toBe('8099');
    expect(m.has('authenticationUserName')).toBe(false);
    expect(m.has('authenticationPassword')).toBe(false);
  });

  it('tolerates a broken file', () => {
    expect(readLhmConfig('not xml').size).toBe(0);
    expect(readLhmConfig(null).size).toBe(0);
  });
});

describe('finding LibreHardwareMonitor', () => {
  const files = new Set([
    'C:\\U\\AppData\\Local\\Microsoft\\WinGet\\Packages\\LibreHardwareMonitor.LibreHardwareMonitor_Microsoft.Winget.Source_8wekyb3d8bbwe\\LibreHardwareMonitor.exe',
  ]);
  const tree: Record<string, string[]> = {
    'C:\\U\\AppData\\Local\\Microsoft\\WinGet\\Packages': ['Some.Other_x', 'LibreHardwareMonitor.LibreHardwareMonitor_Microsoft.Winget.Source_8wekyb3d8bbwe'],
  };
  const exists = (p: string) => files.has(p);
  const list = (d: string) => {
    if (!tree[d]) throw new Error('ENOENT');
    return tree[d]!;
  };

  it('finds a winget install', () => {
    expect(findLhm(['C:\\Nope', 'C:\\U\\AppData\\Local\\Microsoft\\WinGet\\Packages'], exists, list)).toBe([...files][0]);
  });

  it('returns null when it is not on the PC', () => {
    expect(findLhm(['C:\\Nope'], exists, list)).toBeNull();
  });
});

describe('the one-time setup script', () => {
  const s = lhmSetupScript({ exe: "C:\\Tools\\Bob's LHM\\LibreHardwareMonitor.exe", user: 'PC\\bob' });
  const launcher = lhmLauncherScript();
  const embedded = Buffer.from(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(s)![1]!, 'base64').toString('utf8');

  it('quotes paths safely and only touches its own task', () => {
    expect(s).toContain("$found = 'C:\\Tools\\Bob''s LHM\\LibreHardwareMonitor.exe'");
    expect(s).toContain("$user = 'PC\\bob'");
    expect(s).toContain(`-TaskName '${LHM_TASK}'`);
    expect(s).toContain('-RunLevel Highest');
    expect(s).toContain('-AtLogOn -User $user');
    expect(lhmSetupScript({ exe: null, user: 'PC\\bob' })).toContain("$found = ''");
  });

  it('runs only files in the admin-only helper folder with administrator rights', () => {
    // The task runs the launcher from Program Files, not the user-writable winget or Downloads copy.
    expect(s).toContain("$helper = Join-Path $env:ProgramFiles 'Deism Studio Fan Helper'");
    expect(s).toContain("$launch = Join-Path $helper 'launch.ps1'");
    expect(s).toMatch(/New-ScheduledTaskAction -Execute \$ps -Argument \('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' \+ \$launch/);
    expect(s).toContain('Copy-Item -Path (Join-Path $src \'*\') -Destination $dest');
    expect(launcher).toContain("$exe = Join-Path $PSScriptRoot 'LibreHardwareMonitor\\LibreHardwareMonitor.exe'");
    // A copy loose in Downloads isn't copied wholesale (that would copy the whole folder).
    expect(s).toContain("(Split-Path -Leaf $dir) -match 'libre|hardware|lhm'");
  });

  it('installs with winget, else downloads the pinned release and checks its fingerprint', () => {
    expect(s).toContain("install --id 'LibreHardwareMonitor.LibreHardwareMonitor' -e --silent");
    expect(s.indexOf('install --id')).toBeLessThan(s.indexOf(LHM_PINNED.url));
    expect(s).toContain(`Get-Pinned '${LHM_PINNED.url}' '${LHM_PINNED.sha256}'`);
    expect(s).toContain('(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $sha');
    expect(LHM_PINNED.url).toMatch(/^https:\/\/github\.com\/LibreHardwareMonitor\/LibreHardwareMonitor\/releases\/download\//);
    expect(LHM_PINNED.sha256).toMatch(/^[0-9A-F]{64}$/);
  });

  it('installs the PawnIO driver only for LibreHardwareMonitor 0.9.5 and newer, and only if missing', () => {
    expect(s).toContain("$ver -ge [Version]'0.9.5'");
    expect(s).toContain(`Get-Pinned '${PAWNIO_PINNED.url}' '${PAWNIO_PINNED.sha256}'`);
    expect(s).toContain("-ArgumentList '-install', '-silent'");
    expect(s.indexOf('$hasPawn = ')).toBeLessThan(s.indexOf(PAWNIO_PINNED.url));
    expect(PAWNIO_PINNED.sha256).toMatch(/^[0-9A-F]{64}$/);
  });

  it('picks a free port and hands it to the launcher', () => {
    expect(s).toContain('foreach ($p in 8085..8099)');
    expect(s).toContain("Replace('__DEISM_PORT__', [string]$port)");
    expect(s).toContain('port = $port');
    expect(embedded).toBe(launcher);
  });

  it('the launcher fixes the settings and restarts LibreHardwareMonitor only when it isn\'t answering', () => {
    expect(launcher).toContain('$port = __DEISM_PORT__');
    expect(launcher).toContain("'runWebServerMenuItem' = 'true'");
    expect(launcher).toContain("'listenerIp' = '127.0.0.1'");
    expect(launcher).toContain("'authenticationEnabled' = 'false'");
    expect(launcher).toContain("'listenerPort' = [string]$port");
    // Answering already: leave it alone.
    expect(launcher.indexOf("if (Test-Lhm) { Save-Status $true ''; exit 0 }")).toBeLessThan(launcher.indexOf('Stop-Process'));
    // Closes LHM before writing its settings (it rewrites them when it exits).
    expect(launcher.indexOf('Stop-Process')).toBeLessThan(launcher.indexOf('Set-LhmConfig ([IO.Path]'));
    // Gives a freshly started copy time before deciding it's stuck.
    expect(launcher).toContain('AddSeconds(-45)');
    expect(launcher).toContain('$q.Proxy = $null');
    // Windows PowerShell 5.1 reads it without surprises.
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(launcher)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('both scripts parse in Windows PowerShell (parsed only, never run)', () => {
    const f1 = path.join(dir, 'setup.ps1');
    const f2 = path.join(dir, 'launch.ps1');
    writeFileSync(f1, s);
    writeFileSync(f2, launcher.replace('__DEISM_PORT__', '8085'));
    const cmd = `foreach ($f in @('${f1}','${f2}')) { $e = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$null, [ref]$e); 'ERR ' + $e.Count; $e | ForEach-Object { $_.Message } }`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true });
    expect(out.trim().split(/\r?\n/)).toEqual(['ERR 0', 'ERR 0']);
  });

  it('reads the launcher\'s report', () => {
    expect(parseLaunchStatus('\ufeff{"ok":false,"error":"missing","port":8090,"at":"2026-12-12T10:00:00Z"}')).toEqual({ ok: false, error: 'missing', port: 8090, at: '2026-12-12T10:00:00Z' });
    expect(parseLaunchStatus('{"ok":true,"port":80}')?.port).toBeNull();
    expect(parseLaunchStatus('garbage')).toBeNull();
    expect(parseLaunchStatus(null)).toBeNull();
  });
});

describe('LhmManager (dry run)', () => {
  it('without automatic setup: nothing until set up, then the task runs on its own', async () => {
    const be = new DryRunLhm();
    const m = new LhmManager(be, { minKickGapMs: 0 });
    m.arm();
    expect(await m.kick()).toBe(false);
    expect(be.log).toEqual([]);
    expect((await m.refresh()).autoStart).toBe(false);
    const st = await m.setup();
    expect(st).toMatchObject({ installed: true, autoStart: true, phase: 'starting', dryRun: true, auto: false });
    expect(be.log).toEqual(['install+setup']);
    // LHM closed later: the next disconnected check runs the task again, without setup.
    m.connected();
    expect(await m.kick()).toBe(true);
    expect(be.log).toEqual(['install+setup', 'start-task']);
  });

  it('runs the task at most once a minute', async () => {
    const be = new DryRunLhm({ installed: true });
    be.task = true;
    const m = new LhmManager(be);
    expect(await m.kick()).toBe(true);
    expect(await m.kick()).toBe(false);
    expect(be.log.filter((l) => l === 'start-task')).toHaveLength(1);
  });

  it('reports a failed setup', async () => {
    const be = new DryRunLhm();
    be.nextSetup = 'cancel';
    const m = new LhmManager(be);
    await expect(m.setup()).rejects.toThrow('cancelled');
    expect(m.status()).toMatchObject({ phase: 'idle', autoStart: false, error: expect.stringContaining('cancelled') });
  });

  it('sets itself up without a click, but only once the window is up', async () => {
    const be = new DryRunLhm();
    const seen: string[] = [];
    const m = new LhmManager(be, { minKickGapMs: 0, auto: true, onChange: (s) => seen.push(`${s.phase}${s.auto ? '*' : ''}`) });
    await m.kick();
    await new Promise((r) => setTimeout(r, 5));
    expect(be.log).toEqual([]); // not armed yet: no prompt without a window
    m.arm();
    await m.kick();
    await new Promise((r) => setTimeout(r, 5));
    expect(be.log).toEqual(['install+setup']);
    expect(m.status()).toMatchObject({ autoStart: true, auto: true, phase: 'starting' });
    expect(seen).toContain('setting-up*');
    expect(seen.at(-1)).toBe('starting*');
  });

  it('after "No" to the Windows prompt it doesn\'t ask again this run; a click still works', async () => {
    const be = new DryRunLhm();
    be.nextSetup = 'cancel';
    const m = new LhmManager(be, { minKickGapMs: 0, auto: true, autoRetryGapMs: 0 });
    m.arm();
    expect(await m.autoSetup()).toBe(false);
    expect(await m.autoSetup()).toBe(false);
    expect(be.log).toEqual(['install+setup']);
    be.nextSetup = 'ok';
    await m.setup();
    expect(m.status().autoStart).toBe(true);
  });

  it('retries a failed download later, at most 3 times a run', async () => {
    const be = new DryRunLhm();
    be.nextSetup = 'offline';
    const m = new LhmManager(be, { auto: true, autoRetryGapMs: 60_000 });
    m.arm();
    expect(await m.autoSetup()).toBe(false);
    expect(await m.autoSetup()).toBe(false); // too soon
    expect(be.log).toHaveLength(1);
    const fast = new LhmManager(be, { auto: true, autoRetryGapMs: 0 });
    fast.arm();
    for (let i = 0; i < 5; i++) await fast.autoSetup();
    expect(be.log).toHaveLength(4);
    expect(fast.status().error).toMatch(/internet/);
  });

  it('sets up again when the launcher reports it can\'t fix things on its own', async () => {
    const be = new DryRunLhm({ installed: true });
    be.task = true;
    be.status = { ok: false, error: 'LibreHardwareMonitor is missing from the Deism Studio Fan Helper folder.', port: 8085, at: null };
    const m = new LhmManager(be, { minKickGapMs: 0, auto: true });
    m.arm();
    await m.kick();
    await m.kick();
    expect(be.log.filter((l) => l === 'setup')).toHaveLength(0);
    await m.kick();
    await new Promise((r) => setTimeout(r, 5));
    expect(be.log.filter((l) => l === 'setup')).toHaveLength(1);
  });

  it('uses the port setup picked, remembers it, and FanController follows it', async () => {
    const stateFile = path.join(dir, 'lhm.json');
    const be = new DryRunLhm();
    be.setupPort = 8091;
    const m = new LhmManager(be, { stateFile });
    expect(m.port()).toBe(8085);
    await m.setup();
    expect(m.port()).toBe(8091);
    const again = new LhmManager(new DryRunLhm(), { stateFile });
    await again.load();
    expect(again.port()).toBe(8091);
    // The launcher's report wins (it's what LibreHardwareMonitor actually uses).
    const be2 = new DryRunLhm({ installed: true });
    be2.status = { ok: true, error: '', port: 8093, at: null };
    const m2 = new LhmManager(be2, { stateFile });
    await m2.refresh();
    expect(m2.port()).toBe(8093);

    const srv = createServer((_q, r) => r.end(JSON.stringify({ Text: 'Sensor', Children: [] })));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    let port = 1;
    const f = new FanController(() => port, { helper: m });
    expect((await f.snapshot()).connected).toBe(false);
    port = (srv.address() as AddressInfo).port;
    expect((await f.snapshot()).connected).toBe(true);
    await new Promise<void>((r) => srv.close(() => r()));
  });

  it('FanController runs the task when fans are not connected', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const freePort = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const be = new DryRunLhm({ installed: true });
    be.task = true;
    const helper = new LhmManager(be, { minKickGapMs: 0 });
    const s = await new FanController(freePort, { helper }).snapshot();
    expect(s.connected).toBe(false);
    expect(be.log).toContain('start-task');
    expect(s.helper).toMatchObject({ autoStart: true, phase: 'starting' });
  });
});
describe('fan control with older and password-protected LibreHardwareMonitor', () => {
  let srv: Server;
  const seen: string[] = [];
  let mode: 'old' | 'auth' = 'old';
  const start = () =>
    new Promise<number>((r) => {
      srv = createServer((req, res) => {
        seen.push(req.url ?? '');
        if (mode === 'auth') {
          res.statusCode = 401;
          return res.end('<html>401</html>');
        }
        const u = new URL(req.url ?? '/', 'http://x');
        // An older version: value=null isn't understood, ResetToDefault is.
        if (u.searchParams.get('value') === 'null') {
          res.statusCode = 500;
          return res.end();
        }
        res.end('{}');
      });
      srv.listen(0, '127.0.0.1', () => r((srv.address() as AddressInfo).port));
    });
  afterAll(() => new Promise<void>((r) => srv.close(() => r())));

  it('falls back to ResetToDefault, and explains a password prompt', async () => {
    const port = await start();
    const f = new FanController(port, { file: path.join(dir, 'fans.json') });
    await f.set('/lpc/x/control/0', null);
    expect(seen.slice(-2)).toEqual(['/Sensor?action=Set&id=%2Flpc%2Fx%2Fcontrol%2F0&value=null', '/Sensor?action=ResetToDefault&id=%2Flpc%2Fx%2Fcontrol%2F0']);
    mode = 'auth';
    const s = await f.snapshot();
    expect(s.connected).toBe(false);
    expect(s.error).toMatch(/asks for a password.*turns it off on its own/);
  });
});

// ----------------------------------------------------------------- icons ---

const png = (w: number) => {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(w, 20);
  return b;
};

function fakeWeb(pages: Record<string, { body: Buffer | string; type?: string; status?: number }>) {
  const hits: string[] = [];
  const fetcher: Fetcher = async (url) => {
    hits.push(url);
    const p = pages[url];
    const body = p ? (typeof p.body === 'string' ? Buffer.from(p.body) : p.body) : Buffer.alloc(0);
    return {
      ok: Boolean(p) && (p!.status ?? 200) < 400,
      url,
      headers: { get: (n: string) => (n === 'content-type' ? (p?.type ?? null) : n === 'content-length' ? String(body.length) : null) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
      text: async () => body.toString('utf8'),
    };
  };
  return { fetcher, hits };
}

describe('site icons', () => {
  it('reads icon links and manifests', () => {
    const html = `<head><link rel="icon" href="/favicon-32.png" sizes="32x32"><link rel='apple-touch-icon' href='/touch.png'>
      <link rel="mask-icon" href="/mask.svg"><link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/a.css">
      <link rel="icon" type="image/svg+xml" href="/logo.svg"><link rel="icon" href="http://insecure.example/x.png" sizes="512x512"></head>`;
    const r = iconLinks(html, 'https://tv.example/live');
    expect(r.manifest).toBe('https://tv.example/site.webmanifest');
    expect(r.icons).toEqual([
      { url: 'https://tv.example/favicon-32.png', size: 32 },
      { url: 'https://tv.example/touch.png', size: 180 },
      { url: 'https://tv.example/logo.svg', size: 1024 },
    ]);
    const mi = manifestIcons(JSON.stringify({ icons: [{ src: 'icons/512.png', sizes: '512x512' }, { src: 'mono.png', sizes: '512x512', purpose: 'monochrome' }, { src: 3 }] }), 'https://tv.example/site.webmanifest');
    expect(mi).toEqual([{ url: 'https://tv.example/icons/512.png', size: 512 }]);
    expect(rankIcons([...r.icons, ...mi]).map((c) => c.size)).toEqual([512, 180, 1024, 32]);
    expect(manifestIcons('broken', 'https://x/')).toEqual([]);
  });

  it('recognises pictures by their bytes', () => {
    expect(sniff(png(10))).toBe('png');
    expect(sniff(Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0]))).toBe('jpg');
    expect(sniff(Buffer.from([0, 0, 1, 0, 1, 0, 32, 32]))).toBe('ico');
    expect(sniff(Buffer.from('  <svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
    expect(sniff(Buffer.from('<!doctype html><html></html>'))).toBeNull();
  });

  it('downloads the biggest icon once, caches it, and remembers misses', async () => {
    const { fetcher, hits } = fakeWeb({
      'https://tv.example/live': { body: '<link rel="icon" href="/small.png" sizes="16x16"><link rel="manifest" href="/m.json">', type: 'text/html' },
      'https://tv.example/m.json': { body: JSON.stringify({ icons: [{ src: '/big.png', sizes: '512x512' }] }) },
      'https://tv.example/big.png': { body: png(512), type: 'application/octet-stream' },
      'https://tv.example/small.png': { body: png(16), type: 'image/png' },
    });
    const icons = new IconService(path.join(dir, 'icons'), fetcher, null);
    const url = await icons.site('https://tv.example/live');
    expect(url).toBe(`data:image/png;base64,${png(512).toString('base64')}`);
    expect(hits).not.toContain('https://tv.example/small.png');
    // A new app run reads it from disk, without the network.
    const offline = new IconService(path.join(dir, 'icons'), null, null);
    expect(await offline.site('https://tv.example/live')).toBe(url);
    // Nothing found: null, and remembered.
    const empty = fakeWeb({});
    const s2 = new IconService(path.join(dir, 'icons'), empty.fetcher, null);
    expect(await s2.site('https://nothing.example/')).toBeNull();
    const n = empty.hits.length;
    expect(await new IconService(path.join(dir, 'icons'), empty.fetcher, null).site('https://nothing.example/')).toBeNull();
    expect(empty.hits.length).toBe(n);
  });

  it('falls back to the well-known apple-touch-icon when the page is refused', async () => {
    const { fetcher } = fakeWeb({ 'https://blocked.example/apple-touch-icon.png': { body: png(180), type: 'image/png' } });
    expect(await new IconService(path.join(dir, 'icons2'), fetcher, null).site('https://blocked.example/watch')).toMatch(/^data:image\/png;base64,/);
  });

  it('never fetches in test mode or for non-https pages', async () => {
    const icons = new IconService(path.join(dir, 'icons3'), null, null);
    expect(await icons.site('https://tv.example/other')).toBeNull();
    const { fetcher, hits } = fakeWeb({});
    expect(await new IconService(path.join(dir, 'icons3'), fetcher, null).site('http://tv.example/')).toBeNull();
    expect(hits).toEqual([]);
  });
});

describe('program icons', () => {
  it('finds the exe in a startup command', () => {
    expect(exeFromCommand('"C:\\Program Files\\App\\app.exe" --minimized')).toBe('C:\\Program Files\\App\\app.exe');
    expect(exeFromCommand('C:\\Tools\\tray.exe -s')).toBe('C:\\Tools\\tray.exe');
    expect(exeFromCommand('rundll32.exe shell32.dll,Control_RunDLL')).toBeNull();
    expect(exeFromCommand('"C:\\x\\script.cmd"')).toBeNull();
  });

  it('asks Windows for the icon of an existing .exe only', async () => {
    const asked: string[] = [];
    const icons = new IconService(dir, null, async (exe) => (asked.push(exe), 'data:image/png;base64,AAAA'));
    expect(await icons.program(process.execPath)).toBe('data:image/png;base64,AAAA');
    expect(await icons.program(process.execPath)).toBe('data:image/png;base64,AAAA');
    expect(asked).toEqual([process.execPath]);
    expect(await icons.program('C:\\does\\not\\exist.exe')).toBeNull();
    expect(await icons.program(null)).toBeNull();
    expect(await icons.program(path.join(dir, 'notes.txt'))).toBeNull();
  });

  it('accepts only fixed icon keys from the renderer', () => {
    expect(vIconKey('watch:pluto')).toBe('watch:pluto');
    expect(vIconKey('link:3')).toBe('link:3');
    expect(vIconKey('vendor:icue')).toBe('vendor:icue');
    expect(vIconKey('cmd:"C:\\a\\b.exe" -x')).toBe('cmd:"C:\\a\\b.exe" -x');
    for (const bad of ['https://evil.example/', 'watch:../x', 'link:x', 'cmd:a\nb', 'cmd:' + 'x'.repeat(1200), 3, null]) expect(() => vIconKey(bad)).toThrow();
  });
});
