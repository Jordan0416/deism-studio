/**
 * Internet speed test (download, upload, idle latency, jitter, latency under
 * load) against Cloudflare's public speed-test endpoints, the same ones
 * speed.cloudflare.com uses:
 *   GET  /__down?bytes=N   N bytes of data
 *   POST /__up             accepts a body
 *   GET  /meta             ISP / server location (shown, IP not stored)
 * Runs only when the user presses Start. Tests point it at a local server.
 *
 * Also: Ethernet / Wi-Fi diagnostics (link speed, duplex, error counters,
 * Energy-Efficient Ethernet, router ping) using read-only Windows commands.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { LinkDiag, SpeedProgress, SpeedResult, SpeedState } from '../../shared/types';

export const SPEED_BASE = 'https://speed.cloudflare.com';

const now = () => performance.now();
const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
/** Mean absolute difference between consecutive samples. */
const jitterOf = (a: number[]) => (a.length < 2 ? null : a.slice(1).reduce((n, v, i) => n + Math.abs(v - a[i]!), 0) / (a.length - 1));

export interface SpeedOptions {
  base?: string;
  downloadMs?: number;
  uploadMs?: number;
  streams?: number;
  pings?: number;
  signal?: AbortSignal;
  onProgress?: (p: SpeedProgress) => void;
}

async function timeToHeaders(base: string, signal?: AbortSignal): Promise<number> {
  const t0 = now();
  const r = await fetch(`${base}/__down?bytes=0&r=${Math.random()}`, { signal, cache: 'no-store' });
  const t = now() - t0;
  await r.arrayBuffer();
  if (!r.ok) throw new Error(`Speed server answered ${r.status}`);
  return t;
}

/** Score 0–100 and a grade from the measured numbers. */
export function scoreSpeed(r: { downMbps: number; upMbps: number; pingMs: number; jitterMs: number; loadedPingMs: number | null }): { score: number; grade: string; goodFor: string[] } {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const logScale = (v: number, lo: number, hi: number) => clamp((Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)));
  const bloat = r.loadedPingMs === null ? 0 : Math.max(0, r.loadedPingMs - r.pingMs);
  const s =
    0.35 * logScale(r.downMbps, 1, 500) +
    0.2 * logScale(r.upMbps, 0.5, 200) +
    0.2 * clamp(1 - (r.pingMs - 10) / 140) +
    0.1 * clamp(1 - (r.jitterMs - 2) / 38) +
    0.15 * clamp(1 - (bloat - 5) / 195);
  const score = Math.round(s * 100);
  const grade = score >= 90 ? 'A+' : score >= 80 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : score >= 35 ? 'D' : 'F';
  const goodFor: string[] = [];
  if (r.pingMs < 40 && r.jitterMs < 10 && bloat < 60) goodFor.push('Online gaming');
  if (r.downMbps >= 25) goodFor.push('4K streaming');
  if (r.downMbps >= 5 && r.upMbps >= 3 && r.pingMs < 100) goodFor.push('HD video calls');
  if (r.upMbps >= 8) goodFor.push('Streaming to Twitch');
  if (r.downMbps >= 200) goodFor.push('Big game downloads');
  return { score, grade, goodFor };
}

