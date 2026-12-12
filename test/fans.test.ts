/**
 * Fan control via LibreHardwareMonitor, against a fake LHM web server on
 * localhost. Nothing here touches real hardware.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FanController, numberFrom, parseLhm } from '../src/main/system/fans';
import { AudioService } from '../src/main/audio/service';
import { DryRunAudio } from '../src/main/audio/coreaudio';
import { vFanPreset, vFanSet } from '../src/shared/ipc';

/** Shaped like LibreHardwareMonitor 0.9.x /data.json. */
function lhmTree(fan0: string, ctl0: string) {
  return {
    id: 0,
    Text: 'Sensor',
    Children: [
      {
        Text: 'MY-PC',
        ImageURL: 'images_icon/computer.png',
        Children: [
          {
            Text: 'Gigabyte B650 AORUS',
            ImageURL: 'images_icon/mainboard.png',
            Children: [
              {
                Text: 'ITE IT8689E',
                ImageURL: 'images_icon/chip.png',
                Children: [
                  {
                    Text: 'Fans',
                    ImageURL: 'images/fan.png',
                    Children: [
                      { Text: 'CPU Fan', Value: fan0, SensorId: '/lpc/it8689e/0/fan/0', Type: 'Fan' },
                      { Text: 'System Fan #1', Value: '0 RPM', SensorId: '/lpc/it8689e/0/fan/1', Type: 'Fan' },
                      { Text: 'Pump', Value: '2,850 RPM', SensorId: '/lpc/it8689e/0/fan/2' }, // older LHM: no Type
                    ],
                  },
                  {
                    Text: 'Controls',
                    ImageURL: 'images/control.png',
                    Children: [
                      { Text: 'CPU Fan', Value: ctl0, SensorId: '/lpc/it8689e/0/control/0', Type: 'Control' },
                      { Text: 'System Fan #1', Value: '40.0 %', SensorId: '/lpc/it8689e/0/control/1', Type: 'Control' },
                      { Text: 'System Fan #3', Value: '30.0 %', SensorId: '/lpc/it8689e/0/control/3', Type: 'Control' },
                    ],
                  },
                ],
              },
            ],
          },
          {
            Text: 'AMD Ryzen 7 7800X3D',
            ImageURL: 'images_icon/cpu.png',
            Children: [{ Text: 'Temperatures', ImageURL: 'images/temperature.png', Children: [{ Text: 'Core (Tctl/Tdie)', Value: '61,5 °C', SensorId: '/amdcpu/0/temperature/2', Type: 'Temperature' }] }],
          },
        ],
      },
    ],
  };
}

describe('LibreHardwareMonitor parsing', () => {
  it('reads numbers in any locale', () => {
    expect(numberFrom('1,234 RPM')).toBe(1234);
    expect(numberFrom('1.234 RPM')).toBe(1234);
    expect(numberFrom('812 RPM')).toBe(812);
    expect(numberFrom('45.5 °C')).toBe(45.5);
    expect(numberFrom('60,0 %')).toBe(60);
    expect(numberFrom('-')).toBe(null);
    expect(numberFrom(undefined)).toBe(null);
  });

  it('pairs each fan with its control and keeps orphan controls', () => {
    const r = parseLhm(lhmTree('1,180 RPM', '55.0 %'));
    expect(r.fans.map((f) => [f.name, f.rpm, f.controlId, f.percent])).toEqual([
      ['CPU Fan', 1180, '/lpc/it8689e/0/control/0', 55],
      ['System Fan #1', 0, '/lpc/it8689e/0/control/1', 40],
      ['Pump', 2850, null, null],
      ['Fan control', null, '/lpc/it8689e/0/control/3', 30],
    ]);
    expect(r.fans[0]!.hardware).toBe('ITE IT8689E');
    expect(r.temps).toEqual([{ id: '/amdcpu/0/temperature/2', name: 'Core (Tctl/Tdie)', hardware: 'AMD Ryzen 7 7800X3D', celsius: 61.5 }]);
  });
});

