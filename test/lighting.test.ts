/** Lighting: the LED maths, the effect engine, OpenRGB zones, and the service (saved lighting, games, devices off). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LightingEngine } from '../src/main/rgb/lighting';
import { parseController } from '../src/main/rgb/openrgb';
import { DryRunOpenRgbApp, openRgbCandidates } from '../src/main/rgb/openrgb-app';
import { DryRunBackend } from '../src/main/system/backend';
import { type RgbProvider, SystemService } from '../src/main/system/service';
import { DEFAULT_LIGHTING, type LightTarget, type LightingConfig, type Rgb, cleanLighting, deviceKey, effectPeriod, frameFor, hueRgb } from '../src/shared/lighting';
import { vLighting } from '../src/shared/ipc';

const cfg = (o: Partial<LightingConfig> = {}): LightingConfig => ({ ...DEFAULT_LIGHTING, devices: {}, active: true, ...o });
const HUB: LightTarget = { key: 'Hub#1', leds: 6, zones: [{ name: 'Fan 1', leds: 3 }, { name: 'Fan 2', leds: 3 }] };

describe('lighting maths', () => {
  it('static: main colour, device colour, zone colour, brightness', () => {
    expect(frameFor(cfg({ color: '#ff8000' }), HUB, 0)![0]).toEqual([255, 128, 0]);
    expect(frameFor(cfg({ color: '#ff8000', brightness: 50 }), HUB, 0)![5]).toEqual([128, 64, 0]);
    const c = cfg({ color: '#ffffff', devices: { 'Hub#1': { on: true, color: '#0000ff', zones: { 'Fan 2': '#00ff00' } } } });
    expect(frameFor(c, HUB, 0)).toEqual([[0, 0, 255], [0, 0, 255], [0, 0, 255], [0, 255, 0], [0, 255, 0], [0, 255, 0]]);
  });
  it('a device switched off is left alone; Off turns the lights off', () => {
    expect(frameFor(cfg({ devices: { 'Hub#1': { on: false, color: null, zones: {} } } }), HUB, 0)).toBeNull();
    expect(frameFor(cfg({ effect: 'off' }), HUB, 0)![2]).toEqual([0, 0, 0]);
  });
  it('breathing fades between nearly dark and full', () => {
    const p = effectPeriod('breathing', 5);
    const c = cfg({ effect: 'breathing', color: '#ffffff' });
    expect(frameFor(c, HUB, 0)![0]![0]).toBeLessThan(20);
    expect(frameFor(c, HUB, p / 2)![0]).toEqual([255, 255, 255]);
    expect(effectPeriod('breathing', 10)).toBeLessThan(effectPeriod('breathing', 1));
  });
  it('colour cycle: one colour that moves round the wheel; wave: a rainbow along the device', () => {
    const p = effectPeriod('spectrum', 5);
    const s = cfg({ effect: 'spectrum' });
    expect(new Set(frameFor(s, HUB, 0)!.map((x) => x.join())).size).toBe(1);
    expect(frameFor(s, HUB, 0)![0]).toEqual([255, 0, 0]);
    expect(frameFor(s, HUB, p / 3)![0]).toEqual([0, 255, 0]);
    const w = frameFor(cfg({ effect: 'wave' }), { key: 'S', leds: 24, zones: [] }, 0)!;
    expect(new Set(w.map((x) => x.join())).size).toBe(24);
    expect(hueRgb(240)).toEqual([0, 0, 255]);
  });
  it('temperature: cool colour at 40 °C and below, hot colour from 85 °C', () => {
    const t = cfg({ effect: 'temperature', color: '#0000ff', color2: '#ff0000' });
    expect(frameFor(t, HUB, 0, 30)![0]).toEqual([0, 0, 255]);
    expect(frameFor(t, HUB, 0, 62.5)![0]).toEqual([128, 0, 128]);
    expect(frameFor(t, HUB, 0, 95)![0]).toEqual([255, 0, 0]);
    expect(frameFor(t, HUB, 0, null)![0]).toEqual([0, 0, 255]);
  });
  it('checks settings from disk or the window', () => {
    expect(cleanLighting(null)).toBeNull();
    const c = cleanLighting({ active: true, effect: 'disco', color: 'red', speed: 99, brightness: -4, devices: { 'Hub#1': { on: false, color: '#ABCDEF', zones: { 'Fan 1': '#00FF00', bad: 'x' } }, '<script>': { on: true } } })!;
    expect(c).toEqual({ active: true, effect: 'static', color: DEFAULT_LIGHTING.color, color2: DEFAULT_LIGHTING.color2, speed: 10, brightness: 0, devices: { 'Hub#1': { on: false, color: '#abcdef', zones: { 'Fan 1': '#00ff00' } } } });
    expect(() => vLighting({ ...c, extra: 1 })).toThrow();
    expect(vLighting(c)).toEqual(c);
  });
  it('device keys are stable and unique', () => {
    const taken = new Set<string>();
    const a = deviceKey('Uni Hub', 'SN1', 'HID: a', taken);
    expect(deviceKey('Uni Hub', 'SN1', 'HID: other', new Set())).toBe(a); // serial wins over location
    expect(deviceKey('Uni Hub', 'SN1', 'HID: a', taken)).toBe(`${a}-2`); // same device twice
    expect(cleanLighting({ devices: { [a]: { on: true } } })!.devices[a]).toBeDefined();
  });
});

/** Protocol-0 controller blob with zones (same layout as OpenRGB's). */
function blob(zones: [string, number][]): Buffer {
  const str = (s: string) => { const b = Buffer.from(`${s}\0`); const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return Buffer.concat([l, b]); };
  const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const total = zones.reduce((n, z) => n + z[1], 0);
  const parts = [u32(0), u32(1), str('RAM'), str('d'), str('v'), str('SER'), str('LOC'), u16(0), u32(0), u16(zones.length)];
  // One zone with a 2x1 matrix to check the matrix bytes are skipped.
  zones.forEach(([n, c], i) => parts.push(str(n), u32(1), u32(c), u32(c), u32(c), ...(i === 0 ? [u16(16), u32(1), u32(2), u32(0), u32(1)] : [u16(0)])));
  parts.push(u16(total));
  for (let i = 0; i < total; i++) parts.push(str(`L${i}`), u32(i));
  parts.push(u16(total));
  for (let i = 0; i < total; i++) parts.push(Buffer.from([i, 0, 0, 0]));
  const b = Buffer.concat(parts);
  b.writeUInt32LE(b.length, 0);
  return b;
}

