/**
 * Fan curves: a fan's speed follows a temperature (CPU, GPU, …) along points
 * you drag, like the BIOS's Smart Fan / Q-Fan but from Windows and per fan.
 * Pure: used by the main process (to drive fans) and the window (to draw).
 */

/** [temperature in °C, fan speed in %]. */
export type CurvePoint = [number, number];

export interface FanCurve {
  /** LibreHardwareMonitor temperature sensor the fan follows. */
  sensorId: string;
  /** 2 to 8 points, temperatures rising. */
  points: CurvePoint[];
}

export type CurvePreset = 'silent' | 'balanced' | 'performance';

export const CURVE_PRESETS: Readonly<Record<CurvePreset, readonly CurvePoint[]>> = Object.freeze({
  silent: [[30, 20], [50, 30], [65, 45], [75, 70], [85, 100]],
  balanced: [[30, 30], [50, 40], [65, 60], [75, 80], [85, 100]],
  performance: [[30, 45], [50, 60], [60, 80], [70, 100]],
});

export const CURVE_LIMITS = Object.freeze({ minTemp: 20, maxTemp: 100, minPoints: 2, maxPoints: 8 });

const SENSOR_ID = /^\/[A-Za-z0-9/_\-{}.]{1,120}$/;

/** A checked copy of a curve, or null if it isn't one. Points are sorted, clamped and spaced at least 1 °C apart. */
export function cleanCurve(v: unknown): FanCurve | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.sensorId !== 'string' || !SENSOR_ID.test(o.sensorId) || !/\/temperature\/\d+$/.test(o.sensorId)) return null;
  if (!Array.isArray(o.points) || o.points.length < CURVE_LIMITS.minPoints || o.points.length > CURVE_LIMITS.maxPoints) return null;
  const pts: CurvePoint[] = [];
  for (const p of o.points) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
    pts.push([Math.round(Math.min(CURVE_LIMITS.maxTemp, Math.max(CURVE_LIMITS.minTemp, p[0] as number))), Math.round(Math.min(100, Math.max(0, p[1] as number)))]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < pts.length; i++) if (pts[i]![0] <= pts[i - 1]![0]) return null;
  return { sensorId: o.sensorId, points: pts };
}

/** Speed for a temperature: straight lines between points, flat before the first and after the last. */
export function curvePercent(points: readonly CurvePoint[], tempC: number): number {
  if (!points.length) return 0;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (tempC <= first[0]) return first[1];
  if (tempC >= last[0]) return last[1];
  for (let i = 1; i < points.length; i++) {
    const [t1, p1] = points[i]!;
    if (tempC <= t1) {
      const [t0, p0] = points[i - 1]!;
      return Math.round(p0 + ((p1 - p0) * (tempC - t0)) / (t1 - t0));
    }
  }
  return last[1];
}

/**
 * The speed to send now. Speeding up follows the curve at once; slowing down
 * waits until the temperature has dropped `hysteresisC` below where the fan last
 * sped up, so fans don't pulse up and down around a point.
 */
export function curveStep(prev: { percent: number; tempC: number } | null, points: readonly CurvePoint[], tempC: number, hysteresisC = 3): { percent: number; tempC: number } {
  const want = curvePercent(points, tempC);
  if (!prev || want >= prev.percent) return { percent: want, tempC };
  if (tempC > prev.tempC - hysteresisC) return prev;
  return { percent: want, tempC };
}
