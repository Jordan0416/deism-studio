/**
 * PC check page against a relay running on this PC (the real relay code,
 * src/relay/relay.ts) and a fake GitHub: relay setup and test, a check
 * link, a report sent to it, "Get new reports", the report view, opening a
 * report file, and deleting. Nothing leaves this PC.
 */
import { _electron as electron, type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { sealReport } from '../src/main/pccheck/crypto';
import { handleRelay } from '../src/relay/relay';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;
const CHECKER = readFileSync(path.join(ROOT, 'resources/DeismPCCheck.ps1'), 'utf8');

let tmp = '';
let app: ElectronApplication;
let page: Page;
let github: Server;
let relay: Server;
let relayUrl = '';
/** Starts unknown: the test copies the owner secret out of the app, like the owner pasting it into Cloudflare. */
let ownerSecret = 'not-set-yet';
const repo = new Map<string, Buffer>();
let clipBefore = '';

const shot = async (n: string) => {
  mkdirSync(ART, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ART, `${n}.png`) });
};
const body = (req: import('node:http').IncomingMessage) => new Promise<Buffer>((r) => {
  const c: Buffer[] = [];
  req.on('data', (d: Buffer) => c.push(d));
  req.on('end', () => r(Buffer.concat(c)));
});
const clipboard = () => app.evaluate(({ clipboard: c }) => c.readText());

function report(checkId: string, files: { name: string; from?: string; signed?: string }[], extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    v: 1, checkId, createdAt: new Date().toISOString(), durationMs: 12400, admin: true,
    system: { os: 'Microsoft Windows 11 Pro', build: '26100', bootTime: new Date(Date.now() - 3 * 3600_000).toISOString(), installDate: '2025-03-02T10:00:00.000Z' },
    notes: [],
    files: files.map((f) => ({ area: 'downloads', path: `%USERPROFILE%\\Downloads\\${f.name}`, name: f.name, size: 48213, modified: new Date().toISOString(), created: null, from: f.from ?? null, signed: f.signed ?? 'unsigned', publisher: null })),
    recycle: [{ name: 'hwid spoofer.zip', from: '%USERPROFILE%\\Downloads', deleted: new Date().toISOString(), size: 902113 }],
    recent: [{ name: 'config', target: '%USERPROFILE%\\Desktop\\config.txt', opened: new Date().toISOString(), exists: true }],
    processes: [{ name: 'Discord.exe', path: '%USERPROFILE%\\AppData\\Local\\Discord\\Discord.exe', signed: 'valid', publisher: 'Discord Inc.' }],
    drivers: [{ name: 'iqvw64e', path: 'C:\\Windows\\Temp\\iqvw64e.sys', signed: 'valid', publisher: 'Intel Corporation' }],
    prefetch: [{ name: 'CHEATENGINE-X86_64.EXE-1A2B3C4D.pf', lastRun: new Date().toISOString() }],
    bam: [],
    ...extra,
  });
}

