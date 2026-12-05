/**
 * End-to-end: launches the real built Electron app against a temporary
 * fixture "Equalizer APO" folder (DEISM_STUDIO_APO_CONFIG_DIR) and an
 * isolated profile (DEISM_STUDIO_USER_DATA). The real APO install is never
 * touched. Screenshots go to e2e/.artifacts for manual review.
 */
import { type ElectronApplication, type Page, _electron as electron, expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const STOCK = Buffer.from(
  'Preamp: -6 dB\r\nInclude: example.txt\r\nGraphicEQ: 25 0; 40 0; 63 0; 100 0; 160 0; 250 0; 400 0; 630 0; 1000 0; 1600 0; 2500 0; 4000 0; 6300 0; 10000 0; 16000 0',
  'latin1',
);

/** Set DEISM_E2E_EXE to run the same suite against the packaged app. */
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

function testEnv(apoDir: string): Record<string, string> {
  // VS Code's extension host exports ELECTRON_RUN_AS_NODE=1; it must not leak into the app.
  const { ELECTRON_RUN_AS_NODE: _drop, ...baseEnv } = process.env;
  return { ...baseEnv, DEISM_STUDIO_APO_CONFIG_DIR: apoDir, DEISM_STUDIO_USER_DATA: userData } as Record<string, string>;
}

let tmp: string;
let configDir: string;
let userData: string;
let app: ElectronApplication;
let page: Page;

async function launch(apoDir = configDir): Promise<void> {
  // VS Code's extension host exports ELECTRON_RUN_AS_NODE=1; it must not leak into the app.
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: testEnv(apoDir),
  });
  page = await app.firstWindow();
  await unlockIfNeeded(page);
}

/** First launch on a fresh profile shows the access-key screen. */
async function unlockIfNeeded(p: Page): Promise<void> {
  await p.waitForFunction(() => document.body.dataset.ready === 'true' || !document.getElementById('lock')!.hidden);
  if (await p.locator('#lock').isVisible()) {
    await p.locator('#lock-input').fill(process.env.DEISM_E2E_ACCESS_KEY ?? 'DS-TEST0-TEST0-TEST0-TEST0');
    await p.locator('#lock-submit').click();
  }
  await p.waitForSelector('body[data-ready="true"]');
  if (await p.locator('#onboard').isVisible()) {
    await p.locator('#onb-skip').click();
    await p.locator('#onboard').waitFor({ state: 'hidden' });
  }
}

async function shot(name: string) {
  mkdirSync(ART, { recursive: true });
  await page.screenshot({ path: path.join(ART, `${name}.png`) });
}

const slider = (label: string) => page.getByRole('slider', { name: `${label} band gain in decibels`, exact: true });
const number = (label: string) => page.getByRole('spinbutton', { name: `${label} band gain in decibels (number)`, exact: true });
const nav = (name: string) => page.locator(`.nav-item[data-nav="${name}"]`);

test.beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-studio-e2e-'));
  configDir = path.join(tmp, 'EqualizerAPO', 'config');
  userData = path.join(tmp, 'profile');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, 'config.txt'), STOCK);
  writeFileSync(path.join(configDir, 'example.txt'), 'Filter: ON PK Fc 1000 Hz Gain 0 dB Q 1\r\n');
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
});

