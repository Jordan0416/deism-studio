/**
 * Threat hunt over a fixture folder (DEISM_STUDIO_HUNT_ROOT): disguised,
 * hidden and startup files are found, quarantined and put back; the
 * Defender offline scan is only simulated. Optimize: app updates (simulated
 * winget) and big files (DEISM_STUDIO_FILES_ROOT, removed in test mode
 * without touching the real Recycle Bin).
 */
import { _electron as electron, type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

let tmp = '';
let app: ElectronApplication;
let page: Page;
const hunt = (...p: string[]) => path.join(tmp, 'hunt', ...p);
const files = (...p: string[]) => path.join(tmp, 'files', ...p);
const put = (p: string, body: string) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, body);
};

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-hunt-'));
  put(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  put(hunt('Roaming', 'svchost.exe'), 'MZ fixture');
  put(hunt('Roaming', 'Vendor', 'app.exe'), 'MZ fixture'); // a normal app folder: not flagged
  put(hunt('Local', 'Cache', 'hid.exe'), 'MZ fixture');
  execFileSync('attrib.exe', ['+h', hunt('Local', 'Cache', 'hid.exe')]);
  put(hunt('Downloads', 'invoice.pdf.exe'), 'MZ fixture');
  put(hunt('Downloads', 'notes.txt'), 'hello');
  put(hunt('Startup', 'helper.vbs'), 'WScript.Echo 1');
  // Big files: sized without writing the bytes.
  for (const [rel, mb] of [['movie.mkv', 300], ['old/setup.iso', 150]] as const) {
    mkdirSync(path.dirname(files(rel)), { recursive: true });
    const fd = openSync(files(rel), 'w');
    ftruncateSync(fd, mb * 1024 * 1024);
    closeSync(fd);
  }
  put(files('small.txt'), 'x');

  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_HUNT_ROOT: hunt(), DEISM_STUDIO_FILES_ROOT: files() } as Record<string, string>,
  });
  page = await app.firstWindow();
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
  mkdirSync(ART, { recursive: true });
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
});

test('threat hunt finds the hidden and disguised files; quarantine and put back', async () => {
  test.setTimeout(120_000);
  await page.locator('.nav-item[data-nav="security"]').click();
  await expect(page.locator('#hunt-badge')).toHaveText('Not run');
  await page.locator('#hunt-go').click();
  await expect(page.locator('#hunt-badge')).toHaveText('4 to review', { timeout: 60_000 });
  await expect(page.locator('#hunt-go')).toHaveText('Hunt again');
  await expect(page.locator('#hunt-status')).toContainText('Test mode: only a test folder was searched');
  await expect(page.locator('.toast', { hasText: 'Threat hunt: 4 items to review (2 high)' })).toBeVisible();

  const rows = page.locator('#hunt-list .finding');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveClass(/high/);
  const trick = rows.filter({ hasText: 'invoice.pdf.exe' });
  await expect(trick).toHaveClass(/high/);
  await expect(trick).toContainText("named like a .pdf file, but it's a .exe");
  const hidden = rows.filter({ hasText: 'hid.exe' });
  await expect(hidden).toHaveClass(/high/);
  await expect(hidden.locator('.reasons')).toContainText('Hidden');
  await expect(rows.filter({ hasText: 'helper.vbs' })).toHaveClass(/medium/);
  await expect(rows.filter({ hasText: 'app.exe' })).toHaveCount(0);
  // What it covered, and Deism Studio itself listed as safe (not as a finding).
  await expect(page.locator('#hunt-areas')).toContainText('Files looked at');
  await expect(page.locator('#hunt-areas')).not.toContainText('Scheduled tasks'); // test mode: folders only
  const safe = page.locator('#hunt-safe');
  await expect(safe).toBeVisible();
  await expect(safe.locator('summary')).toContainText('Recognised as safe (1)');
  await safe.locator('summary').click();
  await expect(safe.locator('.safe-list li').first()).toContainText('Deism Studio');
  await expect(safe.locator('.safe-list li').first()).toContainText('unknown publisher');
  await page.locator('#sec-hunt').scrollIntoViewIfNeeded();
  await page.locator('article[aria-labelledby="sec-hunt"]').screenshot({ path: path.join(ART, '50-threat-hunt.png') });

  // Scan one with Defender (simulated scanner in test mode).
  await trick.getByRole('button', { name: 'Scan with Defender' }).click();
  await expect(page.locator('.toast', { hasText: 'Microsoft Defender is scanning it' })).toBeVisible();

  // Quarantine: the file leaves its folder, then comes back.
  const svchost = hunt('Roaming', 'svchost.exe');
  await rows.filter({ hasText: 'svchost.exe' }).getByRole('button', { name: 'Quarantine' }).click();
  await expect(page.locator('#dialog')).toContainText('Quarantine svchost.exe?');
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'svchost.exe quarantined' })).toBeVisible();
  await expect(rows).toHaveCount(3);
  expect(existsSync(svchost)).toBe(false);
  await expect(page.locator('#quarantine-card')).toBeVisible();
  await expect(page.locator('#quarantine-badge')).toHaveText('1 file');
  await page.locator('#quarantine-card').scrollIntoViewIfNeeded();
  await page.locator('#quarantine-card').screenshot({ path: path.join(ART, '51-quarantine.png') });
  await page.locator('#quarantine-list').getByRole('button', { name: 'Put back' }).click();
  await expect(page.locator('.toast', { hasText: 'svchost.exe put back' })).toBeVisible();
  await expect(page.locator('#quarantine-card')).toBeHidden();
  expect(existsSync(svchost)).toBe(true);

  // "It's fine" removes it from the list.
  await rows.filter({ hasText: 'helper.vbs' }).getByRole('button', { name: "It's fine" }).click();
  await expect(rows).toHaveCount(2);
});

