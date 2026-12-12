/**
 * Share codes: a game's setup packed into a short text code that someone
 * else can paste to get the same settings. No server: the code *is* the data
 * (compressed JSON + a checksum). Codes come from strangers, so decoding
 * trusts nothing: size limits, a checksum, and every field validated.
 */
import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { ValidationError } from '../../shared/eq';
import type { SharedSetup } from '../../shared/gamelib';
import { vCpuPriority, vNvChange } from '../../shared/nvidia';
import { isExeName, parseDisplayColor } from '../../shared/system';
import type { PowerPlanChoice } from '../../shared/types';

const PREFIX = 'DSG1';
const MAX_CODE = 2000;
const MAX_JSON = 4096;

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const check = (payload: string) => createHash('sha256').update(payload).digest('hex').slice(0, 6);

export function encodeShare(s: SharedSetup): string {
  const nv = Object.fromEntries(Object.entries(s.nvidia).filter(([, v]) => v !== null && v !== undefined));
  const json = JSON.stringify({ v: 1, n: s.name, x: s.exes, nv, c: s.color, cpu: s.cpu, pp: s.powerPlan, eq: s.eqPresetId });
  const payload = b64url(deflateRawSync(Buffer.from(json, 'utf8'), { level: 9 }));
  return `${PREFIX}-${payload}-${check(payload)}`;
}

const PLANS: readonly PowerPlanChoice[] = ['unchanged', 'high', 'balanced'];

export function decodeShare(input: unknown): SharedSetup {
  if (typeof input !== 'string') throw new ValidationError('Paste a share code');
  const code = input.replace(/\s+/g, '');
  if (!code) throw new ValidationError('Paste a share code');
  if (code.length > MAX_CODE) throw new ValidationError('That code is too long to be a Deism Studio share code');
  const m = /^DSG1-([A-Za-z0-9_-]+)-([0-9a-f]{6})$/.exec(code);
  if (!m) throw new ValidationError('That isn\'t a Deism Studio share code (they start with "DSG1-")');
  if (check(m[1]!) !== m[2]) throw new ValidationError('That code is incomplete or mistyped (its check doesn\'t match). Copy it again.');
  let o: Record<string, unknown>;
  try {
    const json = inflateRawSync(fromB64url(m[1]!), { maxOutputLength: MAX_JSON }).toString('utf8');
    o = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new ValidationError('That code could not be read. Copy it again.');
  }
  if (typeof o !== 'object' || o === null || o.v !== 1) throw new ValidationError('That code is from a newer version of Deism Studio. Update the app.');
  const name = typeof o.n === 'string' ? o.n.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60) : '';
  if (!name) throw new ValidationError('The code has no game name');
  const exes = Array.isArray(o.x) ? o.x.filter(isExeName).slice(0, 12) as string[] : [];
  if (!exes.length) throw new ValidationError('The code has no game program');
  const color = o.c === null || o.c === undefined ? null : parseDisplayColor(o.c);
  const powerPlan = PLANS.includes(o.pp as PowerPlanChoice) ? (o.pp as PowerPlanChoice) : 'unchanged';
  const eqPresetId = typeof o.eq === 'string' && /^builtin:[a-z]{1,40}$/.test(o.eq) ? o.eq : null;
  return { name, exes, nvidia: vNvChange(o.nv ?? {}), color, cpu: vCpuPriority(o.cpu ?? null), powerPlan, eqPresetId };
}
