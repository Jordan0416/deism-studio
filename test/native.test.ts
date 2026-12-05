/** Read-only checks of the Win32 bindings on the machine running the tests. Nothing is changed. */
import { describe, expect, it } from 'vitest';
import { getGammaRamp, getMouseAccel, getVibrance, listDisplays } from '../src/main/system/native';

describe.skipIf(process.platform !== 'win32')('native Windows bindings (read-only)', () => {
  it('enumerates displays with real resolutions and refresh rates', () => {
    const d = listDisplays();
    console.log('displays:', JSON.stringify(d));
    expect(d.length).toBeGreaterThan(0);
    for (const x of d) {
      expect(x.width).toBeGreaterThan(0);
      expect(x.maxRefreshHz).toBeGreaterThanOrEqual(x.refreshHz);
    }
  });

  it('reads the current gamma ramp', () => {
    const d = listDisplays()[0]!;
    const ramp = getGammaRamp(d.device);
    console.log('ramp samples:', ramp ? [ramp[0], ramp[128], ramp[255]] : null);
    expect(ramp?.length).toBe(768);
  });

  it('reads mouse acceleration and (if NVIDIA) vibrance', () => {
    const accel = getMouseAccel();
    const vib = getVibrance();
    console.log('mouse accel:', accel, 'vibrance:', JSON.stringify(vib));
    expect(typeof accel).toBe('boolean');
    if (vib) for (const v of vib) expect(v.max).toBeGreaterThan(0);
  });
});
