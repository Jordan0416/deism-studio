/**
 * Pure EQ model: constants, clamping/validation, headroom, Equalizer APO
 * serialization and frequency-response math. No Node or DOM dependencies,
 * so it is shared by the main process, the renderer and the tests.
 */

export const BAND_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const BAND_COUNT = BAND_FREQUENCIES.length;

export const GAIN_MIN = -20;
export const GAIN_MAX = 20;
export const GAIN_STEP = 0.5;

export const PREAMP_MIN = -30;
export const PREAMP_MAX = 20;

export const HPF_MIN = 10;
export const HPF_MAX = 250;
export const HPF_DEFAULT = 25;

/** Effective preamp is clamped to this range when written to APO. */
export const EFFECTIVE_PREAMP_MIN = -50;

export interface HighPass {
  enabled: boolean;
  frequency: number;
}

/** The adjustable sound settings that a preset stores. */
export interface EqCurve {
  preamp: number;
  bands: number[];
  highPass: HighPass;
}

export function flatCurve(): EqCurve {
  return {
    preamp: 0,
    bands: BAND_FREQUENCIES.map(() => 0),
    highPass: { enabled: false, frequency: HPF_DEFAULT },
  };
}

export function cloneCurve(c: EqCurve): EqCurve {
  return { preamp: c.preamp, bands: [...c.bands], highPass: { ...c.highPass } };
}

export function curvesEqual(a: EqCurve, b: EqCurve): boolean {
  return (
    a.preamp === b.preamp &&
    a.highPass.enabled === b.highPass.enabled &&
    a.highPass.frequency === b.highPass.frequency &&
    a.bands.length === b.bands.length &&
    a.bands.every((v, i) => v === b.bands[i])
  );
}

/** Round to one decimal place and normalise negative zero. */
export function round1(n: number): number {
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Accept only real finite numbers. Strings, booleans, null, NaN and
 * Infinity are rejected rather than coerced.
 */
export function requireFiniteNumber(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new ValidationError(`${field} must be a finite number`);
  }
  return v;
}

/**
 * Validate an untrusted value as an EqCurve. Structure and types are strict
 * (wrong types are rejected); finite numbers outside the allowed range are
 * clamped and rounded to 0.1 dB / 1 Hz.
 */
export function parseCurve(input: unknown, field = 'curve'): EqCurve {
  if (!isPlainObject(input)) throw new ValidationError(`${field} must be an object`);
  const preamp = round1(clamp(requireFiniteNumber(input.preamp, `${field}.preamp`), PREAMP_MIN, PREAMP_MAX));

  const bandsRaw = input.bands;
  if (!Array.isArray(bandsRaw) || bandsRaw.length !== BAND_COUNT) {
    throw new ValidationError(`${field}.bands must be an array of exactly ${BAND_COUNT} numbers`);
  }
  const bands = bandsRaw.map((b, i) =>
    round1(clamp(requireFiniteNumber(b, `${field}.bands[${i}]`), GAIN_MIN, GAIN_MAX)),
  );

  const hpRaw = input.highPass;
  if (!isPlainObject(hpRaw)) throw new ValidationError(`${field}.highPass must be an object`);
  if (typeof hpRaw.enabled !== 'boolean') throw new ValidationError(`${field}.highPass.enabled must be a boolean`);
  const frequency = Math.round(
    clamp(requireFiniteNumber(hpRaw.frequency, `${field}.highPass.frequency`), HPF_MIN, HPF_MAX),
  );

  return { preamp, bands, highPass: { enabled: hpRaw.enabled, frequency } };
}

/** Largest boost in the combined EQ response (dB, never negative). */
export function requiredHeadroom(curve: EqCurve): number {
  // Equalizer APO's GraphicEQ interpolates between the band points, so the
  // peak of the curve equals the largest band gain. The 2nd-order
  // Butterworth high-pass (Q 0.707) has no resonant peak.
  const maxBand = Math.max(...curve.bands);
  return round1(Math.max(0, maxBand));
}

/**
 * The preamp actually written to Equalizer APO. With automatic headroom
 * on, positive EQ gain is offset by lowering the preamp by the same amount.
 * This is static gain compensation, NOT a limiter.
 */
export function effectivePreamp(curve: EqCurve, autoHeadroom: boolean): number {
  const comp = autoHeadroom ? requiredHeadroom(curve) : 0;
  return round1(clamp(curve.preamp - comp, EFFECTIVE_PREAMP_MIN, PREAMP_MAX));
}

/** Peak gain through our chain: effective preamp + largest boost. */
export function peakGain(curve: EqCurve, autoHeadroom: boolean): number {
  return round1(effectivePreamp(curve, autoHeadroom) + requiredHeadroom(curve));
}

export function formatDb(n: number): string {
  const r = round1(n);
  return r.toFixed(1);
}

