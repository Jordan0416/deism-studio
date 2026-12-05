/**
 * Access gate. Valid keys are listed only as SHA-256 hashes (keys/access-keys.json,
 * bundled at build time), so the repository and the app contain no usable
 * secret. Once a valid key is entered it is remembered, encrypted with
 * Windows DPAPI via Electron safeStorage (only this Windows user can read it).
 *
 * Honest limit: this is a client-side lock. It keeps casual users out; it is
 * not DRM and cannot stop someone who modifies the program itself.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { type AccessStatus, normalizeKey } from '../shared/access';

export interface KeyEntry {
  id: string;
  label: string;
  sha256: string;
}

export interface SecretBox {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

export function keyDigest(normalized: string): string {
  return createHash('sha256').update(`deism-studio-access-v1:${normalized}`).digest('hex');
}

/** Development-only key, accepted only by unpackaged (dev/test) builds. */
export const DEV_TEST_KEY = 'DS-TEST0-TEST0-TEST0-TEST0';

const MAX_FAILS = 5;
const LOCKOUT_MS = 30_000;

export class AccessManager {
  private unlockedEntry: KeyEntry | null = null;
  private fails = 0;
  private lockedUntil = 0;

  constructor(
    private readonly keys: KeyEntry[],
    private readonly file: string,
    private readonly box: SecretBox,
    private readonly allowDevKey: boolean,
  ) {}

  private match(normalized: string): KeyEntry | null {
    if (this.allowDevKey && normalized === DEV_TEST_KEY) return { id: 'dev', label: 'Development', sha256: '' };
    const d = keyDigest(normalized);
    return this.keys.find((k) => k.sha256 === d) ?? null;
  }

  get isUnlocked(): boolean {
    return this.unlockedEntry !== null;
  }

  status(): AccessStatus {
    return {
      unlocked: this.isUnlocked,
      keyLabel: this.unlockedEntry?.label ?? null,
      canRemember: this.box.isEncryptionAvailable(),
      retryAfter: Math.max(0, Math.ceil((this.lockedUntil - Date.now()) / 1000)),
    };
  }

  /** Restore a remembered key. A revoked or unreadable key simply stays locked. */
  async init(): Promise<AccessStatus> {
    try {
      const enc = await fs.readFile(this.file);
      if (this.box.isEncryptionAvailable()) {
        const n = normalizeKey(this.box.decryptString(enc));
        this.unlockedEntry = n ? this.match(n) : null;
      }
    } catch {
      this.unlockedEntry = null;
    }
    return this.status();
  }

  async unlock(input: unknown): Promise<{ ok: boolean; status: AccessStatus; message?: string }> {
    if (Date.now() < this.lockedUntil) {
      return { ok: false, status: this.status(), message: `Too many attempts. Try again in ${this.status().retryAfter} s.` };
    }
    const n = normalizeKey(input);
    const entry = n ? this.match(n) : null;
    if (!n || !entry) {
      this.fails++;
      if (this.fails >= MAX_FAILS) {
        this.fails = 0;
        this.lockedUntil = Date.now() + LOCKOUT_MS;
      }
      return { ok: false, status: this.status(), message: n ? 'That key is not valid.' : 'Keys look like DS-XXXXX-XXXXX-XXXXX-XXXXX.' };
    }
    this.fails = 0;
    this.unlockedEntry = entry;
    if (this.box.isEncryptionAvailable()) {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, this.box.encryptString(n));
    }
    return { ok: true, status: this.status() };
  }

  /** Forget the remembered key on this PC and lock again. */
  async forget(): Promise<AccessStatus> {
    this.unlockedEntry = null;
    await fs.rm(this.file, { force: true });
    return this.status();
  }
}
