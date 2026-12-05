import { describe, expect, it } from 'vitest';
import {
  BLOCK_BEGIN,
  BLOCK_END,
  ConfigConflictError,
  INCLUDE_LINE,
  analyzeConfig,
  buildBlock,
  inspectConfig,
  insertBlock,
  lineDiff,
  removeBlock,
} from '../src/shared/config-block';
import { ODD_CONFIG, STOCK_CONFIG } from './helpers';

const bin = (b: Buffer) => b.toString('latin1');
const back = (s: string) => Buffer.from(s, 'latin1');

const variants: [string, Buffer][] = [
  ['stock CRLF without trailing newline', STOCK_CONFIG],
  ['BOM + LF + non-UTF-8 bytes + trailing newline', ODD_CONFIG],
  ['empty file', Buffer.alloc(0)],
  ['LF without trailing newline', Buffer.from('Preamp: -2 dB\nInclude: a.txt', 'latin1')],
  ['mixed endings', Buffer.from('A: 1\r\nB: 2\nC: 3\r\n', 'latin1')],
];

describe('inserting the managed block', () => {
  it('appends exactly one block and leaves every original byte in place', () => {
    for (const [, original] of variants) {
      const r = insertBlock(bin(original));
      expect(r.changed).toBe(true);
      const out = back(r.text);
      expect(out.subarray(0, original.length).equals(original)).toBe(true);
      expect(analyzeConfig(r.text).state).toBe('present');
      expect(r.text.split(INCLUDE_LINE).length - 1).toBe(1);
    }
  });

  it('terminates an unterminated last line with the file\'s own line ending', () => {
    const r = insertBlock(bin(STOCK_CONFIG));
    expect(r.addedSeparator).toBe(true);
    expect(r.text).toBe(bin(STOCK_CONFIG) + '\r\n' + buildBlock('\r\n'));
    const lf = insertBlock('Preamp: 1 dB\n');
    expect(lf.addedSeparator).toBe(false);
    expect(lf.text).toBe('Preamp: 1 dB\n' + buildBlock('\n'));
  });

  it('is idempotent: inserting again changes nothing', () => {
    for (const [, original] of variants) {
      const once = insertBlock(bin(original)).text;
      const twice = insertBlock(once);
      expect(twice.changed).toBe(false);
      expect(twice.text).toBe(once);
    }
  });

  it('refuses UTF-16 and binary files', () => {
    expect(() => insertBlock('\xff\xfeP\x00r\x00')).toThrow(ConfigConflictError);
    expect(() => insertBlock('abc\x00def')).toThrow(ConfigConflictError);
  });
});

describe('removing the managed block', () => {
  it('restores the original bytes exactly', () => {
    for (const [, original] of variants) {
      const ins = insertBlock(bin(original));
      const rem = removeBlock(ins.text, ins.addedSeparator);
      expect(rem.changed).toBe(true);
      expect(back(rem.text).equals(original)).toBe(true);
    }
  });

  it('keeps edits the user made elsewhere after connecting', () => {
    const ins = insertBlock(bin(STOCK_CONFIG));
    const edited = 'Device: Speakers\r\n' + ins.text + 'Preamp: -1 dB\r\n';
    const rem = removeBlock(edited, ins.addedSeparator);
    expect(rem.text).toBe('Device: Speakers\r\n' + bin(STOCK_CONFIG) + '\r\n' + 'Preamp: -1 dB\r\n');
    expect(rem.text).not.toContain('Deism Studio');
  });

  it('is a no-op when the block is absent', () => {
    expect(removeBlock(bin(STOCK_CONFIG), true)).toEqual({ text: bin(STOCK_CONFIG), changed: false });
  });
});

describe('conflict detection', () => {
  const good = insertBlock(bin(STOCK_CONFIG)).text;
  const cases: [string, string][] = [
    ['an edited include line', good.replace(INCLUDE_LINE, 'Include: something-else.txt')],
    ['an extra line inside the block', good.replace(INCLUDE_LINE, `${INCLUDE_LINE}\r\nPreamp: 10 dB`)],
    ['a duplicated block', good + buildBlock('\r\n')],
    ['a missing end marker', good.replace(BLOCK_END, '')],
    ['a missing begin marker', good.replace(BLOCK_BEGIN, '')],
    ['an edited marker', good.replace(BLOCK_BEGIN, '# >>> Deism Studio managed block (edited) >>>')],
  ];
  it.each(cases)('flags %s and refuses to insert or remove', (_label, text) => {
    expect(analyzeConfig(text).state).toBe('conflict');
    expect(() => insertBlock(text)).toThrow(ConfigConflictError);
    expect(() => removeBlock(text, true)).toThrow(ConfigConflictError);
  });
});

describe('config inspection', () => {
  it('lists unrelated includes and warns about legacy deism.txt and device scoping', () => {
    const text = 'Include: example.txt\r\nInclude: deism.txt\r\nDevice: Headphones\r\n';
    const r = inspectConfig(insertBlock(text).text);
    expect(r.includes).toEqual(['example.txt', 'deism.txt']);
    expect(r.warnings.some((w) => w.includes('deism.txt'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('Device:'))).toBe(true);
  });

  it('produces a diff showing only the added block lines', () => {
    const before = bin(STOCK_CONFIG);
    const d = lineDiff(before, insertBlock(before).text);
    expect(d.filter((l) => l.kind === 'remove')).toHaveLength(0);
    expect(d.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(expect.arrayContaining([BLOCK_BEGIN, INCLUDE_LINE, BLOCK_END]));
  });
});
