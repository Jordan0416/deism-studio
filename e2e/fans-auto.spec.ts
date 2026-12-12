/**
 * Fans set themselves up without a click: the app is started with automatic
 * fan setup on (DEISM_STUDIO_LHM_AUTOSETUP=1). Dry run only: no winget,
 * downloads, scheduled task or permission prompt is used.
 */
import { _electron as electron, type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

let tmp = '';
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-fans-auto-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_LHM_AUTOSETUP: '1' } as Record<string, string>,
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

test('fans set themselves up after launch, with no click', async () => {
  test.setTimeout(60_000);
  const helper = () => page.evaluate(async () => ((await window.deism.fans.state()) as unknown as { data: { helper: { autoStart: boolean; auto: boolean; dryRun: boolean; port: number } } }).data.helper);
  await expect.poll(async () => (await helper()).autoStart, { timeout: 20_000 }).toBe(true);
  expect(await helper()).toMatchObject({ auto: true, dryRun: true, port: 8085 });
  await page.locator('.nav-item[data-nav="system"]').click();
  const card = page.locator('#fan-live');
  await card.scrollIntoViewIfNeeded();
  // Set up already: the card offers "Set up again", not the first-time button.
  await expect(card.getByRole('button', { name: 'Set up again' })).toBeVisible({ timeout: 15_000 });
  await expect(card.getByRole('button', { name: 'Set up fans' })).toHaveCount(0);
  await page.waitForTimeout(700); // let the page finish fading in
  await page.screenshot({ path: path.join(ART, 'fans-auto.png') });
});
