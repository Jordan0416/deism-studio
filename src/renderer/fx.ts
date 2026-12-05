/**
 * Visual effects: canvas backgrounds and the opening animation.
 *
 * Design rules: fine lines and dots in near-white at low opacity, the accent
 * colour used sparingly, slow motion, no glowing blobs. Performance: 24 fps cap
 * (8 fps when unfocused), paused when hidden, single still frame when reduced
 * motion is on.
 */
import type { BackgroundStyle } from '../shared/types';

type RGB = [number, number, number];

function cssRgb(name: string, fallback: RGB): RGB {
  const v = getComputedStyle(document.body).getPropertyValue(name).trim().split(/\s+/).map(Number);
  return v.length === 3 && v.every((n) => Number.isFinite(n)) ? (v as RGB) : fallback;
}
const rgba = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const INK: RGB = [226, 232, 242];

// ----- smooth value noise (3D: x, y, time) -------------------------------------
const PERM = new Uint8Array(512);
{
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = 1337;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j]!, p[i]!];
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]!;
}
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function hash(x: number, y: number, z: number): number {
  return PERM[(PERM[(PERM[x & 255]! + y) & 255]! + z) & 255]! / 255;
}
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);
  const c = (dx: number, dy: number, dz: number) => hash(xi + dx, yi + dy, zi + dz);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}
const fbm = (x: number, y: number, z: number) => noise3(x, y, z) * 0.65 + noise3(x * 2.1, y * 2.1, z * 1.3) * 0.35;

export interface BackgroundControl {
  setStyle(s: BackgroundStyle): void;
  setReduced(r: boolean): void;
  refreshColors(): void;
}

