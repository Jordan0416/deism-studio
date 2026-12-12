/**
 * Fans connect on their own (LibreHardwareMonitor setup, dry run only) and
 * real pictures (site icons from a fake fetcher, program icons from a fake
 * Windows icon reader). Nothing here touches the real PC or the internet.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FanController } from '../src/main/system/fans';
import { buildLhmConfig, DryRunLhm, findLhm, LHM_TASK, LhmManager, lhmConfigReady, lhmSetupScript, readLhmConfig } from '../src/main/system/lhm';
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
  const s = lhmSetupScript({ exe: "C:\\Tools\\Bob's LHM\\LibreHardwareMonitor.exe", user: 'PC\\bob', port: 8085 });

  it('quotes paths safely and only touches its own task', () => {
    expect(s).toContain("$exe = 'C:\\Tools\\Bob''s LHM\\LibreHardwareMonitor.exe'");
    expect(s).toContain("$user = 'PC\\bob'");
    expect(s).toContain(`-TaskName '${LHM_TASK}'`);
    expect(s).toContain('-RunLevel Highest');
    expect(s).toContain('-AtLogOn -User $user');
    expect(s).toContain("'runWebServerMenuItem' = 'true'");
    expect(s).toContain("'listenerIp' = '127.0.0.1'");
    expect(s).toContain("'authenticationEnabled' = 'false'");
    // Closes LHM first (it rewrites its settings when it exits).
    expect(s.indexOf('Stop-Process')).toBeLessThan(s.indexOf('$doc.Save($cfg)'));
  });

  it('installs with winget only when LibreHardwareMonitor is missing', () => {
    expect(s).toContain("install --id 'LibreHardwareMonitor.LibreHardwareMonitor' -e --silent");
    expect(lhmSetupScript({ exe: null, user: 'PC\\bob', port: 8085 })).toContain("$exe = ''");
  });
});

describe('LhmManager (dry run)', () => {
  it('does nothing until set up, then starts LibreHardwareMonitor on its own', async () => {
    const be = new DryRunLhm();
    const m = new LhmManager(be, { minKickGapMs: 0 });
    expect(await m.kick()).toBe(false);
    expect(be.log).toEqual([]);
    expect((await m.refresh()).autoStart).toBe(false);
    const st = await m.setup();
    expect(st).toMatchObject({ installed: true, autoStart: true, phase: 'starting', dryRun: true });
    expect(be.log).toEqual(['install+setup']);
    // LHM closed later: the next disconnected check starts it again, without setup.
    be.isRunning = false;
    m.connected();
    expect(await m.kick()).toBe(true);
    expect(be.log).toEqual(['install+setup', 'start-task']);
    expect(be.isRunning).toBe(true);
  });

  it('starts at most once a minute', async () => {
    const be = new DryRunLhm({ installed: true });
    be.task = true;
    const m = new LhmManager(be);
    expect(await m.kick()).toBe(true);
    be.isRunning = false;
    expect(await m.kick()).toBe(false);
    expect(be.log.filter((l) => l === 'start-task')).toHaveLength(1);
  });

  it('reports a failed setup', async () => {
    const be = new DryRunLhm();
    be.setup = async () => {
      throw new Error('You cancelled the Windows permission prompt, so nothing was changed.');
    };
    const m = new LhmManager(be);
    await expect(m.setup()).rejects.toThrow('cancelled');
    expect(m.status()).toMatchObject({ phase: 'idle', autoStart: false, error: expect.stringContaining('cancelled') });
  });

  it('FanController starts LibreHardwareMonitor when fans are not connected', async () => {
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
    expect(s.error).toMatch(/asks for a password.*Set up fans/);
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
