/**
 * In-game overlay: the settings card, the preview, and the real overlay window
 * over a simulated game (test mode: made-up process list and frames). The
 * overlay window is only made in test mode when DEISM_STUDIO_E2E_OVERLAY=1.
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

type WinInfo = { visible: boolean; focusable: boolean; onTop: boolean; bounds: { x: number; y: number; width: number; height: number }; skipTaskbar?: boolean } | null;

/** The overlay BrowserWindow as Electron sees it. */
const overlayWin = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Deism Studio overlay');
    return w ? { visible: w.isVisible(), focusable: w.isFocusable(), onTop: w.isAlwaysOnTop(), bounds: w.getBounds() } : null;
  }) as Promise<WinInfo>;

/** The overlay's page (once it exists). */
async function overlayPage(): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => p.url().endsWith('overlay.html')), { timeout: 15_000 }).toBe(true);
  return app.windows().find((p) => p.url().endsWith('overlay.html'))!;
}

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-overlay-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: {
      ...base,
      DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'),
      DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'),
      DEISM_STUDIO_GAMECFG_ROOT: path.join(tmp, 'gamecfg'),
      DEISM_STUDIO_FAKE_GAME: 'RainbowSix.exe',
      DEISM_STUDIO_E2E_OVERLAY: '1',
    } as Record<string, string>,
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

test('the overlay card, and a preview without a game', async () => {
  await page.locator('.nav-item[data-nav="games"]').click();
  const card = page.locator('.overlay-card');
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator('#overlay-badge')).toHaveText('On');
  await expect(page.locator('#set-overlay')).toBeChecked();
  await expect(page.locator('#overlay-corner')).toHaveValue('top-left');
  for (const name of ['FPS', 'CPU load', 'GPU load', 'Temperatures']) await expect(card.getByLabel(name, { exact: true })).toBeChecked();
  await expect(card.getByLabel('Clock', { exact: true })).not.toBeChecked();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(ART, '60-overlay-card.png') });

  // No game yet: no overlay window at all.
  expect(await overlayWin()).toBeNull();
  await page.locator('#overlay-preview').click();
  const ov = await overlayPage();
  await expect(ov.locator('#ov-game')).toHaveText('Preview');
  await expect(ov.locator('[data-row="fps"]')).toHaveText('144');
  await expect(ov.locator('#ov-note')).toContainText('Ctrl+Alt+O');
  const w = (await overlayWin())!;
  expect(w).toMatchObject({ visible: true, focusable: false, onTop: true });
  await ov.screenshot({ path: path.join(ART, '61-overlay-preview.png') });
  // The preview goes away by itself.
  await expect.poll(async () => (await overlayWin())?.visible, { timeout: 15_000 }).toBe(false);
});

test('over a running game: live numbers, corner and items follow the settings, off hides it', async () => {
  test.setTimeout(90_000);
  await page.locator('#games-new').click();
  await page.locator('#pf-name').fill('Rainbow Six Siege');
  await page.locator('#pf-exes').fill('RainbowSix.exe');
  await page.locator('#dialog-ok').click();
  await page.locator('#rec-no').click();

  const ov = await overlayPage();
  await expect.poll(async () => (await overlayWin())?.visible, { timeout: 25_000 }).toBe(true);
  await expect(ov.locator('#ov-game')).toHaveText('Rainbow Six Siege');
  await expect(ov.locator('[data-row="fps"]')).toHaveText(/^\d{2,3}$/, { timeout: 15_000 });
  await expect(ov.locator('[data-row="cpu"]')).toHaveText(/^\d{1,3}%/);
  await ov.screenshot({ path: path.join(ART, '62-overlay-live.png') });
  const before = (await overlayWin())!.bounds;

  // Another corner moves the window; the clock appears when ticked; CPU goes when unticked.
  await page.locator('#overlay-corner').selectOption('bottom-right');
  await expect.poll(async () => (await overlayWin())!.bounds.x).toBeGreaterThan(before.x);
  expect((await overlayWin())!.bounds.y).toBeGreaterThan(before.y);
  await expect(ov.locator('body')).toHaveClass('bottom-right');
  const card = page.locator('.overlay-card');
  await card.getByLabel('Clock', { exact: true }).check();
  await expect(ov.locator('[data-row="clock"]')).toHaveText(/^\d{1,2}:\d{2}/);
  await card.getByLabel('CPU load', { exact: true }).uncheck();
  // Only the temperature would stay, and test mode has no CPU temperature: the row goes.
  await expect(ov.locator('[data-row="cpu"]')).toHaveCount(0);
  await expect(ov.locator('[data-row="gpu"]')).toHaveText(/^\d{1,3}%\d+°C$/);

  // Switched off: hidden; on again: back.
  await page.locator('#set-overlay').uncheck({ force: true });
  await expect.poll(async () => (await overlayWin())?.visible).toBe(false);
  await expect(page.locator('#overlay-badge')).toHaveText('Off');
  await expect(page.locator('#overlay-corner')).toBeDisabled();
  await page.locator('#set-overlay').check({ force: true });
  await expect.poll(async () => (await overlayWin())?.visible).toBe(true);

  // The game closes: the overlay goes.
  await page.getByRole('switch', { name: 'Enable Rainbow Six Siege' }).uncheck({ force: true });
  await expect.poll(async () => (await overlayWin())?.visible, { timeout: 15_000 }).toBe(false);
});
