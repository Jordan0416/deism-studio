/**
 * What Gaming Boost does beyond the Windows switches:
 *  - NVIDIA: the global "Power management mode" set to Prefer maximum
 *    performance (the value before is remembered and put back when Boost
 *    turns off).
 *  - While a game runs: the game gets High CPU priority and known background
 *    apps (sync clients, launchers' web helpers, updaters, browsers) drop to
 *    Below normal. Everything goes back when the game closes or Boost turns
 *    off. Only processes that were at Normal are touched, never realtime,
 *    never other users' or protected processes.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { BoostStatus } from '../../shared/types';
import { getPriorityClass, setPriorityClass } from './native';
import { listProcessIds } from './processes';

export const NORMAL = 0x20;
export const HIGH = 0x80;
export const BELOW_NORMAL = 0x4000;

/** Lowered while a game runs. Nothing voice/audio related (Discord, Spotify) so calls and music don't stutter. */
export const BACKGROUND_APPS: readonly string[] = [
  'OneDrive.exe', 'Dropbox.exe', 'GoogleDriveFS.exe', 'Creative Cloud.exe', 'CCXProcess.exe', 'AdobeIPCBroker.exe',
  'steamwebhelper.exe', 'EpicGamesLauncher.exe', 'EpicWebHelper.exe', 'EADesktop.exe', 'Battle.net.exe', 'GalaxyClient.exe',
  'msedge.exe', 'chrome.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'opera_gx.exe',
  'ms-teams.exe', 'Teams.exe', 'slack.exe', 'MicrosoftEdgeUpdate.exe', 'GoogleUpdate.exe', 'SearchApp.exe', 'PhoneExperienceHost.exe',
];

export interface PriorityBackend {
  readonly dryRun: boolean;
  list(): Promise<{ name: string; pid: number }[]>;
  get(pid: number): number | null;
  set(pid: number, cls: number): boolean;
}

export class RealPriority implements PriorityBackend {
  readonly dryRun = false;
  list() {
    return listProcessIds();
  }
  get(pid: number) {
    return getPriorityClass(pid);
  }
  set(pid: number, cls: number) {
    return setPriorityClass(pid, cls);
  }
}

/** Test mode: the real process list, priorities only in memory. */
export class DryRunPriority implements PriorityBackend {
  readonly dryRun = true;
  readonly classes = new Map<number, number>();
  readonly log: string[] = [];
  constructor(private readonly lister: () => Promise<{ name: string; pid: number }[]> = listProcessIds) {}
  list() {
    return this.lister();
  }
  get(pid: number) {
    return this.classes.get(pid) ?? NORMAL;
  }
  set(pid: number, cls: number) {
    this.classes.set(pid, cls);
    this.log.push(`${pid}=${cls.toString(16)}`);
    return true;
  }
}

export interface BoostNvidia {
  /** Current global power mode (1 = max performance, null = driver default); undefined = no NVIDIA driver. */
  power(): number | null | undefined;
  /** Set it without an administrator prompt. */
  setPower(v: number | null): Promise<'ok' | 'admin' | 'unavailable'>;
}

interface Persisted {
  /** NVIDIA power mode before Boost set it; absent = Boost didn't change it. */
  nvBefore?: number | null;
}

export class BoostService {
  private on = false;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private game: { name: string; pid: number; orig: number } | null = null;
  private lowered = new Map<number, { name: string; orig: number }>();
  private nv: BoostStatus['nvidia'] = 'off';
  private p: Persisted = {};

  constructor(
    private readonly prio: PriorityBackend,
    private readonly opts: {
      file: string;
      /** Program names that count as games (profiles and known games). */
      games: () => string[];
      nvidia: BoostNvidia;
      onChange: (s: BoostStatus) => void;
      intervalMs?: number;
      /** Our own process, never touched. */
      selfPid?: number;
    },
  ) {}

