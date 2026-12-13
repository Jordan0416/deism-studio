/**
 * Picture check (opt-in: DEISM_E2E_REAL_ART=1). Runs the test-mode app with real game
 * pictures and site icons (DEISM_STUDIO_REAL_ART=1: downloads from Steam and the sites,
 * and reads icons from installed games; nothing on the PC is changed), adds every game
 * "Find my games" sees, and checks every picture on screen:
 *  - not cropped (object-fit: cover on a box of another shape),
 *  - not blown up past its real size (blurry),
 *  - not sticking out of its box.
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(__dirname, '.artifacts');
const PAGES = ['dashboard', 'audio', 'games', 'optimize', 'system', 'watch', 'browser', 'settings'];

/** Runs in the page. */
function pictureAudit(): string[] {
  const out: string[] = [];
  const page = document.querySelector('.page.active, dialog[open]') as HTMLElement | null;
  const scope = document.querySelector('dialog[open]') ?? page;
  if (!scope) return ['no active page'];
  for (const img of scope.querySelectorAll('img')) {
    const r = img.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || !img.complete || !img.naturalWidth) continue;
    const s = getComputedStyle(img);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
    const box = img.parentElement!;
    const b = box.getBoundingClientRect();
    const who = `${box.className || box.tagName} "${(box.closest('[data-profile-id], li, .svc, article, .startup-row, .mix-row, .link-card')?.textContent ?? '').trim().slice(0, 28)}"`;
    const nr = img.naturalWidth / img.naturalHeight;
    // The picture is drawn inside the padding.
    const cw = r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    const ch = r.height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
    const rr = cw / ch;
    if (s.objectFit === 'cover' && Math.abs(nr / rr - 1) > 0.04) out.push(`cropped: ${who} picture ${img.naturalWidth}x${img.naturalHeight} in ${Math.round(cw)}x${Math.round(ch)}`);
    if ((s.objectFit === 'fill' || s.objectFit === '') && Math.abs(nr / rr - 1) > 0.04) out.push(`stretched: ${who} picture ${img.naturalWidth}x${img.naturalHeight} in ${Math.round(r.width)}x${Math.round(r.height)}`);
    // Size the picture is actually drawn at (contain draws it smaller than the box).
    const fitW = Math.min(cw, ch * nr);
    const drawnW = s.objectFit === 'contain' ? fitW : s.objectFit === 'scale-down' ? Math.min(fitW, img.naturalWidth) : cw;
    const scale = (drawnW * devicePixelRatio) / img.naturalWidth;
    if (scale > 1.35) out.push(`blurry: ${who} picture ${img.naturalWidth}x${img.naturalHeight} drawn ${Math.round(drawnW)} px wide (x${scale.toFixed(1)})`);
    const clip = getComputedStyle(box).overflow !== 'visible';
    if (!clip && (r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1)) out.push(`outside its box: ${who}`);
  }
  return out;
}

test('every picture fits its box, sharp and uncropped', async () => {
  test.skip(process.env.DEISM_E2E_REAL_ART !== '1', 'opt-in: downloads real pictures (DEISM_E2E_REAL_ART=1)');
  test.setTimeout(420_000);
  const tmp = mkdtempSync(path.join(tmpdir(), 'deism-pics-'));
  mkdirSync(path.join(tmp, 'apo'), { recursive: true });
  writeFileSync(path.join(tmp, 'apo', 'config.txt'), 'Preamp: -6 dB\r\n');
  const { ELECTRON_RUN_AS_NODE: _d, ...base } = process.env;
  const app = await electron.launch({
    args: [ROOT],
    env: { ...base, DEISM_STUDIO_APO_CONFIG_DIR: path.join(tmp, 'apo'), DEISM_STUDIO_USER_DATA: path.join(tmp, 'profile'), DEISM_STUDIO_REAL_ART: '1' } as Record<string, string>,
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
    mkdirSync(ART, { recursive: true });
    // Add every game this PC has.
    await page.locator('.nav-item[data-nav="games"]').click();
    await page.locator('#games-detect').click();
    await page.locator('#games-detected .detected-list').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(6000); // pictures arrive
    for (const [w, h] of [[1300, 880], [1000, 660]] as const) {
      await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setSize(s.w, s.h), { w, h });
      await page.waitForTimeout(500);
      for (const i of await page.evaluate(pictureAudit)) all.push(`${w} games (found list): ${i}`);
      await page.screenshot({ path: path.join(ART, `pics-found-${w}.png`) });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1300, 880));
    for (;;) {
      const add = page.locator('#games-detected button:text-is("Add")').first();
      if (!(await add.count())) break;
      await add.click();
      await page.locator('#dialog-ok').click();
      const no = page.locator('#rec-no');
      await no.waitFor({ timeout: 10_000 }).then(() => no.click(), () => undefined);
      await page.waitForTimeout(300);
    }
    await page.locator('#games-detected button:text-is("Close")').click();
    await page.waitForTimeout(8000);
    for (const [w, h] of [[1300, 880], [1000, 660]] as const) {
      await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setSize(s.w, s.h), { w, h });
      await page.waitForTimeout(600);
      for (const p of PAGES) {
        await page.locator(`.nav-item[data-nav="${p}"]`).click();
        await page.waitForTimeout(p === 'games' || p === 'watch' ? 5000 : 2500);
        // Every screenful of the page.
        for (let n = 0; n < 8; n++) {
          for (const i of await page.evaluate(pictureAudit)) all.push(`${w} ${p}: ${i}`);
          await page.screenshot({ path: path.join(ART, `pics-${p}-${w}${n ? `-${n}` : ''}.png`) });
          const more = await page.evaluate(() => {
            const c = document.getElementById('content')!;
            const before = c.scrollTop;
            c.scrollBy(0, c.clientHeight - 120);
            return c.scrollTop > before;
          });
          if (!more) break;
          await page.waitForTimeout(900);
        }
        await page.evaluate(() => document.getElementById('content')!.scrollTo(0, 0));
      }
    }
    // The game's Settings dialog: header picture, then the Profile tab's picture.
    await page.locator('.nav-item[data-nav="games"]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1300, 880));
    await page.waitForTimeout(500);
    await page.locator('#games-list .profile').first().getByRole('button', { name: 'Settings…' }).click();
    await page.waitForTimeout(2000);
    for (const i of await page.evaluate(pictureAudit)) all.push(`game settings: ${i}`);
    await page.screenshot({ path: path.join(ART, 'pics-game-settings.png') });
    await page.locator('#gs-tab-profile').click();
    await page.waitForTimeout(800);
    for (const i of await page.evaluate(pictureAudit)) all.push(`game settings (profile): ${i}`);
    await page.screenshot({ path: path.join(ART, 'pics-game-settings-profile.png') });
    await page.keyboard.press('Escape');  } finally {
    await app.close().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
  }
  const found = [...new Set(all)];
  console.log(found.length ? `[pictures]\n${found.join('\n')}` : '[pictures] no problems');
  expect(found).toEqual([]);
});
