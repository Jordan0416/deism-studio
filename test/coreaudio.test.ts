/**
 * Core Audio helper against the real machine, without changing anything:
 * lists devices, then re-applies each value it just read (same volume, same
 * mute, same default device) to prove the write paths work as no-ops.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { CoreAudio, DryRunAudio, isEndpointId, parseEndpoints } from '../src/main/audio/coreaudio';

describe('endpoint parsing', () => {
  it('keeps only valid endpoint ids and scales volume', () => {
    const r = parseEndpoints([
      { id: '{0.0.0.00000000}.{8cbf9650-5773-4dc3-9b77-9343b8767ab8}', flow: 'output', name: 'Game', adapter: 'TC-HELICON GoXLR', isDefault: true, volume: 0.5, muted: false, apoEnabled: true },
      { id: 'evil', flow: 'output', name: 'x' },
    ]);
    expect(r).toEqual([{ id: '{0.0.0.00000000}.{8cbf9650-5773-4dc3-9b77-9343b8767ab8}', flow: 'output', name: 'Game', adapter: 'TC-HELICON GoXLR', isDefault: true, volume: 50, muted: false, apoEnabled: true, state: 'active' }]);
    expect(isEndpointId('{0.0.1.00000000}.{00000000-0000-0000-0000-000000000000}')).toBe(true);
    expect(isEndpointId('{0.0.0.00000000}.{x} & calc')).toBe(false);
  });
  it('dry-run keeps changes in memory', async () => {
    const a = new DryRunAudio(null, [
      { id: '{0.0.0.00000000}.{11111111-1111-1111-1111-111111111111}', flow: 'output', name: 'A', adapter: '', isDefault: true, volume: 40, muted: false, apoEnabled: false, state: 'active' },
      { id: '{0.0.0.00000000}.{22222222-2222-2222-2222-222222222222}', flow: 'output', name: 'B', adapter: '', isDefault: false, volume: 40, muted: false, apoEnabled: false, state: 'active' },
    ]);
    await a.setVolume('{0.0.0.00000000}.{22222222-2222-2222-2222-222222222222}', 75);
    await a.setDefault('{0.0.0.00000000}.{22222222-2222-2222-2222-222222222222}');
    const l = await a.list();
    expect(l.map((e) => [e.name, e.isDefault, e.volume])).toEqual([['A', false, 40], ['B', true, 75]]);
  });
});

const audio = new CoreAudio();
afterAll(() => audio.close());

// Needs real sound hardware: skipped on CI build machines (they have no audio devices).
describe.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('real Core Audio (no changes)', () => {
  it('lists devices and re-applies current values as no-ops', async () => {
    const list = await audio.list();
    console.log('endpoints:', list.map((e) => `${e.flow}:${e.name} (${e.adapter}) vol=${e.volume} mute=${e.muted} default=${e.isDefault} apo=${e.apoEnabled}`).join(' | '));
    expect(list.length).toBeGreaterThan(0);
    const out = list.find((e) => e.flow === 'output' && e.isDefault) ?? list.find((e) => e.flow === 'output');
    expect(out).toBeTruthy();
    if (out?.volume !== null && out?.volume !== undefined) {
      await audio.setVolume(out.id, out.volume);
      await audio.setMute(out.id, out.muted ?? false);
    }
    if (out?.isDefault) await audio.setDefault(out.id);
    const after = await audio.list();
    const same = after.find((e) => e.id === out!.id)!;
    expect(same.volume).toBe(out!.volume);
    expect(same.muted).toBe(out!.muted);
    expect(same.isDefault).toBe(out!.isDefault);
  }, 60_000);
});