test('main flows against a fixture Equalizer APO folder', async () => {
  await launch();
  await expect(page).toHaveTitle('Deism Studio');

  // Security posture of the renderer.
  const posture = await page.evaluate(() => ({
    hasRequire: typeof (window as unknown as { require?: unknown }).require !== 'undefined',
    hasProcess: typeof (window as unknown as { process?: unknown }).process !== 'undefined',
    apiKeys: Object.keys((window as unknown as { deism: object }).deism).sort(),
  }));
  expect(posture.hasRequire).toBe(false);
  expect(posture.hasProcess).toBe(false);
  expect(posture.apiKeys).toContain('previewConnect');
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    // Runtime API (not in Electron's .d.ts): the preferences the renderer actually got.
    type WP = { contextIsolation?: boolean; nodeIntegration?: boolean; sandbox?: boolean } | null;
    const wc = BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): WP };
    const wp = wc.getLastWebPreferences();
    return { contextIsolation: wp?.contextIsolation, nodeIntegration: wp?.nodeIntegration, sandbox: wp?.sandbox };
  });
  expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });

  // Dashboard: real, honest state.
  await expect(page.locator('.banner.info')).toContainText('Test mode');
  await expect(page.locator('#dash-badge')).toHaveText('Not connected');
  await expect(page.locator('#sidebar-status')).toHaveText('Not connected');
  // Live tools act on the real install, so test mode must disable them.
  await expect(page.locator('#btn-measure')).toBeDisabled();
  await expect(page.locator('#btn-probe-elevation')).toBeDisabled();
  await shot('01-dashboard-disconnected');

  // Equalizer: keyboard slider control with numeric readout.
  await nav('equalizer').click();
  await slider('1 kHz').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
  await expect(number('1 kHz')).toHaveValue('2.0');
  await expect(page.locator('#eq-readout')).toContainText('Effective preamp -2.0 dB');
  // Typed values are clamped.
  await number('4 kHz').fill('25');
  await number('4 kHz').press('Enter');
  await expect(number('4 kHz')).toHaveValue('20.0'); // clamped to the +20 dB maximum
  await page.keyboard.press('Tab');
  await expect(page.locator('#eq-readout')).toContainText('Effective preamp -20.0 dB');
  await expect(page.locator('#eq-preset')).toHaveValue('builtin:flat');
  await expect(page.locator('#eq-preset option:checked')).toHaveText('Flat (modified)');
  await shot('02-equalizer-edited');

  // Reset.
  await page.locator('#eq-reset').click();
  await expect(number('1 kHz')).toHaveValue('0.0');
  await expect(number('4 kHz')).toHaveValue('0.0');

  // Built-in preset applies values and the high-pass.
  await page.locator('#eq-preset').selectOption('builtin:footstep');
  await expect(number('4 kHz')).toHaveValue('4.0');
  await expect(page.locator('#hp-enabled')).toBeChecked();
  await expect(page.locator('#hp-freq')).toHaveValue('25');
  await expect(page.locator('#eq-readout')).toContainText('High-pass 25 Hz');
  await shot('03-equalizer-footstep');

  // Bypass.
  await page.locator('#eq-bypass').check();
  await expect(page.locator('#eq-curve svg.bypassed')).toHaveCount(1);
  await expect(page.locator('#sidebar-bypass')).toBeChecked();
  await page.locator('#eq-bypass').uncheck();
  await expect(page.locator('#eq-curve svg.bypassed')).toHaveCount(0);

  // Presets: save / rename / delete through dialogs.
  await page.locator('#eq-save').click();
  await page.locator('#dialog-input').fill('E2E Preset');
  await page.locator('#dialog-ok').click();
  await nav('presets').click();
  const card = page.locator('.preset', { hasText: 'E2E Preset' });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Rename…' }).click();
  await page.locator('#dialog-input').fill('E2E Renamed');
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.preset h3', { hasText: 'E2E Renamed' })).toHaveCount(1);
  // Duplicate names are rejected with a visible error.
  await page.locator('#pr-save-name').fill('e2e renamed');
  await page.locator('#pr-save-form button[type=submit]').click();
  await expect(page.locator('.toast.error')).toContainText('already exists');
  await shot('04-presets');

  // Export (native dialog stubbed in the main process).
  const exportFile = path.join(tmp, 'exported.json');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as typeof dialog.showSaveDialog;
  }, exportFile);
  await page.locator('#pr-export-all').click();
  await expect(page.locator('.toast.success', { hasText: 'Exported 1 preset' })).toBeVisible();
  const exported = JSON.parse(readFileSync(exportFile, 'utf8'));
  expect(exported.format).toBe('deism-studio-presets');
  expect(exported.presets[0].name).toBe('E2E Renamed');

  // Import a valid file, then an invalid one (error shown, nothing added).
  const importFile = path.join(tmp, 'import.json');
  writeFileSync(importFile, JSON.stringify({ format: 'deism-studio-presets', version: 1, presets: [{ name: 'Imported One', preamp: -2, bands: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], highPass: { enabled: false, frequency: 25 } }] }));
  const badFile = path.join(tmp, 'bad.json');
  writeFileSync(badFile, '{"format":"deism-studio-presets","version":1,"presets":[{"name":"Evil","bands":["1e9"]}]}');
  const stubOpen = (file: string) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog;
    }, file);
  await stubOpen(importFile);
  await page.locator('#pr-import').click();
  await expect(page.locator('.preset h3', { hasText: 'Imported One' })).toHaveCount(1);
  await stubOpen(badFile);
  await page.locator('#pr-import').click();
  await expect(page.locator('.toast.error', { hasText: 'must be an array' })).toBeVisible();
  await expect(page.locator('.preset h3', { hasText: 'Evil' })).toHaveCount(0);

  // Delete.
  await page.locator('.preset', { hasText: 'Imported One' }).getByRole('button', { name: 'Delete…' }).click();
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.preset h3', { hasText: 'Imported One' })).toHaveCount(0);

  // Connect: preview first, nothing written until Apply is clicked.
  await nav('dashboard').click();
  await page.locator('#btn-connect').click();
  await expect(page.locator('#dialog-title')).toHaveText('Review changes before connecting');
  await expect(page.locator('.diff .add', { hasText: 'Include: DeismStudio\\deism-studio.txt' })).toHaveCount(1);
  await expect(page.locator('#dialog-body')).toContainText('Existing includes are kept as they are: example.txt');
  expect(readFileSync(path.join(configDir, 'config.txt')).equals(STOCK)).toBe(true);
  expect(existsSync(path.join(configDir, 'DeismStudio'))).toBe(false);
  await shot('05-connect-preview');
  await page.locator('#dialog-ok').click();
  await expect(page.locator('#dash-badge')).toHaveText('Connected');
  const cfg = readFileSync(path.join(configDir, 'config.txt'), 'latin1');
  expect(cfg.startsWith(STOCK.toString('latin1'))).toBe(true);
  expect(cfg).toContain('Include: DeismStudio\\deism-studio.txt');
  const genFile = path.join(configDir, 'DeismStudio', 'deism-studio.txt');
  expect(readFileSync(genFile, 'latin1')).toContain('Filter: ON HP Fc 25 Hz');
  await shot('06-dashboard-connected');

  // Live apply + bypass really changes the generated file.
  await nav('equalizer').click();
  await slider('62 Hz').focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => readFileSync(genFile, 'latin1')).toContain('62 -2.5');
  await page.locator('#sidebar-bypass').check();
  await expect.poll(() => readFileSync(genFile, 'latin1')).toContain('BYPASSED');
  expect(readFileSync(genFile, 'latin1')).not.toContain('GraphicEQ');
  await expect(page.locator('#sidebar-status')).toHaveText('Connected · Bypassed');
  await page.locator('#sidebar-bypass').uncheck();
  await expect.poll(() => readFileSync(genFile, 'latin1')).toContain('GraphicEQ');

  // Conflict detection: an external edit is reported, not silently overwritten.
  writeFileSync(genFile, 'Preamp: 10 dB\r\n');
  await nav('dashboard').click();
  await page.locator('#btn-recheck').click();
  await expect(page.locator('#dash-badge')).toHaveText('Needs attention');
  await expect(page.locator('#dash-problems')).toContainText('changed outside Deism Studio');
  await shot('07-conflict');
  await page.locator('#btn-overwrite').click();
  await page.locator('#dialog-ok').click();
  await expect(page.locator('#dash-badge')).toHaveText('Connected');
  expect(readFileSync(genFile, 'latin1')).toContain('GraphicEQ');

  // Settings persist.
  await nav('settings').click();
  await page.locator('#set-curveIncludesPreamp').check();
  await shot('08-settings');

  // Disconnect restores the original bytes and removes only our files.
  await nav('dashboard').click();
  await page.locator('#btn-disconnect').click();
  await expect(page.locator('.diff .remove', { hasText: 'Include: DeismStudio\\deism-studio.txt' })).toHaveCount(1);
  await page.locator('#dialog-ok').click();
  await expect(page.locator('#dash-badge')).toHaveText('Not connected');
  expect(readFileSync(path.join(configDir, 'config.txt')).equals(STOCK)).toBe(true);
  expect(existsSync(path.join(configDir, 'DeismStudio'))).toBe(false);
  expect(existsSync(path.join(configDir, 'example.txt'))).toBe(true);

  await app.close();

  // Persistence across restart.
  await launch();
  await expect(page.locator('#dash-preset-badge')).toHaveText('E2E Renamed (modified)');
  await nav('equalizer').click();
  await expect(number('62 Hz')).toHaveValue('-2.5');
  await expect(page.locator('#hp-enabled')).toBeChecked();
  await nav('settings').click();
  await expect(page.locator('#set-curveIncludesPreamp')).toBeChecked();
  await nav('presets').click();
  await expect(page.locator('.preset h3', { hasText: 'E2E Renamed' })).toHaveCount(1);
  await app.close();
});