test.beforeAll(async () => {
  github = createServer(async (req, res) => {
    const data = await body(req);
    const u = new URL(req.url!, 'http://x');
    const out = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (u.pathname === '/repos/me/checks') return out(200, { default_branch: 'main' });
    if (u.pathname === '/repos/me/checks/git/trees/main') return out(200, { tree: [...repo].map(([p, b]) => ({ path: p, type: 'blob', size: b.length })) });
    const m = /^\/repos\/me\/checks\/contents\/(.+)$/.exec(u.pathname);
    if (!m) return out(404, {});
    const p = decodeURIComponent(m[1]!);
    if (req.method === 'PUT') { repo.set(p, Buffer.from(JSON.parse(data.toString()).content, 'base64')); return out(201, {}); }
    if (req.method === 'DELETE') { repo.delete(p); return out(200, {}); }
    const f = repo.get(p);
    if (f) return req.headers.accept === 'application/vnd.github.raw' ? (res.writeHead(200), res.end(f)) : out(200, { sha: 'x' });
    const dir = [...repo.keys()].filter((k) => k.startsWith(`${p}/`));
    return dir.length ? out(200, dir) : out(404, {});
  });
  await new Promise<void>((r) => github.listen(0, '127.0.0.1', () => r()));
  const gh = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
  relay = createServer(async (req, res) => {
    const data = await body(req);
    const r = await handleRelay(
      new Request(`${relayUrl}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: data.length ? new Uint8Array(data) : undefined }),
      { GITHUB_TOKEN: 'fake', REPO: 'me/checks', OWNER_SECRET: ownerSecret, GITHUB_API: gh },
      CHECKER,
    );
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', () => r()));
  relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;

  tmp = mkdtempSync(path.join(tmpdir(), 'deism-pccheck-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  // What "Scan this PC" gets in test mode (test mode never scans the real PC).
  writeFileSync(path.join(tmp, 'dma-scan.json'), JSON.stringify({ dma: { devices: [
    { bus: 'pci', name: 'NVIDIA GeForce RTX 4080', cls: 'Display', ven: '10DE', dev: '2704', subsys: '', problem: 0, driver: 'nvlddmkm', present: true },
    { bus: 'pci', name: 'Memory controller', cls: '', ven: '10EE', dev: '0666', subsys: '000710EE', problem: 28, driver: '', present: true },
  ], dmaProtection: false, vbsRunning: false }, notes: [] }));
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_PC_REPORT: path.join(tmp, 'sent.dspc'), DEISM_STUDIO_DMA_SCAN: path.join(tmp, 'dma-scan.json') } as Record<string, string>,
  });
  page = await app.firstWindow();
  clipBefore = await clipboard();
  await page.waitForFunction(() => document.body.dataset.ready === 'true' || !document.getElementById('lock')!.hidden);
  if (await page.locator('#lock').isVisible()) {
    await page.locator('#lock-input').fill(process.env.DEISM_E2E_ACCESS_KEY ?? 'DS-TEST0-TEST0-TEST0-TEST0');
    await page.locator('#lock-submit').click();
  }
  await page.waitForSelector('body[data-ready="true"]');
  if (await page.locator('#onboard').isVisible()) {
    await page.locator('#onb-skip').click();
    await page.locator('#onboard').waitFor({ state: 'hidden' });
  }
});

test.afterAll(async () => {
  // Put back whatever was on the clipboard before the test copied things.
  await app?.evaluate(({ clipboard: c }, t) => c.writeText(t), clipBefore).catch(() => undefined);
  await app?.close().catch(() => undefined);
  github?.close();
  relay?.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('pc check: relay setup, link, report, view, file import, delete', async () => {
  await page.locator('.nav-item[data-nav="pccheck"]').click();
  await expect(page.locator('#h-pccheck')).toBeVisible();
  await expect(page.locator('#pc-relay-badge')).toHaveText('Not set up');
  await expect(page.locator('#pc-sync')).toBeDisabled();
  await expect(page.locator('.pc-steps .light-step')).toHaveCount(5);

  // A check works without a relay: no link to copy, but it can be saved as a file.
  await page.locator('#pc-label').fill('Scrim opponent');
  await page.locator('#pc-create').click();
  await expect(page.locator('.pc-check')).toHaveCount(1);
  await expect(page.locator('.pc-check').first()).toContainText('Scrim opponent');
  await expect(page.locator('.pc-check button', { hasText: 'Copy link' })).toBeDisabled();
  await page.locator('.pc-check button', { hasText: 'Save as file' }).click();
  await expect(page.locator('.toast', { hasText: 'Send the file to them' })).toBeVisible();
  const firstId = (await page.locator('.pc-check').first().getAttribute('data-check'))!;
  const exported = path.join(tmp, 'profile', 'exports', `DeismPCCheck-${firstId.slice(0, 8)}.cmd`);
  await expect.poll(() => existsSync(exported) && readFileSync(exported, 'utf8').includes("[string]$Relay = ''")).toBe(true);

  // Relay code and owner secret come from the app; the secret is wrong on the relay at first.
  await page.locator('#pc-copy-relay').click();
  expect(await clipboard()).toContain('deism-pc-check-relay');
  await page.locator('#pc-relay-url').fill(relayUrl);
  await page.locator('#pc-relay-save').click();
  await expect(page.locator('#pc-relay-badge')).toHaveText('Not working');
  await expect(page.locator('#pc-relay-status')).toContainText("OWNER_SECRET doesn't match");
  await page.locator('#pc-copy-secret').click();
  ownerSecret = await clipboard();
  expect(ownerSecret).toMatch(/^[A-Za-z0-9_-]{32}$/);
  await page.locator('#pc-relay-save').click();
  await expect(page.locator('#pc-relay-badge')).toHaveText('Connected');
  await shot('50-pccheck-setup');

  // The link now copies; the relay serves the consent page for it.
  const copy = page.locator('.pc-check button', { hasText: 'Copy link' });
  await expect(copy).toBeEnabled();
  await copy.click();
  const link = await clipboard();
  expect(link.startsWith(`${relayUrl}/c/`)).toBe(true);
  const pagehtml = await (await fetch(link)).text();
  expect(pagehtml).toContain('Download the check');
  const [checkId, pub] = link.split('/c/')[1]!.split('.') as [string, string];

  // Someone runs the check: the report goes to the relay, then "Get new reports".
  const pciDev = (name: string, ven: string, dev: string, subsys: string, over: Record<string, unknown> = {}) => ({ bus: 'pci', name, cls: '', ven, dev, subsys, problem: 0, driver: 'pci', present: true, firstInstall: null, lastArrival: null, lastRemoval: null, ...over });
  const dma = {
    devices: [
      pciDev('NVIDIA GeForce RTX 4070', '10DE', '2786', '51611043', { cls: 'Display', driver: 'nvlddmkm' }),
      pciDev('Intel(R) Ethernet Controller I210', '8086', '1533', '000710EE', { cls: 'Net', driver: '' , problem: 28 }),
      { bus: 'usb', name: 'FTDI FT601 USB 3.0 Bridge Device', cls: 'USB', ven: '0403', dev: '601F', subsys: '', problem: 0, driver: 'FTDIBUS3', present: true, firstInstall: null, lastArrival: null, lastRemoval: null },
    ],
    dmaProtection: true,
    vbsRunning: false,
  };
  const sealed = sealReport(report(checkId, [{ name: 'Vape Loader.exe', from: 'cdn.cheat-shop.example' }, { name: 'obs-installer.exe', signed: 'valid' }], { dma }), pub);
  expect((await fetch(`${relayUrl}/r/${checkId}`, { method: 'POST', body: sealed.toString('base64') })).status).toBe(201);
  await page.locator('#pc-sync').click();
  await expect(page.locator('.pc-report')).toHaveCount(1);
  await expect(page.locator('.pc-report .pc-verdict')).toHaveText('Suspicious');
  await expect(page.locator('.pc-report')).toContainText('Scrim opponent');
  await expect(page.locator('.pc-check').first()).toContainText('1 report');

  // The report.
  await page.locator('.pc-report button', { hasText: 'Open' }).click();
  await expect(page.locator('#pc-view-card')).toBeVisible();
  await expect(page.locator('.pc-head-verdict strong')).toHaveText('Suspicious');
  const flagged = page.locator('.pc-findings').first();
  await expect(flagged).toContainText('Vape Loader.exe');
  await expect(flagged).toContainText('downloaded from cdn.cheat-shop.example');
  await expect(flagged).toContainText('hwid spoofer.zip');
  await expect(flagged).toContainText('iqvw64e');
  await expect(flagged).toContainText('CHEATENGINE-X86_64.EXE');
  await expect(page.locator('.pc-finding.high').first()).toBeVisible();
  const downloads = page.locator('.pc-section', { hasText: 'Downloads' }).first();
  await expect(downloads.locator('tbody tr')).toHaveCount(2);
  await expect(downloads).toContainText('cdn.cheat-shop.example');
  await page.locator('#pc-view-card').scrollIntoViewIfNeeded();
  await shot('51-pccheck-report');
  // DMA check: open by default, with the FPGA subsystem id and the FT601 flagged and every PCI device listed.
  const dmaSec = page.locator('.pc-dma-section');
  await expect(dmaSec.locator('summary .badge')).toHaveText('DMA signs found');
  await expect(dmaSec.locator('.pc-findings')).toContainText('kept the FPGA maker');
  await expect(dmaSec.locator('.pc-findings')).toContainText('FT601');
  await expect(dmaSec.locator('tbody tr')).toHaveCount(2);
  await expect(dmaSec).toContainText('Supported');
  await dmaSec.scrollIntoViewIfNeeded();
  await shot('52-pccheck-dma');

  // A report file sent back by hand (no relay) opens the same way.
  writeFileSync(path.join(tmp, 'sent.dspc'), sealReport(report(checkId, [{ name: 'photo.png' }], { recycle: [], drivers: [], prefetch: [], createdAt: new Date(Date.now() - 60_000).toISOString() }), pub));
  await page.locator('#pc-import').click();
  await expect(page.locator('.pc-report')).toHaveCount(2);
  await expect(page.locator('.pc-head-verdict strong')).toHaveText('Nothing found');
  await expect(page.locator('.pc-dma-section summary .badge')).toHaveText('Not checked');

  // Deleting a relay report removes it from the GitHub repository too.
  expect(repo.size).toBe(1);
  const relayRow = page.locator('.pc-report', { hasText: 'Suspicious' });
  await relayRow.locator('button', { hasText: 'Delete' }).click();
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.pc-report')).toHaveCount(1);
  expect(repo.size).toBe(0);
});

test('DMA check page: its own page with a 3-hour clock, scans this PC, shows report results', async () => {
  const nav = page.locator('#nav-dma');
  await expect(nav).toBeVisible();
  await nav.click();
  await expect(page.locator('#h-dma')).toBeVisible();
  // Opening it starts the 3 hours.
  await expect(page.locator('#dma-time')).toHaveText(/^(3 h|2 h 5\d min) left$/);
  await expect(page.locator('#dma-this-badge')).toHaveText('Not scanned');
  await page.locator('#dma-scan').click();
  await expect(page.locator('#dma-this-badge')).toHaveText('DMA signs found');
  await expect(page.locator('#dma-this .pc-findings')).toContainText('Xilinx (AMD) FPGA on PCIe');
  await expect(page.locator('#dma-this .pc-findings')).toContainText('No DMA protection');
  await expect(page.locator('#dma-this tbody tr')).toHaveCount(2);
  await expect(page.locator('#dma-scan')).toHaveText('Scan again');
  // Reports keep their own DMA results: the one left is from an older-style report (no hardware list).
  await expect(page.locator('#dma-reports-count')).toHaveText('1');
  await page.locator('.dma-report button', { hasText: 'Show DMA results' }).click();
  await expect(page.locator('.dma-report-body .badge').first()).toHaveText('Not checked');
  await shot('53-dma-page');
});
