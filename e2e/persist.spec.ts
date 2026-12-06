/**
 * Settings changed in the app are still set after closing and reopening it
 * (same profile folder), and the BIOS card on the System page (test mode:
 * fixed MSI reading, restart only simulated).
 */
import { _electron as electron, type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

async function open(tmp: string): Promise<{ app: ElectronApplication; page: Page }> {
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  const app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile') } as Record<string, string>,
  });
  const page = await app.firstWindow();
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
  return { app, page };
}

test('settings are still set after closing and reopening the app', async () => {
  test.setTimeout(180_000);
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-persist-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  try {
    let { app, page } = await open(tmp);
    await page.locator('.nav-item[data-nav="settings"]').click();
    // Switches (the input is visually hidden inside its label, so click the label).
    for (const k of ['closeToTray', 'globalHotkeys', 'curveIncludesPreamp']) {
      const box = page.locator(`#set-${k}`);
      expect(await box.isChecked()).toBe(false);
      await page.locator(`label:has(#set-${k})`).click();
      await expect(box).toBeChecked();
    }
    for (const k of ['introAnimation', 'titleScreen', 'updateOnLaunch', 'autoHeadroom']) {
      await page.locator(`label:has(#set-${k})`).click();
      await expect(page.locator(`#set-${k}`)).not.toBeChecked();
    }
    await page.locator('#set-accent [data-accent="amber"]').click();
    await page.locator('#set-background [data-bg="grain"]').click();
    await page.locator('#set-searchEngine').selectOption('google');
    await expect(page.locator('#set-saved')).toHaveText(/Saved|All changes saved/);
    await expect(page.locator('#set-saved')).toHaveClass(/ok/);
    await app.close();

    ({ app, page } = await open(tmp));
    await page.locator('.nav-item[data-nav="settings"]').click();
    for (const k of ['closeToTray', 'globalHotkeys', 'curveIncludesPreamp']) await expect(page.locator(`#set-${k}`)).toBeChecked();
    for (const k of ['introAnimation', 'titleScreen', 'updateOnLaunch', 'autoHeadroom']) await expect(page.locator(`#set-${k}`)).not.toBeChecked();
    await expect(page.locator('body')).toHaveAttribute('data-accent', 'amber');
    await expect(page.locator('#set-background [data-bg="grain"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#set-searchEngine')).toHaveValue('google');
    await app.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('BIOS card: what to change, where, and a (simulated) restart into the BIOS', async () => {
  test.setTimeout(120_000);
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-bios-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { app, page } = await open(tmp);
  try {
    await page.locator('.nav-item[data-nav="system"]').click();
    await expect(page.locator('#bios-badge')).toHaveText('1 worth changing', { timeout: 15_000 });
    const mem = page.locator('.bios-row[data-check="memory"]');
    await expect(mem).toHaveClass(/change/);
    await expect(mem).toContainText('running at 4800 MT/s, but the kit is rated 6000 MT/s');
    await expect(mem.locator('details')).toHaveAttribute('open', '');
    await expect(mem.locator('.steps')).toContainText('OC → Extreme Memory Profile (XMP) → Profile 1');
    await expect(page.locator('.bios-row[data-check="secureBoot"]')).toHaveClass(/good/);
    await expect(page.locator('#bios-lede')).toContainText('press Delete while the PC starts');
    await page.locator('#bios-card, .bios-card').first().scrollIntoViewIfNeeded();
    mkdirSync(ART, { recursive: true });
    await page.locator('.bios-card').screenshot({ path: path.join(ART, '40-bios-card.png') });

    await page.locator('#bios-restart').click();
    await expect(page.locator('#dialog')).toBeVisible();
    await expect(page.locator('#dialog')).toContainText('Memory speed (XMP)');
    await page.screenshot({ path: path.join(ART, '41-bios-restart.png') });
    await page.locator('#dialog-ok').click();
    await expect(page.locator('.toast').last()).toHaveText('Test mode: the restart was simulated');
  } finally {
    await app.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
});