export function startBackground(canvas: HTMLCanvasElement, style: BackgroundStyle, reduced: boolean): BackgroundControl {
  const ctx = canvas.getContext('2d')!;
  let current = style;
  let still = reduced;
  let w = 0;
  let h = 0;
  let accent: RGB = [94, 225, 255];
  let last = 0;
  let raf = 0;
  let focused = document.hasFocus();
  let grain: HTMLCanvasElement | null = null;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    grain = null;
    draw(performance.now());
  };

  function vignette() {
    const g = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.2, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  /** Topographic contour lines (marching squares over drifting noise). */
  function topo(t: number) {
    const cell = 16;
    const cols = Math.ceil(w / cell) + 1;
    const rows = Math.ceil(h / cell) + 1;
    const z = t * 0.000045;
    const f = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) f[j * cols + i] = fbm(i * 0.055, j * 0.055, z);
    const levels = [0.3, 0.36, 0.42, 0.48, 0.54, 0.6, 0.66, 0.72];
    levels.forEach((lv, li) => {
      ctx.beginPath();
      for (let j = 0; j < rows - 1; j++) {
        for (let i = 0; i < cols - 1; i++) {
          const a = f[j * cols + i]!, b = f[j * cols + i + 1]!, c = f[(j + 1) * cols + i + 1]!, d = f[(j + 1) * cols + i]!;
          const k = (a > lv ? 8 : 0) | (b > lv ? 4 : 0) | (c > lv ? 2 : 0) | (d > lv ? 1 : 0);
          if (k === 0 || k === 15) continue;
          const x = i * cell, y = j * cell;
          const top: [number, number] = [x + ((lv - a) / (b - a)) * cell, y];
          const right: [number, number] = [x + cell, y + ((lv - b) / (c - b)) * cell];
          const bottom: [number, number] = [x + ((lv - d) / (c - d)) * cell, y + cell];
          const left: [number, number] = [x, y + ((lv - a) / (d - a)) * cell];
          const seg = (p: [number, number], q: [number, number]) => {
            ctx.moveTo(p[0], p[1]);
            ctx.lineTo(q[0], q[1]);
          };
          switch (k) {
            case 1: case 14: seg(left, bottom); break;
            case 2: case 13: seg(bottom, right); break;
            case 3: case 12: seg(left, right); break;
            case 4: case 11: seg(top, right); break;
            case 6: case 9: seg(top, bottom); break;
            case 7: case 8: seg(left, top); break;
            case 5: seg(left, top); seg(bottom, right); break;
            case 10: seg(top, right); seg(left, bottom); break;
          }
        }
      }
      const isAccent = li === 5;
      ctx.strokeStyle = isAccent ? rgba(accent, 0.28) : rgba(INK, li % 2 ? 0.045 : 0.075);
      ctx.lineWidth = isAccent ? 1.1 : 1;
      ctx.stroke();
    });
  }

  /** Dot matrix whose dots breathe with slow noise. */
  function dots(t: number) {
    const gap = 22;
    const z = t * 0.00012;
    for (let y = gap / 2; y < h; y += gap) {
      for (let x = gap / 2; x < w; x += gap) {
        const n = fbm(x * 0.006, y * 0.006, z);
        const r = 0.35 + Math.pow(n, 2.2) * 2.4;
        const hot = n > 0.74;
        ctx.fillStyle = hot ? rgba(accent, 0.55) : rgba(INK, 0.05 + n * 0.12);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /** Stacked ridgelines, front lines occluding the ones behind. */
  function ridges(t: number) {
    const lines = 26;
    const top = h * 0.3;
    const span = h * 0.62;
    const z = t * 0.00009;
    const bg = getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#07090d';
    for (let i = 0; i < lines; i++) {
      const base = top + (i / (lines - 1)) * span;
      ctx.beginPath();
      ctx.moveTo(0, base);
      for (let x = 0; x <= w; x += 6) {
        const u = x / w;
        const env = Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, (u - 0.18) / 0.64))), 2.2);
        const n = fbm(x * 0.0065, i * 0.33, z);
        ctx.lineTo(x, base - Math.max(0, n - 0.32) * env * h * 0.16);
      }
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStyle = bg;
      ctx.fill();
      // Fade the flat ends so lines never read as hard UI rules.
      const a = 0.05 + (i / lines) * 0.07;
      const gr = ctx.createLinearGradient(0, 0, w, 0);
      const col = i === 13 ? accent : INK;
      const peak = i === 13 ? 0.3 : a;
      gr.addColorStop(0, rgba(col, 0));
      gr.addColorStop(0.22, rgba(col, peak));
      gr.addColorStop(0.78, rgba(col, peak));
      gr.addColorStop(1, rgba(col, 0));
      ctx.strokeStyle = gr;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  /** Still film grain + soft vignette (generated once per size). */
  function grainy() {
    if (!grain) {
      grain = document.createElement('canvas');
      grain.width = 256;
      grain.height = 256;
      const g = grain.getContext('2d')!;
      const img = g.createImageData(256, 256);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = 128 + (Math.random() - 0.5) * 255;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 14;
      }
      g.putImageData(img, 0, 0);
    }
    const lg = ctx.createLinearGradient(0, 0, w, h);
    lg.addColorStop(0, rgba(accent, 0.05));
    lg.addColorStop(0.5, 'rgba(0,0,0,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = ctx.createPattern(grain, 'repeat')!;
    ctx.fillRect(0, 0, w, h);
  }

  function draw(t: number) {
    ctx.clearRect(0, 0, w, h);
    if (current === 'topo') topo(still ? 30000 : t);
    else if (current === 'dots') dots(still ? 30000 : t);
    else if (current === 'ridges') ridges(still ? 30000 : t);
    else if (current === 'grain') grainy();
    vignette();
  }

  const animated = () => !still && (current === 'topo' || current === 'dots' || current === 'ridges');

  function loop(t: number) {
    raf = requestAnimationFrame(loop);
    if (document.hidden) return;
    if (t - last < (focused ? 1000 / 24 : 1000 / 8)) return;
    draw(t);
    last = t;
  }

  const restart = () => {
    cancelAnimationFrame(raf);
    last = 0;
    draw(performance.now());
    if (animated()) raf = requestAnimationFrame(loop);
  };

  window.addEventListener('focus', () => (focused = true));
  window.addEventListener('blur', () => (focused = false));
  new ResizeObserver(resize).observe(canvas);
  const ctl: BackgroundControl = {
    setStyle(s) {
      if (s === current) return;
      current = s;
      canvas.classList.remove('bg-in');
      void canvas.offsetWidth;
      canvas.classList.add('bg-in');
      restart();
    },
    setReduced(r) {
      if (r === still) return;
      still = r;
      restart();
    },
    refreshColors() {
      accent = cssRgb('--accent-rgb', accent);
      if (!animated()) draw(performance.now());
    },
  };
  accent = cssRgb('--accent-rgb', accent);
  resize();
  restart();
  return ctl;
}