export async function runSpeedTest(o: SpeedOptions = {}): Promise<SpeedResult> {
  const base = (o.base ?? SPEED_BASE).replace(/\/$/, '');
  const streams = o.streams ?? 4;
  const emit = (p: SpeedProgress) => o.onProgress?.(p);
  const signal = o.signal;
  const startedAt = new Date().toISOString();

  // Server / ISP (best effort).
  let server: SpeedResult['server'] = null;
  try {
    const m = (await (await fetch(`${base}/meta`, { signal, cache: 'no-store' })).json()) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : null);
    server = { isp: str(m.asOrganization), city: str(m.city), colo: str(m.colo), country: str(m.country) };
  } catch {
    /* meta is optional */
  }

  // 1. Idle latency.
  const pings: number[] = [];
  const n = o.pings ?? 14;
  await timeToHeaders(base, signal); // warm-up (DNS + TLS)
  for (let i = 0; i < n; i++) {
    pings.push(await timeToHeaders(base, signal));
    emit({ phase: 'latency', progress: (i + 1) / n, pingMs: median(pings) });
  }
  const pingMs = median(pings) ?? 0;
  const jitterMs = jitterOf(pings) ?? 0;

  // 2. Download: parallel streams, measured over time, latency probed under load.
  const loaded: number[] = [];
  const measure = async (phase: 'download' | 'upload', durationMs: number, worker: (count: (b: number) => void, stop: () => boolean) => Promise<void>): Promise<number> => {
    let bytes = 0;
    const samples: { t: number; b: number }[] = [];
    const t0 = now();
    const stop = () => now() - t0 > durationMs || Boolean(signal?.aborted);
    const count = (b: number) => (bytes += b);
    const ticker = setInterval(() => {
      samples.push({ t: now() - t0, b: bytes });
      const recent = samples.filter((s) => s.t > samples.at(-1)!.t - 1500);
      const first = recent[0]!;
      const last = recent.at(-1)!;
      const mbps = last.t > first.t ? ((last.b - first.b) * 8) / ((last.t - first.t) / 1000) / 1e6 : 0;
      emit({ phase, progress: Math.min(1, (now() - t0) / durationMs), mbps, pingMs: phase === 'download' ? median(loaded) : null });
    }, 250);
    let prober: Promise<void> = Promise.resolve();
    if (phase === 'download') {
      prober = (async () => {
        while (!stop()) {
          try {
            loaded.push(await timeToHeaders(base, signal));
          } catch {
            /* keep going */
          }
          await new Promise((r) => setTimeout(r, 300));
        }
      })();
    }
    try {
      await Promise.all(Array.from({ length: phase === 'download' ? streams : Math.max(2, streams - 1) }, () => worker(count, stop)));
      await prober;
    } finally {
      clearInterval(ticker);
    }
    samples.push({ t: now() - t0, b: bytes });
    // Skip the ramp-up (first 25 %) so TCP slow start doesn't drag the result down.
    const from = samples.find((s) => s.t >= durationMs * 0.25) ?? samples[0]!;
    const to = samples.at(-1)!;
    return to.t > from.t ? ((to.b - from.b) * 8) / ((to.t - from.t) / 1000) / 1e6 : 0;
  };

  const downMbps = await measure('download', o.downloadMs ?? 9000, async (count, stop) => {
    let size = 2_000_000;
    while (!stop()) {
      const t0 = now();
      const r = await fetch(`${base}/__down?bytes=${size}&r=${Math.random()}`, { signal, cache: 'no-store' });
      if (!r.ok || !r.body) throw new Error(`Speed server answered ${r.status}`);
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        count(value.byteLength);
        if (stop()) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
      // Grow requests on fast connections (fewer round trips).
      if (now() - t0 < 1500) size = Math.min(size * 2, 100_000_000);
    }
  });
  if (signal?.aborted) throw new Error('Speed test cancelled.');

  // 3. Upload: POST chunks; bytes count when each finishes.
  const chunk = randomBytes(8_000_000);
  const upMbps = await measure('upload', o.uploadMs ?? 8000, async (count, stop) => {
    let size = 500_000;
    while (!stop()) {
      const t0 = now();
      const r = await fetch(`${base}/__up?r=${Math.random()}`, { method: 'POST', body: chunk.subarray(0, size), signal, headers: { 'content-type': 'application/octet-stream' } });
      await r.arrayBuffer().catch(() => undefined);
      if (!r.ok) throw new Error(`Speed server answered ${r.status}`);
      count(size);
      if (now() - t0 < 1000) size = Math.min(size * 2, chunk.length);
    }
  });
  if (signal?.aborted) throw new Error('Speed test cancelled.');

  const loadedPingMs = median(loaded);
  const sc = scoreSpeed({ downMbps, upMbps, pingMs, jitterMs, loadedPingMs });
  const result: SpeedResult = {
    startedAt,
    finishedAt: new Date().toISOString(),
    downMbps: Math.round(downMbps * 10) / 10,
    upMbps: Math.round(upMbps * 10) / 10,
    pingMs: Math.round(pingMs * 10) / 10,
    jitterMs: Math.round(jitterMs * 10) / 10,
    loadedPingMs: loadedPingMs === null ? null : Math.round(loadedPingMs * 10) / 10,
    server,
    ...sc,
  };
  emit({ phase: 'done', progress: 1, mbps: null, pingMs: null });
  return result;
}