  async load(): Promise<void> {
    try {
      const o = JSON.parse(await fs.readFile(this.opts.file, 'utf8')) as Persisted;
      if ('nvBefore' in o && (o.nvBefore === null || Number.isInteger(o.nvBefore))) this.p = { nvBefore: o.nvBefore };
    } catch {
      /* first run */
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.opts.file), { recursive: true });
    await fs.writeFile(`${this.opts.file}.tmp`, JSON.stringify(this.p));
    await fs.rename(`${this.opts.file}.tmp`, this.opts.file);
  }

  status(): BoostStatus {
    return {
      on: this.on,
      game: this.game?.name ?? null,
      gamePriority: this.game !== null,
      lowered: [...new Set([...this.lowered.values()].map((x) => x.name))].sort(),
      nvidia: this.nv,
      dryRun: this.prio.dryRun,
    };
  }

  private emit(): void {
    this.opts.onChange(this.status());
  }

  async enable(): Promise<BoostStatus> {
    this.on = true;
    const cur = this.opts.nvidia.power();
    if (cur === undefined) this.nv = 'unavailable';
    else if (cur === 1) this.nv = 'set';
    else {
      const r = await this.opts.nvidia.setPower(1).catch(() => 'unavailable' as const);
      if (r === 'ok') {
        // Remember the original only the first time (a restart with Boost on keeps the first value).
        if (!('nvBefore' in this.p)) this.p = { nvBefore: cur };
        await this.save().catch(() => undefined);
        this.nv = 'set';
      } else this.nv = r === 'admin' ? 'needs-admin' : 'unavailable';
    }
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), this.opts.intervalMs ?? 4000);
      this.timer.unref?.();
    }
    await this.tick();
    this.emit();
    return this.status();
  }

  async disable(): Promise<BoostStatus> {
    this.on = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.restoreProcesses();
    if ('nvBefore' in this.p) {
      const r = await this.opts.nvidia.setPower(this.p.nvBefore ?? null).catch(() => 'unavailable' as const);
      if (r === 'ok' || r === 'unavailable') {
        this.p = {};
        await this.save().catch(() => undefined);
      }
    }
    this.nv = 'off';
    this.emit();
    return this.status();
  }

  /** On quit: put processes back (the NVIDIA setting stays while Boost is on). */
  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.restoreProcesses();
  }

  private restoreProcesses(): void {
    // Only put back what still has the value we set (the user may have changed it since).
    if (this.game && this.prio.get(this.game.pid) === HIGH) this.prio.set(this.game.pid, this.game.orig);
    this.game = null;
    for (const [pid, x] of this.lowered) if (this.prio.get(pid) === BELOW_NORMAL) this.prio.set(pid, x.orig);
    this.lowered.clear();
  }

  /** One watcher step: find a running game, raise it, lower background apps; undo when it's gone. */
  async tick(): Promise<void> {
    if (!this.on || this.busy) return;
    this.busy = true;
    try {
      const procs = (await this.prio.list()).filter((p) => p.pid !== this.opts.selfPid);
      // Turned off while the process list was being read: change nothing (it was all put back).
      if (!this.on) return;
      const games = new Set(this.opts.games().map((g) => g.toLowerCase()));
      const running = procs.find((p) => games.has(p.name.toLowerCase()));
      const before = JSON.stringify(this.status());
      if (!running) {
        if (this.game || this.lowered.size) this.restoreProcesses();
      } else {
        if (this.game && this.game.pid !== running.pid) this.restoreProcesses();
        if (!this.game) {
          const orig = this.prio.get(running.pid);
          if (orig === NORMAL || orig === 0x8000) {
            if (this.prio.set(running.pid, HIGH)) this.game = { name: running.name, pid: running.pid, orig };
          } else if (orig === HIGH) this.game = { name: running.name, pid: running.pid, orig: HIGH }; // already high (e.g. CPU priority setting)
        }
        const bg = new Set(BACKGROUND_APPS.map((b) => b.toLowerCase()));
        const alive = new Set(procs.map((p) => p.pid));
        for (const pid of [...this.lowered.keys()]) if (!alive.has(pid)) this.lowered.delete(pid);
        for (const p of procs) {
          if (!bg.has(p.name.toLowerCase()) || this.lowered.has(p.pid)) continue;
          if (this.prio.get(p.pid) === NORMAL && this.prio.set(p.pid, BELOW_NORMAL)) this.lowered.set(p.pid, { name: p.name, orig: NORMAL });
        }
      }
      if (JSON.stringify(this.status()) !== before) this.emit();
    } finally {
      this.busy = false;
    }
  }
}
