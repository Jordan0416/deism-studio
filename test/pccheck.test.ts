import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeCheckId, makeOwnerKeys, openReport, sealReport, validCheckId } from '../src/main/pccheck/crypto';
import { PcCheckService, newReports } from '../src/main/pccheck/service';
import { cmdFile, handleRelay, MAX_REPORTS_PER_CHECK, type RelayEnv } from '../src/relay/relay';
import { analyzePcReport, checkerTag, cleanRelayUrl, cleanReport, siteHit, type PcReport } from '../src/shared/pccheck';

const CHECKER = readFileSync(path.join(__dirname, '../resources/DeismPCCheck.ps1'), 'utf8');
const win = process.platform === 'win32';

function sample(id: string, over: Partial<PcReport> = {}): PcReport {
  return {
    v: 1, checkId: id, createdAt: '2026-12-01T12:00:00.000Z', durationMs: 900, admin: true,
    system: { os: 'Windows 11', build: '26100', bootTime: '2026-12-01T08:00:00.000Z', installDate: null },
    notes: [], files: [], recycle: [], recent: [], processes: [], drivers: [], prefetch: [], bam: [], browser: [], browsers: [], deleted: [], dma: null,
    ...over,
  };
}
const file = (name: string, over: Record<string, unknown> = {}) => ({ area: 'downloads', path: `%USERPROFILE%\\Downloads\\${name}`, name, size: 10, modified: null, created: null, from: null, signed: 'unsigned', publisher: null, ...over });

