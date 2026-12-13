/**
 * Lighting page against a fake OpenRGB SDK server (DEISM_STUDIO_OPENRGB_PORT):
 * simulated install + start, connect, effects, brightness, device and zone
 * colours, a device switched off, and "Restore OpenRGB colours". Nothing
 * touches this PC's real lights or installs anything.
 */
import { _electron as electron, type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;

let tmp = '';
let app: ElectronApplication;
let page: Page;
let orgb: Server;

type Rgb = [number, number, number];
/** What the fake server was last told, per device. */
const leds = new Map<number, Rgb[]>();
const frames = new Map<number, number>();
let customModes = 0;

function header(device: number, id: number, size: number): Buffer {
  const h = Buffer.alloc(16);
  h.write('ORGB', 0, 'ascii');
  h.writeUInt32LE(device, 4);
  h.writeUInt32LE(id, 8);
  h.writeUInt32LE(size, 12);
  return h;
}
const str = (s: string) => {
  const b = Buffer.from(`${s}\0`, 'utf8');
  const l = Buffer.alloc(2);
  l.writeUInt16LE(b.length);
  return Buffer.concat([l, b]);
};
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** Protocol-0 controller description: one mode, the given zones, LEDs coloured (10, 20, 30). */
function controller(name: string, type: number, serial: string, zones: [string, number][]): Buffer {
  const total = zones.reduce((n, z) => n + z[1], 0);
  const parts = [u32(0), u32(type), str(name), str('desc'), str('1.0'), str(serial), str('HID: fake'), u16(1), u32(0), str('Direct'), Buffer.alloc(32), u32(0), u16(0), u16(zones.length)];
  for (const [zn, n] of zones) parts.push(str(zn), u32(1), u32(n), u32(n), u32(n), u16(0));
  parts.push(u16(total));
  for (let i = 0; i < total; i++) parts.push(str(`LED ${i}`), u32(i));
  parts.push(u16(total));
  for (let i = 0; i < total; i++) parts.push(Buffer.from([10, 20, 30, 0]));
  const body = Buffer.concat(parts);
  body.writeUInt32LE(body.length, 0);
  return body;
}
const DEVICES = [controller('Uni Fan Hub', 3, 'HUB-1', [['Fan 1', 8], ['Fan 2', 8], ['Fan 3', 8]]), controller('Vengeance RGB', 1, 'RAM-1', [['DIMM', 10]])];

const shot = async (n: string) => {
  mkdirSync(ART, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(ART, `${n}.png`) });
};

test.beforeAll(async () => {
  orgb = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('error', () => undefined);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d as Buffer]);
      while (buf.length >= 16) {
        const device = buf.readUInt32LE(4);
        const id = buf.readUInt32LE(8);
        const size = buf.readUInt32LE(12);
        if (buf.length < 16 + size) return;
        const data = buf.subarray(16, 16 + size);
        buf = buf.subarray(16 + size);
        const reply = (b: Buffer) => sock.write(Buffer.concat([header(device, id, b.length), b]));
        if (id === 40) reply(u32(4)); // PROTOCOL_VERSION
        if (id === 0) reply(u32(DEVICES.length)); // CONTROLLER_COUNT
        if (id === 1) reply(DEVICES[device]!); // CONTROLLER_DATA
        if (id === 1100) customModes++; // SET_CUSTOM_MODE
        if (id === 1050) {
          // UPDATE_LEDS
          const n = data.readUInt16LE(4);
          leds.set(device, Array.from({ length: n }, (_, i) => [data[6 + i * 4]!, data[7 + i * 4]!, data[8 + i * 4]!] as Rgb));
          frames.set(device, (frames.get(device) ?? 0) + 1);
        }
      }
    });
  });
  await new Promise<void>((r) => orgb.listen(0, '127.0.0.1', () => r()));
  const port = (orgb.address() as { port: number }).port;

  tmp = mkdtempSync(path.join(tmpdir(), 'deism-light-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_OPENRGB_PORT: String(port) } as Record<string, string>,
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
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  orgb?.close();
  rmSync(tmp, { recursive: true, force: true });
});

const hub = () => leds.get(0) ?? [];
const ram = () => leds.get(1) ?? [];

