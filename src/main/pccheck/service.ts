/**
 * Owner side of PC checks: makes check links, fetches encrypted reports
 * from the relay (or opens a report file), decrypts them with the owner's
 * key and keeps them on this PC.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  analyzePcReport, checkerTag, cleanRelayUrl, cleanReport, dmaPageState, dmaScanResult, dmaScanScript, type DmaPageState, type DmaScanResult, type PcCheckEntry, type PcCheckState, type PcReport, type PcReportSummary, type PcReportView,
} from '../../shared/pccheck';
import { cmdFile } from '../../relay/relay';
import { makeCheckId, makeOwnerKeys, openReport, type OwnerKeys } from './crypto';
import { windowsPowerShellEnv } from '../security/hunt';

export interface PcVault {
  available(): boolean;
  encrypt(s: string): Buffer;
  decrypt(b: Buffer): string;
}
interface Keys extends OwnerKeys { secret: string }
interface Saved {
  relay: string;
  relayOk: boolean | null;
  relayMsg: string;
  relayOld: boolean;
  lastSync: string | null;
  checks: { id: string; label: string; createdAt: string }[];
  reports: (PcReportSummary & { remote: string | null })[];
  /** When the DMA check page was first opened (it's there for 3 hours from then). */
  dmaStartedAt: string | null;
}
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** Runs a PowerShell script and gives back what it printed. */
export type RunScript = (script: string) => Promise<string>;

/** Windows PowerShell 5.1, hidden, read-only script (sent encoded, so no quoting can break it). */
export const runWindowsPowerShell: RunScript = (script) =>
  new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', env: windowsPowerShellEnv() },
      (err, stdout) => (err && !stdout ? reject(new Error('The hardware scan didn\'t finish. Try again.')) : resolve(String(stdout ?? ''))),
    );
  });

const EMPTY: Saved = { relay: '', relayOk: null, relayMsg: '', relayOld: false, lastSync: null, checks: [], reports: [], dmaStartedAt: null };
const MAX_FILE = 24 * 1024 * 1024;
const MAX_PER_SYNC = 200;
const OLD_RELAY = 'Connected, but the relay hands out an older check. Copy relay code, then in Cloudflare open the Worker, Edit code, paste it over the old code and Deploy.';

/** Relay entries not downloaded yet, at most `max` per sync (known ones are skipped first, so they never use up the limit). */
export function newReports<T extends { path: unknown }>(list: T[], have: ReadonlySet<string>, max = MAX_PER_SYNC): (T & { path: string })[] {
  return list.filter((x): x is T & { path: string } => typeof x?.path === 'string' && !have.has(x.path)).slice(0, max);
}

export class PcCheckService {
  private saved: Saved = { ...EMPTY };
  private keys: Keys | null = null;
  private keySaved = false;
  private keyNote = '';
  private writes = 0;
  private loading: Promise<void> | null = null;
  private keysReady: Promise<Keys> | null = null;
  private readonly dir: string;
  private readonly file: string;
  private readonly keyFile: string;

  private dmaRunning: Promise<DmaScanResult> | null = null;

  constructor(private readonly opts: { dataDir: string; vault: PcVault; checker: string; relayWorker: string; fetch?: Fetch; runScript?: RunScript; now?: () => number }) {
    this.dir = path.join(opts.dataDir, 'pcchecks');
    this.file = path.join(opts.dataDir, 'pccheck.json');
    this.keyFile = path.join(opts.dataDir, 'pccheck-keys.bin');
  }

  private get http(): Fetch { return this.opts.fetch ?? ((u, i) => fetch(u, i)); }

  /** Loads once; callers that arrive while it's loading wait for the same load. */
  private load(): Promise<void> {
    this.loading ??= this.readSaved();
    return this.loading;
  }