// ------------------------------------------------------------ history ---

export class SpeedHistory {
  constructor(private readonly file: string) {}
  async list(): Promise<SpeedResult[]> {
    try {
      const a = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown;
      return Array.isArray(a) ? (a.filter((x) => x && typeof x === 'object' && typeof (x as SpeedResult).downMbps === 'number') as SpeedResult[]).slice(0, 20) : [];
    } catch {
      return [];
    }
  }
  async add(r: SpeedResult): Promise<SpeedResult[]> {
    const list = [r, ...(await this.list())].slice(0, 20);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(list, null, 2));
    await fs.rename(tmp, this.file);
    return list;
  }
}

// --------------------------------------------------------- link diagnostics ---

const LINK_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
$cfg = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway })
foreach ($a in @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })) {
  $s = Get-NetAdapterStatistics -Name $a.Name
  $eee = Get-NetAdapterAdvancedProperty -Name $a.Name | Where-Object { $_.DisplayName -match 'Energy[- ]Efficient|Green Ethernet|EEE' } | Select-Object -First 1
  $sd = Get-NetAdapterAdvancedProperty -Name $a.Name | Where-Object { $_.DisplayName -match 'Speed.*Duplex' } | Select-Object -First 1
  $gw = ($cfg | Where-Object { $_.InterfaceIndex -eq $a.ifIndex } | Select-Object -First 1).IPv4DefaultGateway.NextHop
  $out += [ordered]@{ name = [string]$a.Name; desc = [string]$a.InterfaceDescription; media = [string]$a.PhysicalMediaType; linkBps = [double]$a.ReceiveLinkSpeed;
    fullDuplex = $a.FullDuplex; driver = [string]$a.DriverVersion; gateway = [string]$gw;
    rx = [double]$s.ReceivedUnicastPackets + [double]$s.ReceivedBroadcastPackets + [double]$s.ReceivedMulticastPackets;
    rxErr = [double]$s.ReceivedPacketErrors; rxDisc = [double]$s.ReceivedDiscardedPackets;
    tx = [double]$s.SentUnicastPackets + [double]$s.SentBroadcastPackets + [double]$s.SentMulticastPackets;
    txErr = [double]$s.OutboundPacketErrors; txDisc = [double]$s.OutboundDiscardedPackets;
    eee = $(if ($eee) { [string]$eee.DisplayValue } else { $null }); speedDuplex = $(if ($sd) { [string]$sd.DisplayValue } else { $null }) }
}
$w = (netsh wlan show interfaces) -join "\n"
'DSJSON ' + (@{ adapters = @($out); wlan = $w } | ConvertTo-Json -Depth 4 -Compress)
`;

function ps(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (_e, out) => {
      const line = String(out ?? '').split(/\r?\n/).find((l) => l.startsWith('DSJSON '));
      resolve(line ? line.slice(7) : '');
    });
  });
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** ping.exe output → avg/loss (works with any Windows language: numbers only). */
export function parsePing(out: string, sent: number): { avgMs: number | null; lossPct: number; jitterMs: number | null } {
  // Only per-reply lines (they contain TTL); the summary's min/max/avg are ignored.
  const replies = out.split(/\r?\n/).filter((l) => /TTL=/i.test(l)).map((l) => Number(/[=<](\d+)\s?ms/i.exec(l)?.[1])).filter((n) => Number.isFinite(n));
  const got = replies.length;
  return { avgMs: got ? Math.round((replies.reduce((a, b) => a + b, 0) / got) * 10) / 10 : null, lossPct: Math.round(((sent - got) / sent) * 100), jitterMs: jitterOf(replies) };
}

function pingGateway(ip: string, count = 20): Promise<{ avgMs: number | null; lossPct: number; jitterMs: number | null }> {
  if (!IPV4.test(ip)) return Promise.resolve({ avgMs: null, lossPct: 100, jitterMs: null });
  return new Promise((resolve) =>
    execFile('ping.exe', ['-n', String(count), '-w', '1000', ip], { windowsHide: true, timeout: 40_000 }, (_e, out) => resolve(parsePing(String(out ?? ''), count))),
  );
}

interface RawAdapter {
  name: string;
  desc: string;
  media: string;
  linkBps: number;
  fullDuplex: boolean | null;
  driver: string;
  gateway: string;
  rx: number;
  rxErr: number;
  rxDisc: number;
  tx: number;
  txErr: number;
  txDisc: number;
  eee: string | null;
  speedDuplex: string | null;
}

export function parseWlan(text: string): { ssid: string | null; signalPct: number | null; band: string | null; rxMbps: number | null } | null {
  if (!/SSID/i.test(text)) return null;
  const get = (re: RegExp) => re.exec(text)?.[1]?.trim() ?? null;
  const signal = get(/^\s*Signal\s*:\s*(\d+)%/im);
  const ch = Number(get(/^\s*Channel\s*:\s*(\d+)/im));
  return {
    ssid: get(/^\s*SSID\s*:\s*(.+)$/im),
    signalPct: signal ? Number(signal) : null,
    band: get(/^\s*Band\s*:\s*(.+)$/im) ?? (ch ? (ch > 14 ? '5 GHz' : '2.4 GHz') : null),
    rxMbps: Number(get(/^\s*Receive rate \(Mbps\)\s*:\s*([\d.]+)/im)) || null,
  };
}

/** Plain-language verdicts for one adapter. */
export function diagnose(a: RawAdapter, gw: { avgMs: number | null; lossPct: number; jitterMs: number | null } | null, wifi: ReturnType<typeof parseWlan>, lastDown: number | null): LinkDiag {
  const isWifi = /802\.11|wireless|wi-?fi/i.test(`${a.media} ${a.desc}`);
  const linkMbps = a.linkBps > 0 ? Math.round(a.linkBps / 1e6) : null;
  const checks: LinkDiag['checks'] = [];
  const add = (level: 'good' | 'warn' | 'bad' | 'info', title: string, detail: string) => checks.push({ level, title, detail });
  if (!isWifi && linkMbps !== null) {
    if (linkMbps < 1000) add(linkMbps <= 100 ? 'bad' : 'warn', `Link is only ${linkMbps} Mbps`, linkMbps <= 100 ? 'Usually a damaged or old (Cat5) cable, a loose plug, or a router port stuck at 100 Mbps. Try another cable or port.' : 'Below gigabit. Check the cable and the router port.');
    else add('good', `${linkMbps >= 1000 ? `${linkMbps / 1000} Gbps` : `${linkMbps} Mbps`} link`, 'The cable and port negotiated full speed.');
    if (a.fullDuplex === false) add('bad', 'Half duplex', 'The link can only send or receive at once. Usually a bad cable or a forced speed setting.');
    if (a.speedDuplex && !/auto/i.test(a.speedDuplex)) add('warn', `Speed & Duplex forced to "${a.speedDuplex}"`, 'Set it back to Auto Negotiation in the adapter properties unless you need it.');
    if (a.eee && /enabled|on/i.test(a.eee)) add('info', 'Energy-Efficient Ethernet is on', 'It can add small latency spikes when the link wakes. Gamers often turn it off in the adapter properties.');
  }
  const errRate = (a.rxErr + a.txErr) / Math.max(1, a.rx + a.tx);
  const discRate = (a.rxDisc + a.txDisc) / Math.max(1, a.rx + a.tx);
  if (a.rx + a.tx > 1000) {
    if (errRate > 0.001) add('bad', 'Packet errors on the link', `${(errRate * 100).toFixed(2)}% of packets had errors: a sign of a bad cable, port or driver.`);
    else if (discRate > 0.01) add('warn', 'Packets being dropped', `${(discRate * 100).toFixed(2)}% discarded by the adapter. Updating the network driver often helps.`);
    else add('good', 'No link errors', `${Math.round(a.rx + a.tx).toLocaleString()} packets, ${Math.round(a.rxErr + a.txErr)} errors.`);
  }
  if (gw) {
    if (gw.lossPct > 0) add(gw.lossPct >= 5 ? 'bad' : 'warn', `${gw.lossPct}% packet loss to your router`, isWifi ? 'Wi-Fi interference or weak signal. Move closer or use 5 GHz / a cable.' : 'Check the cable between the PC and router.');
    if (gw.avgMs !== null) {
      const slow = isWifi ? gw.avgMs > 15 : gw.avgMs > 3;
      add(slow ? 'warn' : 'good', `Router replies in ${gw.avgMs} ms`, slow ? (isWifi ? 'High for a home network; Wi-Fi congestion is likely.' : 'High for a cable; the router may be overloaded.') : 'Your local network is responsive.');
    }
  }
  if (isWifi && wifi) {
    if (wifi.signalPct !== null) add(wifi.signalPct < 60 ? 'warn' : 'good', `Signal ${wifi.signalPct}%`, wifi.signalPct < 60 ? 'Weak signal costs speed and adds lag. Move closer to the router or use a cable.' : 'Good signal.');
    if (wifi.band && /2\.4/.test(wifi.band)) add('info', 'Connected on 2.4 GHz', '5 GHz (or 6 GHz) is faster with less interference if your router supports it.');
  }
  const linkCap = isWifi ? wifi?.rxMbps ?? linkMbps : linkMbps;
  if (lastDown && linkCap && lastDown > linkCap * 0.8) add('warn', 'Your link speed is the bottleneck', `The last speed test (${Math.round(lastDown)} Mbps) is close to the ${linkCap} Mbps ${isWifi ? 'Wi-Fi rate' : 'link'}. Your internet plan may be faster than this connection.`);
  return {
    name: a.name,
    description: a.desc,
    kind: isWifi ? 'wifi' : 'ethernet',
    linkMbps,
    fullDuplex: a.fullDuplex,
    driver: a.driver || null,
    gateway: a.gateway || null,
    gatewayPing: gw,
    wifi: isWifi ? wifi : null,
    checks,
  };
}

export async function linkDiagnostics(lastDown: number | null): Promise<LinkDiag[]> {
  const json = await ps(LINK_SCRIPT, 30_000);
  if (!json) return [];
  const o = JSON.parse(json) as { adapters?: RawAdapter[] | RawAdapter; wlan?: string };
  const list = Array.isArray(o.adapters) ? o.adapters : o.adapters ? [o.adapters] : [];
  const wifi = parseWlan(String(o.wlan ?? '').replace(/\\n/g, '\n'));
  return Promise.all(list.map(async (a) => diagnose(a, a.gateway ? await pingGateway(a.gateway) : null, wifi, lastDown)));
}

// --------------------------------------------------------------- service ---

export class SpeedService {
  private running: AbortController | null = null;
  private error: string | null = null;
  private last: SpeedResult | null = null;

  constructor(
    private readonly history: SpeedHistory,
    /** null = speed tests are disabled (test mode without a fake server). */
    private readonly base: string | null,
    private readonly onProgress: (p: SpeedProgress) => void,
    private readonly opts: Partial<SpeedOptions> = {},
  ) {}

  async state(): Promise<SpeedState> {
    const history = await this.history.list();
    return { running: this.running !== null, last: this.last ?? history[0] ?? null, history, error: this.error };
  }

  /** Starts in the background; progress is pushed, the result lands in state(). */
  start(): void {
    if (this.running) throw new Error('A speed test is already running.');
    if (!this.base) throw new Error('Speed tests are turned off in test mode.');
    const ac = new AbortController();
    this.running = ac;
    this.error = null;
    void runSpeedTest({ ...this.opts, base: this.base, signal: ac.signal, onProgress: this.onProgress })
      .then(async (r) => {
        this.last = r;
        await this.history.add(r);
      })
      .catch((e: unknown) => {
        this.error = ac.signal.aborted ? 'Speed test cancelled.' : e instanceof Error ? (/fetch failed|ENOTFOUND|ECONN/i.test(e.message) ? 'Could not reach the speed test server. Check your internet connection.' : e.message) : String(e);
      })
      .finally(() => {
        this.running = null;
        this.onProgress({ phase: 'done', progress: 1, mbps: null, pingMs: null });
      });
  }

  cancel(): void {
    this.running?.abort();
  }
}