// ----- opening animation ---------------------------------------------------------

const ease = {
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2),
};
const seg = (t: number, a: number, b: number) => Math.min(1, Math.max(0, (t - a) / (b - a)));

/** The shape the hairline bends into: a gentle EQ response (low cut, presence lift, air). */
function eqShape(u: number): number {
  return -0.55 * Math.exp(-Math.pow((u - 0.04) / 0.09, 2)) + 0.85 * Math.exp(-Math.pow((u - 0.6) / 0.13, 2)) + 0.32 * Math.exp(-Math.pow((u - 0.86) / 0.07, 2)) - 0.12 * Math.exp(-Math.pow((u - 0.3) / 0.1, 2));
}

/**
 * "Signal": a hairline draws out, bends into an EQ curve with a playhead
 * running along it, resolves into the logo mark, the wordmark wipes in, then
 * the intro lifts away. Click or any key skips. With waitForKey, it ends on a
 * "press any key to enter" title screen. Resolves when finished.
 */
export function playIntro(host: HTMLElement, enabled: boolean, opts: { waitForKey?: boolean } = {}): Promise<void> {
  if (!enabled) {
    host.remove();
    return Promise.resolve();
  }
  host.hidden = false;
  const canvas = host.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  const accent = cssRgb('--accent-rgb', [94, 225, 255]);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = host.clientWidth;
  const H = host.clientHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cx = W / 2;
  const cy = H / 2 - 28;
  const L = Math.min(W * 0.36, 420);
  const amp = 64;
  const start = performance.now();
  let raf = 0;

  const frame = (now: number) => {
    const t = now - start;
    ctx.clearRect(0, 0, W, H);
    // 1) hairline draws out from the centre
    const draw = ease.outCubic(seg(t, 120, 620));
    // 2) bends into the EQ curve, left to right
    const curveFade = 1 - ease.inOutCubic(seg(t, 1250, 1600));
    if (draw > 0 && curveFade > 0) {
      ctx.beginPath();
      const half = L * draw;
      for (let x = -half; x <= half; x += 2) {
        const u = (x + L) / (2 * L);
        const k = ease.outBack(seg(t, 620 + u * 260, 1020 + u * 260));
        const y = cy - eqShape(u) * amp * k;
        if (x === -half) ctx.moveTo(cx + x, y);
        else ctx.lineTo(cx + x, y);
      }
      ctx.strokeStyle = rgba(INK, 0.92 * curveFade);
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
      // baseline ticks (like an analyser's frequency axis)
      const ticks = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];
      for (const u of ticks) {
        const a = seg(t, 500 + u * 300, 800 + u * 300) * curveFade * 0.35;
        ctx.fillStyle = rgba(INK, a);
        ctx.fillRect(cx - L + u * 2 * L, cy + amp + 12, 1, 6);
      }
      // 3) playhead running along the curve
      const p = seg(t, 760, 1380);
      if (p > 0 && p < 1) {
        const u = p;
        const x = cx - L + u * 2 * L;
        const k = ease.outBack(seg(t, 620 + u * 260, 1020 + u * 260));
        const y = cy - eqShape(u) * amp * k;
        ctx.fillStyle = rgba(accent, 0.9 * curveFade);
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = rgba(accent, 0.25 * curveFade);
        ctx.beginPath();
        ctx.moveTo(x, cy - amp - 18);
        ctx.lineTo(x, cy + amp + 18);
        ctx.stroke();
      }
    }
    // 4) logo mark: the tile traces, then the "D" draws itself and the wave runs through it
    const box = 74;
    const trace = ease.inOutCubic(seg(t, 1300, 1800));
    if (trace > 0) {
      const r = 22;
      const x0 = cx - box / 2;
      const y0 = cy - box / 2;
      const per = 4 * (box - 2 * r) + 2 * Math.PI * r;
      ctx.save();
      ctx.setLineDash([per * trace, per]);
      ctx.strokeStyle = rgba(INK, 0.55);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x0, y0, box, box, r);
      ctx.stroke();
      ctx.restore();
      // Grid units (32x32 SVG mark) -> pixels.
      const k = box / 30;
      const gx = (v: number) => x0 + (v - 1) * k;
      const gy = (v: number) => y0 + (v - 1) * k;
      const grad = ctx.createLinearGradient(gx(8), gy(6), gx(24), gy(26));
      grad.addColorStop(0, 'rgb(79, 216, 255)');
      grad.addColorStop(1, 'rgb(154, 125, 255)');
      const dLen = (16 + 4.5 + Math.PI * 8 + 4.5) * k;
      const dp = ease.inOutCubic(seg(t, 1450, 2050));
      if (dp > 0) {
        ctx.save();
        ctx.setLineDash([dLen * dp, dLen]);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 3.1 * k;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = 'rgba(110, 170, 255, 0.55)';
        ctx.shadowBlur = 18 * dp;
        ctx.beginPath();
        ctx.moveTo(gx(10), gy(24));
        ctx.lineTo(gx(10), gy(8));
        ctx.lineTo(gx(14.5), gy(8));
        ctx.arc(gx(14.5), gy(16), 8 * k, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(gx(10), gy(24));
        ctx.stroke();
        ctx.restore();
      }
      const wp = ease.outCubic(seg(t, 1850, 2350));
      if (wp > 0) {
        ctx.save();
        const wg = ctx.createLinearGradient(gx(13), 0, gx(20.2), 0);
        wg.addColorStop(0, 'rgb(63, 224, 176)');
        wg.addColorStop(1, 'rgb(79, 216, 255)');
        ctx.strokeStyle = wg;
        ctx.lineWidth = 2.1 * k;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const end = 13 + 7.2 * wp;
        for (let v = 13; v <= end + 0.001; v += 0.15) {
          const y = 16 - 2.4 * Math.sin((Math.PI * (v - 13)) / 3.6);
          if (v === 13) ctx.moveTo(gx(v), gy(y));
          else ctx.lineTo(gx(v), gy(y));
        }
        ctx.stroke();
        ctx.restore();
      }
    }    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  host.classList.add('play');

  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      host.classList.add('out');
      window.removeEventListener('keydown', finish);
      window.removeEventListener('mousedown', finish);
      window.setTimeout(() => {
        cancelAnimationFrame(raf);
        host.remove();
        resolve();
      }, 560);
    };
    host.addEventListener('click', finish, { once: true });
    window.addEventListener('keydown', finish);
    window.addEventListener('mousedown', finish, { once: true });
    if (opts.waitForKey) {
      // Title screen: wait for any key or click.
      const press = document.createElement('div');
      press.className = 'intro-press';
      press.textContent = 'Press any key to enter';
      host.append(press);
      window.setTimeout(() => !done && press.classList.add('show'), 2600);
    } else {
      window.setTimeout(finish, 3400); // a beat to read the finished wordmark
    }
  });
}
