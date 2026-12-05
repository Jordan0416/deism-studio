import { describe, expect, it } from 'vitest';
import {
  BYPASS_MARKER,
  type EqCurve,
  ValidationError,
  effectivePreamp,
  flatCurve,
  formatDb,
  highPassDb,
  isBypassContent,
  parseCurve,
  peakGain,
  requiredHeadroom,
  responseDb,
  serializeApo,
} from '../src/shared/eq';

const curve = (bands: number[], preamp = 0, hp = { enabled: false, frequency: 25 }): EqCurve => ({ preamp, bands, highPass: hp });

describe('EQ serialization', () => {
  it('serializes a flat curve to exact Equalizer APO text', () => {
    const text = serializeApo(flatCurve(), { autoHeadroom: true, bypass: false, presetName: 'Flat' });
    expect(text).toBe(
      [
        '# Deism Studio generated file. Managed by Deism Studio - manual edits here will be overwritten.',
        '# Preset: Flat',
        '# Preamp 0.0 dB, automatic headroom 0.0 dB (gain compensation only, not a limiter)',
        'Preamp: 0.0 dB',
        'GraphicEQ: 31 0.0; 62 0.0; 125 0.0; 250 0.0; 500 0.0; 1000 0.0; 2000 0.0; 4000 0.0; 8000 0.0; 16000 0.0',
        '',
      ].join('\r\n'),
    );
  });

  it('includes the high-pass filter and headroom-compensated preamp', () => {
    const c = curve([-3, -3, -2, -1, 0, 1, 3, 4, 2, 0], -1, { enabled: true, frequency: 25 });
    const text = serializeApo(c, { autoHeadroom: true, bypass: false });
    const lines = text.split('\r\n');
    expect(lines).toContain('Preamp: -5.0 dB');
    expect(lines).toContain('Filter: ON HP Fc 25 Hz');
    expect(lines).toContain('GraphicEQ: 31 -3.0; 62 -3.0; 125 -2.0; 250 -1.0; 500 0.0; 1000 1.0; 2000 3.0; 4000 4.0; 8000 2.0; 16000 0.0');
    // high-pass comes before the graphic EQ
    expect(lines.indexOf('Filter: ON HP Fc 25 Hz')).toBeLessThan(lines.findIndex((l) => l.startsWith('GraphicEQ')));
  });

  it('writes the raw preamp when automatic headroom is off', () => {
    const text = serializeApo(curve([6, 0, 0, 0, 0, 0, 0, 0, 0, 0], -2), { autoHeadroom: false, bypass: false });
    expect(text).toContain('Preamp: -2.0 dB\r\n');
  });

  it('bypass output contains no processing directives at all', () => {
    const c = curve([12, 12, 12, 12, 12, 12, 12, 12, 12, 12], 6, { enabled: true, frequency: 100 });
    const text = serializeApo(c, { autoHeadroom: true, bypass: true, presetName: 'Loud' });
    expect(isBypassContent(text)).toBe(true);
    expect(text).toContain(BYPASS_MARKER);
    for (const line of text.split('\r\n').filter(Boolean)) expect(line.startsWith('#')).toBe(true);
  });

  it('is deterministic (byte-identical across calls)', () => {
    const c = curve([1, 2, 3, 4, 5, 4, 3, 2, 1, 0]);
    expect(serializeApo(c, { autoHeadroom: true, bypass: false })).toBe(serializeApo(c, { autoHeadroom: true, bypass: false }));
  });

  it('cannot be injected through a preset name containing newlines', () => {
    const evil = 'Nice\r\nPreamp: 20 dB\nInclude: C:\\evil.txt\u0085x';
    const text = serializeApo(flatCurve(), { autoHeadroom: true, bypass: false, presetName: evil });
    const directives = text.split('\r\n').filter((l) => l && !l.startsWith('#'));
    expect(directives).toEqual([
      'Preamp: 0.0 dB',
      'GraphicEQ: 31 0.0; 62 0.0; 125 0.0; 250 0.0; 500 0.0; 1000 0.0; 2000 0.0; 4000 0.0; 8000 0.0; 16000 0.0',
    ]);
  });

  it('formats negative zero as 0.0', () => {
    expect(formatDb(-0)).toBe('0.0');
    expect(formatDb(-0.04)).toBe('0.0');
    expect(formatDb(-1.25)).toBe('-1.2');
  });
});

