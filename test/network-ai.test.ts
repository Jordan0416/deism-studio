/**
 * Speed test against a local fake speed server, scoring, link diagnostics
 * parsing, and the AI bridge's HTTP/MCP layer (auth, origin/host checks,
 * protocol). No internet, no real browser.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diagnose, dnsName, internetChecks, linkDiagnostics, linkScore, parsePing, parseWlan, pingLine, runSpeedTest, scoreSpeed, SpeedHistory, streamPing, SpeedService, summarizePings } from '../src/main/system/speedtest';
import { AiBridge, TOOLS } from '../src/main/ai/bridge';
import type { BrowserManager } from '../src/main/browser';

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-netai-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('speed test (fake server)', () => {
  let srv: Server;
  let base = '';
  let uploaded = 0;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname === '/meta') return res.end(JSON.stringify({ asOrganization: 'Test ISP', city: 'Testville', colo: 'TST', clientIp: '203.0.113.9' }));
      if (u.pathname === '/__down') {
        const n = Math.min(Number(u.searchParams.get('bytes') ?? 0), 4_000_000);
        res.writeHead(200, { 'content-length': String(n) });
        return res.end(Buffer.alloc(n));
      }
      if (u.pathname === '/__up') {
        req.on('data', (d: Buffer) => (uploaded += d.length));
        req.on('end', () => res.end('ok'));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => srv.close(() => r())));

  it('measures latency, download and upload, and reports progress', async () => {
    const phases = new Set<string>();
    const r = await runSpeedTest({ base, downloadMs: 900, uploadMs: 700, pings: 4, onProgress: (p) => phases.add(p.phase) });
    expect(r.downMbps).toBeGreaterThan(1);
    expect(r.upMbps).toBeGreaterThan(1);
    expect(uploaded).toBeGreaterThan(0);
    expect(r.pingMs).toBeGreaterThanOrEqual(0);
    expect(r.loadedPingMs).not.toBeNull();
    expect(r.server).toEqual({ isp: 'Test ISP', city: 'Testville', colo: 'TST', country: null });
    expect(JSON.stringify(r)).not.toContain('203.0.113.9'); // the IP address is never kept
    expect([...phases]).toEqual(expect.arrayContaining(['latency', 'download', 'upload', 'done']));
    expect(r.score).toBeGreaterThanOrEqual(0);
  });

  it('can be cancelled', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    await expect(runSpeedTest({ base, downloadMs: 5000, uploadMs: 5000, pings: 2, signal: ac.signal })).rejects.toThrow();
  });

  it('keeps the last 20 results', async () => {
    const h = new SpeedHistory(path.join(tmp, 'speed.json'));
    const r = { startedAt: '', finishedAt: '', downMbps: 1, upMbps: 1, pingMs: 1, jitterMs: 1, loadedPingMs: 1, server: null, score: 1, grade: 'F', goodFor: [] };
    for (let i = 0; i < 25; i++) await h.add({ ...r, downMbps: i });
    const list = await h.list();
    expect(list).toHaveLength(20);
    expect(list[0]!.downMbps).toBe(24);
  });
});

describe('scoring', () => {
  it('grades fast fibre high and slow DSL low', () => {
    const fibre = scoreSpeed({ downMbps: 900, upMbps: 400, pingMs: 8, jitterMs: 1, loadedPingMs: 12 });
    expect(fibre.grade).toBe('A+');
    expect(fibre.goodFor).toEqual(['Online gaming', '4K streaming', 'HD video calls', 'Streaming to Twitch', 'Big game downloads']);
    const dsl = scoreSpeed({ downMbps: 6, upMbps: 0.8, pingMs: 60, jitterMs: 15, loadedPingMs: 400 });
    expect(dsl.score).toBeLessThan(40);
    expect(dsl.goodFor).not.toContain('Online gaming');
    // Bufferbloat alone costs points.
    expect(scoreSpeed({ downMbps: 300, upMbps: 50, pingMs: 15, jitterMs: 2, loadedPingMs: 250 }).score).toBeLessThan(scoreSpeed({ downMbps: 300, upMbps: 50, pingMs: 15, jitterMs: 2, loadedPingMs: 18 }).score);
  });
});

describe('link diagnostics', () => {
  const eth = { name: 'Ethernet', desc: 'Realtek PCIe 2.5GbE', media: '802.3', linkBps: 1e9, fullDuplex: true, driver: '1.0', gateway: '192.168.1.1', rx: 1e6, rxErr: 0, rxDisc: 0, tx: 1e6, txErr: 0, txDisc: 0, eee: 'Disabled', speedDuplex: 'Auto Negotiation' };

  it('reads ping output in any language by its numbers', () => {
    const out = 'Reply from 192.168.1.1: bytes=32 time=1ms TTL=64\r\nReply from 192.168.1.1: bytes=32 time<1ms TTL=64\r\nRequest timed out.\r\nAntwort von 192.168.1.1: Bytes=32 Zeit=3ms TTL=64\r\n    Minimum = 1ms, Maximum = 3ms, Mittelwert = 2ms';
    expect(parsePing(out, 4)).toEqual({ avgMs: 1.7, lossPct: 25, jitterMs: 1 });
  });

  it('flags a 100 Mbps link, errors, EEE, router loss and a link bottleneck', () => {
    const d = diagnose({ ...eth, linkBps: 1e8, rxErr: 5000, eee: 'Enabled' }, { avgMs: 1, lossPct: 5, jitterMs: 0 }, null, 95);
    const t = d.checks.map((c) => `${c.level}:${c.title}`);
    expect(t).toContain('bad:Link is only 100 Mbps');
    expect(t).toContain('bad:Packet errors on the link');
    expect(t).toContain('info:Energy-Efficient Ethernet is on');
    expect(t).toContain('bad:5% packet loss to your router');
    expect(t).toContain('warn:Your link speed is the bottleneck');
  });

  it('says a healthy gigabit cable is healthy', () => {
    const d = diagnose(eth, { avgMs: 0.6, lossPct: 0, jitterMs: 0.1 }, null, 300);
    expect(d.checks.every((c) => c.level === 'good')).toBe(true);
    expect(d.kind).toBe('ethernet');
  });

  it('reads Wi-Fi details and warns about weak 2.4 GHz', () => {
    const w = parseWlan('    SSID                   : HomeNet\n    Channel                : 6\n    Receive rate (Mbps)    : 144.4\n    Signal                 : 48%\n');
    expect(w).toEqual({ ssid: 'HomeNet', signalPct: 48, band: '2.4 GHz', rxMbps: 144.4, txMbps: null, channel: 6, radio: null, security: null });
    const d = diagnose({ ...eth, media: 'Native 802.11', desc: 'Intel Wi-Fi 6' }, { avgMs: 25, lossPct: 0, jitterMs: 8 }, w, null);
    expect(d.kind).toBe('wifi');
    expect(d.checks.map((c) => c.title)).toEqual(expect.arrayContaining(['Signal 48%', 'Connected on 2.4 GHz', 'Router replies in 25 ms']));
  });
});

describe('connection check details', () => {
  const eth = { name: 'Ethernet', desc: 'Realtek PCIe 2.5GbE', media: '802.3', linkBps: 1e9, fullDuplex: true, driver: '1.0', gateway: '192.168.1.1', rx: 1e6, rxErr: 0, rxDisc: 0, tx: 1e6, txErr: 0, txDisc: 0, eee: 'Disabled', speedDuplex: 'Auto Negotiation' };

  it('reads each ping line in any language, and sums a series up', () => {
    expect(pingLine('Reply from 192.168.1.1: bytes=32 time<1ms TTL=64')).toBe(1);
    expect(pingLine('Antwort von 1.1.1.1: Bytes=32 Zeit=14ms TTL=57')).toBe(14);
    expect(pingLine('Réponse de 1.1.1.1 : octets=32 temps=18 ms TTL=57')).toBe(18);
    expect(pingLine('Ответ от 1.1.1.1: число байт=32 время=9мс TTL=57')).toBe(9);
    expect(pingLine(Buffer.from('Ответ от 1.1.1.1: число байт=32 время<1мс TTL=57', 'utf8').toString('latin1'))).toBe(1); // as streamPing decodes it
    expect(pingLine('Respuesta desde 1.1.1.1: bytes=32 tiempo=7ms TTL=57')).toBe(7);
    expect(pingLine('Request timed out.')).toBeNull();
    expect(pingLine('Reply from 192.168.1.10: Destination host unreachable.')).toBeNull();
    expect(summarizePings([10, 12, null, 14])).toEqual({ avgMs: 12, lossPct: 25, jitterMs: 2, minMs: 10, maxMs: 14, series: [10, 12, null, 14] });
    expect(summarizePings([null, null], 2)).toMatchObject({ avgMs: null, lossPct: 100, jitterMs: null });
  });

  it('names DNS servers', () => {
    expect(dnsName('1.1.1.1', null)).toBe('Cloudflare');
    expect(dnsName('8.8.4.4', null)).toBe('Google');
    expect(dnsName('192.168.1.1', '192.168.1.1')).toBe('Your router');
    expect(dnsName('192.168.1.5', '192.168.1.1')).toBe('A device on your network');
    expect(dnsName('80.10.246.2', '192.168.1.1')).toBe('Probably your internet provider');
  });

  it('adds details: power saving, old driver, low MTU, DNS servers, adapter settings, score', () => {
    const d = diagnose({ ...eth, driverDate: '2018-03-01', driverProvider: 'Realtek', mtu: 1300, dhcp: 'Enabled', powerSave: 'Enabled', dns: ['192.168.1.1', '1.1.1.1'], adv: [{ k: 'Interrupt Moderation', v: 'Enabled' }] }, { avgMs: 0.5, lossPct: 0, jitterMs: 0.1 }, null, null, new Date('2026-12-01'));
    const t = d.checks.map((c) => `${c.level}:${c.title}`);
    expect(t).toEqual(expect.arrayContaining(['info:Windows may switch this adapter off to save power', 'info:Driver from 2018', 'warn:MTU is 1300']));
    expect(d.details).toMatchObject({ driverDate: '2018-03-01', driverProvider: 'Realtek', mtu: 1300, dhcp: true, powerSaving: true, dns: [{ ip: '192.168.1.1', name: 'Your router' }, { ip: '1.1.1.1', name: 'Cloudflare' }], settings: [{ name: 'Interrupt Moderation', value: 'Enabled' }], packets: 2000000, errors: 0 });
    expect(d.score).toBe(92); // one warning
    expect(linkScore([{ level: 'bad' }, { level: 'warn' }, { level: 'good' }])).toBe(67);
  });

  it('tells home-network problems from provider ones, and checks DNS', () => {
    const after = internetChecks(0, { avgMs: 20, lossPct: 10, jitterMs: 2 }, { ms: 30, lookups: 5, failed: 0 });
    expect(after.map((c) => `${c.level}:${c.title}`)).toEqual(['bad:10% packet loss after your router', 'good:Internet ping 20 ms', 'good:Name lookups in 30 ms']);
    const home = internetChecks(5, { avgMs: 80, lossPct: 5, jitterMs: 12 }, { ms: 300, lookups: 5, failed: 1 });
    expect(home.map((c) => c.title)).toEqual(['5% packet loss to the internet', 'Internet ping 80 ms', 'Internet ping jumps around (12 ms jitter)', 'Slow name lookups (300 ms)']);
    expect(internetChecks(0, { avgMs: null, lossPct: 100, jitterMs: null }, { ms: null, lookups: 5, failed: 5 }).map((c) => c.level)).toEqual(['bad', 'bad']);
    // Some lookups failing is a warning, not a green tick.
    expect(internetChecks(0, null, { ms: 30, lookups: 5, failed: 2 })).toEqual([expect.objectContaining({ level: 'warn', title: 'Some name lookups failed (2 of 5)' })]);
  });

  it('never runs the connection check during a speed test (the pings would look bad)', async () => {
    const svc = new SpeedService(new SpeedHistory(path.join(tmp, 'speed-busy.json')), 'http://127.0.0.1:9', () => undefined, { pings: 1 }, { internet: false });
    svc.start();
    await expect(svc.link()).rejects.toThrow(/Wait for the speed test/);
    svc.cancel();
  });

  it.skipIf(process.platform !== 'win32')('pings live, one reply at a time (this PC, 127.0.0.1)', async () => {
    const seen: number[] = [];
    const r = await streamPing('127.0.0.1', 3, (i) => seen.push(i));
    expect(seen).toEqual([0, 1, 2]);
    expect(r.series).toHaveLength(3);
    expect(r.lossPct).toBe(0);
    expect(await streamPing('not an ip', 3, () => undefined)).toMatchObject({ lossPct: 100, series: [] });
  }, 20_000);
});

describe('AI bridge (HTTP + MCP)', () => {
  let bridge: AiBridge;
  let port = 0;
  let unlocked = true;
  const activity: string[] = [];
  const fakeBrowser = {
    state: () => ({ activeId: 1, tabs: [{ id: 1, url: 'https://example.com/', title: 'Example', loading: false, canGoBack: false, canGoForward: false }] }),
  } as unknown as BrowserManager;

  beforeAll(async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const store = new Map<string, Buffer>();
    bridge = new AiBridge({
      dataDir: path.join(tmp, 'ai'),
      vault: { available: () => true, encrypt: (s) => Buffer.from(`enc:${s}`), decrypt: (b) => b.toString().slice(4) },
      browser: () => fakeBrowser,
      engine: () => 'duckduckgo',
      isUnlocked: () => unlocked,
      onActivity: (a) => activity.push(a.tool),
      showBrowser: () => undefined,
      port,
      version: '0.0.0-test',
    });
    void store;
    await bridge.start();
  });
  afterAll(() => bridge.stop());

  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const token = await bridge.revealToken();
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: r.status === 202 ? null : ((await r.json()) as Record<string, any>) };
  };

  it('refuses missing/wrong tokens, browser origins, bad hosts and GET', async () => {
    const url = `http://127.0.0.1:${port}/mcp`;
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${'0'.repeat(64)}` }, body: '{}' })).status).toBe(401);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await fetch(url, { headers: { authorization: `Bearer ${await bridge.revealToken()}` } })).status).toBe(405);
    // DNS rebinding: a request that arrives with another Host is refused.
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve) => {
      const rq = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { host: 'attacker.example', authorization: 'Bearer x' } }, (res) => resolve(res.statusCode ?? 0));
      rq.end('{}');
    });
    expect(status).toBe(403);
  });

  it('speaks MCP: initialize, notifications, tools/list, tools/call, errors', async () => {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(init.json!.result.protocolVersion).toBe('2025-03-26');
    expect(init.json!.result.capabilities.tools).toBeTruthy();
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.json!.result.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(list.json!.result.tools.some((t: { name: string }) => /eval|exec|file|shell/i.test(t.name))).toBe(false);
    const tabs = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_tabs', arguments: { action: 'list' } } });
    expect(tabs.json!.result.content[0].text).toContain('Example');
    const bad = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url: 'file:///C:/Windows/win.ini' } } });
    expect(bad.json!.result.isError).toBe(true);
    expect((await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_shell', arguments: {} } })).json!.error.code).toBe(-32602);
    expect((await post({ jsonrpc: '2.0', id: 6, method: 'nope' })).json!.error.code).toBe(-32601);
    const batch = await post([{ jsonrpc: '2.0', id: 7, method: 'ping' }, { jsonrpc: '2.0', id: 8, method: 'ping' }]);
    expect(Array.isArray(batch.json)).toBe(true);
  });

  it('stops answering while the app is locked, and a new token locks out the old one', async () => {
    unlocked = false;
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(423);
    unlocked = true;
    const old = await bridge.revealToken();
    await bridge.regenerate();
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${old}` }, body: '{}' });
    expect(r.status).toBe(401);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);
    expect(await bridge.snippet('claude')).toMatch(/^claude mcp add --transport http deism-browser http:\/\/127\.0\.0\.1:\d+\/mcp --header "Authorization: Bearer [0-9a-f]{64}"$/);
  });
});

// Read-only on this PC: adapter info + 20 pings to the router.
describe.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('this PC link check (read-only)', () => {
  it('reads the real adapters', async () => {
    const d = await linkDiagnostics(null);
    console.log('[real-link]', JSON.stringify(d.map((a) => ({ kind: a.kind, link: a.linkMbps, duplex: a.fullDuplex, gw: a.gatewayPing, checks: a.checks.map((c) => `${c.level}:${c.title}`) }))));
    expect(d.length).toBeGreaterThan(0);
  }, 90_000);
});