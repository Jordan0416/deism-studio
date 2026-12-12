import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDES, GUIDE_CATEGORIES, guideText, searchGuides } from '../src/shared/guides';

const html = readFileSync(join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');

describe('guides', () => {
  it('has many guides, unique ids, every topic used', () => {
    expect(GUIDES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length);
    for (const c of GUIDE_CATEGORIES) expect(GUIDES.some((g) => g.cat === c)).toBe(true);
    for (const g of GUIDES) {
      expect(g.steps.length).toBeGreaterThan(0);
      expect(g.title.length).toBeLessThan(90);
    }
  });

  it('"Do it in Deism Studio" links point at pages and sections that exist', () => {
    for (const g of GUIDES) {
      if (!g.app) continue;
      expect(html, `${g.id} page`).toContain(`data-page="${g.app.nav}"`);
      if (g.app.section) expect(html, `${g.id} section`).toContain(`id="${g.app.section}"`);
    }
  });

  it('copies as numbered plain text with the tip', () => {
    const g = GUIDES.find((x) => x.id === 'wifi-password')!;
    const text = guideText(g);
    expect(text.split('\n')[0]).toBe(g.title);
    expect(text).toContain('1. Press Windows + R');
    expect(text).toContain(`${g.steps.length}. `);
    expect(text).toMatch(/\n\nTip: /);
    expect(text).not.toMatch(/<[a-z]/i);
  });

  it('search needs every word, ignores case, and empty shows all', () => {
    expect(searchGuides('')).toHaveLength(GUIDES.length);
    expect(searchGuides('SCREENSHOT').map((g) => g.id)).toContain('screenshot');
    expect(searchGuides('144hz').map((g) => g.id)).toContain('refresh-rate');
    expect(searchGuides('no sound').map((g) => g.id)).toContain('no-sound');
    expect(searchGuides('wifi password').map((g) => g.id)).toEqual(['wifi-password']);
    expect(searchGuides('zzqqxx')).toHaveLength(0);
  });
});
