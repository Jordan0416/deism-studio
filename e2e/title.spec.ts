/**
 * Opening animation with the new logo, ending on the "press any key to enter"
 * start screen (forced on in test mode with DEISM_STUDIO_FORCE_TITLE).
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

test('intro ends on "press any key to enter" and a key press enters', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-title-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  const app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_FORCE_TITLE: '1' } as Record<string, string>,
  });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('.intro-press.show')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.intro-press')).toHaveText('Press any key to enter');
    await page.waitForTimeout(400);
    mkdirSync(ART, { recursive: true });
    await page.screenshot({ path: path.join(ART, '36-title-screen.png') });
    // Still waiting a moment later: it doesn't time out by itself.
    await page.waitForTimeout(1500);
    await expect(page.locator('#intro')).toBeAttached();
    await page.keyboard.press('Space');
    await expect(page.locator('#intro')).not.toBeAttached({ timeout: 5000 });
    await expect(page.locator('#lock')).toBeVisible();
  } finally {
    await app.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('an update found at launch shows a progress screen that can be skipped', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-upd-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  const app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_FAKE_UPDATE: '1' } as Record<string, string>,
  });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('#updating')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#upd-sub')).toContainText('Downloading version 9.9.9');
    await expect(page.locator('#upd-pct')).toHaveText(/^([1-9]\d?)%$/, { timeout: 5000 });
    mkdirSync(ART, { recursive: true });
    await page.screenshot({ path: path.join(ART, '38-launch-update.png') });
    await page.locator('#upd-skip').click();
    await expect(page.locator('#updating')).toBeHidden();
    await expect(page.locator('#lock')).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
});