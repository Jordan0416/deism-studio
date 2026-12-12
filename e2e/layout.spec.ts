/**
 * Layout audit: on every page, at the default and the minimum window size,
 * no control may have clipped text, stick out of its card, or overlap
 * another control.
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PACKAGED_EXE = process.env.DEISM_E2E_EXE ? path.resolve(process.env.DEISM_E2E_EXE) : null;
const PAGES = ['dashboard', 'equalizer', 'presets', 'audio', 'games', 'optimize', 'security', 'network', 'system', 'watch', 'browser', 'guides', 'settings'];

/** Runs in the page. Returns human-readable problems. */
function audit(): string[] {
  const problems: string[] = [];
  const page = document.querySelector('.page.active') as HTMLElement | null;
  if (!page) return ['no active page'];
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
      if ((e as HTMLElement).hidden) return false;
      // Scrolled out of view inside a scrolling list (e.g. the startup list): not on screen.
      if (e !== el && e !== page && s.overflowY !== 'visible' && e.scrollHeight > e.clientHeight + 1) {
        const c = e.getBoundingClientRect();
        if (r.bottom <= c.top + 1 || r.top >= c.bottom - 1) return false;
      }
    }
    return true;
  };
  const name = (el: Element) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
  };
  const controls = [...page.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, .badge, .chip, .tag, .tab')].filter(visible);
  // 1) clipped text (unless the element deliberately ellipsizes)
  for (const el of controls) {
    const s = getComputedStyle(el);
    if (s.textOverflow === 'ellipsis' || el.matches('input, select, textarea')) continue;
    const he = el as HTMLElement;
    if (he.scrollWidth > he.clientWidth + 2 && s.overflow !== 'visible') problems.push(`clipped text: ${name(el)} (${he.scrollWidth} > ${he.clientWidth})`);
    // children with ellipsis are fine; check text spans inside buttons too
  }
  // 2) sticking out of its card
  for (const el of controls) {
    const box = el.parentElement?.closest('.card, .sec-tile, .strip, .fan-card, .widget, .sp-stat, .scan-opt, .clean-row, .prot-row, .startup-row, .link-card, .ai-panel, .browser-top');
    if (!box) continue;
    const a = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (a.left < b.left - 1 || a.right > b.right + 1) problems.push(`outside its card: ${name(el)} in ${name(box).slice(0, 40)}`);
  }
  // 3) overlapping controls
  const rects = controls.filter((el) => !el.matches('.badge, .chip, .tag') || true).map((el) => ({ el, r: el.getBoundingClientRect() }));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const A = rects[i]!;
      const B = rects[j]!;
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      // a <label> wrapping its own input, or an input inside a .switch row, is one control
      if (A.el.closest('label') && A.el.closest('label') === B.el.closest('label')) continue;
      const w = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
      const h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
      if (w > 2 && h > 2) problems.push(`overlap: ${name(A.el)} × ${name(B.el)} (${Math.round(w)}×${Math.round(h)})`);
    }
  }
  // 4) app chrome (sidebar, title bar) cut off by the window edge (the page itself scrolls)
  const chrome = [...document.querySelectorAll('.sidebar button, .sidebar label, .sidebar .status-pill, .titlebar button')].filter(visible);
  for (const el of chrome) {
    const r = el.getBoundingClientRect();
    const scroller = el.closest('.nav');
    const limit = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    if (!scroller && (r.bottom > innerHeight + 1 || r.right > innerWidth + 1)) problems.push(`cut off by the window: ${name(el)}`);
    if (scroller && r.left < limit.left - 1) problems.push(`cut off: ${name(el)}`);
  }
  return problems;
}

test('no clipped, overflowing or overlapping controls on any page', async () => {
  test.setTimeout(240_000);
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-layout-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  const app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: [] } : { args: [ROOT] }),
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile') } as Record<string, string>,
  });
  const all: string[] = [];
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.body.dataset.ready === 'true' || !document.getElementById('lock')!.hidden);
    if (await page.locator('#lock').isVisible()) {
      await page.locator('#lock-input').fill(process.env.DEISM_E2E_ACCESS_KEY ?? 'DS-TEST0-TEST0-TEST0-TEST0');
      await page.locator('#lock-submit').click();
    }
    await page.waitForSelector('body[data-ready="true"]');
    if (await page.locator('#onboard').isVisible()) {
      await page.locator('#onb-skip').click();
      await page.locator('#onboard').waitFor({ state: 'hidden' });
    }
    await page.waitForTimeout(2500); // let the welcome greeting finish
    mkdirSync(ART, { recursive: true });
    for (const [w, h] of [[1300, 880], [1000, 660]] as const) {
      await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setSize(s.w, s.h), { w, h });
      await page.waitForTimeout(400);
      for (const p of PAGES) {
        await page.locator(`.nav-item[data-nav="${p}"]`).click();
        await page.waitForTimeout(p === 'security' || p === 'optimize' ? 4000 : 1500);
        const issues = await page.evaluate(audit);
        for (const i of issues) all.push(`${w}x${h} ${p}: ${i}`);
        if (w === 1000) await page.screenshot({ path: path.join(ART, `layout-${p}-${w}.png`) });
      }
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(all.length ? `[layout]\n${all.join('\n')}` : '[layout] no problems');
  expect(all).toEqual([]);
});
