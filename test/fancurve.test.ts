/** Fan curves: checking, interpolation, hysteresis, and the controller driving a fake LibreHardwareMonitor. */
import { mkdtempSync, rmSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURVE_PRESETS, cleanCurve, curvePercent, curveStep } from '../src/shared/fancurve';
import { FanController } from '../src/main/system/fans';

const SENSOR = '/lpc/fake/0/temperature/0';

describe('curve maths', () => {
  it('interpolates between points and is flat outside them', () => {
    const pts = CURVE_PRESETS.balanced;
    expect(curvePercent(pts, 10)).toBe(30);
    expect(curvePercent(pts, 48)).toBe(39);
    expect(curvePercent(pts, 70)).toBe(70);
    expect(curvePercent(pts, 99)).toBe(100);
  });
  it('checks and sorts curves', () => {
    expect(cleanCurve({ sensorId: SENSOR, points: [[70, 80], [30, 20]] })!.points).toEqual([[30, 20], [70, 80]]);
    expect(cleanCurve({ sensorId: SENSOR, points: [[5, -10], [150, 300]] })!.points).toEqual([[20, 0], [100, 100]]);
    expect(cleanCurve({ sensorId: SENSOR, points: [[50, 20], [50, 80]] })).toBeNull(); // same temperature twice
    expect(cleanCurve({ sensorId: SENSOR, points: [[50, 20]] })).toBeNull();
    expect(cleanCurve({ sensorId: '/lpc/fake/0/fan/0', points: [[30, 20], [60, 80]] })).toBeNull(); // not a temperature
    expect(cleanCurve({ sensorId: SENSOR, points: [[30, 'x'], [60, 80]] })).toBeNull();
    expect(cleanCurve(null)).toBeNull();
  });
  it('speeds up at once but slows down only after the temperature really drops', () => {
    const pts = CURVE_PRESETS.balanced;
    let s = curveStep(null, pts, 70);
    expect(s.percent).toBe(70);
    s = curveStep(s, pts, 68); // small dip: hold
    expect(s.percent).toBe(70);
    s = curveStep(s, pts, 66); // 4 °C down: follow
    expect(s.percent).toBe(62);
    s = curveStep(s, pts, 75);
    expect(s.percent).toBe(80);
  });
});

describe('controller with a fake LibreHardwareMonitor', () => {
  let srv: Server;
  let port = 0;
  let temp = 48;
  const pct: Record<string, number | null> = { '/lpc/fake/0/control/0': 50 };
  const sets: string[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'deism-curve-'));
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/data.json') {
        return res.end(JSON.stringify({ Text: 'Sensor', Children: [{ Text: 'PC', Children: [{ Text: 'Board', ImageURL: 'images_icon/mainboard.png', Children: [
          { Text: 'Fans', Children: [{ Text: 'Fan #1', Type: 'Fan', SensorId: '/lpc/fake/0/fan/0', Value: '1000 RPM' }] },
          { Text: 'Controls', Children: [{ Text: 'Fan #1', Type: 'Control', SensorId: '/lpc/fake/0/control/0', Value: pct['/lpc/fake/0/control/0'] == null ? '-' : `${pct['/lpc/fake/0/control/0']} %` }] },
          { Text: 'Temperatures', Children: [{ Text: 'CPU Package', Type: 'Temperature', SensorId: SENSOR, Value: `${temp} °C` }] },
        ] }] }] }));
      }
      const id = u.searchParams.get('id')!;
      const v = u.searchParams.get('value');
      sets.push(`${id}=${v}`);
      pct[id] = v === null || v === 'null' ? null : Number(v);
      res.end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(() => {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('follows the temperature, saves the curve, and a fixed speed replaces it', async () => {
    const file = path.join(dir, 'fans.json');
    const fc = new FanController(port, { file });
    await fc.setCurve('/lpc/fake/0/control/0', { sensorId: SENSOR, points: CURVE_PRESETS.balanced.map((p) => [p[0], p[1]]) });
    expect(pct['/lpc/fake/0/control/0']).toBe(39);
    expect(await fc.tickCurves()).toBe(0); // nothing changed
    temp = 75;
    await fc.tickCurves();
    expect(pct['/lpc/fake/0/control/0']).toBe(80);
    const snap = await fc.snapshot();
    expect(snap.curves?.['/lpc/fake/0/control/0']?.sensorId).toBe(SENSOR);
    // Survives a restart of Deism Studio.
    const again = new FanController(port, { file });
    await again.load();
    expect(Object.keys(again.savedCurves)).toEqual(['/lpc/fake/0/control/0']);
    // A fixed speed replaces the curve.
    await again.set('/lpc/fake/0/control/0', 60);
    expect(again.savedCurves).toEqual({});
    expect(again.saved).toEqual({ '/lpc/fake/0/control/0': 60 });
    // And a curve replaces the fixed speed; removing it hands the fan back.
    await again.setCurve('/lpc/fake/0/control/0', { sensorId: SENSOR, points: [[30, 20], [80, 90]] });
    expect(again.saved).toEqual({});
    await again.setCurve('/lpc/fake/0/control/0', null);
    expect(pct['/lpc/fake/0/control/0']).toBeNull();
    expect(sets.at(-1)).toBe('/lpc/fake/0/control/0=null');
  });

  it('runs one curve update at a time, and Auto during an update wins', async () => {
    const ctl = '/lpc/fake/0/control/0';
    const fc = new FanController(port, {});
    temp = 48;
    await fc.setCurve(ctl, { sensorId: SENSOR, points: CURVE_PRESETS.balanced.map((p) => [p[0], p[1]]) });
    expect(pct[ctl]).toBe(39);
    temp = 75;
    const before = sets.length;
    const [a, b] = await Promise.all([fc.tickCurves(), fc.tickCurves()]);
    expect(a + b).toBe(1); // the second run waited and found nothing to change
    expect(sets.slice(before)).toEqual([`${ctl}=80`]);
    // Auto picked while an update is under way: the update doesn't write over it.
    temp = 48;
    const tick = fc.tickCurves();
    await fc.set(ctl, null);
    await tick;
    expect(pct[ctl]).toBeNull();
    expect(sets.at(-1)).toBe(`${ctl}=null`);
  });

  it('never drives fans when changes aren\'t allowed', async () => {
    const fc = new FanController(port, { allow: () => false });
    await fc.setCurve('/lpc/fake/0/control/0', { sensorId: SENSOR, points: [[30, 10], [40, 11]] });
    expect(await fc.tickCurves()).toBe(0);
    expect(pct['/lpc/fake/0/control/0']).not.toBe(11);
  });
});