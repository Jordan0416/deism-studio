/**
 * Crash analyzer card (sample records in test mode), grouped PC tweaks, the
 * global NVIDIA card and per-game "Settings…" panel (in-memory driver, nothing
 * reaches the real NVIDIA driver or registry), and the notification bell.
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
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-insight-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile') } as Record<string, string>,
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

test('notification bell lists crashes and links to the explanation', async () => {
  test.setTimeout(90_000);
  await expect(page.locator('#alerts-count')).toBeVisible({ timeout: 30_000 });
  await page.locator('#alerts-btn').click();
  await expect(page.locator('#alerts-panel')).toBeVisible();
  const crash = page.locator('#alerts-list .alert', { hasText: 'restarted without warning' }).first();
  await expect(crash).toBeVisible();
  await expect(crash).toHaveClass(/bad/);
  await page.screenshot({ path: path.join(ART, 'alerts-panel.png') });
  // Opening the list marks it read.
  await expect(page.locator('#alerts-count')).toBeHidden({ timeout: 5000 });
  await crash.getByRole('button', { name: 'See why' }).click();
  await expect(page.locator('#alerts-panel')).toBeHidden();
  await expect(page.locator('.page[data-page="system"]')).toHaveClass(/active/);
});

test('crash card explains the sample records', async () => {
  test.setTimeout(90_000);
  await page.locator('.nav-item[data-nav="system"]').click();
  await expect(page.locator('#crash-badge')).toHaveText('3 crashes in 90 days', { timeout: 30_000 });
  await expect(page.locator('.crash-verdict strong')).toHaveText('Your PC crashed 3 times in 90 days: most likely CPU instability (Intel 13th/14th Gen)');
  await expect(page.locator('.crash-cause.top')).toContainText('Update the motherboard BIOS');
  await expect(page.locator('.crash-timeline code', { hasText: '0x000000D1' })).toBeVisible();
  await expect(page.locator('.crash-apps')).toContainText('DeismFakeGame.exe');
  await expect(page.locator('.crash-apps')).toContainText('nvwgf2umx.dll');
  await expect(page.locator('#crash-body .dry-note')).toContainText('sample records');
  await page.locator('#crash-refresh').click();
  await expect(page.locator('#crash-refresh')).toHaveText('Check again');
  await page.locator('#sys-crash').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ART, 'crash-card.png') });
});

test('PC tweaks are grouped; global NVIDIA settings apply (simulated)', async () => {
  test.setTimeout(90_000);
  await expect(page.locator('.tweak-group[data-group="gaming"] [data-tweak="gameMode"]')).toBeAttached({ timeout: 30_000 });
  await expect(page.locator('.tweak-group[data-group="windows"] [data-tweak="startupDelay"]')).toBeAttached();
  await expect(page.locator('.tweak-group[data-group="windows"] .tweak', { hasText: 'Bing' })).toContainText('sign out');

  await expect(page.locator('#nv-badge')).toHaveText('Test mode');
  await page.locator('#set-allowSystemChanges').check();
  await expect(page.locator('#nv-refresh')).toBeEnabled();
  await expect(page.locator('#nv-apply')).toBeDisabled();
  await page.locator('#nv-refresh').selectOption('1');
  await page.locator('#nv-maxFps').selectOption('custom');
  await page.locator('#nv-maxFps-fps').fill('160');
  await page.locator('#nv-maxFps-fps').dispatchEvent('change');
  // Every change is listed straight away, before anything is applied.
  await expect(page.locator('#nv-changes')).toHaveClass(/has/);
  await expect(page.locator('#nv-changes strong')).toHaveText('Your changes (2)');
  await expect(page.locator('#nv-changes li')).toHaveCount(2);
  await expect(page.locator('.nv-row[data-nv="maxFps"]')).toHaveClass(/changed/);
  await expect(page.locator('#nv-apply')).toHaveText('Apply 2 changes');
  await page.locator('#nv-apply').click();
  await expect(page.locator('.toast', { hasText: 'NVIDIA settings saved (test mode: simulated)' })).toBeVisible();
  await expect(page.locator('#nv-apply')).toBeDisabled();
  const g = await page.evaluate(async () => (await window.deism.graphics.state()) as { ok: boolean; data: { global: { key: string; value: number | null }[] } });
  expect(g.data.global.find((x) => x.key === 'maxFps')!.value).toBe(160);
  expect(g.data.global.find((x) => x.key === 'refresh')!.value).toBe(1);
});

test('per-game graphics panel: NVIDIA profile, frame cap and CPU priority', async () => {
  test.setTimeout(90_000);
  const saved = await page.evaluate(async () => {
    const r = (await window.deism.games.save({ id: '', name: 'CS2', exes: ['cs2.exe'], enabled: true, eqPresetId: null, rgb: { enabled: false, color: '#5ee1ff' }, display: { enabled: false, brightness: 0, contrast: 0, gamma: 100, temperature: 0, vibrance: 50 }, powerPlan: 'unchanged', steamAppId: null })) as { ok: boolean };
    return r.ok;
  });
  expect(saved).toBe(true);
  // The screen loads profiles at start; reload so it shows the one saved above.
  await page.reload();
  await page.waitForSelector('body[data-ready="true"]', { timeout: 60_000 });
  await page.locator('.nav-item[data-nav="games"]').click();
  const card = page.locator('.card.profile', { hasText: 'CS2' });
  await card.getByRole('button', { name: 'Settings…' }).click();
  const dlg = page.locator('#dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.nv-prof strong')).toHaveText('Counter-strike 2');
  // The global choice shows what the global value is (set in the previous test).
  await expect(dlg.locator('#nvg-maxFps option[value=""]')).toHaveText('Use global setting (160 fps)');
  await dlg.locator('#nvg-maxFps').selectOption('custom');
  await dlg.locator('#nvg-maxFps-fps').fill('237');
  await dlg.locator('#nvg-maxFps-fps').dispatchEvent('change');
  await dlg.locator('#nvg-lowLatency').selectOption('1');
  await dlg.locator('#gs-tab-performance').click();
  await dlg.locator('#nvg-cpu').selectOption('high');
  await expect(dlg.locator('#gs-tab-performance .gs-count')).toHaveText('1');
  await expect(dlg.locator('#nvg-changes')).toHaveClass(/has/);
  await expect(dlg.locator('#nvg-changes li')).toHaveCount(3);
  await expect(dlg.locator('#nvg-changes')).toContainText('237');
  // Colour while the game runs: moving a slider turns it on.
  await expect(dlg.locator('#nvg-color-on')).not.toBeChecked();
  await dlg.locator('#gs-tab-colour').click();
  await dlg.locator('input[data-color="brightness"]').fill('10');
  await expect(dlg.locator('#nvg-color-on')).toBeChecked();
  const hasNvidiaColor = (await dlg.locator('input[data-color="hue"]').count()) > 0; // test mode reads the real GPU
  if (hasNvidiaColor) {
    await dlg.locator('input[data-color="vibrance"]').fill('80');
    await dlg.locator('input[data-color="hue"]').fill('30');
    await expect(dlg.locator('.color-row', { hasText: 'Hue' }).locator('output')).toHaveText('30°');
  }
  await dlg.locator('.nv-color').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ART, 'game-graphics.png') });
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'CS2: settings saved (test mode: simulated)' })).toBeVisible();

  const display = () =>
    page.evaluate(async () => ((await window.deism.games.state()) as unknown as { data: { profiles: { name: string; display: Record<string, unknown> }[] } }).data.profiles.find((p) => p.name === 'CS2')!.display);
  expect(await display()).toMatchObject({ enabled: true, brightness: 10, ...(hasNvidiaColor ? { vibrance: 80, hue: 30 } : {}) });

  // Reopen: the choices stuck.
  await page.locator('.card.profile', { hasText: 'CS2' }).getByRole('button', { name: 'Settings…' }).click();
  await expect(dlg.locator('#nvg-color-on')).toBeChecked();
  if (hasNvidiaColor) await expect(dlg.locator('input[data-color="hue"]')).toHaveValue('30');
  await expect(dlg.locator('#nvg-maxFps')).toHaveValue('custom');
  await expect(dlg.locator('#nvg-maxFps-fps')).toHaveValue('237');
  await expect(dlg.locator('#nvg-lowLatency')).toHaveValue('1');
  await expect(dlg.locator('#nvg-cpu')).toHaveValue('high');
  await page.locator('#nvg-reset').click();
  await expect(page.locator('.toast', { hasText: 'CS2: settings restored' })).toBeVisible();
  const v = await page.evaluate(async () => {
    const st = (await window.deism.games.state()) as { data: { profiles: { id: string; name: string }[] } };
    const id = st.data.profiles.find((p) => p.name === 'CS2')!.id;
    return ((await window.deism.graphics.game(id)) as { data: { cpuPriority: string | null; nvidia: { values: { key: string; value: number | null }[] } } }).data;
  });
  expect(v.cpuPriority).toBeNull();
  expect(v.nvidia.values.every((x) => x.value === null)).toBe(true);
  expect(await display()).toMatchObject({ enabled: false, brightness: 0, hue: null, vibrance: null });
});

test('per-game resolution: a stretched resolution is picked, saved with the profile and shown on the card', async () => {
  const dlg = page.locator('#dialog');
  const card = () => page.locator('.card.profile', { hasText: 'CS2' });
  await card().getByRole('button', { name: 'Settings…' }).click();
  await expect(dlg).toBeVisible();
  await dlg.locator('#gs-tab-screen').click();
  await expect(dlg.locator('#nvg-res-on')).not.toBeChecked();
  await expect(dlg.locator('#nvg-res-stretch')).toBeChecked();
  // Test mode lists this PC's real modes (changes stay simulated); pick the smallest offered.
  const options = await dlg.locator('#nvg-res option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  if (!options.length) {
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    test.skip(true, 'this machine reports no display modes');
    return;
  }
  const pick = options[options.length - 1]!;
  const [w, h] = pick.split('x').map(Number);
  await dlg.locator('#nvg-res').selectOption(pick);
  await expect(dlg.locator('#nvg-res-on')).toBeChecked();
  await expect(dlg.locator('#gs-tab-screen .gs-count')).toHaveText('1');
  await expect(dlg.locator('#nvg-changes')).toContainText(`${w} × ${h}, stretched`);
  await expect(dlg.locator('#nvg-res-note')).toBeHidden();
  await page.waitForTimeout(400); // let the switch finish sliding
  await page.screenshot({ path: path.join(ART, 'game-resolution.png') });
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'CS2: settings saved' })).toBeVisible();
  const saved = await page.evaluate(async () => ((await window.deism.games.state()) as unknown as { data: { profiles: { name: string; resolution: unknown }[] } }).data.profiles.find((p) => p.name === 'CS2')!.resolution);
  expect(saved).toEqual({ enabled: true, width: w, height: h, stretch: true });
  await expect(card().locator('.chip', { hasText: `${w}×${h} stretched` })).toBeVisible();

  // Reopen: still on; switching it off is one change.
  await card().getByRole('button', { name: 'Settings…' }).click();
  await dlg.locator('#gs-tab-screen').click();
  await expect(dlg.locator('#nvg-res-on')).toBeChecked();
  await expect(dlg.locator('#nvg-res')).toHaveValue(pick);
  await dlg.locator('#nvg-res-on').click();
  await expect(dlg.locator('#nvg-changes')).toContainText('Off');
  await page.locator('#dialog-ok').click();
  await expect(card().locator('.chip', { hasText: 'stretched' })).toHaveCount(0);
});

test('an error on screen is reported to the notification list', async () => {
  await page.evaluate(() => window.setTimeout(() => { throw new Error('e2e boom'); }, 0));
  await expect(page.locator('.toast', { hasText: 'Something went wrong on this screen' })).toBeVisible();
  await page.locator('.toast', { hasText: 'Something went wrong on this screen' }).getByRole('button', { name: 'View' }).click();
  await expect(page.locator('#alerts-list .alert', { hasText: 'e2e boom' })).toBeVisible();
  await page.locator('#alerts-list .alert', { hasText: 'e2e boom' }).getByRole('button', { name: /Dismiss/ }).click();
  await expect(page.locator('#alerts-list .alert', { hasText: 'e2e boom' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#alerts-panel')).toBeHidden();
});