  private async readSaved(): Promise<void> {
    try {
      const o = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<Saved>;
      this.saved = {
        relay: typeof o.relay === 'string' ? (cleanRelayUrl(o.relay) ?? '') : '',
        relayOk: typeof o.relayOk === 'boolean' ? o.relayOk : null,
        relayMsg: typeof o.relayMsg === 'string' ? o.relayMsg : '',
        relayOld: o.relayOld === true,
        lastSync: typeof o.lastSync === 'string' ? o.lastSync : null,
        checks: Array.isArray(o.checks) ? o.checks.filter((c) => c && /^[0-9a-f]{32}$/.test(c.id)).slice(0, 500) : [],
        reports: Array.isArray(o.reports) ? o.reports.filter((r) => r && /^[0-9a-z-]+$/.test(r.id)).slice(0, 2000) : [],
        dmaStartedAt: typeof o.dmaStartedAt === 'string' && !Number.isNaN(Date.parse(o.dmaStartedAt)) ? o.dmaStartedAt : null,
      };
    } catch { /* first run */ }
    let raw: Buffer | null = null;
    try { raw = await fs.readFile(this.keyFile); } catch { /* none yet */ }
    if (raw && this.opts.vault.available()) {
      try {
        const k = JSON.parse(this.opts.vault.decrypt(raw)) as Keys;
        if (k.secret && k.priv && k.pub) { this.keys = k; this.keySaved = true; }
      } catch { /* unreadable: kept aside below, never overwritten */ }
    }
    if (raw && !this.keys) {
      // Never write over a key file that couldn't be read: reports and links made with it
      // would be lost for good. Keep it (it may open again, e.g. after a Windows sign-in fix).
      await fs.rename(this.keyFile, `${this.keyFile}.unreadable-${Date.now()}`).catch(() => undefined);
      this.keyNote = 'Your saved report key couldn\'t be opened, so a new one was made. The old one was kept next to it. Links made before need to be made again.';
    }
  }

