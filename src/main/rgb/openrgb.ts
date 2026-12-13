/**
 * Minimal OpenRGB SDK client (TCP 127.0.0.1:6742, protocol version 0).
 * OpenRGB must be running with its SDK server enabled. Supports listing
 * controllers with their zones, setting the LEDs of a controller (custom/direct
 * mode) and reading current colours so they can be restored.
 *
 * Packet header: "ORGB" | u32 device index | u32 packet id | u32 data size.
 */
import { Socket } from 'node:net';
import { deviceKey } from '../../shared/lighting';
import type { RgbDevice } from '../../shared/types';

export const PKT = {
  CONTROLLER_COUNT: 0,
  CONTROLLER_DATA: 1,
  PROTOCOL_VERSION: 40,
  SET_CLIENT_NAME: 50,
  UPDATE_LEDS: 1050,
  SET_CUSTOM_MODE: 1100,
} as const;

const DEVICE_TYPES = ['Motherboard', 'RAM', 'GPU', 'Cooler', 'LED strip', 'Keyboard', 'Mouse', 'Mouse mat', 'Headset', 'Headset stand', 'Gamepad', 'Light', 'Speaker', 'Virtual', 'Storage', 'Case', 'Microphone', 'Accessory', 'Keypad'];

export function header(device: number, id: number, size: number): Buffer {
  const h = Buffer.alloc(16);
  h.write('ORGB', 0, 'ascii');
  h.writeUInt32LE(device, 4);
  h.writeUInt32LE(id, 8);
  h.writeUInt32LE(size, 12);
  return h;
}

/** Parse a protocol-0 controller description; returns name, type, LED count and current colours. */
export interface ParsedController {
  name: string;
  type: string;
  serial: string;
  location: string;
  leds: number;
  zones: { name: string; leds: number }[];
  colors: [number, number, number][];
}

export function parseController(buf: Buffer): ParsedController {
  let p = 4; // skip data_size
  const u16 = () => { const v = buf.readUInt16LE(p); p += 2; return v; };
  const u32 = () => { const v = buf.readUInt32LE(p); p += 4; return v; };
  const i32 = () => { const v = buf.readInt32LE(p); p += 4; return v; };
  const str = () => { const len = u16(); const s = buf.toString('utf8', p, p + Math.max(0, len - 1)); p += len; return s; };
  const type = i32();
  const name = str();
  str(); str(); // description, version
  const serial = str();
  const location = str();
  const numModes = u16();
  i32(); // active mode
  for (let m = 0; m < numModes; m++) {
    str(); // name
    p += 4 * 8; // value, flags, speed_min, speed_max, colors_min, colors_max, speed, direction
    u32(); // color_mode
    const nc = u16();
    p += nc * 4;
  }
  const numZones = u16();
  const zones: { name: string; leds: number }[] = [];
  for (let z = 0; z < numZones; z++) {
    const zn = str();
    p += 4 * 3; // type, leds_min, leds_max
    zones.push({ name: zn, leds: u32() });
    const matrixLen = u16();
    p += matrixLen;
  }
  const numLeds = u16();
  for (let l = 0; l < numLeds; l++) {
    str();
    p += 4;
  }
  const numColors = u16();
  const colors: [number, number, number][] = [];
  for (let c = 0; c < numColors; c++) {
    colors.push([buf[p]!, buf[p + 1]!, buf[p + 2]!]);
    p += 4;
  }
  return { name, type: DEVICE_TYPES[type] ?? 'Device', serial, location, leds: numLeds, zones, colors };
}

export class OpenRgbClient {
  private sock: Socket | null = null;
  private buf = Buffer.alloc(0);
  private waiters: { id: number; resolve: (b: Buffer) => void; reject: (e: Error) => void }[] = [];
  serverVersion: number | null = null;

  constructor(private readonly host = '127.0.0.1', private readonly port = 6742) {}

  get connected(): boolean {
    return this.sock !== null && !this.sock.destroyed;
  }

