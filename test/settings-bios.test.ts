/**
 * Settings that must survive a restart (fan speeds, Windows switches, app
 * settings), and the BIOS card: reading the firmware, what's worth changing,
 * where it is in each brand's BIOS, and what changed after a visit.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DryRunBackend } from '../src/main/system/backend';
import { FanController } from '../src/main/system/fans';
import { DRY_RUN_INFO, DryRunFirmware, FirmwareService, firmwareChanges, firmwareChecks, parseFirmware, parseRebar, parseTpm, vendorOf } from '../src/main/system/firmware';
import { SystemService } from '../src/main/system/service';
import { Store } from '../src/main/store';
import type { FirmwareInfo } from '../src/shared/types';

const dir = mkdtempSync(path.join(tmpdir(), 'deism-sb-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// ------------------------------------------------------------------ fans ---

/** A fake LibreHardwareMonitor: two fans with controls; "restart" puts controls back to 40 %. */
function fakeLhm() {
  const controls: Record<string, number> = { '/lpc/nct6687d/control/0': 40, '/lpc/nct6687d/control/1': 40 };
  const sets: string[] = [];
  const tree = () => ({
    Children: [{ Text: 'PC', Children: [{ Text: 'MAG Z790', ImageURL: 'images_icon/mainboard.png', Children: [{ Text: 'Nuvoton NCT6687D', ImageURL: 'images_icon/chip.png', Children: [
      { Text: 'Fans', ImageURL: 'images_icon/fan.png', Children: [
        { Text: 'CPU Fan', Type: 'Fan', SensorId: '/lpc/nct6687d/fan/0', Value: '1,200 RPM' },
        { Text: 'System Fan #1', Type: 'Fan', SensorId: '/lpc/nct6687d/fan/1', Value: '900 RPM' },
      ] },
      { Text: 'Controls', ImageURL: 'images_icon/control.png', Children: Object.entries(controls).map(([id, v]) => ({ Text: 'Fan control', Type: 'Control', SensorId: id, Value: `${v.toFixed(1)} %` })) },
    ] }] }] }],
  });
  const srv: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/data.json') return res.end(JSON.stringify(tree()));
    if (u.pathname === '/Sensor') {
      const id = u.searchParams.get('id')!;
      const v = u.searchParams.get('value');
      if (u.searchParams.get('action') === 'Set' && v !== 'null') controls[id] = Number(v);
      else controls[id] = 40;
      sets.push(`${u.searchParams.get('action')} ${id} ${u.searchParams.get('value') ?? ''}`.trim());
      return res.end('{}');
    }
    res.statusCode = 404;
    res.end();
  });
  return {
    controls,
    sets,
    start: () => new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as AddressInfo).port))),
    restart: () => Object.keys(controls).forEach((k) => (controls[k] = 40)),
    stop: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

