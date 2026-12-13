/**
 * Game setups: the "use recommended settings?" question when a game is added,
 * ready-made setups and the game's own settings in the Graphics panel, share
 * codes, and Gaming Boost's live status. Test mode: in-memory NVIDIA driver,
 * a fixture folder instead of the real game settings files, a made-up process
 * list with priorities kept in memory.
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

const R6_INI = '[DISPLAY]\r\nResolutionWidth=1920\r\nResolutionHeight=1080\r\nRefreshRate=59.940000\r\nWindowMode=2\r\n[GRAPHICS]\r\nFPSLimit=0\r\nVSync=0\r\nNVReflex=0\r\n';

type Tune = { cpuPriority: string | null; nvidia: { values: { key: string; value: number | null }[] } };
type Profile = { id: string; name: string; exes: string[]; display: Record<string, unknown>; powerPlan: string };

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-setups-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const cfg = path.join(tmp, 'gamecfg', 'Documents', 'My Games', 'Rainbow Six - Siege', 'acct1');
  mkdirSync(cfg, { recursive: true });
  writeFileSync(path.join(cfg, 'GameSettings.ini'), R6_INI);
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: {
      ...base,
      DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'),
      DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'),
      DEISM_STUDIO_GAMECFG_ROOT: path.join(tmp, 'gamecfg'),
      DEISM_STUDIO_FAKE_GAME: 'RainbowSix.exe',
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

const profiles = () => page.evaluate(async () => ((await window.deism.games.state()) as unknown as { data: { profiles: Profile[] } }).data.profiles);
const tune = (id: string) => page.evaluate(async (pid) => ((await window.deism.graphics.game(pid)) as unknown as { data: Tune }).data, id);
const nv = (t: Tune, k: string) => t.nvidia.values.find((x) => x.key === k)?.value ?? null;

test('adding a game asks about recommended settings and applies them', async () => {
  test.setTimeout(90_000);
  await page.locator('.nav-item[data-nav="games"]').click();
  await page.locator('#games-new').click();
  await page.locator('#pf-name').fill('Rainbow Six Siege');
  await page.locator('#pf-exes').fill('RainbowSix.exe');
  await page.locator('#dialog-ok').click();
  const dlg = page.locator('#dialog');
  await expect(page.locator('#dialog-title')).toHaveText('Use recommended settings for Rainbow Six Siege?');
  await expect(dlg.locator('#rec-reasons li').first()).toBeVisible();
  await expect(dlg.locator('#rec-reasons')).toContainText('Reflex');
  // The game's own settings file was read and has suggestions.
  await expect(dlg).toContainText('suggestion');
  await page.screenshot({ path: path.join(ART, 'ask-recommended.png') });
  await page.locator('#rec-yes').click();
  await expect(page.locator('.toast', { hasText: 'Rainbow Six Siege: recommended settings applied (test mode: simulated)' })).toBeVisible();

  const p = (await profiles()).find((x) => x.name === 'Rainbow Six Siege')!;
  expect(p.display).toMatchObject({ enabled: true, vibrance: 70 });
  expect(p.powerPlan).toBe('high');
  const t = await tune(p.id);
  expect(t.cpuPriority).toBe('high');
  expect(nv(t, 'power')).toBe(1);
  // Saying yes was the consent to change this PC.
  await expect(page.locator('#set-allowSystemChanges')).toBeChecked();
});

test('Graphics panel: setups, the game\'s own settings, and picking a setup', async () => {
  test.setTimeout(90_000);
  await page.locator('.card.profile', { hasText: 'Rainbow Six Siege' }).getByRole('button', { name: 'Settings…' }).click();
  const dlg = page.locator('#dialog');
  await expect(dlg.locator('#nvg-setups .setup-chip')).toHaveCount(4);
  await expect(dlg.locator('#nvg-setups .setup-chip.rec strong')).toHaveText('Recommended for your PC');
  const ig = dlg.locator('#nvg-ingame');
  await expect(ig.locator('.ingame-item', { hasText: 'Display mode' })).toContainText('Borderless window');
  await expect(ig.locator('.ingame-item.warn', { hasText: 'NVIDIA Reflex' })).toContainText('Off');
  await expect(dlg.locator('#nvg-plan')).toHaveValue('high');
  await dlg.locator('#gs-tab-ingame').click();
  await ig.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ART, 'game-setups.png') });

  // Picking a setup fills the panel; nothing changes until Apply.
  await dlg.locator('.setup-chip[data-setup="quality"]').click();
  await expect(dlg.locator('#nvg-preset')).toContainText('Best looks is filled in below');
  await expect(dlg.locator('#nvg-cpu')).toHaveValue('');
  await expect(dlg.locator('#nvg-plan')).toHaveValue('unchanged');
  await expect(dlg.locator('#nvg-color-on')).not.toBeChecked();
  const id = (await profiles()).find((x) => x.name === 'Rainbow Six Siege')!.id;
  expect((await tune(id)).cpuPriority).toBe('high');
  await page.locator('#dialog-ok').click();
  await expect(page.locator('.toast', { hasText: 'Rainbow Six Siege: settings saved' })).toBeVisible();
  const t = await tune(id);
  expect(t.cpuPriority).toBeNull();
  expect(nv(t, 'textureQuality')).toBe(0xfffffff6);
  expect((await profiles()).find((x) => x.id === id)!.powerPlan).toBe('unchanged');
});

test('share code: copy from one game, paste to get the same settings', async () => {
  test.setTimeout(90_000);
  const id = (await profiles()).find((x) => x.name === 'Rainbow Six Siege')!.id;
  await page.evaluate(async (pid) => window.deism.games.applySetup(pid, 'competitive'), id);
  await page.locator('.card.profile', { hasText: 'Rainbow Six Siege' }).getByRole('button', { name: 'Settings…' }).click();
  await page.locator('#nvg-share').click();
  await expect(page.locator('#dialog-title')).toHaveText('Share Rainbow Six Siege settings');
  const code = await page.locator('#share-code').inputValue();
  expect(code).toMatch(/^DSG1-[A-Za-z0-9_-]+-[0-9a-f]{6}$/);
  await page.locator('#share-copy').click();
  await expect(page.locator('.toast', { hasText: 'Share code copied' })).toBeVisible();

  // Stand in for a friend's PC: the profile is gone and the driver is back to defaults.
  await page.locator('.card.profile', { hasText: 'Rainbow Six Siege' }).getByRole('button', { name: 'Settings…' }).click();
  await page.locator('#nvg-reset').click();
  await expect(page.locator('.toast', { hasText: 'settings restored' })).toBeVisible();
  await page.evaluate(async (pid) => window.deism.games.remove(pid), id);

  await page.locator('#games-code').click();
  await page.locator('#code-input').fill(`  ${code}\n`);
  await page.locator('#code-check').click();
  await expect(page.locator('#dialog-title')).toHaveText('Settings for Rainbow Six Siege');
  await expect(page.locator('#code-summary')).toContainText('CPU priority: High');
  await expect(page.locator('#code-summary')).toContainText('digital vibrance 70%');
  await expect(page.locator('#dialog')).toContainText('Creates a new game profile');
  await page.screenshot({ path: path.join(ART, 'share-preview.png') });
  await page.locator('#code-apply').click();
  await expect(page.locator('.toast', { hasText: 'Rainbow Six Siege: shared settings added (test mode: simulated)' })).toBeVisible();
  const p = (await profiles()).find((x) => x.name === 'Rainbow Six Siege')!;
  expect(p.display).toMatchObject({ enabled: true, vibrance: 70 });
  const t = await tune(p.id);
  expect(t.cpuPriority).toBe('high');
  expect(nv(t, 'vsync')).toBe(0x08416747);

  // A bad code is refused with a clear message.
  await page.locator('#games-code').click();
  await page.locator('#code-input').fill(code.slice(0, -1) + (code.endsWith('0') ? '1' : '0'));
  await page.locator('#code-check').click();
  await expect(page.locator('.toast', { hasText: 'incomplete or mistyped' })).toBeVisible();
});

test('Performance: live while playing, a session with fps and tips after the game closes (simulated)', async () => {
  test.setTimeout(90_000);
  await page.locator('.nav-item[data-nav="games"]').click();
  const card = page.locator('#games-perf');
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator('.badge').first()).toHaveText('FPS counting on');
  await expect(card.locator('#perf-live')).toContainText('Playing Rainbow Six Siege', { timeout: 20_000 });
  await expect(card.locator('#perf-live .perf-live-fps')).toHaveText(/^\d{2,3} fps$/, { timeout: 15_000 });
  await page.screenshot({ path: path.join(ART, 'perf-live.png') });
  // Play a little longer than the shortest kept session (5 s in test mode), then "close the game".
  await page.waitForTimeout(6_000);
  const enable = page.getByRole('switch', { name: 'Enable Rainbow Six Siege' });
  await enable.uncheck({ force: true });
  await expect(card.locator('#perf-live')).toHaveCount(0, { timeout: 15_000 });
  const tile = card.locator('.perf-tile').first();
  await expect(tile).toBeVisible();
  await expect(tile).toContainText('fps avg · 1% low');
  await page.screenshot({ path: path.join(ART, 'perf-card.png') });

  await tile.click();
  const dlg = page.locator('#dialog');
  await expect(page.locator('#dialog-title')).toContainText('Rainbow Six Siege:');
  await expect(dlg.locator('.perf-stat', { hasText: 'Average' })).toContainText(/\d+ fps/);
  await expect(dlg.locator('.perf-stat', { hasText: '1% low' })).toContainText(/\d+ fps/);
  await expect(dlg.locator('svg.perf-chart polyline.fps')).toHaveCount(1);
  await expect(dlg.locator('.perf-tips li').first()).toBeVisible();
  await expect(dlg.locator('.perf-stat', { hasText: 'Played' })).toContainText(/\d+ s/);
  await page.waitForTimeout(500); // let the dialog finish fading in
  await page.screenshot({ path: path.join(ART, 'perf-session.png') });
  await page.locator('#dialog').getByRole('button', { name: 'Close' }).click();

  // Back to playing; the game's own Settings has an FPS & stats tab with the last session.
  await enable.check({ force: true });
  await expect(card.locator('#perf-live')).toBeVisible({ timeout: 15_000 });
  await page.locator('.card.profile', { hasText: 'Rainbow Six Siege' }).getByRole('button', { name: 'Settings…' }).click();
  await dlg.locator('#gs-tab-stats').click();
  await expect(dlg.locator('#gs-pane-stats')).toContainText('Playing now');
  await expect(dlg.locator('#gs-pane-stats')).toContainText('Last session');
  await page.screenshot({ path: path.join(ART, 'perf-tab.png') });
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  // Home: the game being played is shown under the greeting, as a tile, and in the Performance widget.
  await page.locator('.nav-item[data-nav="dashboard"]').click();
  await expect(page.locator('#home-live')).toContainText('Playing Rainbow Six Siege');
  await expect(page.locator('#home-live')).toContainText(/\d+ fps/, { timeout: 10_000 });
  const tileHome = page.locator('#w-games-list .w-game', { hasText: 'Rainbow Six Siege' });
  await expect(tileHome).toHaveClass(/playing/);
  await expect(tileHome.locator('.w-game-sub')).toHaveText('Playing now');
  await expect(page.locator('#w-perf-badge')).toHaveText('Live');
  await expect(page.locator('#w-perf-body .big-line b')).toHaveText(/^\d+ fps$/);
  await page.locator('#content').evaluate((c) => (c.scrollTop = 0));
  await page.screenshot({ path: path.join(ART, 'home-playing.png') });
  // A tile opens the game's Settings.
  await tileHome.click();
  await expect(page.locator('#dialog-title')).toHaveText('Rainbow Six Siege settings');
  await page.locator('#dialog').getByRole('button', { name: 'Cancel' }).click();
});
test('Gaming Boost raises the running game and slows background apps (simulated)', async () => {
  test.setTimeout(90_000);
  await page.locator('.nav-item[data-nav="system"]').click();
  await page.locator('#boost-toggle').check({ force: true });
  const live = page.locator('#boost-live');
  await expect(live).toContainText('RainbowSix.exe is running with High CPU priority', { timeout: 15_000 });
  await expect(live).toContainText('Slowed down while you play: OneDrive.exe, chrome.exe');
  await expect(live).toContainText('NVIDIA graphics card kept at full speed');
  await expect(live).not.toContainText('Discord');
  await page.locator('#boost-card').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ART, 'boost-live.png') });
  const st = await page.evaluate(async () => ((await window.deism.boost.status()) as unknown as { data: { dryRun: boolean; game: string | null } }).data);
  expect(st).toMatchObject({ dryRun: true, game: 'RainbowSix.exe' });
  const nvPower = await page.evaluate(async () => ((await window.deism.graphics.state()) as unknown as { data: { global: { key: string; value: number | null }[] } }).data.global.find((x) => x.key === 'power')!.value);
  expect(nvPower).toBe(1);

  // The live lines can update before turning Boost on has finished; the switch is disabled until then.
  await expect(page.locator('#boost-toggle')).toBeEnabled();
  await page.locator('#boost-toggle').uncheck({ force: true });
  await expect(page.locator('.toast', { hasText: 'Gaming Boost is off' })).toBeVisible();
  await expect(live).toBeEmpty();
  const after = await page.evaluate(async () => ((await window.deism.graphics.state()) as unknown as { data: { global: { key: string; value: number | null }[] } }).data.global.find((x) => x.key === 'power')!.value);
  expect(after).toBeNull();
});

test('Fans: one click sets up LibreHardwareMonitor, then it starts on its own (simulated)', async () => {
  test.setTimeout(60_000);
  await page.locator('.nav-item[data-nav="system"]').click();
  const card = page.locator('#fan-live');
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByRole('button', { name: 'Set up fans' })).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText('Installs LibreHardwareMonitor with winget');
  await expect(card).toContainText('Windows asks for permission once');
  await expect(card).toContainText('Test mode: setup is simulated');
  // The old manual steps are gone.
  await expect(card).not.toContainText('Run LibreHardwareMonitor.exe as administrator');
  await page.screenshot({ path: path.join(ART, 'fans-setup.png') });
  await card.getByRole('button', { name: 'Set up fans' }).click();
  await expect(page.locator('.toast', { hasText: 'LibreHardwareMonitor is set up' })).toBeVisible({ timeout: 15_000 });
  const st = await page.evaluate(async () => ((await window.deism.fans.state()) as unknown as { data: { helper: { autoStart: boolean; dryRun: boolean } } }).data.helper);
  expect(st).toMatchObject({ autoStart: true, dryRun: true });
  await expect(card.getByRole('button', { name: 'Set up again' })).toBeVisible();
  await expect(card).toContainText('Starting LibreHardwareMonitor');
});

test('Guides: search, topics, copy as plain text, and jump into the app', async () => {
  test.setTimeout(60_000);
  await page.locator('.nav-item[data-nav="guides"]').click();
  await expect(page.locator('.page[data-page="guides"]')).toHaveClass(/active/);
  expect(await page.locator('#guide-list .guide-item').count()).toBeGreaterThanOrEqual(40);

  await page.locator('#guide-search').fill('wifi password');
  await expect(page.locator('#guide-list .guide-item')).toHaveCount(1);
  await expect(page.locator('#guide-title')).toHaveText('See the Wi-Fi password you are connected to');
  await expect(page.locator('#guide-view .guide-steps li')).toHaveCount(3);
  await expect(page.locator('#guide-view .guide-tip')).toContainText('netsh wlan show profile');
  await page.waitForTimeout(700); // let the page finish fading in
  await page.screenshot({ path: path.join(ART, 'guides.png') });

  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await page.locator('#guide-copy').click();
  await expect(page.locator('#guide-copy')).toHaveText('Copied');
  const text = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(text.split('\n')[0]).toBe('See the Wi-Fi password you are connected to');
  expect(text).toContain('1. Press Windows + R, type ncpa.cpl and press Enter.');
  expect(text).toContain('Tip: For a network you saved earlier');

  await page.locator('#guide-search').fill('zzqqxx');
  await expect(page.locator('#guide-list')).toContainText('No guide for that yet');
  await expect(page.locator('#guide-view')).toBeHidden();

  await page.locator('#guide-search').fill('');
  await page.locator('.guide-chip', { hasText: 'Sound' }).click();
  await expect(page.locator('.guide-chip', { hasText: 'Sound' })).toHaveAttribute('aria-pressed', 'true');
  const sound = page.locator('#guide-list .guide-item');
  expect(await sound.count()).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#guide-list .guide-item-cat').first()).toHaveText('Sound');

  await page.locator('#guide-list .guide-item', { hasText: 'Fix no sound' }).click();
  await page.locator('#guide-view').getByRole('button', { name: 'Open Audio' }).click();
  await expect(page.locator('.page[data-page="audio"]')).toHaveClass(/active/);

  // Every guide is in the command palette too.
  await page.keyboard.press('Control+K');
  await page.locator('#palette-input').fill('take a screenshot');
  await page.keyboard.press('Enter');
  await expect(page.locator('.page[data-page="guides"]')).toHaveClass(/active/);
  await expect(page.locator('#guide-title')).toHaveText('Take a screenshot');
});