  /** Written to a temporary file first, so a crash mid-write can't leave a broken file. */
  private async persist(): Promise<void> {
    await fs.mkdir(this.opts.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${++this.writes}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.saved, null, 1));
    await fs.rename(tmp, this.file);
  }

  /** The owner's keys, made on first use (once, even if asked for twice at the same time). */
  private ownerKeys(): Promise<Keys> {
    this.keysReady ??= this.makeKeys().catch((e) => { this.keysReady = null; throw e; });
    return this.keysReady;
  }

  private async makeKeys(): Promise<Keys> {
    await this.load();
    if (this.keys) return this.keys;
    const keys: Keys = { ...makeOwnerKeys(), secret: randomBytes(24).toString('base64url') };
    if (this.opts.vault.available()) {
      await fs.mkdir(this.opts.dataDir, { recursive: true });
      const tmp = `${this.keyFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, this.opts.vault.encrypt(JSON.stringify(keys)));
      await fs.rename(tmp, this.keyFile);
      this.keySaved = true;
    }
    this.keys = keys;
    return keys;
  }

  private linkFor(id: string, k: Keys): string | null {
    return this.saved.relay ? `${this.saved.relay}/c/${id}.${k.pub}` : null;
  }

  private nowMs(): number { return this.opts.now?.() ?? Date.now(); }

  /** The DMA check page: whether its 3 hours have started, and whether they're over. */
  async dmaPage(): Promise<DmaPageState> {
    await this.load();
    return dmaPageState(this.saved.dmaStartedAt, this.nowMs());
  }

  /** Opening the page starts its 3 hours (once; opening it again doesn't add time). */
  async startDmaPage(): Promise<DmaPageState> {
    await this.load();
    if (!this.saved.dmaStartedAt) {
      this.saved.dmaStartedAt = new Date(this.nowMs()).toISOString();
      await this.persist();
    }
    return dmaPageState(this.saved.dmaStartedAt, this.nowMs());
  }

  /** Scans this PC's hardware with the checker's own DMA part (read-only). One scan at a time. */
  async scanDma(): Promise<DmaScanResult> {
    const page = await this.dmaPage();
    if (page.expired) throw new Error('The DMA check page\'s 3 hours are over.');
    if (!page.startedAt) throw new Error('Open the DMA check page first.');
    this.dmaRunning ??= this.runDmaScan().finally(() => { this.dmaRunning = null; });
    return this.dmaRunning;
  }

  private async runDmaScan(): Promise<DmaScanResult> {
    const script = dmaScanScript(this.opts.checker);
    if (!script || !this.opts.runScript) throw new Error('The DMA scan isn\'t available in this build.');
    const t0 = this.nowMs();
    const out = await this.opts.runScript(script);
    const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
    let raw: unknown = null;
    try { raw = JSON.parse(json); } catch { /* handled below */ }
    const res = dmaScanResult(raw, new Date(this.nowMs()).toISOString(), Math.max(0, this.nowMs() - t0));
    if (!res) throw new Error('The hardware list couldn\'t be read.');
    return res;
  }

  async state(): Promise<PcCheckState> {
    await this.load();
    const k = await this.ownerKeys();
    const checks: PcCheckEntry[] = this.saved.checks.map((c) => ({
      ...c,
      link: this.linkFor(c.id, k),
      reports: this.saved.reports.filter((r) => r.checkId === c.id).length,
    }));
    return {
      relay: this.saved.relay,
      relayOk: this.saved.relayOk,
      relayMsg: this.saved.relayMsg,
      relayOld: this.saved.relayOld,
      keySaved: this.keySaved,
      keyNote: this.keyNote,
      checks,
      reports: this.saved.reports.map(({ remote: _r, ...s }) => s).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
      lastSync: this.saved.lastSync,
    };
  }

  /** Values to copy; the secret never goes to the window. */
  async secret(): Promise<string> { return (await this.ownerKeys()).secret; }
  relayCode(): string { return this.opts.relayWorker; }

  async setRelay(url: string): Promise<PcCheckState> {
    await this.load();
    const clean = cleanRelayUrl(url);
    if (clean === null) throw new Error('Use the relay\'s https address, like https://deism-check.you.workers.dev');
    if (clean !== this.saved.relay) { this.saved.relay = clean; this.saved.relayOk = null; this.saved.relayMsg = ''; }
    await this.persist();
    if (clean) await this.testRelay();
    return this.state();
  }

  /** Checks the relay is up, has its secrets, and accepts this PC's owner secret. */
  async testRelay(): Promise<PcCheckState> {
    await this.load();
    const k = await this.ownerKeys();
    const done = async (ok: boolean, msg: string) => { this.saved.relayOk = ok; this.saved.relayMsg = msg; await this.persist(); return this.state(); };
    if (!this.saved.relay) return done(false, 'No relay set.');
    try {
      const h = await this.http(`${this.saved.relay}/`, { signal: AbortSignal.timeout(10_000) });
      const info = (await h.json().catch(() => null)) as { service?: string; configured?: boolean; checker?: string } | null;
      if (info?.service !== 'deism-pc-check-relay') return done(false, 'That address isn\'t a Deism PC check relay.');
      if (!info.configured) return done(false, 'The relay is missing its secrets (GITHUB_TOKEN, REPO, OWNER_SECRET).');
      const r = await this.http(`${this.saved.relay}/reports`, { headers: { authorization: `Bearer ${k.secret}` }, signal: AbortSignal.timeout(20_000) });
      if (r.status === 401) return done(false, 'The relay\'s OWNER_SECRET doesn\'t match. Copy the owner secret again and update it in Cloudflare.');
      if (!r.ok) return done(false, (await r.text()).slice(0, 200) || `The relay said ${r.status}.`);
      this.saved.relayOld = info.checker !== checkerTag(this.opts.checker);
      return done(true, this.saved.relayOld ? OLD_RELAY : 'Connected. Reports are saved to your GitHub repository.');
    } catch (e) {
      return done(false, `Couldn't reach the relay (${(e as Error).message}).`);
    }
  }

  async createCheck(label: string): Promise<PcCheckState> {
    const k = await this.ownerKeys();
    const name = label.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || `Check ${this.saved.checks.length + 1}`;
    this.saved.checks.unshift({ id: makeCheckId(k.secret), label: name, createdAt: new Date().toISOString() });
    await this.persist();
    return this.state();
  }

  async deleteCheck(id: string): Promise<PcCheckState> {
    await this.load();
    this.saved.checks = this.saved.checks.filter((c) => c.id !== id);
    await this.persist();
    return this.state();
  }

  /** The check as a file to send yourself (no relay: the report is saved to their Desktop). */
  async checkFile(id: string): Promise<{ name: string; text: string }> {
    const k = await this.ownerKeys();
    const c = this.saved.checks.find((x) => x.id === id);
    if (!c) throw new Error('That check is gone.');
    return { name: `DeismPCCheck-${id.slice(0, 8)}.cmd`, text: cmdFile('', `${id}.${k.pub}`, this.opts.checker) };
  }

  /** Decrypt, check and store one report. Returns its summary (or the existing one). */
  private async take(data: Buffer, source: 'relay' | 'file', remote: string | null): Promise<Saved['reports'][number]> {
    const k = await this.ownerKeys();
    if (data.length > MAX_FILE) throw new Error('That file is too big to be a report.');
    // Files sent by hand may be the base64 text the relay stores.
    const raw = data.subarray(0, 5).toString('latin1') === 'DSPC1' ? data : Buffer.from(data.toString('latin1').trim(), 'base64');
    const report = cleanReport(JSON.parse(openReport(raw, k)));
    if (!report) throw new Error('The report is damaged or from an older version.');
    const { verdict, findings } = analyzePcReport(report);
    const id = `${report.checkId.slice(0, 12)}-${Date.parse(report.createdAt).toString(36)}`;
    const existing = this.saved.reports.find((r) => r.id === id);
    if (existing) return existing;
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, `${id}.json`), JSON.stringify(report));
    const check = this.saved.checks.find((c) => c.id === report.checkId);
    const summary: Saved['reports'][number] = {
      id,
      checkId: report.checkId,
      label: check?.label ?? 'Unknown check',
      receivedAt: new Date().toISOString(),
      createdAt: report.createdAt,
      verdict,
      high: findings.filter((f) => f.level === 'high').length,
      medium: findings.filter((f) => f.level === 'medium').length,
      info: findings.filter((f) => f.level === 'info').length,
      files: report.files.length,
      admin: report.admin,
      source,
      remote,
    };
    this.saved.reports.push(summary);
    return summary;
  }

  async importFile(file: string): Promise<{ state: PcCheckState; id: string }> {
    await this.load();
    const st = await fs.stat(file);
    if (st.size > MAX_FILE) throw new Error('That file is too big to be a report.');
    const s = await this.take(await fs.readFile(file), 'file', null);
    await this.persist();
    return { state: await this.state(), id: s.id };
  }

  /** Download new reports from the relay. */
  async sync(): Promise<{ state: PcCheckState; added: number; failed: number; fresh: PcReportSummary[] }> {
    await this.load();
    const k = await this.ownerKeys();
    if (!this.saved.relay) throw new Error('Set up the relay first, or open a report file.');
    const auth = { authorization: `Bearer ${k.secret}` };
    // The relay's check version (cheap), so an outdated relay is pointed out without a manual test.
    const info = (await this.http(`${this.saved.relay}/`, { signal: AbortSignal.timeout(10_000) }).then((h) => h.json()).catch(() => null)) as { service?: string; checker?: string } | null;
    if (info?.service === 'deism-pc-check-relay') {
      const old = info.checker !== checkerTag(this.opts.checker);
      if (old !== this.saved.relayOld && this.saved.relayOk) this.saved.relayMsg = old ? OLD_RELAY : 'Connected. Reports are saved to your GitHub repository.';
      this.saved.relayOld = old;
    }
    const r = await this.http(`${this.saved.relay}/reports`, { headers: auth, signal: AbortSignal.timeout(30_000) });
    if (r.status === 401) throw new Error('The relay\'s OWNER_SECRET doesn\'t match this PC\'s.');
    if (!r.ok) throw new Error((await r.text()).slice(0, 200) || `The relay said ${r.status}.`);
    const list = ((await r.json()) as { reports?: { path: string }[] }).reports ?? [];
    const have = new Set(this.saved.reports.map((x) => x.remote).filter((x): x is string => !!x));
    let added = 0;
    let failed = 0;
    const fresh: PcReportSummary[] = [];
    for (const item of newReports(list, have)) {
      try {
        const d = await this.http(`${this.saved.relay}/report?path=${encodeURIComponent(item.path)}`, { headers: auth, signal: AbortSignal.timeout(60_000) });
        if (!d.ok) throw new Error(String(d.status));
        const before = this.saved.reports.length;
        const s = await this.take(Buffer.from(await d.arrayBuffer()), 'relay', item.path);
        if (!s.remote) s.remote = item.path;
        if (this.saved.reports.length > before) {
          added++;
          fresh.push(s);
        }
      } catch { failed++; }
    }
    this.saved.lastSync = new Date().toISOString();
    await this.persist();
    return { state: await this.state(), added, failed, fresh };
  }

  async report(id: string): Promise<PcReportView> {
    await this.load();
    const s = this.saved.reports.find((r) => r.id === id);
    if (!s) throw new Error('That report is gone.');
    const report = cleanReport(JSON.parse(await fs.readFile(path.join(this.dir, `${id}.json`), 'utf8'))) as PcReport;
    const { remote: _r, ...summary } = s;
    const check = this.saved.checks.find((c) => c.id === s.checkId);
    return { summary: { ...summary, label: check?.label ?? summary.label }, report, findings: analyzePcReport(report).findings };
  }

  /** Delete a report here and, if it came from the relay, from the GitHub repository too. */
  async deleteReport(id: string): Promise<PcCheckState> {
    await this.load();
    const s = this.saved.reports.find((r) => r.id === id);
    if (!s) return this.state();
    if (s.remote && this.saved.relay) {
      const k = await this.ownerKeys();
      const r = await this.http(`${this.saved.relay}/report?path=${encodeURIComponent(s.remote)}`, { method: 'DELETE', headers: { authorization: `Bearer ${k.secret}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (!r?.ok) throw new Error('Couldn\'t delete it from the relay. Try again when it\'s reachable.');
    }
    this.saved.reports = this.saved.reports.filter((r) => r.id !== id);
    await fs.rm(path.join(this.dir, `${id}.json`), { force: true });
    await this.persist();
    return this.state();
  }
}
