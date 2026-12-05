/**
 * Pure manipulation of Equalizer APO's config.txt.
 *
 * All functions operate on "binary strings" (Buffer decoded as latin1), so
 * every byte maps to exactly one char and unrelated bytes - BOMs, non-UTF-8
 * text, mixed line endings, missing trailing newline - round-trip exactly.
 * We only ever append one marker-delimited block and remove that block.
 */

export const OWNED_DIR_NAME = 'DeismStudio';
export const GENERATED_FILE_NAME = 'deism-studio.txt';
export const BLOCK_BEGIN = '# >>> Deism Studio managed block - do not edit between these markers >>>';
export const BLOCK_END = '# <<< Deism Studio managed block <<<';
export const INCLUDE_LINE = `Include: ${OWNED_DIR_NAME}\\${GENERATED_FILE_NAME}`;

export type Eol = '\r\n' | '\n';

export function detectEol(text: string): Eol {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  if (crlf === 0 && lf > 0) return '\n';
  return '\r\n';
}

export function buildBlock(eol: Eol): string {
  return `${BLOCK_BEGIN}${eol}${INCLUDE_LINE}${eol}${BLOCK_END}${eol}`;
}

export type EncodingProblem = 'utf16' | 'binary' | null;

export function detectEncodingProblem(text: string): EncodingProblem {
  if (text.startsWith('\xff\xfe') || text.startsWith('\xfe\xff')) return 'utf16';
  if (text.includes('\x00')) return 'binary';
  return null;
}

interface Line {
  start: number; // index of first char
  end: number; // index after line content (before EOL)
  next: number; // index after EOL
  text: string;
}

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const next = nl === -1 ? text.length : nl + 1;
    let end = nl === -1 ? text.length : nl;
    if (end > pos && text[end - 1] === '\r') end -= 1;
    lines.push({ start: pos, end, next, text: text.slice(pos, end) });
    pos = next;
  }
  return lines;
}

export type BlockAnalysis =
  | { state: 'absent' }
  | { state: 'present'; start: number; end: number }
  | { state: 'conflict'; reason: string };

/** Locate our managed block, distinguishing absent / intact / tampered. */
export function analyzeConfig(text: string): BlockAnalysis {
  const lines = splitLines(text);
  const begins: number[] = [];
  const ends: number[] = [];
  lines.forEach((l, i) => {
    const t = l.text.trim();
    if (t === BLOCK_BEGIN) begins.push(i);
    else if (t === BLOCK_END) ends.push(i);
    else if (t.startsWith('# >>> Deism Studio') || t.startsWith('# <<< Deism Studio')) {
      // A marker that has been edited - treat as a begin/end for conflict purposes.
      (t.startsWith('# >>>') ? begins : ends).push(i);
    }
  });
  if (begins.length === 0 && ends.length === 0) return { state: 'absent' };
  if (begins.length > 1 || ends.length > 1) {
    return { state: 'conflict', reason: 'config.txt contains more than one Deism Studio block' };
  }
  if (begins.length !== 1 || ends.length !== 1) {
    return { state: 'conflict', reason: 'config.txt contains an incomplete Deism Studio block (a marker is missing)' };
  }
  const b = begins[0]!;
  const e = ends[0]!;
  const bl = lines[b]!;
  const el = lines[e]!;
  if (bl.text !== BLOCK_BEGIN || el.text !== BLOCK_END) {
    return { state: 'conflict', reason: 'A Deism Studio block marker in config.txt was edited' };
  }
  if (e !== b + 2 || lines[b + 1]!.text !== INCLUDE_LINE) {
    return { state: 'conflict', reason: 'The Deism Studio block in config.txt was edited' };
  }
  return { state: 'present', start: bl.start, end: el.next };
}

export class ConfigConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigConflictError';
  }
}

export interface InsertResult {
  text: string;
  changed: boolean;
  /** True if we had to terminate an unterminated final line first. */
  addedSeparator: boolean;
}

