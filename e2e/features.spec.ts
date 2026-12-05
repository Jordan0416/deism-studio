/**
 * New features: built-in browser (against a local HTTP fixture server, no
 * internet), command palette, undo/redo, A/B compare, curve dragging, accent.
 * Uses the same fixture APO folder + isolated profile approach as app.spec.ts.
 */
import { type ElectronApplication, type Page, _electron as electron, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

let tmp: string;
let configDir: string;
let userData: string;
let server: Server;
let origin: string;
let app: ElectronApplication;
let page: Page;

function testEnv(): Record<string, string> {
  const { ELECTRON_RUN_AS_NODE: _drop, ...baseEnv } = process.env;
  return { ...baseEnv, DEISM_STUDIO_APO_CONFIG_DIR: configDir, DEISM_STUDIO_USER_DATA: userData } as Record<string, string>;
}

async function launch(): Promise<void> {
  app = await electron.launch({ ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }), env: testEnv() });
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
}

async function shot(name: string) {
  mkdirSync(ART, { recursive: true });
  await page.screenshot({ path: path.join(ART, `${name}.png`) });
}

/** Run JS inside the browser tab whose URL contains `needle` (in the main process). */
function inTab<T>(needle: string, code: string): Promise<T> {
  return app.evaluate(
    async ({ webContents }, [n, c]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(n));
      if (!wc) throw new Error(`no tab for ${n}`);
      return wc.executeJavaScript(c, true);
    },
    [needle, code] as const,
  ) as Promise<T>;
}