test('lighting: install, connect, effects, device and zone colours, restore', async () => {
  await page.locator('.nav-item[data-nav="lighting"]').click();
  await expect(page.locator('#light-badge')).toHaveText('Not connected');
  await expect(page.locator('.light-step.current')).toContainText('Install OpenRGB');
  await expect(page.locator('#light-devices')).toContainText('once OpenRGB is connected');
  // The effect preview works before anything is connected.
  await expect(page.locator('.light-bar .light-dot')).toHaveCount(40);
  await shot('40-lighting-setup');

  // Lighting changes the PC, so it asks for "Allow changes" first.
  await page.locator('#light-allow').click();
  await expect(page.locator('#light-allow')).toHaveCount(0);

  // Install (simulated) → start (simulated) → connect to the fake OpenRGB.
  await page.locator('#light-install').click();
  await expect(page.locator('#light-badge')).toHaveText('Connected · 2 devices', { timeout: 15_000 });
  await expect(page.locator('.light-conn-row')).toContainText('2 devices · 34 LEDs');
  await expect(page.locator('.light-dev')).toHaveCount(2);
  await expect(page.locator('.light-dev').first()).toContainText('Cooler · 24 LEDs · 3 zones');
  expect(frames.size).toBe(0); // connecting changes nothing until you pick lighting

  // Static in the main colour.
  await page.locator('.light-eff[data-effect="static"]').click();
  await expect.poll(() => hub()[0]).toEqual([94, 225, 255]);
  await expect.poll(() => ram()[9]).toEqual([94, 225, 255]);
  await expect(page.locator('#light-active')).toBeChecked();

  // Brightness 50 %.
  await page.locator('#light-bright').fill('50');
  await expect.poll(() => hub()[0]).toEqual([47, 113, 128]);

  // The RAM gets its own colour; the hub's second fan its own zone colour.
  await page.locator('.light-dev').nth(1).locator('.light-dev-color').fill('#ff0000');
  await expect.poll(() => ram()[0]).toEqual([128, 0, 0]);
  await page.locator('.light-dev').first().locator('.light-zones summary').click();
  await page.locator('.light-dev').first().locator('.light-zone').nth(1).locator('input[type=color]').fill('#00ff00');
  await expect.poll(() => [hub()[7], hub()[8], hub()[15], hub()[16]]).toEqual([[47, 113, 128], [0, 128, 0], [0, 128, 0], [47, 113, 128]]);
  await expect(page.locator('.light-dev').nth(1).locator('.light-dot').first()).toHaveCSS('background-color', 'rgb(128, 0, 0)');

  // Rainbow wave: Deism Studio sends frames, with different colours along the device.
  await page.locator('.light-eff[data-effect="wave"]').click();
  await page.locator('#light-bright').fill('100');
  const before = frames.get(0) ?? 0;
  await page.waitForTimeout(1000);
  expect((frames.get(0) ?? 0) - before).toBeGreaterThan(10);
  expect(new Set(hub().map((c) => c.join(','))).size).toBeGreaterThan(5);
  await shot('41-lighting');

  // Switch the RAM off: it gets its own colours back and its frames stop; the hub keeps going.
  await page.locator('.light-dev').nth(1).locator('input[role=switch]').click();
  await expect.poll(() => ram()[0]).toEqual([10, 20, 30]);
  await expect(page.locator('.light-dev').nth(1)).toContainText('Left as it is');
  await page.waitForTimeout(400);
  const ramFrames = frames.get(1) ?? 0;
  const hubFrames = frames.get(0) ?? 0;
  await page.waitForTimeout(600);
  expect(frames.get(1) ?? 0).toBe(ramFrames);
  expect(frames.get(0) ?? 0).toBeGreaterThan(hubFrames);
  // Custom mode is set once per device per start, not on every frame.
  expect(customModes).toBeLessThan(40);

  // Restore: OpenRGB's own colours come back and the frames stop.
  await page.locator('#light-restore').click();
  await expect.poll(() => hub()[0]).toEqual([10, 20, 30]);
  await expect.poll(() => ram()[0]).toEqual([10, 20, 30]);
  await expect(page.locator('#light-active')).not.toBeChecked();
  const after = frames.get(0) ?? 0;
  await page.waitForTimeout(500);
  expect(frames.get(0) ?? 0).toBe(after);

  // The System page shows a summary that leads here.
  await page.locator('.nav-item[data-nav="system"]').click();
  await expect(page.locator('#rgb-badge')).toHaveText('OpenRGB · 2 devices');
  await page.locator('#rgb-open').click();
  await expect(page.locator('[data-page="lighting"]')).toBeVisible();
});