  connect(timeoutMs = 2000): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = new Socket();
      const t = setTimeout(() => { s.destroy(); reject(new Error('OpenRGB did not answer. Start OpenRGB and enable its SDK server.')); }, timeoutMs);
      s.once('error', (e) => { clearTimeout(t); reject(new Error(`Cannot reach OpenRGB on port ${this.port}: ${(e as NodeJS.ErrnoException).code ?? e.message}`)); });
      s.connect(this.port, this.host, async () => {
        clearTimeout(t);
        this.sock = s;
        s.on('data', (d) => this.onData(Buffer.isBuffer(d) ? d : Buffer.from(d)));
        s.on('close', () => { this.sock = null; this.waiters.splice(0).forEach((w) => w.reject(new Error('OpenRGB connection closed'))); });
        s.on('error', () => undefined);
        try {
          const v = Buffer.alloc(4); // request protocol 0
          const reply = await this.request(0, PKT.PROTOCOL_VERSION, v, 1000).catch(() => null);
          this.serverVersion = reply && reply.length >= 4 ? reply.readUInt32LE(0) : 0;
          this.send(0, PKT.SET_CLIENT_NAME, Buffer.from('Deism Studio\0', 'utf8'));
          resolve();
        } catch (e) {
          reject(e as Error);
        }
      });
    });
  }

  close(): void {
    this.sock?.destroy();
    this.sock = null;
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 16) {
      if (this.buf.toString('ascii', 0, 4) !== 'ORGB') { this.close(); return; }
      const id = this.buf.readUInt32LE(8);
      const size = this.buf.readUInt32LE(12);
      if (size > 8 * 1024 * 1024) { this.close(); return; }
      if (this.buf.length < 16 + size) return;
      const body = this.buf.subarray(16, 16 + size);
      this.buf = this.buf.subarray(16 + size);
      const i = this.waiters.findIndex((w) => w.id === id);
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(Buffer.from(body));
    }
  }

  private send(device: number, id: number, data: Buffer = Buffer.alloc(0)): void {
    if (!this.sock) throw new Error('Not connected to OpenRGB');
    this.sock.write(Buffer.concat([header(device, id, data.length), data]));
  }

  private request(device: number, id: number, data?: Buffer, timeoutMs = 3000): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('OpenRGB did not reply in time')), timeoutMs);
      this.waiters.push({ id, resolve: (b) => { clearTimeout(t); resolve(b); }, reject: (e) => { clearTimeout(t); reject(e); } });
      try {
        this.send(device, id, data);
      } catch (e) {
        clearTimeout(t);
        reject(e as Error);
      }
    });
  }

  async devices(): Promise<(RgbDevice & { colors: [number, number, number][] })[]> {
    const count = (await this.request(0, PKT.CONTROLLER_COUNT)).readUInt32LE(0);
    const out: (RgbDevice & { colors: [number, number, number][] })[] = [];
    const taken = new Set<string>();
    for (let i = 0; i < Math.min(count, 64); i++) {
      const c = parseController(await this.request(i, PKT.CONTROLLER_DATA));
      out.push({ index: i, key: deviceKey(c.name, c.serial, c.location, taken), name: c.name, type: c.type, leds: c.leds, zones: c.zones.filter((z) => z.leds > 0), colors: c.colors });
    }
    return out;
  }

  /**
   * Set every LED of a controller. `customMode` first switches it to its
   * custom/direct mode; effects send that once and then only the colours.
   */
  setColors(device: number, colors: [number, number, number][], customMode = true): void {
    if (customMode) this.send(device, PKT.SET_CUSTOM_MODE);
    const data = Buffer.alloc(4 + 2 + colors.length * 4);
    data.writeUInt32LE(data.length, 0);
    data.writeUInt16LE(colors.length, 4);
    colors.forEach(([r, g, b], i) => {
      data[6 + i * 4] = r;
      data[7 + i * 4] = g;
      data[8 + i * 4] = b;
    });
    this.send(device, PKT.UPDATE_LEDS, data);
  }
}