export function formatFreq(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

/**
 * C0/C1 control characters plus the Unicode line and paragraph separators
 * (U+2028/U+2029). Built from char codes so the source stays plain ASCII.
 */
export const CONTROL_CHARS = new RegExp(
  `[\\x00-\\x1f\\x7f-\\x9f${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`,
  'g',
);

/**
 * Make text safe for a comment line in the generated file. The file is written one byte
 * per character (latin1), so anything above U+00FF would lose its high byte: U+010A would
 * become a real line break and let a name add filter lines. Keep plain ASCII only
 * (curly quotes and dashes become their plain forms, anything else "?").
 */
export function sanitizeCommentText(s: string): string {
  return s
    .replace(CONTROL_CHARS, ' ')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 80)
    .trim();
}

export const GENERATED_HEADER = '# Deism Studio generated file. Managed by Deism Studio - manual edits here will be overwritten.';
export const BYPASS_MARKER = '# BYPASSED: Deism Studio processing is off. No filters below.';

export interface SerializeOptions {
  autoHeadroom: boolean;
  bypass: boolean;
  presetName?: string | null;
  eol?: string;
}

/**
 * Serialize the curve to Equalizer APO configuration text. The output is
 * deterministic (no timestamps) so repeated applies are byte-identical.
 */
export function serializeApo(curve: EqCurve, opts: SerializeOptions): string {
  const eol = opts.eol ?? '\r\n';
  const lines: string[] = [GENERATED_HEADER];
  if (opts.bypass) {
    lines.push(BYPASS_MARKER);
    return lines.join(eol) + eol;
  }
  const name = opts.presetName ? sanitizeCommentText(opts.presetName) : '';
  if (name) lines.push(`# Preset: ${name}`);
  const comp = opts.autoHeadroom ? requiredHeadroom(curve) : 0;
  lines.push(
    `# Preamp ${formatDb(curve.preamp)} dB, automatic headroom ${formatDb(-comp)} dB (gain compensation only, not a limiter)`,
  );
  lines.push(`Preamp: ${formatDb(effectivePreamp(curve, opts.autoHeadroom))} dB`);
  if (curve.highPass.enabled) {
    lines.push(`Filter: ON HP Fc ${Math.round(curve.highPass.frequency)} Hz`);
  }
  const points = BAND_FREQUENCIES.map((f, i) => `${f} ${formatDb(curve.bands[i] ?? 0)}`).join('; ');
  lines.push(`GraphicEQ: ${points}`);
  return lines.join(eol) + eol;
}

/** True when generated text is a bypass file (contains no filters). */
export function isBypassContent(text: string): boolean {
  return text.includes(BYPASS_MARKER);
}

export function isGeneratedContent(text: string): boolean {
  return text.startsWith(GENERATED_HEADER);
}

/**
 * Magnitude response (dB) of our processing at frequency f, excluding
 * preamp. GraphicEQ: linear interpolation of dB over log-frequency, held
 * constant outside the band range (as Equalizer APO does). High-pass: RBJ
 * 2nd-order Butterworth evaluated at sampleRate.
 */
export function responseDb(f: number, curve: EqCurve, sampleRate = 48000): number {
  return graphicEqDb(f, curve.bands) + (curve.highPass.enabled ? highPassDb(f, curve.highPass.frequency, sampleRate) : 0);
}

export function graphicEqDb(f: number, bands: readonly number[]): number {
  const freqs: readonly number[] = BAND_FREQUENCIES;
  if (f <= freqs[0]!) return bands[0] ?? 0;
  const last = freqs.length - 1;
  if (f >= freqs[last]!) return bands[last] ?? 0;
  for (let i = 0; i < last; i++) {
    const f0 = freqs[i]!;
    const f1 = freqs[i + 1]!;
    if (f >= f0 && f <= f1) {
      const t = Math.log(f / f0) / Math.log(f1 / f0);
      return (bands[i] ?? 0) + t * ((bands[i + 1] ?? 0) - (bands[i] ?? 0));
    }
  }
  return 0;
}

export function highPassDb(f: number, fc: number, sampleRate = 48000): number {
  const q = Math.SQRT1_2;
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const cosw0 = Math.cos(w0);
  const b0 = (1 + cosw0) / 2;
  const b1 = -(1 + cosw0);
  const b2 = (1 + cosw0) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw0;
  const a2 = 1 - alpha;
  const w = (2 * Math.PI * f) / sampleRate;
  // |H(e^jw)|^2 evaluated via real/imag parts.
  const cr = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
  const ci = (c1: number, c2: number) => -(c1 * Math.sin(w) + c2 * Math.sin(2 * w));
  const nr = cr(b0, b1, b2);
  const ni = ci(b1, b2);
  const dr = cr(a0, a1, a2);
  const di = ci(a1, a2);
  const mag2 = (nr * nr + ni * ni) / (dr * dr + di * di);
  return 10 * Math.log10(Math.max(mag2, 1e-12));
}