describe('FanController against a fake LibreHardwareMonitor', () => {
  let server: Server;
  let port = 0;
  const calls: string[] = [];
  const state = { pct: 55 as number | null };

  beforeAll(async () => {
    server = createServer((req, res) => {
      calls.push(req.url ?? '');
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/data.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify(lhmTree(state.pct === null ? '900 RPM' : `${state.pct * 20} RPM`, state.pct === null ? '-' : `${state.pct}.0 %`)));
      }
      if (u.pathname === '/Sensor' && u.searchParams.get('id') === '/lpc/it8689e/0/control/0') {
        // Like current LibreHardwareMonitor: value=null hands the fan back; there is no ResetToDefault.
        if (u.searchParams.get('action') !== 'Set') {
          res.statusCode = 400;
          return res.end('{}');
        }
        const v = u.searchParams.get('value');
        state.pct = v === 'null' ? null : Number(v);
        return res.end('{"result":"ok"}');
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('reads fans and temperatures', async () => {
    const s = await new FanController(port).snapshot();
    expect(s.connected).toBe(true);
    expect(s.source).toBe('LibreHardwareMonitor');
    expect(s.fans[0]).toMatchObject({ name: 'CPU Fan', rpm: 1100, percent: 55 });
    expect(s.temps).toHaveLength(1);
  });

  it('with reads off, never contacts LibreHardwareMonitor (even when it is running)', async () => {
    const before = calls.length;
    const s = await new FanController(port, { reads: false, writes: false }).snapshot();
    expect(s).toMatchObject({ connected: false, fans: [], temps: [] });
    expect(s.error).toBe('LibreHardwareMonitor is not running with its web server on.');
    expect(calls.length).toBe(before);
  });

  it('sets a speed, clamps it, and hands control back on auto', async () => {
    const f = new FanController(port);
    await f.set('/lpc/it8689e/0/control/0', 72.4);
    expect(calls.at(-1)).toBe('/Sensor?action=Set&id=%2Flpc%2Fit8689e%2F0%2Fcontrol%2F0&value=72');
    expect((await f.snapshot()).fans[0]).toMatchObject({ rpm: 1440, percent: 72 });
    await f.set('/lpc/it8689e/0/control/0', 180);
    expect(state.pct).toBe(100);
    await f.set('/lpc/it8689e/0/control/0', null);
    expect(calls.at(-1)).toBe('/Sensor?action=Set&id=%2Flpc%2Fit8689e%2F0%2Fcontrol%2F0&value=null');
    expect((await f.snapshot()).fans[0]).toMatchObject({ percent: null });
  });

  it('refuses anything that is not a fan control', async () => {
    const f = new FanController(port);
    const before = calls.length;
    await expect(f.set('/lpc/it8689e/0/fan/0', 50)).rejects.toThrow('Unknown fan control');
    await expect(f.set('/x/control/0&action=Set', 50)).rejects.toThrow();
    expect(calls.length).toBe(before);
    expect(() => vFanSet({ id: '/amdcpu/0/temperature/2', percent: 50 })).toThrow();
    expect(() => vFanSet({ id: '/lpc/it8689e/0/control/0', percent: 'x' })).toThrow();
    expect(() => vFanSet({ id: '/lpc/it8689e/0/control/0', percent: 5, extra: 1 })).toThrow();
    expect(vFanSet({ id: '/lpc/it8689e/0/control/0', percent: -4 })).toEqual({ id: '/lpc/it8689e/0/control/0', percent: 0 });
    expect(vFanSet({ id: '/lpc/it8689e/0/control/0', percent: null }).percent).toBe(null);
    expect(vFanPreset('quiet')).toBe('quiet');
    expect(() => vFanPreset('turbo')).toThrow();
  });

  it('reports a clear message when LibreHardwareMonitor is not running', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const freePort = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const s = await new FanController(freePort).snapshot();
    expect(s.connected).toBe(false);
    expect(s.fans).toEqual([]);
    expect(s.error).toMatch(/not running/);
  });
});

describe('audio service fast path', () => {
  const A = '{0.0.0.00000000}.{11111111-1111-1111-1111-111111111111}';
  const B = '{0.0.0.00000000}.{22222222-2222-2222-2222-222222222222}';
  const make = () => {
    let scans = 0;
    const svc = new AudioService(
      new DryRunAudio(null, [
        { id: A, flow: 'output', name: 'Headphones', adapter: 'USB DAC', isDefault: true, volume: 50, muted: false, apoEnabled: true, state: 'active' },
        { id: B, flow: 'output', name: 'Speakers', adapter: 'Realtek', isDefault: false, volume: null, muted: null, apoEnabled: false, state: 'disabled' },
      ]),
      { installed: async () => (scans++, []), processes: async () => [] },
    );
    return { svc, scans: () => scans };
  };

  it('quick() never runs the installed-programs scan; snapshot() caches it', async () => {
    const { svc, scans } = make();
    await svc.quick();
    expect(scans()).toBe(0);
    await svc.snapshot();
    await svc.snapshot();
    expect(scans()).toBe(1);
    await svc.snapshot(true);
    expect(scans()).toBe(2);
  });

  it('turns a disabled device on and off (simulated)', async () => {
    const { svc } = make();
    await svc.setEnabled(B, true);
    expect((await svc.quick()).endpoints.find((e) => e.id === B)?.state).toBe('active');
    await svc.setEnabled(B, false);
    expect((await svc.quick()).endpoints.find((e) => e.id === B)?.state).toBe('disabled');
    await expect(svc.setEnabled('nope', true)).rejects.toThrow('Unknown audio device');
  });
});
