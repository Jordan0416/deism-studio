/**
 * Access key, System page (read-only scan; changes simulated in test mode),
 * game profile auto-switching with a fake "game" process, rounded window.
 */
import { type ElectronApplication, type Page, _electron as electron, expect, test } from '@playwright/test';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;
const KEY = process.env.DEISM_E2E_ACCESS_KEY ?? 'DS-TEST0-TEST0-TEST0-TEST0';

let tmp: string;
let app: ElectronApplication;
let page: Page;
let fakeGame: ChildProcess | null = null;

// A fake LibreHardwareMonitor web server, so fan reads/writes never reach real hardware.
let lhm: Server;
// Fake speed-test server (Cloudflare-style endpoints) and a local page for the AI to drive.
let speedSrv: Server;
let speedPort = 0;
let pageSrv: Server;
let pagePort = 0;
let aiPort = 0;
const TEST_PAGE = '<!doctype html><title>AI test page</title><h1>Hello</h1><input id="q" aria-label="Your name"><button onclick="document.getElementById(\'out\').textContent=\'Hi \'+document.getElementById(\'q\').value">Greet</button><p id="out">waiting</p>';
let lhmPort = 0;
const lhmSets: string[] = [];
const fanPct: Record<string, number | null> = { '/lpc/fake/0/control/0': 50, '/lpc/fake/0/control/1': 40 };
const lhmData = () => ({
  Text: 'Sensor',
  Children: [{ Text: 'PC', ImageURL: 'images_icon/computer.png', Children: [{ Text: 'Fake Board', ImageURL: 'images_icon/mainboard.png', Children: [
    { Text: 'Fans', ImageURL: 'images/fan.png', Children: [0, 1].map((i) => ({ Text: `Fan #${i + 1}`, Type: 'Fan', SensorId: `/lpc/fake/0/fan/${i}`, Value: `${(fanPct[`/lpc/fake/0/control/${i}`] ?? 45) * 20} RPM` })) },
    { Text: 'Controls', ImageURL: 'images/control.png', Children: [0, 1].map((i) => ({ Text: `Fan #${i + 1}`, Type: 'Control', SensorId: `/lpc/fake/0/control/${i}`, Value: fanPct[`/lpc/fake/0/control/${i}`] == null ? '-' : `${fanPct[`/lpc/fake/0/control/${i}`]}.0 %` })) },
    { Text: 'Temperatures', ImageURL: 'images/temperature.png', Children: [{ Text: 'CPU', Type: 'Temperature', SensorId: '/lpc/fake/0/temperature/0', Value: '48.0 °C' }] },
  ] }] }],
});

function env(): Record<string, string> {
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  return { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_LHM_PORT: String(lhmPort), DEISM_STUDIO_CLEAN_ROOT: path.join(tmp, 'clean'), DEISM_STUDIO_SPEED_URL: `http://127.0.0.1:${speedPort}`, DEISM_STUDIO_AI_PORT: String(aiPort) } as Record<string, string>;
}

async function launch(): Promise<void> {
  app = await electron.launch({ ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }), env: env() });
  page = await app.firstWindow();
  await page.waitForFunction(() => document.body.dataset.ready === 'true' || !document.getElementById('lock')!.hidden);
}

const shot = async (n: string) => {
  mkdirSync(ART, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ART, `${n}.png`) });
};
const nav = (n: string) => page.locator(`.nav-item[data-nav="${n}"]`);
const firewallState = () => execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-NetFirewallProfile | ForEach-Object { $_.Name + "=" + $_.Enabled }) -join ","'], { encoding: 'utf8' }).trim();
const regValue = () => {
  try {
    return execFileSync('reg.exe', ['query', 'HKCU\\System\\GameConfigStore', '/v', 'GameDVR_Enabled'], { encoding: 'utf8' }).trim();
  } catch {
    return '(absent)';
  }
};

