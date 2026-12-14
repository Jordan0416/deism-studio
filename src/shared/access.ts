/**
 * Access-key format: DS-XXXXX-XXXXX-XXXXX-XXXXX using Crockford base32
 * (no I, L, O, U), i.e. 20 symbols = 100 random bits. Input is forgiving:
 * case, spaces, dashes and look-alike characters are normalised.
 */
export const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const KEY_SYMBOLS = 20;

export function normalizeKey(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 100) return null;
  let s = input.toUpperCase().replace(/[\s\-_]/g, '');
  // "DS" is the prefix only when it is extra: a bare 20-symbol key may itself start with DS.
  if (s.length === KEY_SYMBOLS + 2 && s.startsWith('DS')) s = s.slice(2);
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== KEY_SYMBOLS || [...s].some((c) => !KEY_ALPHABET.includes(c))) return null;
  return `DS-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}`;
}

export interface AccessStatus {
  unlocked: boolean;
  /** Label of the key in use (e.g. "Owner"), never the key itself. */
  keyLabel: string | null;
  /** Windows can encrypt the remembered key for this user. */
  canRemember: boolean;
  /** Seconds until another attempt is allowed after repeated failures. */
  retryAfter: number;
  /** Automated test mode (no "press any key" wait). Set by the IPC layer. */
  testMode?: boolean;
}
