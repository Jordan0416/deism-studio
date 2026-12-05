/**
 * Fans and temperatures via LibreHardwareMonitor's built-in web server
 * (Options > Remote Web Server, default http://127.0.0.1:8085). Deism Studio
 * installs no driver itself: LibreHardwareMonitor does the hardware access.
 *
 *  - GET /data.json                                  sensor tree
 *  - GET /Sensor?action=Set&id=<sensorId>&value=<%>  set a fan control
 *  - GET /Sensor?action=ResetToDefault&id=<sensorId> hand control back (auto)
 */
import { request } from 'node:http';
import type { FanSnapshot } from '../../shared/types';

interface Node {
  Text?: string;
  Value?: string;
  Type?: string;
  SensorId?: string;
  ImageURL?: string;
  Children?: Node[];
}

/** Parse "1,234 RPM", "1.234 RPM", "45.5 °C", "60,0 %" regardless of locale. */
export function numberFrom(v: string | undefined): number | null {
  if (!v) return null;
  const m = /-?[\d.,]+/.exec(v);
  if (!m) return null;
  let s = m[0];
  const lastSep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (lastSep >= 0) {
    const decimals = s.length - lastSep - 1;
    // "1,234" / "1.234" with exactly 3 trailing digits and an RPM unit is a thousands separator.
    const thousands = decimals === 3 && /rpm/i.test(v);
    const int = s.slice(0, lastSep).replace(/[.,]/g, '');
    s = thousands ? int + s.slice(lastSep + 1) : `${int}.${s.slice(lastSep + 1)}`;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Turn LibreHardwareMonitor's tree into fans (paired with their controls) and temperatures. */
export function parseLhm(root: Node): Omit<FanSnapshot, 'connected' | 'error' | 'source' | 'checkedAt'> {
  const fans: FanSnapshot['fans'] = [];
  const temps: FanSnapshot['temps'] = [];
  const controls = new Map<string, { id: string; percent: number | null }>();
  const walk = (n: Node, hardware: string, group: string, depth: number) => {
    const text = (n.Text ?? '').trim();
    const isSensor = typeof n.SensorId === 'string' && n.SensorId.startsWith('/');
    if (isSensor) {
      const kind = (n.Type ?? group).toLowerCase();
      const id = n.SensorId!;
      if (kind.startsWith('fan') || /rpm/i.test(n.Value ?? '')) fans.push({ id, name: text, hardware, rpm: numberFrom(n.Value), controlId: null, percent: null });
      else if (kind.startsWith('control')) controls.set(id, { id, percent: numberFrom(n.Value) });
      else if (kind.startsWith('temp') || /°c/i.test(n.Value ?? '')) temps.push({ id, name: text, hardware, celsius: numberFrom(n.Value) });
      return;
    }
    const nextHardware = depth >= 2 && n.ImageURL && !/(fan|temperature|control|load|clock|voltage|power|data|factor|level|throughput|smalldata)\.png$/i.test(n.ImageURL) ? text : hardware;
    for (const c of n.Children ?? []) walk(c, nextHardware, depth >= 2 ? text : group, depth + 1);
  };
  walk(root, '', '', 0);
  // Pair fan N with control N on the same chip: /lpc/nct6798d/fan/0 <-> /lpc/nct6798d/control/0
  for (const f of fans) {
    const ctl = controls.get(f.id.replace(/\/fan\/(\d+)$/, '/control/$1'));
    if (ctl) {
      f.controlId = ctl.id;
      f.percent = ctl.percent;
      controls.delete(ctl.id);
    }
  }
  // Controls without a readable fan (e.g. a pump) still get a row.
  for (const c of controls.values()) fans.push({ id: c.id, name: 'Fan control', hardware: '', rpm: null, controlId: c.id, percent: c.percent });
  return { fans, temps };
}

function get(path: string, port: number, timeoutMs = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => (res.statusCode && res.statusCode < 400 ? resolve(body) : reject(new Error(`LibreHardwareMonitor answered ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error('LibreHardwareMonitor did not answer')));
    req.on('error', reject);
    req.end();
  });
}

const SENSOR_ID = /^\/[A-Za-z0-9/_\-{}.]{1,120}$/;

export class FanController {
  constructor(private readonly port = 8085) {}

  async snapshot(): Promise<FanSnapshot> {
    try {
      const data = JSON.parse(await get('/data.json', this.port)) as Node;
      return { source: 'LibreHardwareMonitor', connected: true, error: null, checkedAt: new Date().toISOString(), ...parseLhm(data) };
    } catch (e) {
      return {
        source: null,
        connected: false,
        error: e instanceof Error && /ECONNREFUSED|did not answer/.test(e.message) ? 'LibreHardwareMonitor is not running with its web server on.' : e instanceof Error ? e.message : String(e),
        checkedAt: new Date().toISOString(),
        fans: [],
        temps: [],
      };
    }
  }

  /** Set a fan control to a percentage, or `null` to hand it back to automatic control. */
  async set(controlId: string, percent: number | null): Promise<void> {
    if (!SENSOR_ID.test(controlId) || !/\/control\/\d+$/.test(controlId)) throw new Error('Unknown fan control');
    const id = encodeURIComponent(controlId);
    if (percent === null) await get(`/Sensor?action=ResetToDefault&id=${id}`, this.port);
    else await get(`/Sensor?action=Set&id=${id}&value=${Math.round(Math.min(100, Math.max(0, percent)))}`, this.port);
  }
}

export const FAN_PRESETS: Record<string, number | null> = { quiet: 35, balanced: 55, performance: 85, auto: null };