describe('fan speeds are saved and put back', () => {
  const lhm = fakeLhm();
  let port = 0;
  beforeAll(async () => (port = await lhm.start()));
  afterAll(() => lhm.stop());
  afterEach(() => (lhm.sets.length = 0));
  const file = path.join(dir, 'fans.json');

  it('saves a chosen speed to disk and reports it', async () => {
    const fans = new FanController(port, { file, writes: true, allow: () => true });
    await fans.load();
    await fans.set('/lpc/nct6687d/control/0', 72);
    expect(lhm.controls['/lpc/nct6687d/control/0']).toBe(72);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chosen: { '/lpc/nct6687d/control/0': 72 } });
    expect((await fans.snapshot()).saved).toEqual({ '/lpc/nct6687d/control/0': 72 });
  });

  it('a fresh start (new app run) re-applies it after LibreHardwareMonitor forgot it', async () => {
    lhm.restart();
    const fans = new FanController(port, { file, writes: true, allow: () => true });
    await fans.load();
    const s = await fans.snapshot(); // first contact → re-apply
    expect(lhm.controls['/lpc/nct6687d/control/0']).toBe(72);
    expect(s.fans.find((f) => f.controlId === '/lpc/nct6687d/control/0')!.percent).toBe(72);
    expect(lhm.controls['/lpc/nct6687d/control/1']).toBe(40); // never chosen: left alone
  });

  it('re-applies when LibreHardwareMonitor restarts while the app runs', async () => {
    const fans = new FanController(port, { file, writes: true, allow: () => true });
    await fans.load();
    await fans.snapshot();
    lhm.restart();
    expect(await fans.reapply()).toBe(1);
    expect(lhm.controls['/lpc/nct6687d/control/0']).toBe(72);
    expect(await fans.reapply()).toBe(0); // already right: nothing sent
  });

  it('does nothing while "Allow changes" is off, or in test mode without a fake server', async () => {
    lhm.restart();
    const off = new FanController(port, { file, writes: true, allow: () => false });
    await off.load();
    await off.snapshot();
    expect(lhm.controls['/lpc/nct6687d/control/0']).toBe(40);
    const noWrites = new FanController(port, { file, writes: false, allow: () => true });
    await noWrites.load();
    await noWrites.snapshot();
    expect(lhm.sets).toEqual([]);
  });

  it('Auto hands the fan back and forgets the saved speed', async () => {
    const fans = new FanController(port, { file, writes: true, allow: () => true });
    await fans.load();
    await fans.set('/lpc/nct6687d/control/0', null);
    expect(lhm.sets.at(-1)).toBe('Set /lpc/nct6687d/control/0 null');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chosen: {} });
    expect((await fans.snapshot()).saved).toEqual({});
  });

  it('ignores a damaged or hand-edited file', async () => {
    const bad = path.join(dir, 'fans-bad.json');
    writeFileSync(bad, JSON.stringify({ chosen: { '/lpc/x/control/0': 300, '../evil': 50, '/lpc/x/fan/0': 20 } }));
    const fans = new FanController(port, { file: bad, writes: false });
    await fans.load();
    expect(fans.saved).toEqual({ '/lpc/x/control/0': 100 });
  });
});

// ------------------------------------------------- Windows switches (dry) ---

function service(file: string, backend: DryRunBackend) {
  return new SystemService(backend, file, {
    allow: () => true,
    collectSpecs: async () => { throw new Error('unused'); },
    rgbFactory: () => { throw new Error('no rgb'); },
    processes: async () => [],
    installed: async () => [],
    network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
    latency: async () => { throw new Error('unused'); },
  });
}

describe('Windows switches you set are kept', () => {
  it('re-applies a switch Windows put back, and "Restore originals" stops that', async () => {
    const file = path.join(dir, 'system-state.json');
    const a = service(file, new DryRunBackend(null, {}));
    await a.load();
    await a.setTweak('gameDvr', false);
    await a.setTweak('mouseAccel', false);
    expect(a.chosenTweaks).toEqual({ gameDvr: false, mouseAccel: false });

    // Next start, after a Windows update reset everything (fresh registry).
    const fresh = new DryRunBackend(null, {});
    const b = service(file, fresh);
    await b.load();
    expect((await b.tweaks()).find((t) => t.id === 'gameDvr')!.on).toBe(true);
    await b.startup(false);
    const t = await b.tweaks();
    expect(t.find((x) => x.id === 'gameDvr')!.on).toBe(false);
    expect(t.find((x) => x.id === 'mouseAccel')!.on).toBe(false);
    expect(existsSync(`${file}.tmp`)).toBe(false); // written atomically

    await b.restoreTweaks();
    expect(b.chosenTweaks).toEqual({});
    const c = service(file, new DryRunBackend(null, {}));
    await c.load();
    await c.startup(false);
    expect((await c.tweaks()).find((x) => x.id === 'gameDvr')!.on).toBe(true);
  });
});

// ------------------------------------------------------- app settings ---