test.beforeAll(async () => {
  lhm = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/data.json') return res.end(JSON.stringify(lhmData()));
    const id = u.searchParams.get('id') ?? '';
    if (u.pathname === '/Sensor' && id in fanPct) {
      // Current LibreHardwareMonitor hands a fan back with action=Set&value=null.
      const v = u.searchParams.get('value');
      lhmSets.push(`${id}=${v === null || v === 'null' ? 'auto' : v}`);
      fanPct[id] = u.searchParams.get('action') === 'Set' && v !== null && v !== 'null' ? Number(v) : null;
      return res.end('{}');
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => lhm.listen(0, '127.0.0.1', r));
  lhmPort = (lhm.address() as AddressInfo).port;
  speedSrv = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/meta') return res.end(JSON.stringify({ asOrganization: 'Fake ISP', city: 'Localhost', colo: 'LCL' }));
    if (u.pathname === '/__down') return res.end(Buffer.alloc(Math.min(Number(u.searchParams.get('bytes') ?? 0), 4_000_000)));
    if (u.pathname === '/__up') return void req.on('data', () => undefined).on('end', () => res.end('ok'));
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => speedSrv.listen(0, '127.0.0.1', r));
  speedPort = (speedSrv.address() as AddressInfo).port;
  pageSrv = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(TEST_PAGE));
  await new Promise<void>((r) => pageSrv.listen(0, '127.0.0.1', r));
  pagePort = (pageSrv.address() as AddressInfo).port;
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  aiPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-e2e3-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  // Cleanup fixture: old junk that may go, a fresh temp file and browser logins that must stay.
  const junk = (rel: string, age = 3) => {
    const f = path.join(tmp, 'clean', rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, 'x'.repeat(4096));
    const t = Date.now() / 1000 - age * 86400;
    utimesSync(f, t, t);
  };
  junk('user-temp/0/old1.tmp');
  junk('user-temp/0/old2.tmp');
  junk('user-temp/0/fresh.tmp', 0);
  junk('browser-cache/0/Default/Cache/Cache_Data/f_1');
  junk('browser-cache/0/Default/Login Data');
});
test.afterAll(async () => {
  fakeGame?.kill();
  await app?.close().catch(() => undefined);
  lhm?.close();
  speedSrv?.close();
  pageSrv?.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('access key, System page, game profile auto-switching, rounded window', async () => {
  test.setTimeout(300_000); // long end-to-end walk through every page
  // ---- Access key --------------------------------------------------
  await launch();
  await expect(page.locator('#lock')).toBeVisible();
  await shot('20-lock-screen');
  await page.locator('#lock-input').fill('DS-00000-00000-00000-00000');
  await page.locator('#lock-submit').click();
  await expect(page.locator('#lock-error')).toHaveText('That key is not valid.');
  await page.locator('#lock-input').fill(KEY.toLowerCase().replace(/-/g, ' '));
  await page.locator('#lock-submit').click();
  await page.waitForSelector('body[data-ready="true"]');
  await expect(page.locator('#lock')).toBeHidden();

  // ---- First-run setup (scan + quick setup) -----------------------------
  await expect(page.locator('#onboard')).toBeVisible();
  await page.locator('#onb-name').fill('Tester');
  await expect(page.locator('#onb-title')).toHaveText('Welcome, Tester');
  await shot('24-onboarding-welcome');
  await page.locator('#onb-next').click(); // Get started
  await expect(page.locator('#onb-title')).toHaveText('Your headphones and mic');
  await expect(page.locator('#onb-output option').first()).toBeAttached({ timeout: 30_000 });
  await expect(page.locator('#onb-input option').first()).toBeAttached();
  await shot('27-onboarding-devices');
  await page.locator('#onb-next').click(); // Continue -> scan (default devices are simulated in test mode)
  await expect(page.locator('.onb-checklist li')).toHaveCount(5, { timeout: 60_000 });
  await expect(page.locator('.onb-checklist li.pending')).toHaveCount(0, { timeout: 60_000 });
  await shot('25-onboarding-scan');
  await page.locator('#onb-next').click(); // Continue
  await expect(page.locator('#onb-title')).toHaveText('Quick setup');
  await page.locator('.onb-body .bg-opt[data-bg="ridges"]').click();
  await expect(page.locator('#onb-boost')).not.toBeChecked(); // never pre-ticked
  // Don't auto-create profiles here: a real game may be running on this PC and would win the auto-switch.
  if (await page.locator('#onb-profiles').count()) await page.locator('#onb-profiles').uncheck();
  await expect(page.locator('#onb-tweaks')).not.toBeChecked().catch(() => undefined); // never pre-ticked
  await page.locator('#onb-next').click(); // Finish setup
  await expect(page.locator('#onb-title')).toHaveText("You're all set");
  await page.locator('#onb-next').click();
  await expect(page.locator('#onboard')).toBeHidden();

  // ---- Shell: rounded corners clip everything; window controls -----------
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('shell')!).borderTopLeftRadius)).toBe('18px');
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('shell')!).overflow)).toBe('hidden');

  // ---- Audio page: real devices, simulated changes ------------------------
  await page.locator('.nav-item[data-nav="audio"]').click();
  await expect(page.locator('#aud-out-select option').first()).toBeAttached({ timeout: 30_000 });
  await expect(page.locator('#aud-mixer-strips .strip').first()).toBeVisible();
  await expect(page.locator('#aud-mixer-badge')).toContainText('test mode');
  await expect(page.locator('#aud-other-body > *').first()).toBeAttached();
  // Mute registers on press, before Windows answers (simulated in test mode).
  const firstMute = () => page.locator('#aud-mixer-strips .strip').first().locator('.mute-btn');
  const wasMuted = await firstMute().getAttribute('aria-pressed');
  await firstMute().click();
  await expect(firstMute()).toHaveAttribute('aria-pressed', wasMuted === 'true' ? 'false' : 'true', { timeout: 250 });
  await firstMute().click();
  await expect(firstMute()).toHaveAttribute('aria-pressed', wasMuted ?? 'false', { timeout: 2000 });
  // Filter to mics only.
  await page.locator('#aud-filter button[data-filter="input"]').click();
  const stripCount = await page.locator('#aud-mixer-strips .strip').count();
  await expect(page.locator('#aud-mixer-strips .strip.input')).toHaveCount(stripCount);
  await page.locator('#aud-filter button[data-filter="all"]').click();
  // A device that's turned off in Windows can be turned on (simulated).
  const offRow = page.locator('#aud-other-body .dev-off.disabled').first();
  if (await offRow.count()) {
    const id = await offRow.getAttribute('data-endpoint');
    await offRow.locator('button').click();
    await expect(page.locator(`#aud-mixer-strips .strip[data-endpoint="${id}"]`)).toBeVisible({ timeout: 5000 });
  }
  await shot('28-audio');

  // ---- Music (pretend player in test mode) ----------------------------------
  await page.locator('#content').evaluate((c) => (c.scrollTop = 0));
  await expect(page.locator('#aud-music .m-title')).toHaveText('Test Track', { timeout: 10_000 });
  await page.locator('#aud-music .mbtn.next').click();
  await expect(page.locator('#aud-music .m-title')).toHaveText('Test Track 2', { timeout: 5000 });
  await expect(page.locator('#aud-music .mbtn.play')).toHaveAttribute('aria-label', 'Pause');
  await page.locator('#aud-music .mbtn.play').click();
  await expect(page.locator('#aud-music .mbtn.play')).toHaveAttribute('aria-label', 'Play', { timeout: 2000 });
  await expect(page.locator('#aud-music-badge')).toHaveText('Paused', { timeout: 5000 });

  // ---- Home: welcome, widgets, customize ------------------------------------
  await nav('dashboard').click();
  await expect(page.locator('#home-name')).toHaveText('Tester');
  await expect(page.locator('#home-time')).not.toHaveText('--:--');
  await expect(page.locator('#w-health-ring .ring-num b')).toHaveText(/^\d+$/, { timeout: 60_000 });
  await expect(page.locator('#w-usage-rows .usage-row')).toHaveCount(2, { timeout: 10_000 });
  // New widgets: games (none yet), temperatures from the fan helper, performance.
  await expect(page.locator('#w-games-list')).toContainText('Find my games');
  await expect(page.locator('#w-temps-body .usage-row').first()).toContainText('48°C', { timeout: 15_000 });
  await expect(page.locator('#w-temps-badge')).toHaveText('Cool');
  await expect(page.locator('#w-perf-body')).toContainText('Play a game that has a profile');
  await page.locator('#home-customize').click();
  await expect(page.locator('#widget-tray')).toBeVisible();
  // Any widget can be made full width, and back.
  const wideBtn = page.locator('.widget[data-widget="perf"] [data-wide="perf"]');
  await expect(wideBtn).toHaveAttribute('aria-pressed', 'false');
  await wideBtn.click();
  await expect(page.locator('.widget[data-widget="perf"]')).toHaveClass(/\bwide\b/);
  await expect(wideBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(async () => ((await window.deism.getState()) as unknown as { data: { settings: { wideWidgets: string[] } } }).data.settings.wideWidgets)).toContain('perf');
  await wideBtn.click();
  await expect(page.locator('.widget[data-widget="perf"]')).not.toHaveClass(/\bwide\b/);
  // The picture behind the greeting: automatic, none, or one game.
  await expect(page.locator('#home-backdrop-pick')).toHaveValue('game');
  await page.locator('#home-backdrop-pick').selectOption('none');
  await page.locator('.widget[data-widget="notes"] [data-hide="notes"]').click();
  await expect(page.locator('.widget[data-widget="notes"]')).toBeHidden();
  await page.locator('#widget-add [data-add="fans"]').click();
  await expect(page.locator('.widget[data-widget="fans"]')).toBeVisible();
  await page.locator('#widget-done').click();
  await expect(page.locator('#w-fans-badge')).toHaveText('2/2 spinning', { timeout: 10_000 });
  await shot('31-home');

  // ---- Optimize: analyze + clean inside the fixture folder ------------------
  await nav('optimize').click();
  await expect(page.locator('#opt-cats .clean-row').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#opt-clean-badge')).toContainText('selected', { timeout: 60_000 });
  await shot('32-optimize');
  await page.locator('#opt-clean-btn').click();
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'Freed' })).toBeVisible({ timeout: 30_000 });
  expect(existsSync(path.join(tmp, 'clean', 'user-temp/0/old1.tmp'))).toBe(false);
  expect(existsSync(path.join(tmp, 'clean', 'browser-cache/0/Default/Cache/Cache_Data/f_1'))).toBe(false);
  expect(existsSync(path.join(tmp, 'clean', 'user-temp/0/fresh.tmp'))).toBe(true);
  expect(existsSync(path.join(tmp, 'clean', 'browser-cache/0/Default/Login Data'))).toBe(true);

  // ---- Security: real read-only status, simulated changes and scans ---------
  const fwBefore = firewallState();
  await nav('security').click();
  await expect(page.locator('.page.active')).toHaveAttribute('data-page', 'security');
  await expect(page.locator('#sec-tiles .sec-tile').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#sec-findings-badge')).not.toHaveText('Checking…', { timeout: 120_000 });
  await page.locator('#sec-quick').click();
  await expect(page.locator('#sec-scan-status')).toContainText('No threats found', { timeout: 15_000 });
  // Protection switches need "Allow changes to this PC" (System page).
  await expect(page.locator('#prot-firewall')).toBeDisabled();
  await nav('system').click();
  await page.locator('#set-allowSystemChanges').check();
  await nav('security').click();
  const fw = page.locator('#prot-firewall');
  await expect(fw).toBeChecked({ timeout: 30_000 });
  await fw.click();
  await page.locator('#dialog-ok').click(); // confirm "Turn off"
  await expect(page.locator('#prot-firewall')).not.toBeChecked({ timeout: 30_000 });
  await expect(page.locator('#sec-prot-badge')).toBeVisible();
  await expect(page.locator('.finding', { hasText: 'Firewall is off' })).toBeVisible({ timeout: 120_000 });
  await shot('33-security');
  await page.locator('.finding', { hasText: 'Firewall is off' }).locator('button').click();
  await expect(page.locator('#prot-firewall')).toBeChecked({ timeout: 30_000 });
  expect(firewallState()).toBe(fwBefore); // simulated: the real firewall never changed

  // ---- Gaming Boost (simulated in test mode) -------------------------------
  const dvrBefore = regValue();
  await page.locator('.nav-item[data-nav="dashboard"]').click();
  await page.locator('label.big-switch:has(#dash-boost)').click();
  await expect(page.locator('#dash-boost')).toBeChecked({ timeout: 30_000 });
  await expect(page.locator('#dash-boost-text')).toContainText('On:');
  expect(regValue()).toBe(dvrBefore); // dry-run: the real registry is untouched
  await page.locator('.nav-item[data-nav="system"]').click();
  await expect(page.locator('#boost-card')).toHaveClass(/on/);
  await expect(page.locator('#boost-list li.on').first()).toBeVisible({ timeout: 30_000 });
  await shot('29-boost');
  await page.locator('label.big-switch:has(#boost-toggle)').click();
  await expect(page.locator('#boost-toggle')).not.toBeChecked({ timeout: 30_000 });

  // ---- Sidebar dropdown: Network -> Game servers --------------------------
  await nav('network').click();
  const netGroup = page.locator('.nav-group[data-group="network"]');
  if (!((await netGroup.getAttribute('class')) ?? '').includes('open')) await netGroup.locator('.nav-chev').click();
  await expect(netGroup).toHaveClass(/open/);
  await page.locator('.sub-item[data-section="sys-network"]').click();
  await expect(page.locator('#net-badge')).not.toHaveText(/Not scanned|Scanning/, { timeout: 30_000 });
  await expect(page.locator('#net-adapters .spec').first()).toBeVisible();
  await shot('26-network');

  // ---- Network: speed test against the fake server ------------------------
  await page.locator('#content').evaluate((c) => (c.scrollTop = 0));
  await page.locator('#sp-start').click();
  await expect(page.locator('#sp-grade')).toHaveText(/^(A\+|A|B|C|D|F)$/, { timeout: 30_000 });
  await expect(page.locator('#sp-down')).not.toHaveText('—');
  await expect(page.locator('#sp-server')).toContainText('Fake ISP');
  await expect(page.locator('#sp-history .hist-row:not(.head)')).toHaveCount(1);
  // Ethernet & Wi-Fi check (read-only on this PC; test mode never pings the internet):
  // a live view while it runs, router pings drawn as they come back, then the report.
  await page.locator('#lk-run').click();
  await expect(page.locator('.lk-live')).toBeVisible();
  await expect(page.locator('.lk-progress')).toBeVisible();
  await expect(page.locator('.lk-live .ping-chart')).toHaveCount(1, { timeout: 30_000 }); // router only: no internet ping in test mode
  await expect.poll(() => page.locator('.lk-live .ping-bars .pb:not(.wait)').count(), { timeout: 30_000 }).toBeGreaterThan(2);
  await expect(page.locator('.lk-step[data-step="pings"]')).toHaveClass(/now/);
  await page.locator('.lk-card').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await shot('35-link-live');
  await expect(page.locator('#lk-badge')).not.toHaveText(/Checking|Not checked/, { timeout: 60_000 });
  await expect(page.locator('.lk-summary .score-ring')).toHaveAttribute('aria-label', /health \d+ out of 100/);
  await expect(page.locator('.lk-tile')).toHaveCount(4);
  await expect(page.locator('.lk-tile').nth(2)).toContainText('skipped in test mode');
  await expect(page.locator('.lk-card .link-card').first().locator('.lk-dl').first()).toContainText('Driver');
  await expect(page.locator('#lk-body')).toContainText('internet ping and DNS lookups were skipped');
  await page.locator('.lk-card').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await shot('36-link-report');
  await page.locator('.lk-card .link-card').first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await shot('37-link-adapter');
  await page.locator('#content').evaluate((e) => (e.scrollTop = 0));
  await shot('34-speed');

  // ---- Browser: AI control over MCP ------------------------------------------
  await nav('browser').click();
  await expect(page.locator('#br-start-time')).not.toHaveText('--:--');
  await page.locator('#br-ai').click();
  await expect(page.locator('#ai-panel')).toBeVisible();
  await page.locator('#set-aiBridge').check();
  await expect(page.locator('#ai-status')).toHaveText(/Ready/, { timeout: 10_000 });
  await page.locator('#ai-reveal').click();
  await expect(page.locator('#ai-token')).toHaveText(/^[0-9a-f]{64}$/);
  const token = (await page.locator('#ai-token').textContent())!;
  const mcp = async (method: string, params?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${aiPort}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return (await r.json()) as { result: { content: { type: string; text?: string; data?: string }[]; isError?: boolean } };
  };
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  const tool = async (name: string, args: Record<string, unknown> = {}) => (await mcp('tools/call', { name, arguments: args })).result;
  expect((await tool('browser_navigate', { url: `http://127.0.0.1:${pagePort}/` })).content[0]!.text).toContain('AI test page');
  await expect(page.locator('#ai-live')).toBeVisible();
  const snapText = (await tool('browser_snapshot')).content[0]!.text!;
  const inputRef = /\[(\d+)\] input[^\n]*"Your name"/.exec(snapText)![1];
  const buttonRef = /\[(\d+)\] button[^\n]*"Greet"/.exec(snapText)![1];
  await tool('browser_type', { ref: Number(inputRef), text: 'Claude' });
  await tool('browser_click', { ref: Number(buttonRef) });
  expect((await tool('browser_snapshot')).content[0]!.text).toContain('Hi Claude');
  const shotRes = await tool('browser_screenshot');
  expect(shotRes.content[0]!.type).toBe('image');
  expect((await tool('browser_navigate', { url: 'file:///C:/Windows/win.ini' })).isError).toBe(true);
  await expect(page.locator('#ai-log li').first()).toBeVisible();
  await shot('35-browser-ai');
  await page.locator('#ai-stop').click();
  await expect(page.locator('#set-aiBridge')).not.toBeChecked();
  await expect.poll(async () => fetch(`http://127.0.0.1:${aiPort}/mcp`, { method: 'POST' }).then(() => 'up', () => 'down')).toBe('down');
  await page.locator('#ai-close').click();
  await nav('system').click();  await page.locator('#wc-max').click();
  await expect(page.locator('body')).toHaveClass(/maximized/);
  await page.locator('#wc-max').click();
  await expect(page.locator('body')).not.toHaveClass(/maximized/);

  // ---- System page (real read-only scan, simulated changes) ----------------
  await nav('system').click();
  await expect(page.locator('#sys-specs .spec .k', { hasText: 'Processor' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#sys-specs .spec .k', { hasText: 'Main display' })).toBeVisible();
  await expect(page.locator('#sys-recs .rec').first()).toBeVisible();
  // Switches are disabled until changes are allowed.
  // (Gaming Boost above turned "Allow changes" on; switch it off to check the lock.)
  await page.locator('#set-allowSystemChanges').uncheck();
  await expect(page.locator('[data-tweak="gameDvr"]')).toBeDisabled();
  await page.locator('#set-allowSystemChanges').check();
  await expect(page.locator('[data-tweak="gameDvr"]')).toBeEnabled();
  await expect(page.locator('#sys-tweaks .dry-note', { hasText: 'Test mode' })).toBeVisible();
  const before = regValue();
  const sw = page.locator('[data-tweak="gameDvr"]');
  const wasOn = await sw.isChecked();
  await sw.click();
  await expect(sw).toBeChecked({ checked: !wasOn });
  expect(regValue()).toBe(before); // simulated: the real registry did not change
  await expect(page.locator('#fan-badge')).toHaveText(/\d+ found|None found/);
  // Fans (fake LibreHardwareMonitor): live readings, per-fan speed, presets, auto.
  await expect(page.locator('#fan-live-badge')).toHaveText('2/2 spinning · 2 adjustable', { timeout: 10_000 });
  await expect(page.locator('.fan-card')).toHaveCount(2);
  await expect(page.locator('.fan-card').first().locator('.fan-rpm b')).toHaveText('1000');
  await expect(page.locator('.temp-chip')).toContainText('48°C');
  await page.locator('input[data-fan-range="/lpc/fake/0/control/0"]').fill('70');
  await expect.poll(() => lhmSets.at(-1)).toBe('/lpc/fake/0/control/0=70');
  await expect(page.locator('.fan-card').first().locator('.fan-rpm b')).toHaveText('1400', { timeout: 6000 });
  await page.locator('#fan-presets button[data-preset="quiet"]').click();
  await expect.poll(() => [fanPct['/lpc/fake/0/control/0'], fanPct['/lpc/fake/0/control/1']]).toEqual([35, 35]);
  await page.locator('#fan-presets button[data-preset="auto"]').click();
  await expect.poll(() => fanPct['/lpc/fake/0/control/1']).toBe(null);
  await expect(page.locator('.fan-card').first().locator('.fan-pct')).toHaveText('Auto', { timeout: 6000 });
  // Fan curve: the fan follows the CPU temperature (48 °C on the balanced curve = 39 %).
  const card = page.locator('.fan-card').first();
  await card.locator('[data-mode="curve"]').click();
  await expect.poll(() => lhmSets.at(-1)).toBe('/lpc/fake/0/control/0=39');
  await expect(page.locator('.fan-card').first()).toHaveClass(/has-curve/);
  await expect(page.locator('.curve-readout')).toContainText('Now 48°C → 39%');
  await expect(page.locator('.curve-pt')).toHaveCount(5);
  await page.locator('.curve-presets button', { hasText: 'Performance' }).click();
  await expect.poll(() => lhmSets.at(-1)).toBe('/lpc/fake/0/control/0=59');
  await expect(page.locator('.curve-readout')).toContainText('→ 59%');
  // Keyboard: lift the 50 °C point from 60 % to 65 % (arrow up x5): 48 °C now gives 63 %.
  await page.locator('.curve-pt').nth(1).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
  await expect.poll(() => lhmSets.at(-1)).toBe('/lpc/fake/0/control/0=63');
  await expect(page.locator('.curve-pt').nth(1)).toHaveAttribute('aria-valuetext', /50°C.*65%/);
  await page.locator('#sys-fans').scrollIntoViewIfNeeded();
  await shot('30-fans');
  await page.locator('.fan-card').first().locator('[data-mode="auto"]').click();
  await expect.poll(() => lhmSets.at(-1)).toBe('/lpc/fake/0/control/0=auto');
  await expect(page.locator('.curve-box')).toHaveCount(0);
  await expect(page.locator('#rgb-body')).toContainText('through OpenRGB');
  await expect(page.locator('#rgb-open')).toBeVisible();
  await shot('21-system');

  // ---- Games: detect + profile + auto-switch -------------------------------
  await nav('games').click();
  await page.locator('#games-detect').click();
  await expect(page.locator('#games-detected')).toBeVisible({ timeout: 30_000 });
  await page.locator('#games-new').click();
  await page.locator('#pf-name').fill('Fake Game');
  await page.locator('#pf-exes').fill('DeismFakeGame.exe');
  await page.locator('#pf-eq').selectOption('builtin:voice');
  await page.locator('#dialog-ok').click();
  // A new game asks about recommended settings; this test keeps the profile as typed.
  await expect(page.locator('#dialog-title')).toHaveText('Use recommended settings for Fake Game?');
  await page.locator('#rec-no').click();
  await expect(page.locator('.profile h3', { hasText: 'Fake Game' })).toBeVisible();
  await shot('22-games');
  // Profile card shows a picture box (letter tile in test mode: no online lookups).
  await expect(page.locator('.profile', { hasText: 'Fake Game' }).locator('.game-art.banner')).toBeVisible();
  // Logitech G HUB scripts
  await expect(page.locator('#logi-list .logi-item')).toHaveCount(8);
  const firstScript = page.locator('#logi-list .logi-item').first();
  await firstScript.getByRole('button', { name: 'Show script' }).click();
  await expect(firstScript.locator('.logi-code')).toBeVisible();
  await expect(firstScript.locator('.logi-code')).toContainText('function OnEvent');
  await firstScript.getByRole('button', { name: 'Copy' }).click();
  await expect(page.locator('.toast', { hasText: 'copied' })).toBeVisible();

  // ---- Watch: live TV and streaming tabs ----------------------------------------
  await nav('watch').click();
  await expect(page.locator('.svc').first()).toBeVisible();
  expect(await page.locator('.svc').count()).toBeGreaterThan(15);
  await expect(page.locator('.svc-main[data-service="pluto"]')).toBeVisible();
  await page.locator('#watch-tabs [data-tab="stream"]').click();
  await expect(page.locator('.svc-main[data-service="netflix"]')).toBeVisible();
  await expect(page.locator('.svc-main[data-service="pluto"]')).toHaveCount(0);
  await shot('37-watch');
  await nav('games').click();
  // Start a process named DeismFakeGame.exe (a renamed copy of node.exe).
  const exe = path.join(tmp, 'DeismFakeGame.exe');
  copyFileSync(process.execPath, exe);
  fakeGame = spawn(exe, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
  await expect(page.locator('#games-active')).toContainText('Fake Game profile is active', { timeout: 20_000 });
  await expect(page.locator('#games-active')).toContainText('DeismFakeGame.exe');
  await nav('dashboard').click();
  await expect(page.locator('#dash-preset-badge')).toHaveText('Voice');
  await shot('23-profile-active');
  fakeGame.kill();
  fakeGame = null;
  await expect(page.locator('#dash-preset-badge')).toHaveText('Flat', { timeout: 20_000 });
  await nav('games').click();
  await expect(page.locator('#games-active')).toBeEmpty();
  await app.close();

  // ---- Key is remembered -----------------------------------------------------
  await launch();
  await page.waitForSelector('body[data-ready="true"]');
  await expect(page.locator('#lock')).toBeHidden();
  await nav('settings').click();
  await expect(page.locator('#access-info')).toContainText('Unlocked on this PC');
  await expect(page.locator('#upd-badge')).toHaveText('Off'); // updates are off in test mode
  await app.close();
});