/** Append our block. Idempotent: an intact existing block is left as-is. */
export function insertBlock(text: string): InsertResult {
  const enc = detectEncodingProblem(text);
  if (enc) throw new ConfigConflictError(unsupportedEncodingMessage(enc));
  const a = analyzeConfig(text);
  if (a.state === 'present') return { text, changed: false, addedSeparator: false };
  if (a.state === 'conflict') throw new ConfigConflictError(a.reason);
  const eol = detectEol(text);
  const addedSeparator = text.length > 0 && !text.endsWith('\n');
  const result = text + (addedSeparator ? eol : '') + buildBlock(eol);
  return { text: result, changed: true, addedSeparator };
}

export interface RemoveResult {
  text: string;
  changed: boolean;
}

/**
 * Remove our block and nothing else. If we added a separator newline when
 * connecting and the block is still the last thing in the file, that
 * separator is removed too so the original bytes are restored exactly.
 */
export function removeBlock(text: string, addedSeparator: boolean): RemoveResult {
  const a = analyzeConfig(text);
  if (a.state === 'absent') return { text, changed: false };
  if (a.state === 'conflict') throw new ConfigConflictError(a.reason);
  let start = a.start;
  const atEnd = a.end === text.length;
  if (addedSeparator && atEnd && start > 0) {
    if (text.slice(start - 2, start) === '\r\n') start -= 2;
    else if (text[start - 1] === '\n') start -= 1;
  }
  return { text: text.slice(0, start) + text.slice(a.end), changed: true };
}

export function unsupportedEncodingMessage(p: Exclude<EncodingProblem, null>): string {
  return p === 'utf16'
    ? 'config.txt is UTF-16 encoded. Deism Studio only edits ANSI/UTF-8 config files, so it will not modify it.'
    : 'config.txt contains binary (NUL) data. Deism Studio will not modify it.';
}

export interface ConfigInsights {
  includes: string[];
  warnings: string[];
}

/** Read-only observations shown in the connect preview. */
export function inspectConfig(text: string): ConfigInsights {
  const includes: string[] = [];
  const warnings: string[] = [];
  let scoped = false;
  for (const l of splitLines(text)) {
    const t = l.text.trim();
    if (t.startsWith('#')) continue;
    const inc = /^Include\s*:\s*(.+)$/i.exec(t);
    if (inc) {
      const target = inc[1]!.trim();
      if (t !== INCLUDE_LINE) includes.push(target);
      if (/(^|[\\/])deism\.txt$/i.test(target)) {
        warnings.push(
          `config.txt still includes "${target}" from the old Deism app. Deism Studio does not use or modify it; remove that line in Equalizer APO's Editor if the file no longer exists.`,
        );
      }
    }
    if (/^(Device|Channel|Stage)\s*:/i.test(t)) scoped = true;
  }
  if (scoped) {
    warnings.push(
      'config.txt uses Device:, Channel: or Stage: selections. Our block is appended at the end, so it inherits whatever selection is active there.',
    );
  }
  return { includes, warnings };
}

export type DiffLine = { kind: 'same' | 'add' | 'remove'; text: string };

/** Small line diff for previews (LCS; config files are tiny). */
export function lineDiff(before: string, after: string, maxLines = 4000): DiffLine[] {
  const split = (t: string) => {
    const lines = t.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  };
  const a = split(before);
  const b = split(after);
  if (a.length > maxLines || b.length > maxLines) {
    return [{ kind: 'same', text: `(file too large to preview: ${a.length} -> ${b.length} lines)` }];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'remove', text: a[i++]! });
    } else {
      out.push({ kind: 'add', text: b[j++]! });
    }
  }
  while (i < n) out.push({ kind: 'remove', text: a[i++]! });
  while (j < m) out.push({ kind: 'add', text: b[j++]! });
  return out;
}
