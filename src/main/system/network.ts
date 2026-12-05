/**
 * Network information and latency tests (read-only).
 *  - Adapters / IP / gateway / DNS: fixed PowerShell (Get-NetAdapter, Get-NetIPConfiguration)
 *  - Wi-Fi signal: `netsh wlan show interfaces` (fixed arguments)
 *  - Latency: timed TCP connections from Node (no ICMP, language-independent).
 *    A refused connection still proves the host answered, so it counts as a reply.
 */
import { execFile } from 'node:child_process';
import { Socket } from 'node:net';
import type { NetworkInfo, PingResult } from '../../shared/types';

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$up = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })
@($up | ForEach-Object {
  $cfg = Get-NetIPConfiguration -InterfaceIndex $_.ifIndex
  [pscustomobject]@{
    name = [string]$_.Name; description = [string]$_.InterfaceDescription; media = [string]$_.PhysicalMediaType
    linkSpeed = [string]$_.LinkSpeed
    ipv4 = [string](@($cfg.IPv4Address.IPAddress) | Select-Object -First 1)
    gateway = [string](@($cfg.IPv4DefaultGateway.NextHop) | Select-Object -First 1)
    dns = @($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)
  }
}) | ConvertTo-Json -Depth 4 -Compress
`;

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function isPingTarget(v: unknown): v is string {
  return typeof v === 'string' && (IPV4.test(v) || HOST.test(v));
}

const s = (v: unknown, n = 120) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, n) : '');

export function parseAdapters(json: string): NetworkInfo['adapters'] {
  let raw: unknown;
  try {
    raw = JSON.parse(json.replace(/^﻿/, '').trim() || '[]');
  } catch {
    return [];
  }
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Record<string, unknown>[];
  return list.map((a) => {
    const media = s(a.media, 40);
    const wifi = /802\.11|wireless|wi-?fi|wlan/i.test(`${media} ${s(a.description)} ${s(a.name)}`);
    return {
      name: s(a.name, 60),
      description: s(a.description),
      kind: wifi ? 'wifi' : 'ethernet',
      linkMbps: parseLinkSpeed(s(a.linkSpeed, 30)),
      ipv4: IPV4.test(s(a.ipv4, 20)) ? s(a.ipv4, 20) : null,
      gateway: IPV4.test(s(a.gateway, 20)) ? s(a.gateway, 20) : null,
      dns: (Array.isArray(a.dns) ? a.dns : typeof a.dns === 'string' ? [a.dns] : []).map((d) => s(d, 40)).filter((d) => IPV4.test(d)).slice(0, 4),
    };
  });
}

/** "1 Gbps" / "866.7 Mbps" / "100 Mbps" -> Mbps. */
export function parseLinkSpeed(v: string): number | null {
  const m = /([\d.]+)\s*([KMG])bps/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(m[2]!.toUpperCase() === 'G' ? n * 1000 : m[2]!.toUpperCase() === 'K' ? n / 1000 : n);
}

/** Parse `netsh wlan show interfaces` (English labels; other languages fall back to no Wi-Fi details). */
export function parseWlan(out: string): NetworkInfo['wifi'] {
  const field = (label: string) => new RegExp(`^\\s*${label}\\s*:\\s*(.+)$`, 'im').exec(out)?.[1]?.trim() ?? null;
  const signal = field('Signal');
  if (!signal) return null;
  return {
    ssid: field('SSID'),
    signalPct: Number(signal.replace('%', '')) || null,
    radio: field('Radio type'),
    channel: field('Channel'),
    rxMbps: Number(field('Receive rate \\(Mbps\\)')) || null,
  };
}

function run(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (_e, out) => resolve(String(out ?? ''))));
}

export async function networkInfo(): Promise<NetworkInfo> {
  if (process.platform !== 'win32') return { adapters: [], wifi: null, collectedAt: new Date().toISOString() };
  const [ad, wl] = await Promise.all([
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], 20_000),
    run('netsh.exe', ['wlan', 'show', 'interfaces'], 8000),
  ]);
  return { adapters: parseAdapters(ad), wifi: parseWlan(wl), collectedAt: new Date().toISOString() };
}

/** One timed TCP connection: ms on reply (connected or refused), null on timeout/unreachable. */
export function tcpProbe(host: string, port: number, timeoutMs = 1500): Promise<number | null> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const sock = new Socket();
    let done = false;
    const finish = (v: number | null) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(v);
    };
    const elapsed = () => Number(process.hrtime.bigint() - start) / 1e6;
    sock.setTimeout(timeoutMs, () => finish(null));
    sock.once('connect', () => finish(elapsed()));
    sock.once('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ECONNREFUSED' ? elapsed() : null));
    sock.connect(port, host);
  });
}

export function summarize(host: string, label: string, samples: (number | null)[]): PingResult {
  const ok = samples.filter((x): x is number => x !== null);
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  let jitter: number | null = null;
  if (ok.length > 1) {
    let sum = 0;
    for (let i = 1; i < ok.length; i++) sum += Math.abs(ok[i]! - ok[i - 1]!);
    jitter = sum / (ok.length - 1);
  }
  const r = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    host,
    label,
    sent: samples.length,
    received: ok.length,
    lossPct: samples.length ? Math.round(((samples.length - ok.length) / samples.length) * 100) : 100,
    avgMs: r(avg),
    minMs: r(ok.length ? Math.min(...ok) : null),
    maxMs: r(ok.length ? Math.max(...ok) : null),
    jitterMs: r(jitter),
  };
}

export async function latencyTest(host: string, label: string, count = 10, port = 443): Promise<PingResult> {
  if (!isPingTarget(host)) throw new Error('Enter an IP address or host name like example.com');
  const samples: (number | null)[] = [];
  for (let i = 0; i < Math.min(Math.max(count, 1), 30); i++) {
    samples.push(await tcpProbe(host, port));
    await new Promise((r) => setTimeout(r, 120));
  }
  return summarize(host, label, samples);
}
