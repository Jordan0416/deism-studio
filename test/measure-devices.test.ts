import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flatCurve } from '../src/shared/eq';
import { EQUALIZER_APO_CLSID, parseDeviceJson } from '../src/main/apo/devices';
import { magnitudeDb, makeImpulseWav, parseBenchmarkTrace, parseWav, runBenchmark } from '../src/main/apo/measure';
import { Controller, type LiveTools } from '../src/main/controller';
import { Store } from '../src/main/store';
import { type Env, makeAdapter, makeEnv } from './helpers';

describe('playback device discovery (parsing)', () => {
  const sample = JSON.stringify([
    { guid: '{11111111-1111-1111-1111-111111111111}', state: 1, name: 'Speakers', adapter: 'Example USB Audio', fx: ['{00000000-0000-0000-0000-000000000000}', EQUALIZER_APO_CLSID.toLowerCase()] },
    { guid: '{22222222-2222-2222-2222-222222222222}', state: 1, name: 'Headset', adapter: 'Other', fx: ['{62dc1a93-ae24-464c-a43e-452f824c4250}'] },
    { guid: '{33333333-3333-3333-3333-333333333333}', state: 0x20000004, name: 'HDMI', adapter: 'GPU', fx: [EQUALIZER_APO_CLSID] },
    { guid: 'not-a-guid', state: 1, name: 'Bogus', fx: [] },
    { guid: '{44444444-4444-4444-4444-444444444444}', state: 8, name: 'Line\nOut', adapter: null, fx: 'x' },
  ]);

  it('detects Equalizer APO by its CLSID and decodes device states', () => {
    const d = parseDeviceJson(sample);
    expect(d.map((x) => [x.name, x.state, x.apoEnabled])).toEqual([
      ['Speakers', 'active', true],
      ['HDMI', 'not present', true],
      ['Headset', 'active', false],
      ['Line Out', 'unplugged', false],
    ]);
  });

  it('tolerates a single object, BOM, empty output and junk', () => {
    expect(parseDeviceJson('\uFEFF' + JSON.stringify({ guid: '{11111111-1111-1111-1111-111111111111}', state: 1, name: 'A', adapter: '', fx: [] }))).toHaveLength(1);
    expect(parseDeviceJson('')).toEqual([]);
    expect(parseDeviceJson('<html>')).toEqual([]);
  });
});

describe('measurement maths', () => {
  it('round-trips the impulse WAV and measures 0 dB', () => {
    const wav = parseWav(makeImpulseWav(48000, 0.5));
    expect(wav).toMatchObject({ rate: 48000, channels: 2, frames: 24000 });
    const ir = wav.channel(1);
    expect(ir[0]).toBe(1);
    for (const f of [31, 1000, 16000]) expect(magnitudeDb(ir, 48000, f)).toBeCloseTo(0, 6);
  });

  it('decodes 16-bit PCM and measures a scaled impulse', () => {
    const frames = 100;
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(1, 2);
    fmt.writeUInt32LE(48000, 4);
    fmt.writeUInt32LE(96000, 8);
    fmt.writeUInt16LE(2, 12);
    fmt.writeUInt16LE(16, 14);
    const data = Buffer.alloc(frames * 2);
    data.writeInt16LE(16384, 0); // 0.5
    const parts = [Buffer.from('WAVE'), Buffer.from('fmt '), Buffer.alloc(4), fmt, Buffer.from('data'), Buffer.alloc(4), data];
    parts[2]!.writeUInt32LE(16);
    parts[5]!.writeUInt32LE(data.length);
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.write('RIFF');
    head.writeUInt32LE(body.length, 4);
    const wav = parseWav(Buffer.concat([head, body]));
    expect(magnitudeDb(wav.channel(0), 48000, 1000)).toBeCloseTo(-6.02, 2);
  });

  it('rejects non-WAV data', () => {
    expect(() => parseWav(Buffer.from('not a wav file at all'))).toThrow();
  });
});

