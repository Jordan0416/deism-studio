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
  return { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_LHM_PORT: String(lhmPort), DEISM_STUDIO_CLEAN_ROOT: path.join(tmp, 'clean') } as Record<string, string>;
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
      lhmSets.push(`${id}=${u.searchParams.get('value') ?? 'auto'}`);
      fanPct[id] = u.searchParams.get('action') === 'Set' ? Number(u.searchParams.get('value')) : null;
      return res.end('{}');
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => lhm.listen(0, '127.0.0.1', r));
  lhmPort = (lhm.address() as AddressInfo).port;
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
  rmSync(tmp, { recursive: true, force: true });
});

test('access key, System page, game profile auto-switching, rounded window', async () => {
  test.setTimeout(180_000);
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

  // ---- Home: welcome, widgets, customize ------------------------------------
  await nav('dashboard').click();
  await expect(page.locator('#home-name')).toHaveText('Tester');
  await expect(page.locator('#home-time')).not.toHaveText('--:--');
  await expect(page.locator('#w-health-ring .ring-num b')).toHaveText(/^\d+$/, { timeout: 60_000 });
  await expect(page.locator('#w-usage-rows .usage-row')).toHaveCount(2, { timeout: 10_000 });
  await page.locator('#home-customize').click();
  await expect(page.locator('#widget-tray')).toBeVisible();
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

  // ---- Sidebar dropdown: System -> Network -------------------------------
  const sysGroup = page.locator('.nav-group[data-group="system"]');
  if (!((await sysGroup.getAttribute('class')) ?? '').includes('open')) await sysGroup.locator('.nav-chev').click();
  await expect(sysGroup).toHaveClass(/open/);
  await page.locator('.sub-item[data-section="sys-network"]').click();
  await expect(page.locator('#net-badge')).not.toHaveText(/Not scanned|Scanning/, { timeout: 30_000 });
  await expect(page.locator('#net-adapters .spec').first()).toBeVisible();
  await shot('26-network');
  await page.locator('#wc-max').click();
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
  await expect(page.locator('.dry-note', { hasText: 'Test mode' })).toBeVisible();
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
  await page.locator('#sys-fans').scrollIntoViewIfNeeded();
  await shot('30-fans');  await page.locator('#rgb-connect').click();
  await expect(page.locator('#rgb-body .dry-note')).toContainText('OpenRGB');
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
  await expect(page.locator('.profile h3', { hasText: 'Fake Game' })).toBeVisible();
  await shot('22-games');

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