test('uninstall cleanup mode removes only owned changes', async () => {
  // Connect through the UI, then run the exact command the uninstaller runs.
  await launch();
  await page.locator('#btn-connect').click();
  await page.locator('#dialog-ok').click();
  await expect(page.locator('#dash-badge')).toHaveText(/Connected/);
  await app.close();
  writeFileSync(path.join(configDir, 'DeismStudio', 'keep-me.txt'), 'user file');
  const exe = PACKAGED_EXE ?? (require('electron') as unknown as string);
  const args = PACKAGED_EXE ? ['--uninstall-cleanup'] : [ROOT, '--uninstall-cleanup'];
  execFileSync(exe, args, { env: testEnv(configDir), timeout: 60_000 });
  expect(readFileSync(path.join(configDir, 'config.txt')).equals(STOCK)).toBe(true);
  expect(existsSync(path.join(configDir, 'DeismStudio', 'deism-studio.txt'))).toBe(false);
  expect(readFileSync(path.join(configDir, 'DeismStudio', 'keep-me.txt'), 'utf8')).toBe('user file');
  expect(readFileSync(path.join(userData, 'uninstall-cleanup.log'), 'utf8')).toContain('Removed the Deism Studio include block');
  rmSync(path.join(configDir, 'DeismStudio'), { recursive: true });
});

test('shows a clear not-installed state when Equalizer APO is missing', async () => {
  await launch(path.join(tmp, 'does-not-exist'));
  await expect(page.locator('#dash-badge')).toHaveText('Not installed');
  await expect(page.locator('#dash-problems')).toContainText('Equalizer APO was not found');
  await expect(page.locator('#btn-connect')).toHaveCount(0);
  await shot('09-not-installed');
  await app.close();
});