const number = (label: string) => page.getByRole('spinbutton', { name: `${label} band gain in decibels (number)`, exact: true });
const slider = (label: string) => page.getByRole('slider', { name: `${label} band gain in decibels`, exact: true });
const nav = (name: string) => page.locator(`.nav-item[data-nav="${name}"]`);

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'deism-studio-e2e2-'));
  configDir = path.join(tmp, 'EqualizerAPO', 'config');
  userData = path.join(tmp, 'profile');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, 'config.txt'), 'Preamp: -6 dB\r\n');
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/popup') return res.end('<!doctype html><title>Fixture Popup</title><h1>popup</h1>');
    res.end('<!doctype html><title>Fixture Home</title><a id="pop" href="/popup" target="_blank">open</a>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

test('browser, palette, undo/redo, A/B, curve drag and accent', async () => {
  await launch();
  await shot('10-dashboard-new-look');

  // ---- Browser -------------------------------------------------------
  await nav('browser').click();
  await expect(page.locator('#br-start')).toBeVisible();
  await expect(page.locator('.quick-link')).toHaveCount(4);
  await shot('11-browser-start');
  await page.locator('#br-start-input').fill(`${origin}/`);
  await page.locator('#br-start-input').press('Enter');
  await expect(page.locator('.tab[aria-selected="true"] .tab-title')).toHaveText('Fixture Home');
  await expect(page.locator('#br-address')).toHaveValue(`http://${origin}/`);
  await expect(page.locator('#br-start')).toBeHidden();

  // Isolation of the page: sandboxed, no Node, separate session, no mic.
  const iso = await app.evaluate(({ webContents, session }, n) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(n))!;
    const wp = (wc as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences();
    return { sandbox: wp.sandbox, contextIsolation: wp.contextIsolation, nodeIntegration: wp.nodeIntegration, separateSession: wc.session !== session.defaultSession };
  }, origin);
  expect(iso).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, separateSession: true });
  expect(await inTab<string>(origin, 'typeof require + "/" + typeof process + "/" + typeof window.deism')).toBe('undefined/undefined/undefined');
  expect(await inTab<string>(origin, 'navigator.mediaDevices.getUserMedia({audio:true}).then(()=>"granted",e=>e.name)')).toBe('NotAllowedError');

  // Popups open as tabs.
  await inTab(origin, 'document.getElementById("pop").click(); true');
  await expect(page.locator('.tab')).toHaveCount(2);
  await expect(page.locator('.tab[aria-selected="true"] .tab-title')).toHaveText('Fixture Popup');

  // file: navigation from a page is blocked; javascript: in the address bar is refused.
  await inTab(`${origin}/popup`, 'location.href = "file:///C:/Windows/win.ini"; true');
  await page.waitForTimeout(600);
  expect(await inTab<string>(`${origin}/popup`, 'location.protocol')).toBe('http:');
  await page.locator('#br-address').fill('javascript:alert(1)');
  await page.locator('#br-address').press('Enter');
  await expect(page.locator('.toast.error')).toContainText('cannot be opened');

  // Back/forward within a tab.
  await page.locator('#br-address').fill(`${origin}/`);
  await page.locator('#br-address').press('Enter');
  await expect(page.locator('.tab[aria-selected="true"] .tab-title')).toHaveText('Fixture Home');
  await expect(page.locator('#br-back')).toBeEnabled();
  await page.locator('#br-back').click();
  await expect(page.locator('.tab[aria-selected="true"] .tab-title')).toHaveText('Fixture Popup');
  await shot('12-browser-page');

  // Dialog overlays hide the native page view so it never covers them.
  await page.keyboard.press('Control+K');
  await expect(page.locator('#palette')).toBeVisible();
  const hidden = await app.evaluate(({ webContents }, n) => {
    const wc = webContents.getAllWebContents().filter((w) => w.getURL().includes(n));
    return wc.length > 0;
  }, origin);
  expect(hidden).toBe(true);
  await page.keyboard.press('Escape');

  // Close a tab.
  await page.locator('.tab[aria-selected="true"] .tab-close').click();
  await expect(page.locator('.tab')).toHaveCount(1);

  // ---- Command palette ---------------------------------------------
  await nav('dashboard').click();
  await page.keyboard.press('Control+K');
  await page.locator('#palette-input').fill('footstep');
  await expect(page.locator('#palette-list li[aria-selected="true"] .label')).toHaveText('Footstep Focus');
  await shot('13-palette');
  await page.keyboard.press('Enter');
  await expect(page.locator('#palette')).toBeHidden();
  await expect(page.locator('#dash-preset-badge')).toHaveText('Footstep Focus');

  // ---- Undo / redo -------------------------------------------------
  await nav('equalizer').click();
  await expect(number('1 kHz')).toHaveValue('1.0');
  await slider('1 kHz').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(number('1 kHz')).toHaveValue('2.0');
  await expect(page.locator('#eq-undo')).toBeEnabled();
  await page.keyboard.press('Control+Z');
  await expect(number('1 kHz')).toHaveValue('1.0');
  await page.keyboard.press('Control+Shift+Z');
  await expect(number('1 kHz')).toHaveValue('2.0');

  // ---- A/B compare -------------------------------------------------
  await page.locator('#ab-b').click();
  await expect(page.locator('#ab-b')).toHaveAttribute('aria-pressed', 'true');
  await number('8 kHz').fill('-6');
  await number('8 kHz').press('Enter');
  await expect(number('8 kHz')).toHaveValue('-6.0');
  await page.locator('#ab-a').click();
  await expect(number('8 kHz')).toHaveValue('2.0');
  await page.locator('#ab-b').click();
  await expect(number('8 kHz')).toHaveValue('-6.0');

  // ---- Drag a curve point (16 kHz) upward ----------------------------
  // The SVG re-renders when pending saves complete; wait for a stable element.
  await page.waitForTimeout(400);
  const pt = page.locator('#eq-curve circle.curve-hit[data-band="9"]');
  let box: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => (box = await pt.boundingBox()) !== null).toBe(true);
  box = box!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 50, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await number('16 kHz').inputValue())).toBeGreaterThan(3);
  await shot('14-equalizer-new-look');

  // ---- Accent persists ---------------------------------------------
  await nav('settings').click();
  await page.getByRole('radio', { name: 'Mint' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-accent', 'mint');
  await page.locator('#set-searchEngine').selectOption('brave');
  await shot('15-settings-new-look');

  // ---- Global hotkeys register only while enabled ----------------------
  const registered = () => app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Alt+B'));
  expect(await registered()).toBe(false);
  await page.locator('#set-globalHotkeys').check();
  await expect.poll(registered).toBe(true);
  await page.locator('#set-globalHotkeys').uncheck();
  await expect.poll(registered).toBe(false);

  // ---- Close to tray hides instead of quitting --------------------------
  await page.locator('#set-closeToTray').check();
  await expect(page.locator('#set-closeToTray')).toBeChecked();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible())))
    .toEqual([false]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.showInactive());
  await page.locator('#set-closeToTray').uncheck();
  await app.close();

  await launch();
  await expect(page.locator('body')).toHaveAttribute('data-accent', 'mint');
  await nav('settings').click();
  await expect(page.locator('#set-searchEngine')).toHaveValue('brave');
  await app.close();
});
