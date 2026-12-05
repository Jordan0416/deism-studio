import { createServer, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { networkRecommendations } from '../src/shared/system';
import { vLatency, vOpenTarget } from '../src/shared/ipc';
import { ValidationError } from '../src/shared/eq';
import { isPingTarget, latencyTest, parseAdapters, parseLinkSpeed, parseWlan, summarize, tcpProbe } from '../src/main/system/network';
import { exeFromIcon, matchVendors } from '../src/main/system/vendors';

describe('vendor (fan/RGB software) detection', () => {
  it('extracts executables from DisplayIcon values', () => {
    expect(exeFromIcon('"C:\\Program Files\\Corsair\\iCUE.exe",0')).toBe('C:\\Program Files\\Corsair\\iCUE.exe');
    expect(exeFromIcon('C:\\X\\app.exe')).toBe('C:\\X\\app.exe');
    expect(exeFromIcon('C:\\X\\icon.ico')).toBeNull();
    expect(exeFromIcon('\\\\server\\share\\a.exe')).toBeNull();
  });
  it('matches many brands and reports running state', () => {
    const entries = [
      { name: 'NZXT CAM', icon: 'C:\\P\\NZXT CAM.exe', location: '' },
      { name: 'ARMOURY CRATE Lite Service', icon: '', location: '' },
      { name: 'SignalRGB', icon: 'C:\\S\\SignalRgb.exe', location: '' },
      { name: 'Notepad++', icon: 'C:\\N\\notepad++.exe', location: '' },
    ];
    const r = matchVendors(entries, ['SignalRgb.exe'], (p) => p.includes('SignalRgb'));
    expect(r.map((v) => [v.id, v.running, v.canOpen])).toEqual([
      ['nzxt', false, false],
      ['armoury', false, false],
      ['signalrgb', true, true],
    ]);
  });
});

describe('network parsing', () => {
  it('parses adapters and link speeds', () => {
    const a = parseAdapters(JSON.stringify([
      { name: 'Ethernet', description: 'Intel(R) Ethernet Controller I226-V', media: '802.3', linkSpeed: '2.5 Gbps', ipv4: '192.168.1.20', gateway: '192.168.1.1', dns: ['192.168.1.1', 'fe80::1'] },
      { name: 'Wi-Fi', description: 'Intel(R) Wi-Fi 6E AX211', media: 'Native 802.11', linkSpeed: '866.7 Mbps', ipv4: 'x', gateway: '', dns: '1.1.1.1' },
    ]));
    expect(a[0]).toMatchObject({ kind: 'ethernet', linkMbps: 2500, ipv4: '192.168.1.20', gateway: '192.168.1.1', dns: ['192.168.1.1'] });
    expect(a[1]).toMatchObject({ kind: 'wifi', linkMbps: 867, ipv4: null, gateway: null, dns: ['1.1.1.1'] });
    expect(parseLinkSpeed('100 Mbps')).toBe(100);
    expect(parseAdapters('garbage')).toEqual([]);
  });
  it('parses netsh wlan output', () => {
    const w = parseWlan('    Name                   : Wi-Fi\r\n    SSID                   : Home\r\n    Radio type             : 802.11ax\r\n    Channel                : 36\r\n    Receive rate (Mbps)    : 1201\r\n    Signal                 : 54%\r\n');
    expect(w).toEqual({ ssid: 'Home', signalPct: 54, radio: '802.11ax', channel: '36', rxMbps: 1201 });
    expect(parseWlan('There is no wireless interface on the system.')).toBeNull();
  });
  it('summarizes latency, jitter and loss', () => {
    const r = summarize('1.1.1.1', 'Cloudflare', [10, 12, null, 14, 10]);
    expect(r).toMatchObject({ sent: 5, received: 4, lossPct: 20, avgMs: 11.5, minMs: 10, maxMs: 14, jitterMs: 2.7 });
    expect(summarize('x', 'x', [null, null]).avgMs).toBeNull();
  });
  it('validates hosts strictly', () => {
    expect(isPingTarget('1.1.1.1')).toBe(true);
    expect(isPingTarget('valorant.secure.dyn.riotcdn.net')).toBe(true);
    for (const bad of ['', 'localhost', '1.1.1.1; calc', '-n 100 x.com', 'http://x.com', '999.1.1.1']) expect(isPingTarget(bad)).toBe(false);
    expect(vLatency({ host: 'Example.COM' })).toEqual({ host: 'example.com' });
    expect(() => vLatency({ host: '1.1.1.1 & calc' })).toThrow(ValidationError);
    expect(vOpenTarget('vendor:icue')).toBe('vendor:icue');
    expect(() => vOpenTarget('vendor:..\\..\\cmd')).toThrow(ValidationError);
    expect(() => vOpenTarget('C:\\Windows\\System32\\cmd.exe')).toThrow(ValidationError);
  });
});

describe('TCP latency probe (local server, no internet)', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  it('measures an answering host and counts a refused port as a reply', async () => {
    expect(await tcpProbe('127.0.0.1', port)).toBeGreaterThanOrEqual(0);
    expect(await tcpProbe('127.0.0.1', 1)).not.toBeNull(); // ECONNREFUSED still means "answered"
  });
  it('rejects bad targets', async () => {
    await expect(latencyTest('bad host', 'x')).rejects.toThrow();
  });
});

describe('network recommendations', () => {
  const eth = { name: 'Ethernet', description: '', kind: 'ethernet' as const, linkMbps: 100, ipv4: '10.0.0.2', gateway: '10.0.0.1', dns: [] };
  it('flags Wi-Fi, weak signal, slow links, loss and jitter', () => {
    const wifi = networkRecommendations({ adapters: [{ ...eth, kind: 'wifi' }], wifi: { ssid: 'x', signalPct: 40, radio: null, channel: null, rxMbps: null }, collectedAt: '' }, []);
    expect(wifi.map((r) => r.id)).toEqual(['net-wifi', 'net-signal']);
    const r = networkRecommendations({ adapters: [eth], wifi: null, collectedAt: '' }, [
      { host: '10.0.0.1', label: 'Your router', sent: 10, received: 10, lossPct: 0, avgMs: 9, minMs: 1, maxMs: 20, jitterMs: 3 },
      { host: '1.1.1.1', label: 'Cloudflare', sent: 10, received: 8, lossPct: 20, avgMs: 20, minMs: 10, maxMs: 90, jitterMs: 25 },
    ]);
    expect(r.map((x) => x.id)).toEqual(expect.arrayContaining(['net-wired', 'net-link', 'router-latency', 'loss-1.1.1.1', 'jitter-1.1.1.1']));
  });
  it('says so when everything is healthy', () => {
    const r = networkRecommendations({ adapters: [{ ...eth, linkMbps: 1000 }], wifi: null, collectedAt: '' }, [
      { host: '1.1.1.1', label: 'Cloudflare', sent: 10, received: 10, lossPct: 0, avgMs: 12, minMs: 11, maxMs: 13, jitterMs: 1 },
    ]);
    expect(r.map((x) => x.id)).toEqual(['net-wired', 'net-ok']);
  });
});
