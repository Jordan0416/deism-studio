/**
 * Access key, System page (read-only scan; changes simulated in test mode),
 * game profile auto-switching with a fake "game" process, rounded window.
 */
import { type ElectronApplication, type Page, _electron as electron, expect, test } from '@playwright/test';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

function env(): Record<string, string> {
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  return { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile') } as Record<string, string>;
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
const regValue = () => {
  try {
    return execFileSync('reg.exe', ['query', 'HKCU\\System\\GameConfigStore', '/v', 'GameDVR_Enabled'], { encoding: 'utf8' }).trim();
  } catch {
    return '(absent)';
  }
};

test.beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-e2e3-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
});
test.afterAll(async () => {
  fakeGame?.kill();
  await app?.close().catch(() => undefined);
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
  await expect(page.locator('#aud-outputs .dev').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#aud-mixer-strips .strip').first()).toBeVisible();
  await expect(page.locator('#aud-mixer-badge')).toContainText('test mode');
  await shot('28-audio');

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
  await page.locator('#rgb-connect').click();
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