describe('app settings survive a restart', () => {
  it('every kind of setting reads back after reloading the file', async () => {
    const d = path.join(dir, 'store');
    const s1 = new Store(d);
    await s1.load();
    const patch = {
      accent: 'amber', background: 'grain', motion: 'reduced', searchEngine: 'google', userName: 'Sam', notes: 'hello\nworld', clock24: true,
      dashWidgets: ['fans', 'music', 'notes'], closeToTray: true, introAnimation: false, titleScreen: false, updateOnLaunch: false,
      allowSystemChanges: true, gamingBoost: true, keepSecurityChoices: true, skipSecurityConfirm: true, aiBridge: true, liveApply: false,
      autoHeadroom: false, curveIncludesPreamp: true, globalHotkeys: true, autoProfiles: false, onboarded: true,
    } as const;
    await s1.update((x) => Object.assign(x.settings, patch));
    const s2 = new Store(d);
    expect(await s2.load()).toEqual([]);
    expect(s2.get().settings).toMatchObject({ ...patch, dashWidgets: [...patch.dashWidgets] });
  });
});

// ------------------------------------------------------------------ BIOS ---

const TPM_TEXT = '-TPM Present: True\r\n-TPM Version: 2.0\r\n-TPM Manufacturer ID: INTC\r\n-Is Initialized: True\r\n-Ready For Storage: True\r\n';
const SMI_ON = '==============NVSMI LOG==============\n    FB Memory Usage\n        Total                             : 16376 MiB\n        Used                              : 1200 MiB\n    BAR1 Memory Usage\n        Total                             : 16384 MiB\n        Used                              : 16355 MiB\n';
const SMI_OFF = SMI_ON.replace('16384 MiB', '256 MiB');

describe('reading the firmware', () => {
  it('parses a real reading (MSI board, XMP off, Hyper-V running)', () => {
    const json = JSON.stringify({
      biosVendor: 'American Megatrends International, LLC.', biosVersion: 'H.I0', biosDate: '2026-03-16T20:00:00.0000000-04:00',
      boardMaker: 'Micro-Star International Co., Ltd.', boardModel: 'MAG Z790 TOMAHAWK WIFI (MS-7D91)', cpuName: 'Intel(R) Core(TM) i9-14900K', cpuMaker: 'GenuineIntel',
      vt: false, hv: true, secureBoot: 1, secureBootKey: true, mode: 'UEFI',
      memory: [{ speed: 4800, configured: 4800, part: 'F5-6000J3636F16G', type: 34 }, { speed: 4800, configured: 4800, part: 'F5-6000J3636F16G', type: 34 }],
      tpm: TPM_TEXT, smi: SMI_ON, gpu: 'NVIDIA GeForce RTX 4080',
    });
    const i = parseFirmware(json)!;
    expect(i).toMatchObject({ mode: 'UEFI', secureBoot: true, virtualization: true, cpuVendor: 'intel', memory: { runningMts: 4800, kitMts: 6000, ddr: 5 }, tpm: { present: true, version: '2.0', ready: true }, rebar: { on: true, bar1Mb: 16384 } });
    expect(vendorOf(i.boardMaker)).toBe('msi');
    expect(parseFirmware('garbage')).toBeNull();
  });

  it('reads Resizable BAR off, a missing TPM, and the cmd fallback for boot mode', () => {
    expect(parseRebar(SMI_OFF, 'RTX 3070')).toMatchObject({ on: false, bar1Mb: 256 });
    expect(parseRebar('nothing', '')).toBeNull();
    expect(parseTpm('-TPM Present: False')).toEqual({ present: false, version: null, ready: null });
    expect(parseTpm('')).toBeNull();
    expect(parseFirmware(JSON.stringify({ mode: '%firmware_type%', secureBootKey: true }))!.mode).toBe('UEFI');
    expect(parseFirmware(JSON.stringify({ mode: 'Legacy' }))!.mode).toBe('Legacy');
  });
});

