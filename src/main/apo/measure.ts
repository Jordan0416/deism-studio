/**
 * Offline processing check using Equalizer APO's own Benchmark.exe.
 *
 * Benchmark loads the *live* Equalizer APO configuration (read-only), runs
 * an input file through the real filter engine and writes the result. We
 * feed it a unit impulse and take the DFT of the output, which is the
 * magnitude response of the entire configured chain. Nothing is played,
 * recorded or written to the Equalizer APO folder.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AppError } from '../errors';

export const MEASURE_RATE = 48000;

/** Stereo 32-bit float WAV containing a unit impulse followed by silence. */
export function makeImpulseWav(rate = MEASURE_RATE, seconds = 2, channels = 2): Buffer {
  const frames = Math.round(rate * seconds);
  const data = Buffer.alloc(frames * channels * 4);
  for (let c = 0; c < channels; c++) data.writeFloatLE(1, c * 4);
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(3, 0); // IEEE float
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * 4, 8);
  fmt.writeUInt16LE(channels * 4, 12);
  fmt.writeUInt16LE(32, 14);
  const chunk = (id: string, b: Buffer) => {
    const h = Buffer.alloc(8);
    h.write(id, 0, 'ascii');
    h.writeUInt32LE(b.length, 4);
    return Buffer.concat([h, b]);
  };
  const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), chunk('fmt ', fmt), chunk('data', data)]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

export interface DecodedWav {
  rate: number;
  channels: number;
  frames: number;
  /** Samples of one channel as floats in [-1, 1]. */
  channel(index: number): Float64Array;
}

/** Decode PCM 16/24/32-bit or 32-bit float WAV (incl. WAVE_FORMAT_EXTENSIBLE). */
export function parseWav(buf: Buffer): DecodedWav {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new AppError('IO_ERROR', 'Benchmark output is not a WAV file');
  }
  let fmt: Buffer | null = null;
  let data: Buffer | null = null;
  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    const body = buf.subarray(p + 8, Math.min(buf.length, p + 8 + size));
    if (id === 'fmt ') fmt = body;
    else if (id === 'data') data = body;
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.length < 16) throw new AppError('IO_ERROR', 'Benchmark output WAV is incomplete');
  let tag = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (tag === 0xfffe && fmt.length >= 26) tag = fmt.readUInt16LE(24); // sub-format GUID's first two bytes
  const bytes = bits / 8;
  if (channels < 1 || ![2, 3, 4].includes(bytes) || !(tag === 1 || (tag === 3 && bits === 32))) {
    throw new AppError('IO_ERROR', `Unsupported Benchmark output format (tag ${tag}, ${bits} bit)`);
  }
  const frames = Math.floor(data.length / (bytes * channels));
  const d = data;
  const read = (offset: number): number => {
    if (tag === 3) return d.readFloatLE(offset);
    if (bytes === 2) return d.readInt16LE(offset) / 32768;
    if (bytes === 3) return d.readIntLE(offset, 3) / 8388608;
    return d.readInt32LE(offset) / 2147483648;
  };
  return {
    rate,
    channels,
    frames,
    channel(index: number) {
      const out = new Float64Array(frames);
      for (let i = 0; i < frames; i++) out[i] = read((i * channels + index) * bytes);
      return out;
    },
  };
}

/** Magnitude (dB) of the DFT of an impulse response at frequency f. */
export function magnitudeDb(ir: Float64Array, rate: number, f: number): number {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * f) / rate;
  for (let i = 0; i < ir.length; i++) {
    const s = ir[i]!;
    if (s === 0) continue;
    re += s * Math.cos(w * i);
    im -= s * Math.sin(w * i);
  }
  return 20 * Math.log10(Math.max(Math.hypot(re, im), 1e-9));
}

export interface TraceSummary {
  loadedFiles: string[];
  ourFileLoaded: boolean;
  ourFileTrace: string[];
  engineErrors: string[];
}

/** Interpret Benchmark's -v trace: which files loaded and what our file added. */
export function parseBenchmarkTrace(output: string, generatedFile: string): TraceSummary {
  const loadedFiles: string[] = [];
  const ourFileTrace: string[] = [];
  const engineErrors: string[] = [];
  const ours = path.resolve(generatedFile).toLowerCase();
  let inOurs = false;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^\((TRACE|ERROR|WARNING|CRITICAL)\)\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, level, msg] = m as unknown as [string, string, string];
    const load = /^Loading configuration from (.+)$/.exec(msg);
    if (load) {
      const file = load[1]!.trim();
      loadedFiles.push(file);
      inOurs = path.resolve(file).toLowerCase() === ours;
      continue;
    }
    if (/^Finished loading configuration/.test(msg) || /directory change notification/i.test(msg)) {
      inOurs = false;
      continue;
    }
    if (level !== 'TRACE') engineErrors.push(`${level}: ${msg}`);
    else if (inOurs) ourFileTrace.push(msg);
  }
  return {
    loadedFiles,
    ourFileLoaded: loadedFiles.some((f) => path.resolve(f).toLowerCase() === ours),
    ourFileTrace,
    engineErrors,
  };
}

export interface BenchmarkDevice {
  guid: string;
  name: string;
  adapter: string;
}

/** Run Benchmark.exe on an impulse. Fixed arguments; device strings come from the registry. */
export async function runBenchmark(opts: {
  benchmarkExe: string;
  workDir: string;
  device: BenchmarkDevice | null;
}): Promise<{ output: string; wav: DecodedWav }> {
  try {
    await fs.access(opts.benchmarkExe);
  } catch {
    throw new AppError('NOT_INSTALLED', `Equalizer APO's Benchmark.exe was not found at ${opts.benchmarkExe}.`);
  }
  const dir = path.join(opts.workDir, `measure-${randomBytes(6).toString('hex')}`);
  await fs.mkdir(dir, { recursive: true });
  const input = path.join(dir, 'impulse.wav');
  const output = path.join(dir, 'response.wav');
  try {
    await fs.writeFile(input, makeImpulseWav());
    const args = ['-i', input, '-o', output, '--nopause', '-v'];
    if (opts.device) {
      args.push('--guid', opts.device.guid, '--connectionname', opts.device.name);
      if (opts.device.adapter) args.push('--devicename', opts.device.adapter);
    }
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.benchmarkExe, args, { windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => {
        if (err) reject(new AppError('IO_ERROR', `Benchmark.exe failed: ${String(errOut || err.message).trim().slice(0, 500)}`));
        else resolve(String(out) + String(errOut ?? ''));
      });
    });
    const wav = parseWav(await fs.readFile(output));
    return { output: stdout, wav };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