describe('Benchmark trace parsing', () => {
  const gen = 'C:\\Program Files\\EqualizerAPO\\config\\DeismStudio\\deism-studio.txt';
  const trace = [
    '(TRACE) 2 channels for this device: L R',
    '(TRACE) Loading configuration from C:\\Program Files\\EqualizerAPO\\config\\config.txt',
    '(TRACE) Adjusting preamp by -6 dB',
    '(TRACE) Loading configuration from C:\\Program Files\\EqualizerAPO\\config\\example.txt',
    '(TRACE) Adding peaking filter with frequency 20 Hz, gain 4 dB and Q 1',
    `(TRACE) Loading configuration from ${gen}`,
    '(TRACE) Adjusting preamp by -4 dB',
    '(TRACE) Adding high-pass filter with frequency 25 Hz',
    '(TRACE) Graphic equalizer with 10 nodes',
    '(TRACE) Finished loading configuration after 16.2 milliseconds',
    '(TRACE) Successfully created directory change notification thread 1 for C:\\x and its subtree',
    'Processing 96000 frames from 2 channel(s)',
  ].join('\r\n');

  it('identifies loaded files and what our file added', () => {
    const r = parseBenchmarkTrace(trace, gen);
    expect(r.loadedFiles).toHaveLength(3);
    expect(r.ourFileLoaded).toBe(true);
    expect(r.ourFileTrace).toEqual(['Adjusting preamp by -4 dB', 'Adding high-pass filter with frequency 25 Hz', 'Graphic equalizer with 10 nodes']);
    expect(r.engineErrors).toEqual([]);
  });

  it('reports when our file was not loaded, and surfaces engine errors', () => {
    const r = parseBenchmarkTrace('(TRACE) Loading configuration from C:\\c\\config.txt\n(ERROR) Unknown command xyz', gen);
    expect(r.ourFileLoaded).toBe(false);
    expect(r.engineErrors).toEqual(['ERROR: Unknown command xyz']);
  });
});

describe('controller processing check (fake Benchmark)', () => {
  let env: Env;
  let calls = 0;
  const live = (generatedFile: () => string): LiveTools => ({
    listDevices: async () => [{ guid: '{11111111-1111-1111-1111-111111111111}', name: 'Speakers', adapter: 'USB', state: 'active', apoEnabled: true }],
    runBenchmark: async () => {
      calls++;
      return {
        output: `(TRACE) Loading configuration from ${generatedFile()}\n(TRACE) Graphic equalizer with 10 nodes`,
        wav: parseWav(makeImpulseWav(48000, 0.25)),
      };
    },
    probeElevation: async () => undefined,
  });
  beforeEach(() => {
    env = makeEnv();
    calls = 0;
  });
  afterEach(() => env.cleanup());

  async function make(testOverrideDir: string | null) {
    const store = new Store(env.userData);
    await store.load();
    return new Controller(store, makeAdapter(env), {
      appVersion: 't',
      dataDir: env.userData,
      backupDir: env.backupDir,
      testOverrideDir,
      live: live(() => env.generatedFile),
    });
  }

  it('is disabled in test mode so it never measures the real config by mistake', async () => {
    const c = await make(env.configDir);
    await expect(c.measure(null)).rejects.toThrow(/test mode/);
    await expect(c.probeElevation()).rejects.toThrow(/test mode/);
    expect(calls).toBe(0);
  });

  it('builds a measurement, then compares the next one with it', async () => {
    const c = await make(null);
    let s = await c.measure('{11111111-1111-1111-1111-111111111111}');
    const m = s.lastMeasurement!;
    expect(m.ourFileLoaded).toBe(true);
    expect(m.device?.name).toBe('Speakers');
    expect(m.bands.every((b) => Math.abs(b.measuredDb) < 1e-6 && b.expectedDb === 0)).toBe(true);
    expect(m.comparison).toBeNull();
    await c.updateCurve({ ...flatCurve(), bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 6] });
    s = await c.measure('{11111111-1111-1111-1111-111111111111}');
    const cmp = s.lastMeasurement!.comparison!;
    expect(cmp.meaningful).toBe(true);
    // The fake engine did not apply the new curve, so the check must flag a mismatch.
    expect(cmp.maxErrorDb).toBeGreaterThan(5);
    await expect(c.measure('{99999999-9999-9999-9999-999999999999}')).rejects.toThrow(/no longer available/);
  });
});

const BENCH = 'C:\\Program Files\\EqualizerAPO\\Benchmark.exe';
const LIVE_CFG = 'C:\\Program Files\\EqualizerAPO\\config\\config.txt';

describe.skipIf(!existsSync(BENCH) || !existsSync(LIVE_CFG))('real Benchmark.exe (read-only use of the live config)', () => {
  it('measures the live chain and leaves config.txt untouched', async () => {
    const hash = () => createHash('sha256').update(readFileSync(LIVE_CFG)).digest('hex');
    const before = hash();
    const { output, wav } = await runBenchmark({ benchmarkExe: BENCH, workDir: path.join(tmpdir(), 'deism-studio-test'), device: null });
    const t = parseBenchmarkTrace(output, path.join(path.dirname(LIVE_CFG), 'DeismStudio', 'deism-studio.txt'));
    expect(t.loadedFiles[0]!.toLowerCase()).toBe(LIVE_CFG.toLowerCase());
    expect(wav.rate).toBe(48000);
    const ir = wav.channel(0);
    for (const f of [31, 1000, 16000]) expect(Number.isFinite(magnitudeDb(ir, wav.rate, f))).toBe(true);
    expect(hash()).toBe(before);
  });
});