describe('input validation', () => {
  const good = { preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], highPass: { enabled: false, frequency: 25 } };

  it.each([
    ['null', null],
    ['array', []],
    ['string preamp', { ...good, preamp: '3' }],
    ['NaN preamp', { ...good, preamp: NaN }],
    ['Infinity band', { ...good, bands: [Infinity, 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['string band', { ...good, bands: ['1', 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['null band', { ...good, bands: [null, 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['9 bands', { ...good, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['11 bands', { ...good, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['missing highPass', { preamp: 0, bands: good.bands }],
    ['string enabled', { ...good, highPass: { enabled: 'true', frequency: 25 } }],
    ['bigint', { ...good, preamp: 1n }],
  ])('rejects %s', (_label, input) => {
    expect(() => parseCurve(input)).toThrow(ValidationError);
  });

  it('clamps out-of-range finite numbers and rounds to 0.1 dB / 1 Hz', () => {
    const c = parseCurve({
      preamp: 50,
      bands: [99, -99, 1.234, -1.26, 0, 0, 0, 0, 0, 12.04],
      highPass: { enabled: true, frequency: 5 },
    });
    expect(c.preamp).toBe(20);
    expect(c.bands.slice(0, 4)).toEqual([20, -20, 1.2, -1.3]);
    expect(c.bands[9]).toBe(12);
    expect(c.highPass.frequency).toBe(10);
    expect(parseCurve({ ...good, highPass: { enabled: true, frequency: 99999 } }).highPass.frequency).toBe(250);
    expect(parseCurve({ ...good, preamp: -100 }).preamp).toBe(-30);
  });
});

describe('headroom', () => {
  it('equals the largest positive band gain', () => {
    expect(requiredHeadroom(curve([0, 3, 0, 0, 0, 0, 0, 5.5, 0, 0]))).toBe(5.5);
    expect(requiredHeadroom(curve([-6, -3, -1, 0, 0, 0, 0, 0, 0, 0]))).toBe(0);
    expect(requiredHeadroom(curve([-6, -3, -1, -1, -1, -1, -1, -1, -1, -2]))).toBe(0);
  });

  it('lowers the effective preamp so peak gain does not exceed the preamp setting', () => {
    const c = curve([0, 0, 0, 0, 0, 0, 4, 0, 0, 0], 0);
    expect(effectivePreamp(c, true)).toBe(-4);
    expect(peakGain(c, true)).toBe(0);
    expect(effectivePreamp(c, false)).toBe(0);
    expect(peakGain(c, false)).toBe(4);
  });

  it('never applies an automatic loudness boost', () => {
    const c = curve([-20, -20, -20, -20, -20, -20, -20, -20, -20, -20], 0);
    expect(effectivePreamp(c, true)).toBe(0);
  });

  it('clamps the effective preamp to the allowed floor', () => {
    expect(effectivePreamp(curve([20, 0, 0, 0, 0, 0, 0, 0, 0, 0], -30), true)).toBe(-50);
  });
});

describe('frequency response', () => {
  it('is 0 dB everywhere for a flat curve', () => {
    for (const f of [20, 100, 1000, 10000, 20000]) expect(responseDb(f, flatCurve())).toBeCloseTo(0, 6);
  });

  it('passes through each band gain at its centre frequency', () => {
    const c = curve([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(responseDb(31, c)).toBeCloseTo(1);
    expect(responseDb(1000, c)).toBeCloseTo(6);
    expect(responseDb(16000, c)).toBeCloseTo(10);
    expect(responseDb(20000, c)).toBeCloseTo(10);
  });

  it('models the 2nd-order Butterworth high-pass', () => {
    expect(highPassDb(25, 25)).toBeCloseTo(-3.01, 1);
    expect(highPassDb(1000, 25)).toBeCloseTo(0, 2);
    expect(highPassDb(12.5, 25)).toBeLessThan(-11);
  });
});
