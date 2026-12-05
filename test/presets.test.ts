import { describe, expect, it } from 'vitest';
import { BAND_FREQUENCIES, ValidationError, parseCurve } from '../src/shared/eq';
import {
  BUILTIN_PRESETS,
  MAX_IMPORT_BYTES,
  buildPresetFile,
  parsePresetFile,
  sanitizePresetName,
} from '../src/shared/presets';

describe('built-in presets', () => {
  it('provides Flat, Music, Voice and Footstep Focus with valid curves', () => {
    expect(BUILTIN_PRESETS.map((p) => p.name)).toEqual(['Flat', 'Music', 'Voice', 'Footstep Focus']);
    for (const p of BUILTIN_PRESETS) expect(parseCurve(p.curve)).toEqual(p.curve);
    expect(BUILTIN_PRESETS[0]!.curve.bands.every((b) => b === 0)).toBe(true);
  });

  it('describes Footstep Focus as a starting point without promising an advantage', () => {
    const fs = BUILTIN_PRESETS.find((p) => p.name === 'Footstep Focus')!;
    expect(fs.description).toMatch(/starting point/i);
    expect(fs.description).toMatch(/not a guaranteed/i);
  });
});

describe('preset names', () => {
  it('trims, collapses whitespace, strips control characters and truncates', () => {
    expect(sanitizePresetName('  My   preset \r\n x ')).toBe('My preset x');
    expect(sanitizePresetName('a'.repeat(100))).toHaveLength(40);
  });
  it.each([[''], ['   '], ['\r\n\t'], [42], [null], [{}]])('rejects %j', (v) => {
    expect(() => sanitizePresetName(v)).toThrow(ValidationError);
  });
});

describe('preset JSON import/export', () => {
  it('round-trips through the export format', () => {
    const file = buildPresetFile(BUILTIN_PRESETS, BAND_FREQUENCIES);
    const r = parsePresetFile(JSON.stringify(file));
    expect(r.presets.map((p) => p.name)).toEqual(BUILTIN_PRESETS.map((p) => p.name));
    expect(r.presets.map((p) => p.curve)).toEqual(BUILTIN_PRESETS.map((p) => p.curve));
    expect(r.warnings).toEqual([]);
  });

  it('accepts a UTF-8 BOM and a single bare preset', () => {
    const r = parsePresetFile('﻿' + JSON.stringify({ name: 'Solo', bands: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] }));
    expect(r.presets).toHaveLength(1);
    expect(r.presets[0]!.curve.preamp).toBe(0);
    expect(r.presets[0]!.curve.highPass.enabled).toBe(false);
  });

  it('clamps out-of-range values and warns', () => {
    const doc = { format: 'deism-studio-presets', version: 1, presets: [{ name: 'Hot', preamp: 40, bands: [50, 0, 0, 0, 0, 0, 0, 0, 0, -50], highPass: { enabled: true, frequency: 1 } }] };
    const r = parsePresetFile(JSON.stringify(doc));
    expect(r.presets[0]!.curve.preamp).toBe(20);
    expect(r.presets[0]!.curve.bands[0]).toBe(20);
    expect(r.presets[0]!.curve.bands[9]).toBe(-20);
    expect(r.presets[0]!.curve.highPass.frequency).toBe(10);
    expect(r.warnings.length).toBe(1);
  });

  const base = { format: 'deism-studio-presets', version: 1 };
  const ok = { name: 'x', preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], highPass: { enabled: false, frequency: 25 } };
  it.each([
    ['invalid JSON', '{nope'],
    ['a JSON array', '[]'],
    ['a JSON string', '"hello"'],
    ['an unknown document', JSON.stringify({ hello: 1 })],
    ['a wrong version', JSON.stringify({ ...base, version: 2, presets: [ok] })],
    ['a different band layout', JSON.stringify({ ...base, bands: [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], presets: [ok] })],
    ['presets not an array', JSON.stringify({ ...base, presets: {} })],
    ['no presets', JSON.stringify({ ...base, presets: [] })],
    ['too many presets', JSON.stringify({ ...base, presets: Array.from({ length: 101 }, () => ok) })],
    ['string gains', JSON.stringify({ ...base, presets: [{ ...ok, bands: ['1', 0, 0, 0, 0, 0, 0, 0, 0, 0] }] })],
    ['missing bands', JSON.stringify({ ...base, presets: [{ name: 'x' }] })],
    ['empty name', JSON.stringify({ ...base, presets: [{ ...ok, name: '  ' }] })],
    ['a non-object preset', JSON.stringify({ ...base, presets: [5] })],
  ])('rejects %s', (_label, text) => {
    expect(() => parsePresetFile(text)).toThrow(ValidationError);
  });

  it('rejects oversized files', () => {
    expect(() => parsePresetFile(' '.repeat(MAX_IMPORT_BYTES + 1))).toThrow(/too large/);
  });

  it('ignores prototype-pollution keys', () => {
    const text = '{"format":"deism-studio-presets","version":1,"presets":[{"__proto__":{"polluted":true},"name":"p","bands":[0,0,0,0,0,0,0,0,0,0]}]}';
    parsePresetFile(text);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