describe('PC check crypto', () => {
  it('seals to the owner key and opens only with it', () => {
    const a = makeOwnerKeys();
    const b = makeOwnerKeys();
    const sealed = sealReport('{"hello":1}', a.pub);
    expect(sealed.subarray(0, 5).toString()).toBe('DSPC1');
    expect(openReport(sealed, a)).toBe('{"hello":1}');
    expect(() => openReport(sealed, b)).toThrow(/wasn't made for your key/);
    const bad = Buffer.from(sealed);
    bad[100] = bad[100]! ^ 1;
    expect(() => openReport(bad, a)).toThrow(/changed on the way/);
    expect(() => openReport(Buffer.from('nope'), a)).toThrow(/isn't a Deism/);
  });

  it('check ids carry a tag only the owner secret makes', () => {
    const id = makeCheckId('s3cret');
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(validCheckId('s3cret', id)).toBe(true);
    expect(validCheckId('other', id)).toBe(false);
    expect(validCheckId('s3cret', `${id.slice(0, 16)}${'0'.repeat(16)}`)).toBe(false);
  });
});

describe('PC check reports', () => {
  it('cleanReport drops bad reports and strips IP addresses', () => {
    expect(cleanReport({ v: 2 })).toBeNull();
    expect(cleanReport({ v: 1, checkId: 'x' })).toBeNull();
    const r = cleanReport({ ...sample('a'.repeat(32)), files: [file('log 192.168.1.20.txt', { from: 'evil.com/<b>' }), 'junk'], notes: ['seen 10.0.0.1', 5] })!;
    expect(r.files).toHaveLength(1);
    expect(r.files[0]!.name).toBe('log [ip].txt');
    expect(r.files[0]!.from).toBeNull();
    expect(r.notes).toEqual(['seen [ip]']);
  });

  it('flags cheats, loaders, tools and bad drivers', () => {
    const r = sample('a'.repeat(32), {
      files: [file('Vape Loader.exe', { from: 'cheats.example' }), file('CheatEngine75.exe'), file('readme.txt'), file('setup.exe', { signed: 'valid' })] as PcReport['files'],
      recycle: [{ name: 'spoofer.exe', from: 'C:\\x', deleted: '2026-12-01T11:00:00.000Z', size: 5 }],
      recent: [{ name: 'aimbot config', target: 'C:\\gone\\aimbot.ini', opened: null, exists: false }],
      drivers: [{ name: 'dbk64', path: 'C:\\x\\dbk64.sys', signed: 'valid', publisher: null }, { name: 'odd', path: 'C:\\x\\odd.sys', signed: 'unsigned', publisher: null }],
      prefetch: [{ name: 'KDMAPPER.EXE-1A2B3C4D.pf', lastRun: null }],
    });
    const { verdict, findings } = analyzePcReport(r);
    expect(verdict).toBe('suspicious');
    const t = findings.map((f) => `${f.level}:${f.where}:${f.title}`);
    expect(t).toContain('high:file:Vape Loader.exe');
    expect(t).toContain('medium:file:CheatEngine75.exe');
    expect(t).toContain('high:recycle:spoofer.exe');
    expect(t).toContain('high:recent:aimbot config');
    expect(t).toContain('high:driver:dbk64');
    expect(t).toContain('medium:driver:odd');
    expect(t).toContain('high:prefetch:KDMAPPER.EXE');
    expect(t.join()).not.toContain('readme');
    expect(findings.find((f) => f.title === 'Vape Loader.exe')!.detail).toContain('downloaded from cheats.example');
    expect(findings[0]!.level).toBe('high');
  });

  it('DMA check: FPGA boards, kept FPGA subsystem ids, DMA USB parts, unknown devices and cards pulled before the check', () => {
    const dev = (over: Record<string, unknown>) => ({ bus: 'pci', name: 'PCI Device', cls: '', ven: '8086', dev: '7A24', subsys: '7D911462', problem: 0, driver: 'pci', present: true, firstInstall: null, lastArrival: null, lastRemoval: null, ...over });
    const raw = {
      ...sample('a'.repeat(32)),
      dma: {
        devices: [
          dev({ name: 'Memory controller', ven: '10ee', dev: '0666', subsys: '000710EE', problem: 28, driver: '' }),
          dev({ name: 'Intel(R) Ethernet I210', cls: 'Net', ven: '8086', dev: '1533', subsys: '000710EE' }),
          dev({ name: 'SM Bus Controller', problem: 28, driver: '' }),
          dev({ name: 'Multimedia controller', ven: '1B21', dev: '1234', subsys: '', problem: 28, driver: '' }),
          dev({ name: 'Network controller', cls: 'Net', ven: '10EC', dev: '8125', subsys: '', present: false, lastRemoval: '2026-12-01T10:00:00.000Z' }),
          dev({ name: 'Old GPU', ven: '10DE', dev: '2684', present: false, lastRemoval: '2026-10-01T10:00:00.000Z' }),
          dev({ bus: 'usb', name: 'FTDI FT601 USB 3.0 Bridge Device', ven: '0403', dev: '601F', subsys: '' }),
          dev({ bus: 'usb', name: 'USB Serial', ven: '1A86', dev: '55DE', subsys: '', present: false }),
          dev({ name: 'bad ids', ven: 'zz', dev: '1' }),
        ],
        dmaProtection: false,
        vbsRunning: false,
      },
      processes: [{ name: 'pcileech.exe', path: 'C:\\x\\pcileech.exe', signed: 'unsigned', publisher: null }],
    };
    const r = cleanReport(raw)!;
    expect(r.dma!.devices).toHaveLength(8);
    expect(r.dma!.devices[0]!.ven).toBe('10EE');
    const { verdict, findings } = analyzePcReport(r);
    expect(verdict).toBe('suspicious');
    const t = findings.map((f) => `${f.level}:${f.where}:${f.title}`);
    expect(t).toContain('high:dma:Memory controller');
    expect(t).toContain('high:dma:Intel(R) Ethernet I210');
    expect(findings.find((f) => f.title === 'Intel(R) Ethernet I210')!.detail).toContain('kept the FPGA maker');
    expect(t).toContain('info:dma:SM Bus Controller');
    expect(t).toContain('medium:dma:Multimedia controller');
    expect(t).toContain('medium:dma:Network controller');
    expect(t.join()).not.toContain('Old GPU');
    expect(t).toContain('high:dma:FTDI FT601 USB 3.0 Bridge Device');
    expect(t).toContain('info:dma:USB Serial');
    expect(t).toContain('info:dma:No DMA protection');
    expect(t).toContain('high:process:pcileech.exe');
    expect(findings.find((f) => f.title === 'pcileech.exe')!.detail).toContain('DMA cheat software');
  });

  it('DMA check: an ordinary PC has nothing serious, and older reports have no DMA data', () => {
    const r = cleanReport({ ...sample('a'.repeat(32)), dma: { devices: [{ bus: 'pci', name: 'NVIDIA GeForce RTX 4080', cls: 'Display', ven: '10DE', dev: '2704', subsys: '', problem: 0, driver: 'nvlddmkm', present: true }], dmaProtection: true, vbsRunning: true } })!;
    expect(analyzePcReport(r).verdict).toBe('clean');
    const { dma: _, ...old } = sample('a'.repeat(32));
    expect(cleanReport(old)!.dma).toBeNull();
  });

  it('the checker sends only DMA-related USB devices and no instance ids', () => {
    expect(CHECKER).toMatch(/\$dmaUsb = '\^\(0403:601\[EF\]\|1A86:55D\[BDE\]\)\$'/);
    expect(CHECKER).toMatch(/-notmatch \$dmaUsb -and \$nm -notmatch \$dmaName\) \{ continue \}/);
    expect(CHECKER).toMatch(/name = \(Protect-Text \$nm\)/);
    expect(CHECKER).not.toMatch(/instanceId\s*=/i);
  });

  it('a normal PC comes out clean', () => {
    const r = sample('a'.repeat(32), { files: [file('photo.png'), file('steam_setup.exe', { signed: 'valid' })] as PcReport['files'] });
    expect(analyzePcReport(r).verdict).toBe('clean');
  });

  it('sync skips reports it already has before applying the per-sync limit', () => {
    const list = Array.from({ length: 250 }, (_, i) => ({ path: `reports/x/${i}.dspc` }));
    const have = new Set(list.slice(0, 220).map((x) => x.path));
    expect(newReports(list, have).map((x) => x.path)).toEqual(list.slice(220).map((x) => x.path));
    expect(newReports([...list, { path: 5 }], new Set<string>())).toHaveLength(200);
  });

  // Static checks of the checker script (it is not run here).
  it('the checker takes user names out of paths without a drive letter, and scrubs every name field', () => {
    const m = /\[regex\]::Replace\(\$s, '\(\?i\)(\\\\Users\\\\[^']*)', '([^']*)'\)/.exec(CHECKER);
    expect(m, 'driveless \\Users\\ rule in Protect-Text').not.toBeNull();
    const scrub = (s: string) => s.replace(new RegExp(m![1]!, 'gi'), m![2]!);
    expect(scrub('\\Users\\SomeUser\\AppData\\Local\\x.exe')).toBe('\\Users\\[user]\\AppData\\Local\\x.exe');
    expect(scrub('C:\\Users\\[user]\\Desktop\\a.exe')).toBe('C:\\Users\\[user]\\Desktop\\a.exe');
    expect(scrub('\\Users\\Public\\x.exe')).toBe('\\Users\\Public\\x.exe');
    expect(CHECKER).toMatch(/\$bam\.Add\(@\{ path = \(Protect-Text /);
    expect(CHECKER).toMatch(/\$prefetch\.Add\(@\{ name = \(Protect-Text /);
    expect(CHECKER).toMatch(/\$processes\.Add\(@\{ name = \(Protect-Text /);
    expect(CHECKER).toMatch(/\$drivers\.Add\(@\{ name = \(Protect-Text /);
    expect(CHECKER).toMatch(/\$from = Protect-Text /);
  });

  it('relay addresses must be https (or this PC)', () => {
    expect(cleanRelayUrl('https://x.workers.dev/')).toBe('https://x.workers.dev');
    expect(cleanRelayUrl('http://x.workers.dev')).toBeNull();
    expect(cleanRelayUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(cleanRelayUrl('https://x.dev/path')).toBeNull();
    expect(cleanRelayUrl('')).toBe('');
  });
});

// ---- a fake GitHub and the relay on real local HTTP servers ----

const repoFiles = new Map<string, Buffer>();
let github: Server;
let relay: Server;
let relayUrl = '';
const OWNER_SECRET = 'owner-secret-for-tests';
const env = (): RelayEnv => ({ GITHUB_TOKEN: 'fake', REPO: 'me/checks', OWNER_SECRET, GITHUB_API: `http://127.0.0.1:${(github.address() as AddressInfo).port}` });
const listen = (s: Server) => new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));

beforeAll(async () => {
  github = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const out = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
      if (req.headers.authorization !== 'Bearer fake') return out(401, {});
      if (u.pathname === '/repos/me/checks') return out(200, { default_branch: 'main' });
      if (u.pathname === '/repos/me/checks/git/trees/main') return out(200, { tree: [...repoFiles].map(([p, b]) => ({ path: p, type: 'blob', size: b.length })) });
      const m = /^\/repos\/me\/checks\/contents\/(.+)$/.exec(u.pathname);
      if (!m) return out(404, {});
      const p = decodeURIComponent(m[1]!);
      if (req.method === 'PUT') { repoFiles.set(p, Buffer.from(JSON.parse(Buffer.concat(chunks).toString()).content, 'base64')); return out(201, {}); }
      if (req.method === 'DELETE') { repoFiles.delete(p); return out(200, {}); }
      const f = repoFiles.get(p);
      if (f) {
        if (req.headers.accept === 'application/vnd.github.raw') { res.writeHead(200); return res.end(f); }
        return out(200, { sha: 'abc', size: f.length });
      }
      const dir = [...repoFiles.keys()].filter((k) => k.startsWith(`${p}/`));
      return dir.length ? out(200, dir.map((k) => ({ path: k }))) : out(404, {});
    });
  });
  relay = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const r = await handleRelay(new Request(`${relayUrl}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body }), env(), CHECKER);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    });
  });
  await listen(github);
  await listen(relay);
  relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
});
afterAll(() => { github.close(); relay.close(); });

describe('PC check relay', () => {
  it('serves the page and the checker only for real check links', async () => {
    const k = makeOwnerKeys();
    const code = `${makeCheckId(OWNER_SECRET)}.${k.pub}`;
    const page = await fetch(`${relayUrl}/c/${code}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Download the check');
    const d = await fetch(`${relayUrl}/d/${code}`);
    expect(d.headers.get('content-disposition')).toContain('DeismPCCheck.cmd');
    const cmd = await d.text();
    expect(cmd.startsWith('@echo off\r\n')).toBe(true);
    expect(cmd).toContain(`[string]$Code = '${code}'`);
    expect(cmd).toContain(`[string]$Relay = '${relayUrl}'`);
    expect((await fetch(`${relayUrl}/c/${makeCheckId('not-the-owner')}.${k.pub}`)).status).toBe(404);
    expect(((await (await fetch(`${relayUrl}/`)).json()) as { configured: boolean }).configured).toBe(true);
  });

  it('takes reports, caps them per check, and lets only the owner read them', async () => {
    repoFiles.clear();
    const k = makeOwnerKeys();
    const id = makeCheckId(OWNER_SECRET);
    const body = sealReport(JSON.stringify(sample(id)), k.pub).toString('base64');
    expect((await fetch(`${relayUrl}/r/${makeCheckId('x')}`, { method: 'POST', body })).status).toBe(404);
    expect((await fetch(`${relayUrl}/r/${id}`, { method: 'POST', body: 'aGVsbG8gdGhlcmU=' })).status).toBe(400);
    for (let i = 0; i < MAX_REPORTS_PER_CHECK; i++) {
      expect((await fetch(`${relayUrl}/r/${id}`, { method: 'POST', body })).status).toBe(201);
      await new Promise((r) => setTimeout(r, 3));
    }
    expect((await fetch(`${relayUrl}/r/${id}`, { method: 'POST', body })).status).toBe(429);
    expect((await fetch(`${relayUrl}/reports`)).status).toBe(401);
    expect((await fetch(`${relayUrl}/reports`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    const list = (await (await fetch(`${relayUrl}/reports`, { headers: { authorization: `Bearer ${OWNER_SECRET}` } })).json()) as { reports: { path: string }[] };
    expect(list.reports).toHaveLength(MAX_REPORTS_PER_CHECK);
    const one = await fetch(`${relayUrl}/report?path=${encodeURIComponent(list.reports[0]!.path)}`, { headers: { authorization: `Bearer ${OWNER_SECRET}` } });
    expect(JSON.parse(openReport(Buffer.from(await one.arrayBuffer()), k)).checkId).toBe(id);
    expect((await fetch(`${relayUrl}/report?path=..%2Fsecrets`, { headers: { authorization: `Bearer ${OWNER_SECRET}` } })).status).toBe(400);
  });

  it('refuses oversized uploads (413), by announced size before reading and by real size after', async () => {
    const id = makeCheckId(OWNER_SECRET);
    const big = 16 * 1024 * 1024 + 1;
    const announced = new Request(`${relayUrl}/r/${id}`, { method: 'POST', headers: { 'content-length': String(big) }, body: 'RFNQQzE=' });
    expect((await handleRelay(announced, env(), CHECKER)).status).toBe(413);
    const real = new Request(`${relayUrl}/r/${id}`, { method: 'POST', body: 'A'.repeat(big) });
    expect(real.headers.get('content-length')).toBeNull();
    expect((await handleRelay(real, env(), CHECKER)).status).toBe(413);
  });

  it('reports sent at the same moment get different file names', async () => {
    repoFiles.clear();
    const k = makeOwnerKeys();
    const id = makeCheckId(OWNER_SECRET);
    const body = sealReport(JSON.stringify(sample(id)), k.pub).toString('base64');
    const codes = await Promise.all([0, 1, 2].map(() => fetch(`${relayUrl}/r/${id}`, { method: 'POST', body }).then((r) => r.status)));
    expect(codes).toEqual([201, 201, 201]);
    const list = (await (await fetch(`${relayUrl}/reports`, { headers: { authorization: `Bearer ${OWNER_SECRET}` } })).json()) as { reports: { path: string }[] };
    expect(new Set(list.reports.map((r) => r.path)).size).toBe(3);
  });
});

describe('PC check owner service', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const vault = { available: () => true, encrypt: (s: string) => Buffer.from(`v:${s}`), decrypt: (b: Buffer) => b.toString().slice(2) };
  const service = () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'dspc-'));
    dirs.push(dataDir);
    return new PcCheckService({ dataDir, vault, checker: CHECKER, relayWorker: 'export default {}' });
  };

  it('DMA check page: 3 hours from first opening, kept across restarts, then scans are refused', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'dspc-'));
    dirs.push(dataDir);
    let now = Date.parse('2026-12-25T10:00:00.000Z');
    const scripts: string[] = [];
    const scanOut = JSON.stringify({ dma: { devices: [{ bus: 'pci', name: 'Board', cls: '', ven: '10EE', dev: '7021', subsys: '', problem: 28, driver: '', present: true }], dmaProtection: true, vbsRunning: false }, notes: [] });
    const make = () => new PcCheckService({ dataDir, vault, checker: CHECKER, relayWorker: '', now: () => now, runScript: async (s) => { scripts.push(s); return `noise\r\n${scanOut}\r\n`; } });
    const a = make();
    expect(await a.dmaPage()).toEqual({ startedAt: null, endsAt: null, expired: false });
    await expect(a.scanDma()).rejects.toThrow(/Open the DMA check page first/);
    const started = await a.startDmaPage();
    expect(started.startedAt).toBe('2026-12-25T10:00:00.000Z');
    expect(started.endsAt).toBe('2026-12-25T13:00:00.000Z');
    // The scan runs the checker's own DMA part, with nothing else of the checker in it.
    const res = await a.scanDma();
    expect(res.findings[0]).toMatchObject({ level: 'high', where: 'dma', title: 'Board' });
    expect(scripts[0]).toContain('Get-PnpDevice');
    expect(scripts[0]).toContain('ConvertTo-Json');
    expect(scripts[0]).not.toContain('Read-Host');
    expect(scripts[0]).not.toContain('Invoke-RestMethod');
    // Opening it again later doesn't add time; a restart remembers the start.
    now += 2 * 3600_000;
    expect((await a.startDmaPage()).startedAt).toBe('2026-12-25T10:00:00.000Z');
    const b = make();
    expect((await b.dmaPage()).expired).toBe(false);
    now += 3600_000;
    expect((await b.dmaPage()).expired).toBe(true);
    await expect(b.scanDma()).rejects.toThrow(/3 hours are over/);
    // Moving the clock back doesn't bring the page back.
    now -= 5 * 3600_000;
    expect((await b.dmaPage()).expired).toBe(true);
  });

  it('first use from several requests at once makes one key and keeps the checks', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'dspc-'));
    dirs.push(dataDir);
    const make = () => new PcCheckService({ dataDir, vault, checker: CHECKER, relayWorker: '' });
    const a = make();
    const [s1, , sec] = await Promise.all([a.state(), a.createCheck('One'), a.secret(), a.state()]);
    expect(s1.keySaved).toBe(true);
    expect((await a.state()).checks).toHaveLength(1);
    // A fresh start reads the same key and the saved check.
    const b = make();
    const [st, sec2] = await Promise.all([b.state(), b.secret(), b.createCheck('Two')]);
    expect(sec2).toBe(sec);
    expect(st.checks.length).toBeGreaterThanOrEqual(1);
    expect((await b.state()).checks.map((c) => c.label).sort()).toEqual(['One', 'Two']);
  });

  it('never writes over a key file it can\'t open', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'dspc-'));
    dirs.push(dataDir);
    writeFileSync(path.join(dataDir, 'pccheck-keys.bin'), 'not-decryptable');
    const broken = { ...vault, decrypt: () => { throw new Error('DPAPI said no'); } };
    const svc = new PcCheckService({ dataDir, vault: broken, checker: CHECKER, relayWorker: '' });
    const s = await svc.state();
    expect(s.keyNote).toMatch(/couldn't be opened/);
    const { readdirSync } = await import('node:fs');
    const kept = readdirSync(dataDir).filter((f) => f.startsWith('pccheck-keys.bin.unreadable-'));
    expect(kept).toHaveLength(1);
    expect(readFileSync(path.join(dataDir, kept[0]!), 'utf8')).toBe('not-decryptable');
  });

  it('says when the relay has a different owner secret, and refuses plain http', async () => {
    const svc = service();
    const s0 = await svc.setRelay(relayUrl);
    expect(s0.relayOk).toBe(false);
    expect(s0.relayMsg).toMatch(/OWNER_SECRET doesn't match/);
    expect(s0.keySaved).toBe(true);
    await expect(svc.setRelay('http://example.com')).rejects.toThrow(/https address/);
    await expect(svc.sync()).rejects.toThrow(/doesn't match/);
  });

  it('end to end with the relay: link → report → sync → view → delete', async () => {
    repoFiles.clear();
    const svc = service();
    // The relay is set up with this owner's secret.
    const secret = await svc.secret();
    const own = await startRelay(secret);
    try {
      const st = await svc.setRelay(own.url);
      expect(st.relayOk).toBe(true);
      const made = await svc.createCheck('Ranked scrim');
      const check = made.checks[0]!;
      expect(check.link).toMatch(new RegExp(`^${own.url}/c/${check.id}\\.[A-Za-z0-9_-]{87}$`));
      const code = check.link!.split('/c/')[1]!;
      const pub = code.split('.')[1]!;
      const rep = sample(check.id, { files: [file('aimbot.exe')] as PcReport['files'] });
      expect((await fetch(`${own.url}/r/${check.id}`, { method: 'POST', body: sealReport(JSON.stringify(rep), pub).toString('base64') })).status).toBe(201);
      const synced = await svc.sync();
      expect(synced.added).toBe(1);
      expect(synced.state.reports[0]).toMatchObject({ verdict: 'suspicious', high: 1, label: 'Ranked scrim', source: 'relay' });
      expect(synced.state.checks[0]!.reports).toBe(1);
      expect((await svc.sync()).added).toBe(0);
      const view = await svc.report(synced.state.reports[0]!.id);
      expect(view.findings[0]!.title).toBe('aimbot.exe');
      expect(repoFiles.size).toBe(1);
      const after = await svc.deleteReport(view.summary.id);
      expect(after.reports).toHaveLength(0);
      expect(repoFiles.size).toBe(0);
      // A check file for sending by hand (no relay inside).
      const f = await svc.checkFile(check.id);
      expect(f.text).toContain("[string]$Relay = ''");
    } finally { own.server.close(); }
  });
});

/** A relay with its own owner secret (the service makes its own). */
async function startRelay(secret: string): Promise<{ server: Server; url: string }> {
  let url = '';
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const r = await handleRelay(new Request(`${url}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body }), { ...env(), OWNER_SECRET: secret }, CHECKER);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    });
  });
  await listen(server);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, url };
}

describe.runIf(win)('the PowerShell checker', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'dspc-root-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'Downloads', 'tools'), { recursive: true });
  mkdirSync(path.join(root, 'AppData', 'Roaming', 'x'), { recursive: true });
  mkdirSync(path.join(root, 'Desktop'), { recursive: true });
  writeFileSync(path.join(root, 'Downloads', 'Vape Loader.exe'), 'x');
  writeFileSync(`${path.join(root, 'Downloads', 'Vape Loader.exe')}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://cdn.cheats.example/v.exe\r\n');
  writeFileSync(path.join(root, 'Downloads', 'mail me@example.com from 10.1.2.3.txt'), 'x');
  writeFileSync(path.join(root, 'Downloads', 'tools', 'notes.txt'), 'x');
  writeFileSync(path.join(root, 'Desktop', 'photo.png'), 'x');
  writeFileSync(path.join(root, 'AppData', 'Roaming', 'x', 'inject.dll'), 'x');

  it('encrypts a report Node can open, with names and addresses taken out', () => {
    const k = makeOwnerKeys();
    const id = makeCheckId('s');
    const out = path.join(root, 'r.dspc');
    // As on GitHub's runners: the folder given as an 8.3 short path, and PowerShell 7's
    // module folders first in PSModulePath (a fake 7-only Security module here).
    const short = spawnSync('cmd.exe', ['/d', '/c', `for %I in ("${root}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).stdout.trim() || root;
    const mods = path.join(root, 'ps7mods', 'Microsoft.PowerShell.Security', '7.0.0');
    mkdirSync(mods, { recursive: true });
    writeFileSync(path.join(mods, 'Microsoft.PowerShell.Security.psd1'), "@{ ModuleVersion = '7.0.0'; GUID = 'a94c8c7e-9810-47c0-b8af-65089c13a35a'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); NestedModules = 'Microsoft.PowerShell.Security.dll'; CmdletsToExport = @('Get-AuthenticodeSignature') }");
    const env = { ...process.env, PSModulePath: `${path.join(root, 'ps7mods')};${process.env.PSModulePath ?? ''}` };
    const p = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../resources/DeismPCCheck.ps1'), '-Code', `${id}.${k.pub}`, '-Root', short, '-Out', out, '-Yes'], { encoding: 'utf8', timeout: 60_000, env });
    expect(p.status, p.stderr).toBe(0);
    const json = openReport(readFileSync(out), k);
    expect(json).not.toContain(root.replace(/\\/g, '\\\\'));
    const r = cleanReport(JSON.parse(json))!;
    expect(r.checkId).toBe(id);
    const names = r.files.map((f) => f.name).sort();
    expect(names).toEqual(['Vape Loader.exe', 'inject.dll', 'mail [email] from [ip].txt', 'notes.txt']);
    const vape = r.files.find((f) => f.name === 'Vape Loader.exe')!;
    expect(vape).toMatchObject({ area: 'downloads', from: 'cdn.cheats.example', signed: 'unsigned', path: '%USERPROFILE%\\Downloads\\Vape Loader.exe' });
    expect(analyzePcReport(r).findings.filter((f) => f.level === 'high').map((f) => f.title).sort()).toEqual(['Vape Loader.exe', 'inject.dll']);
  }, 60_000);

  it('the downloaded .cmd runs after the person types Y and sends the report to the relay', async () => {
    repoFiles.clear();
    const k = makeOwnerKeys();
    const id = makeCheckId(OWNER_SECRET);
    const cmd = path.join(root, 'DeismPCCheck.cmd');
    writeFileSync(cmd, cmdFile(relayUrl, `${id}.${k.pub}`, CHECKER));
    const p = await new Promise<{ code: number | null; out: string }>((resolve) => {
      const { spawn } = require('node:child_process') as typeof import('node:child_process');
      const c = spawn('cmd.exe', ['/d', '/c', cmd], { env: { ...process.env, DSPC_ROOT: root } });
      let out = '';
      c.stdout.on('data', (d: Buffer) => { out += d.toString(); });
      c.stderr.on('data', (d: Buffer) => { out += d.toString(); });
      c.stdin.end('Y\r\n\r\n');
      c.on('close', (code) => resolve({ code, out }));
    });
    expect(p.out).toContain('The report was sent');
    expect(p.code).toBe(0);
    const [only] = [...repoFiles.values()];
    expect(cleanReport(JSON.parse(openReport(only!, k)))!.files.some((f) => f.name === 'Vape Loader.exe')).toBe(true);
  }, 60_000);

  it('finds cheat sites and searches in browser data (only those) and deleted files', () => {
    const k = makeOwnerKeys();
    const id = makeCheckId('s');
    const prof = path.join(root, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default');
    mkdirSync(prof, { recursive: true });
    // A made-up history database: binary noise around addresses, one of them only in "deleted" space.
    const bin = Buffer.from([0, 1, 2, 250, 13, 10, 0]);
    writeFileSync(path.join(prof, 'History'), Buffer.concat([
      bin, Buffer.from('https://www.aimjunkies.com/r6-cheats/'), bin,
      Buffer.from('https://www.google.com/search?q=r6+aimbot+free&oq=r6'), bin,
      Buffer.from('https://www.youtube.com/watch?v=private-video'), bin,
      Buffer.from('https://cheatsheet.example/python'), bin,
      Buffer.from('https://www.unknowncheats.me/forum/'), bin,
    ]));
    const usn = path.join(root, 'usn.csv');
    writeFileSync(usn, [
      'Usn,File name,File name length,Reason #,Reason,Time stamp,File attributes #,File attributes,File ID,Parent file ID',
      '100,"aimbot_loader.exe",34,0x80000200,"File delete | Close","2026-03-01 10:00:00",0x00000020,"Archive",0x1,0x2',
      '101,"setup.exe",18,0x00000100,"File create","2026-03-01 10:00:01",0x00000020,"Archive",0x1,0x2',
      '102,"$RAB12CD.zip",24,0x80000200,"File delete | Close","2026-03-02 09:00:00",0x00000020,"Archive",0x1,0x2',
      '103,"notes.txt",18,0x80000200,"File delete | Close","2026-03-02 09:00:00",0x00000020,"Archive",0x1,0x2',
    ].join('\r\n'));
    const out = path.join(root, 'b.dspc');
    const p = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../resources/DeismPCCheck.ps1'), '-Code', `${id}.${k.pub}`, '-Root', root, '-Out', out, '-Yes'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, DSPC_USN_FILE: usn } });
    expect(p.status, p.stderr).toBe(0);
    const json = openReport(readFileSync(out), k);
    expect(json).not.toContain('youtube');
    expect(json).not.toContain('cheatsheet');
    const r = cleanReport(JSON.parse(json))!;
    expect(r.browsers).toEqual(['Chrome']);
    expect(r.browser.map((b) => b.url).sort()).toEqual(['https://www.aimjunkies.com/r6-cheats/', 'https://www.google.com/search?q=r6+aimbot+free&oq=r6', 'https://www.unknowncheats.me/forum/']);
    expect(r.deleted!.map((d) => d.name).sort()).toEqual(['$RAB12CD.zip', 'aimbot_loader.exe']);
    const f = analyzePcReport(r).findings;
    expect(f.find((x) => x.where === 'browser' && x.title === 'aimjunkies.com')?.level).toBe('high');
    expect(f.find((x) => x.where === 'browser' && x.title.startsWith('Searched'))?.level).toBe('medium');
    expect(f.find((x) => x.where === 'deleted' && x.title === 'aimbot_loader.exe')?.level).toBe('high');
    expect(f.some((x) => x.title === 'Recycle Bin emptied')).toBe(true);
  }, 60_000);

  it('without a Y nothing is checked or sent', () => {
    const k = makeOwnerKeys();
    const p = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '../resources/DeismPCCheck.ps1'), '-Code', `${makeCheckId('s')}.${k.pub}`, '-Root', root, '-Out', path.join(root, 'no.dspc')], { encoding: 'utf8', input: 'n\r\n', timeout: 30_000 });
    expect(p.stdout).toContain('Cancelled');
    expect(p.status).toBe(1);
    expect(() => readFileSync(path.join(root, 'no.dspc'))).toThrow();
  }, 30_000);
});

describe('browser addresses, deleted files and the relay version', () => {
  it('classifies cheat sellers, forums, cheat-word sites and searches, and nothing else', () => {
    expect(siteHit('https://www.engineowning.to/r6')?.level).toBe('high');
    expect(siteHit('https://unknowncheats.me/forum/')?.level).toBe('medium');
    expect(siteHit('https://best-aimbot-store.example/')?.level).toBe('medium');
    expect(siteHit('https://www.bing.com/search?q=rainbow+six+wallhack')).toMatchObject({ level: 'medium', title: 'Searched “rainbow six wallhack”' });
    expect(siteHit('https://www.google.com/search?q=python+cheat+sheet')).toBeNull();
    expect(siteHit('https://cheatsheet.example/')).toBeNull();
    expect(siteHit('https://www.youtube.com/')).toBeNull();
    expect(siteHit('not a url')).toBeNull();
  });
  it('opens reports from the older check (no browser or deleted lists)', () => {
    const r = cleanReport({ v: 1, checkId: 'a'.repeat(32), createdAt: '2026-01-01T00:00:00Z', files: [], bam: [{ path: '\\Users\\x\\a.exe', lastRun: null }] })!;
    expect(r.browser).toEqual([]);
    expect(r.deleted).toBeNull();
    expect(r.bam![0]!.exists).toBe(true);
  });
  it('mentions programs that ran from user folders and were deleted', () => {
    const r = cleanReport({ v: 1, checkId: 'a'.repeat(32), createdAt: '2026-01-01T00:00:00Z', admin: true, bam: [{ path: '\\Users\\[user]\\Downloads\\x7f2.exe', lastRun: null, exists: false }, { path: '\\Program Files\\App\\app.exe', lastRun: null, exists: false }] })!;
    const f = analyzePcReport(r).findings.filter((x) => x.where === 'deleted');
    expect(f.map((x) => x.title)).toEqual(['x7f2.exe']);
  });
  it('the relay tells which check it hands out; the launcher passes the account to the admin run', async () => {
    const res = await handleRelay(new Request('https://relay.example/'), {}, 'script v2');
    expect(((await res.json()) as { checker: string }).checker).toBe(checkerTag('script v2'));
    expect(checkerTag('a')).not.toBe(checkerTag('b'));
    expect(checkerTag('line 1\r\nline 2\r\n')).toBe(checkerTag('line 1\nline 2\n'));
    const cmd = cmdFile('https://relay.example', `${'a'.repeat(32)}.${'B'.repeat(87)}`, 'param([switch]$Elevated)');
    expect(cmd).toContain('set "DSPC_SID=%~2"');
    expect(cmd).toContain("-Elevated:($env:DSPC_ARG -eq 'elevated')");
  });
});