describe('OpenRGB controller zones', () => {
  it('reads zones, serial and location', () => {
    const c = parseController(blob([['Top', 2], ['Bottom', 3]]));
    expect(c).toMatchObject({ name: 'RAM', type: 'RAM', serial: 'SER', location: 'LOC', leds: 5, zones: [{ name: 'Top', leds: 2 }, { name: 'Bottom', leds: 3 }] });
    expect(c.colors[4]).toEqual([4, 0, 0]);
  });
});

/** In-memory OpenRGB: records what was sent. */
class FakeRgb implements RgbProvider {
  connected = false;
  serverVersion: number | null = 4;
  sent: { device: number; colors: Rgb[]; custom: boolean }[] = [];
  constructor(public devs: { name: string; leds: number; zones: [string, number][]; own?: Rgb }[]) {}
  async connect(): Promise<void> {
    this.connected = true;
  }
  async devices() {
    const taken = new Set<string>();
    return this.devs.map((d, i) => ({ index: i, key: deviceKey(d.name, `S${i}`, '', taken), name: d.name, type: 'Cooler', leds: d.leds, zones: d.zones.map(([name, leds]) => ({ name, leds })), colors: Array.from({ length: d.leds }, () => d.own ?? ([1, 2, 3] as Rgb)) }));
  }
  setColors(device: number, colors: Rgb[], customMode = true): void {
    if (!this.connected) throw new Error('closed');
    this.sent.push({ device, colors, custom: customMode });
  }
  close(): void {
    this.connected = false;
  }
  last(device: number): Rgb[] | undefined {
    return this.sent.filter((s) => s.device === device).at(-1)?.colors;
  }
}