test('offline scan needs "Allow changes", asks first, and is simulated in test mode', async () => {
  await page.locator('.nav-item[data-nav="security"]').click();
  await page.locator('#sec-offline').click();
  await expect(page.locator('.toast', { hasText: 'to run an offline scan' })).toBeVisible();
  await expect(page.locator('#dialog')).toBeHidden();
  await page.locator('.nav-item[data-nav="system"]').click();
  await page.locator('label:has(#set-allowSystemChanges)').click();
  await expect(page.locator('#set-allowSystemChanges')).toBeChecked();
  await page.locator('.nav-item[data-nav="security"]').click();
  await page.locator('#sec-offline').click();
  await expect(page.locator('#dialog')).toContainText('Run a Microsoft Defender Offline scan?');
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'Test mode: the offline scan was simulated' })).toBeVisible();
});

test('app updates and big files on the Optimize page', async () => {
  test.setTimeout(60_000);
  await page.locator('.nav-item[data-nav="optimize"]').click();
  await page.locator('#apps-check').click();
  await expect(page.locator('#apps-badge')).toHaveText('2 updates');
  await page.locator('#apps-list').getByRole('button', { name: 'Update all' }).click();
  await expect(page.locator('#apps-badge')).toHaveText('All up to date', { timeout: 15_000 });

  await page.locator('#big-check').click();
  const big = page.locator('#big-list .big-row');
  await expect(big).toHaveCount(2);
  await expect(big.nth(0)).toContainText('movie.mkv');
  await expect(big.nth(0).locator('.big-size')).toHaveText(/300(\.0)? MB/);
  await page.locator('#opt-apps').scrollIntoViewIfNeeded();
  await page.locator('article[aria-labelledby="opt-apps"]').screenshot({ path: path.join(ART, '52-app-updates.png') });
  await page.locator('article[aria-labelledby="opt-big"]').screenshot({ path: path.join(ART, '53-big-files.png') });
  await big.nth(1).getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast', { hasText: 'setup.iso moved to the Recycle Bin' })).toBeVisible();
  await expect(big).toHaveCount(1);
  expect(existsSync(files('old', 'setup.iso'))).toBe(false);
});