describe('what is worth changing, and where', () => {
  it('flags XMP off on an MSI board with the MSI menu path', () => {
    const c = firmwareChecks(DRY_RUN_INFO, new Date('2026-12-05'));
    const mem = c.find((x) => x.id === 'memory')!;
    expect(mem.status).toBe('change');
    expect(mem.reading).toBe('DDR5 running at 4800 MT/s, but the kit is rated 6000 MT/s');
    expect(mem.steps.join(' ')).toMatch(/OC → Extreme Memory Profile \(XMP\) → Profile 1/);
    expect(mem.steps.at(-1)).toMatch(/F10/);
    expect(c.filter((x) => x.status === 'change').map((x) => x.id)).toEqual(['memory']);
    expect(c.find((x) => x.id === 'biosAge')!.status).toBe('good');
  });

  it('uses EXPO and ASUS menus for an AMD CPU on an ASUS board', () => {
    const info: FirmwareInfo = { ...DRY_RUN_INFO, boardMaker: 'ASUSTeK COMPUTER INC.', cpuVendor: 'amd', secureBoot: false, tpm: { present: false, version: null, ready: null } };
    const c = firmwareChecks(info, new Date('2026-12-05'));
    expect(c.find((x) => x.id === 'memory')!.title).toBe('Memory speed (EXPO)');
    expect(c.find((x) => x.id === 'memory')!.steps.join(' ')).toMatch(/EXPO I/);
    expect(c.find((x) => x.id === 'secureBoot')!).toMatchObject({ status: 'change' });
    expect(c.find((x) => x.id === 'secureBoot')!.steps.join(' ')).toMatch(/Boot → Secure Boot/);
    expect(c.find((x) => x.id === 'tpm')!.steps.join(' ')).toMatch(/AMD fTPM/);
  });

  it('never tells a Legacy-mode PC to just turn on Secure Boot', () => {
    const c = firmwareChecks({ ...DRY_RUN_INFO, mode: 'Legacy', secureBoot: false }, new Date('2026-12-05'));
    expect(c.find((x) => x.id === 'secureBoot')!.status).toBe('info');
    expect(c.find((x) => x.id === 'mode')!.steps.join(' ')).toMatch(/mbr2gpt/);
  });

  it('marks unknowns honestly and suggests an old BIOS update without pushing it', () => {
    const c = firmwareChecks({ ...DRY_RUN_INFO, rebar: null, secureBoot: null, biosDate: '2023-01-01T00:00:00Z', memory: { runningMts: 6000, kitMts: 6000, ddr: 5, part: '' } }, new Date('2026-12-05'));
    expect(c.find((x) => x.id === 'rebar')!.status).toBe('unknown');
    expect(c.find((x) => x.id === 'secureBoot')!.status).toBe('unknown');
    expect(c.find((x) => x.id === 'biosAge')!).toMatchObject({ status: 'info' });
    expect(c.find((x) => x.id === 'memory')!.status).toBe('good');
  });
});

describe('after a visit to the BIOS', () => {
  it('lists what changed between two readings', () => {
    expect(firmwareChanges(DRY_RUN_INFO, { ...DRY_RUN_INFO, memory: { ...DRY_RUN_INFO.memory!, runningMts: 6000 }, biosVersion: 'H.J0' })).toEqual([
      'Memory now runs at 6000 MT/s (was 4800).',
      'BIOS updated from H.I0 to H.J0.',
    ]);
    expect(firmwareChanges(DRY_RUN_INFO, DRY_RUN_INFO)).toEqual([]);
  });

  it('the service remembers the last reading across app runs and shows the change', async () => {
    const last = path.join(dir, 'firmware-last.json');
    const first = new FirmwareService(new DryRunFirmware(), last);
    expect((await first.snapshot()).changes).toEqual([]);
    expect(existsSync(last)).toBe(true);
    // Next app run: XMP was turned on in the BIOS.
    const after = new FirmwareService(new DryRunFirmware({ ...DRY_RUN_INFO, memory: { ...DRY_RUN_INFO.memory!, runningMts: 6000 } }), last);
    const s = await after.snapshot();
    expect(s.changes).toEqual(['Memory now runs at 6000 MT/s (was 4800).']);
    expect(s.checks.find((c) => c.id === 'memory')!.status).toBe('good');
    expect(s).toMatchObject({ vendor: 'msi', bootKey: 'Delete', dryRun: true });
  });

  it('restart into the BIOS is only simulated in test mode', async () => {
    const fw = new DryRunFirmware();
    const svc = new FirmwareService(fw, path.join(dir, 'fw2.json'));
    expect(await svc.restart('firmware')).toBe('restarting');
    expect(fw.restarts).toEqual(['firmware']);
  });
});