describe('effect engine', () => {
  const devices = [{ index: 0, ...HUB }, { index: 1, key: 'Strip', leds: 4, zones: [] }];
  it('static is written once; custom mode is set once per device', () => {
    const rgb = new FakeRgb([]);
    rgb.connected = true;
    const e = new LightingEngine({ client: () => rgb, devices: () => devices });
    e.start(cfg({ color: '#ff0000' }));
    expect(rgb.sent.map((s) => [s.device, s.custom])).toEqual([[0, true], [1, true]]);
    expect(e.tick()).toBe(0); // nothing changed
    expect(e.running).toBe(true);
    e.stop();
  });
  it('animated effects write frames, only for devices whose colours changed', () => {
    const rgb = new FakeRgb([]);
    rgb.connected = true;
    let now = 0;
    const e = new LightingEngine({ client: () => rgb, devices: () => devices, now: () => now });
    e.start(cfg({ effect: 'spectrum', devices: { Strip: { on: false, color: null, zones: {} } } }));
    now = 1000;
    e.tick();
    now = 2000;
    e.tick();
    expect(rgb.sent.every((s) => s.device === 0)).toBe(true); // the strip is off
    expect(rgb.sent.map((s) => s.custom)).toEqual([true, false, false]);
    expect(e.frames).toBe(3);
    e.stop();
  });
  it('stops when OpenRGB goes away', () => {
    const rgb = new FakeRgb([]);
    rgb.connected = true;
    const e = new LightingEngine({ client: () => rgb, devices: () => devices });
    e.start(cfg({ effect: 'wave' }));
    rgb.connected = false;
    e.tick();
    expect(e.running).toBe(false);
  });
  it('temperature uses the CPU temperature', () => {
    const rgb = new FakeRgb([]);
    rgb.connected = true;
    const e = new LightingEngine({ client: () => rgb, devices: () => devices });
    e.setTemp(95);
    e.start(cfg({ effect: 'temperature', color: '#0000ff', color2: '#ff0000' }));
    expect(rgb.last(0)![0]).toEqual([255, 0, 0]);
    e.stop();
  });
});

