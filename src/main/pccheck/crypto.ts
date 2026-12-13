/**
 * PC check reports are encrypted to the owner's key, so neither the relay
 * nor GitHub can read them. Works with what Windows PowerShell 5.1 has:
 * P-256 ECDH (CNG, K = SHA-256 of the shared secret), then AES-256-CBC with
 * HMAC-SHA256 over everything before the tag (encrypt-then-MAC).
 *
 * Envelope: "DSPC1" | ephemeral public key (65, 0x04|X|Y) | IV (16) | ciphertext | MAC (32)
 * The plaintext is gzip(JSON).
 */
import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAGIC = Buffer.from('DSPC1', 'ascii');
const MAX_PLAIN = 40 * 1024 * 1024;

export interface OwnerKeys {
  /** P-256 private key (32 bytes, base64). */
  priv: string;
  /** Uncompressed public key (65 bytes, base64url) — goes in the link. */
  pub: string;
}

export const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export function makeOwnerKeys(): OwnerKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { priv: ecdh.getPrivateKey().toString('base64'), pub: b64url(ecdh.getPublicKey()) };
}

function keys(shared: Buffer) {
  const k = createHash('sha256').update(shared).digest();
  return {
    enc: createHmac('sha256', k).update('enc').digest(),
    mac: createHmac('sha256', k).update('mac').digest(),
  };
}

/** Encrypt (the checker does this in PowerShell; Node's copy is for tests). */
export function sealReport(json: string, ownerPub: string): Buffer {
  const eph = createECDH('prime256v1');
  eph.generateKeys();
  const { enc, mac } = keys(eph.computeSecret(fromB64url(ownerPub)));
  const iv = randomBytes(16);
  const c = createCipheriv('aes-256-cbc', enc, iv);
  const body = Buffer.concat([MAGIC, eph.getPublicKey(), iv, c.update(gzipSync(Buffer.from(json, 'utf8'))), c.final()]);
  return Buffer.concat([body, createHmac('sha256', mac).update(body).digest()]);
}

/** Decrypt a report; throws on anything that isn't one sealed to these keys. */
export function openReport(data: Buffer, owner: OwnerKeys): string {
  if (data.length < 5 + 65 + 16 + 16 + 32 || !data.subarray(0, 5).equals(MAGIC)) throw new Error('This isn\'t a Deism PC check report.');
  const ephPub = data.subarray(5, 70);
  const iv = data.subarray(70, 86);
  const body = data.subarray(0, data.length - 32);
  const tag = data.subarray(data.length - 32);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(owner.priv, 'base64'));
  let shared: Buffer;
  try { shared = ecdh.computeSecret(ephPub); } catch { throw new Error('The report\'s key is damaged.'); }
  const { enc, mac } = keys(shared);
  const want = createHmac('sha256', mac).update(body).digest();
  if (!timingSafeEqual(want, tag)) throw new Error('This report wasn\'t made for your key, or it was changed on the way.');
  const d = createDecipheriv('aes-256-cbc', enc, iv);
  const zipped = Buffer.concat([d.update(data.subarray(86, data.length - 32)), d.final()]);
  return gunzipSync(zipped, { maxOutputLength: MAX_PLAIN }).toString('utf8');
}

/** Check id: 16 random hex + 16 hex tag (HMAC with the owner secret), so the relay can refuse made-up ids. */
export function makeCheckId(secret: string): string {
  const r = randomBytes(8).toString('hex');
  return r + checkTag(secret, r);
}
export const checkTag = (secret: string, rand: string) => createHmac('sha256', secret).update(rand).digest('hex').slice(0, 16);
export const validCheckId = (secret: string, id: string) =>
  /^[0-9a-f]{32}$/.test(id) && timingSafeEqual(Buffer.from(checkTag(secret, id.slice(0, 16))), Buffer.from(id.slice(16)));