describe('lighting in the system service', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deism-light-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const make = (file: string, rgb: FakeRgb, allow = { v: true }, app = new DryRunOpenRgbApp()) =>
    new SystemService(new DryRunBackend(), path.join(dir, file), {
      allow: () => allow.v,
      collectSpecs: async () => { throw new Error('unused'); },
      rgbFactory: () => rgb,
      processes: async () => [],
      installed: async () => [],
      network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
      latency: async () => { throw new Error('unused'); },
      openRgbApp: app,
    });
  const devs = [{ name: 'Hub', leds: 6, zones: [['Fan 1', 3], ['Fan 2', 3]] as [string, number][] }, { name: 'RAM', leds: 2, zones: [['DIMM', 2]] as [string, number][] }];

  it('saves the lighting, shows it, keeps it after a restart, and hands the lights back', async () => {
    const rgb = new FakeRgb(devs);
    const svc = make('a.json', rgb);
    const st = await svc.rgbConnect();
    expect(st.devices.map((d) => [d.name, d.zones.length])).toEqual([['Hub', 2], ['RAM', 1]]);
    expect(rgb.sent).toEqual([]); // connecting alone changes nothing
    const ramKey = st.devices[1]!.key;
    svc.rgbLighting(cfg({ color: '#00ff00', devices: { [ramKey]: { on: true, color: '#ff0000', zones: {} } } }));
    expect(rgb.last(0)![0]).toEqual([0, 255, 0]);
    expect(rgb.last(1)![0]).toEqual([255, 0, 0]);
    // Switch the RAM off: its own colours come back.
    svc.rgbLighting(cfg({ color: '#00ff00', devices: { [ramKey]: { on: false, color: '#ff0000', zones: {} } } }));
    expect(rgb.last(1)![0]).toEqual([1, 2, 3]);
    await new Promise((r) => setTimeout(r, 50));
    // Restart: the lighting is shown again on connect.
    const rgb2 = new FakeRgb(devs);
    const again = make('a.json', rgb2);
    await again.load();
    await again.startup(false);
    expect(rgb2.last(0)![0]).toEqual([0, 255, 0]);
    expect(rgb2.last(1)).toBeUndefined(); // still off
    // Restore: OpenRGB's colours, and not active any more.
    again.rgbRestore();
    expect(rgb2.last(0)![0]).toEqual([1, 2, 3]);
    expect(again.rgbStatus().lighting.active).toBe(false);
    svc.shutdown();
    again.shutdown();
  });

  it('devices OpenRGB finds late are picked up; edits keep custom mode; colours go back to the right device after a reorder', async () => {
    const hub = { ...devs[0]!, own: [10, 10, 10] as Rgb };
    const ram = { ...devs[1]!, own: [20, 20, 20] as Rgb };
    const rgb = new FakeRgb([]); // OpenRGB still finding hardware at boot
    let made = 0;
    const svc = new SystemService(new DryRunBackend(), path.join(dir, 'late.json'), {
      allow: () => true,
      collectSpecs: async () => { throw new Error('unused'); },
      rgbFactory: () => (made++, rgb),
      processes: async () => [],
      installed: async () => [],
      network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
      latency: async () => { throw new Error('unused'); },
      openRgbApp: new DryRunOpenRgbApp(),
    });
    svc.rgbLighting(cfg({ color: '#00ff00' })); // saved while not connected
    // Two connects at once (the 15 s watch and the button) share one client.
    await Promise.all([svc.rgbConnect(), svc.rgbConnect()]);
    expect(made).toBe(1);
    expect(svc.rgbStatus().devices).toHaveLength(0);
    rgb.devs = [hub, ram];
    await svc.rgbWatch();
    expect(svc.rgbStatus().devices).toHaveLength(2);
    expect(rgb.last(0)![0]).toEqual([0, 255, 0]);
    // An edit while it runs doesn't switch the devices into custom mode again.
    const before = rgb.sent.length;
    svc.rgbLighting(cfg({ color: '#0000ff' }));
    expect(rgb.sent.slice(before).map((x) => x.custom)).toEqual([false, false]);
    // OpenRGB restarts with the devices in another order: Restore gives each its own colours.
    rgb.devs = [ram, hub];
    await svc.rgbConnect();
    svc.rgbRestore();
    expect(rgb.last(0)![0]).toEqual([20, 20, 20]); // RAM, now first
    expect(rgb.last(1)![0]).toEqual([10, 10, 10]); // hub
    svc.shutdown();
  });
  it('a game colour replaces the lighting until the game closes', async () => {
    const rgb = new FakeRgb(devs);
    const svc = make('b.json', rgb);
    await svc.rgbConnect();
    svc.rgbLighting(cfg({ color: '#00ff00' }));
    svc.rgbSetAll('#FF00FF');
    expect(rgb.last(0)![0]).toEqual([255, 0, 255]);
    expect(svc.rgbStatus().gameColor).toBe('#ff00ff');
    svc.rgbLighting(cfg({ color: '#0000ff' })); // edited during the game: saved, not shown yet
    expect(rgb.last(0)![0]).toEqual([255, 0, 255]);
    svc.rgbRestoreBase();
    expect(rgb.last(0)![0]).toEqual([0, 0, 255]);
    expect(svc.rgbStatus().gameColor).toBeNull();
    svc.shutdown();
  });

  it('nothing changes without "Allow changes"; an old single RGB colour becomes Static lighting', async () => {
    const rgb = new FakeRgb(devs);
    const allow = { v: false };
    const svc = make('c.json', rgb, allow);
    await svc.rgbConnect();
    expect(() => svc.rgbLighting(cfg())).toThrow();
    expect(rgb.sent).toEqual([]);
    writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ rgbColor: '#123456', rgbAuto: true }));
    const old = make('old.json', new FakeRgb(devs));
    await old.load();
    expect(old.rgbStatus().lighting).toMatchObject({ active: true, effect: 'static', color: '#123456' });
  });

  it('installs and starts OpenRGB (simulated), then connects', async () => {
    const app = new DryRunOpenRgbApp();
    const rgb = new FakeRgb(devs);
    const svc = make('d.json', rgb, { v: true }, app);
    const st = await svc.rgbInstallApp();
    expect(app.calls).toEqual(['install', 'start']);
    expect(st.connected).toBe(true);
    expect(st.app).toMatchObject({ installed: true, running: true, busy: null, error: null, dryRun: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(JSON.parse(readFileSync(path.join(dir, 'd.json'), 'utf8')).rgbAuto).toBe(true); // reconnects next start
    svc.shutdown();
  });

  it('looks for OpenRGB where its installer puts it', () => {
    const c = openRgbCandidates({ ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, [{ name: 'OpenRGB 1.1', location: 'D:\\Apps\\OpenRGB' }, { name: 'Other', location: 'E:\\x' }]);
    expect(c).toEqual(['C:\\Program Files\\OpenRGB\\OpenRGB.exe', 'C:\\Users\\u\\AppData\\Local\\Programs\\OpenRGB\\OpenRGB.exe', 'D:\\Apps\\OpenRGB\\OpenRGB.exe']);
  });
});
