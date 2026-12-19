/**
 * Game profiles: watches running processes and, when a profiled game starts,
 * applies its EQ preset, power plan, resolution, screen colour and RGB. When the game
 * exits (or "Stop" is pressed) everything is put back the way it was.
 */
import { randomBytes } from 'node:crypto';
import type { EqCurve } from '../../shared/eq';
import { parseGameProfile } from '../../shared/system';
import type { DetectedGame, GameProfile, GamesSnapshot, Notice, ScreenModes } from '../../shared/types';
import type { Store } from '../store';
import type { SystemService } from '../system/service';

export interface EqHooks {
  eqState(): { curve: EqCurve; activePresetId: string | null };
  applyPreset(id: string): Promise<unknown>;
  restoreEq(curve: EqCurve, activePresetId: string | null): Promise<unknown>;
}

interface Active {
  profileId: string;
  reason: 'game' | 'manual';
  game: string | null;
  before: { eq: { curve: EqCurve; activePresetId: string | null }; plan: string | null; planChanged: boolean; screen: boolean; color: boolean; rgb: boolean };
}

export class GameManager {
  private active: Active | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** Applying and undoing profiles one at a time: overlapping runs would record a profile's own plan and EQ as the "before" to restore. */
  private chain: Promise<unknown> = Promise.resolve();
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private notice: Notice | null = null;

  constructor(
    private readonly store: Store,
    private readonly eq: EqHooks,
    private readonly system: SystemService,
    private readonly opts: { processes: () => Promise<string[]>; detect: () => Promise<DetectedGame[]>; onChange: () => void; intervalMs?: number },
  ) {}

  start(): void {
    this.stopWatching();
    this.timer = setInterval(() => void this.poll(), this.opts.intervalMs ?? 3000);
    this.timer.unref?.();
    void this.poll();
  }

  stopWatching(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private profiles(): GameProfile[] {
    return this.store.get().gameProfiles;
  }

  snapshot(): GamesSnapshot {
    return {
      profiles: this.profiles(),
      autoSwitch: this.store.get().settings.autoProfiles,
      activeProfileId: this.active?.profileId ?? null,
      activeReason: this.active?.reason ?? null,
      runningGame: this.active?.game ?? null,
    };
  }

  takeNotice(): Notice | null {
    const n = this.notice;
    this.notice = null;
    return n;
  }

  /** One watcher tick: find the first enabled profile whose program is running. */
  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    return this.serial(() => this.pollNow()).finally(() => {
      this.busy = false;
    });
  }

  private async pollNow(): Promise<void> {
    if (!this.store.get().settings.autoProfiles) {
      if (this.active?.reason === 'game') await this.deactivate();
      return;
    }
    if (this.active?.reason === 'manual') return;
    const running = new Map((await this.opts.processes()).map((p) => [p.toLowerCase(), p]));
    const hit = this.profiles().find((p) => p.enabled && p.exes.some((e) => running.has(e.toLowerCase())));
    if (hit && this.active?.profileId !== hit.id) {
      const exe = hit.exes.find((e) => running.has(e.toLowerCase())) ?? null;
      await this.activate(hit, 'game', exe);
    } else if (!hit && this.active?.reason === 'game') {
      await this.deactivate();
    }
  }

  private async activate(p: GameProfile, reason: Active['reason'], game: string | null): Promise<void> {
    if (this.active) await this.deactivate(false);
    const allow = this.store.get().settings.allowSystemChanges;
    const errors: string[] = [];
    const before: Active['before'] = { eq: this.eq.eqState(), plan: await this.system.activePlan().catch(() => null), planChanged: false, screen: false, color: false, rgb: false };
    if (p.eqPresetId) await this.eq.applyPreset(p.eqPresetId).catch((e: Error) => errors.push(`EQ: ${e.message}`));
    if (allow) {
      if (p.powerPlan !== 'unchanged') {
        await this.system.applyPlan(p.powerPlan).then(() => (before.planChanged = true), (e: Error) => errors.push(`Power plan: ${e.message}`));
      }
      // Resolution first: changing it resets the screen's colour, which is set next.
      if (p.resolution.enabled) {
        try {
          const r = this.system.applyResolution(p.resolution);
          before.screen = true;
          if (r.note) errors.push(`Resolution: ${r.note}`);
        } catch (e) {
          errors.push(`Resolution: ${(e as Error).message}`);
        }
        if (before.screen && !p.display.enabled && this.system.baseColor) {
          try {
            this.system.applyColor(this.system.baseColor);
          } catch {
            /* display unavailable */
          }
        }
      }
      if (p.display.enabled) {
        try {
          const r = this.system.applyColor(p.display);
          before.color = true;
          if (r.refused.length) errors.push(`Windows refused the screen colour on ${r.refused.join(', ')} (too extreme)`);
        } catch (e) {
          errors.push(`Screen colour: ${(e as Error).message}`);
        }
      }
      if (p.rgb.enabled) {
        try {
          this.system.rgbSetAll(p.rgb.color);
          before.rgb = true;
        } catch (e) {
          errors.push(`RGB: ${(e as Error).message}`);
        }
      }
    } else if (p.powerPlan !== 'unchanged' || p.display.enabled || p.rgb.enabled || p.resolution.enabled) {
      errors.push('Resolution, screen colour, RGB and power plan were skipped because "Allow system changes" is off');
    }
    this.active = { profileId: p.id, reason, game, before };
    this.notice = errors.length
      ? { level: 'warning', message: `Profile "${p.name}": ${errors.join('; ')}` }
      : { level: 'info', message: `Profile "${p.name}" applied${game ? ` for ${game}` : ''}.` };
    this.opts.onChange();
  }

  private async deactivate(emit = true): Promise<void> {
    const a = this.active;
    if (!a) return;
    this.active = null;
    await this.eq.restoreEq(a.before.eq.curve, a.before.eq.activePresetId).catch(() => undefined);
    if (a.before.planChanged && a.before.plan) await this.system.setPlanGuid(a.before.plan).catch(() => undefined);
    // Resolution back first: that resets the colour, which is put back after it.
    if (a.before.screen) {
      try {
        this.system.restoreResolution();
      } catch {
        /* display unavailable */
      }
    }
    if (a.before.color || (a.before.screen && this.system.baseColor)) this.system.restoreBaseColor();
    if (a.before.rgb) this.system.rgbRestoreBase();
    if (emit) this.opts.onChange();
  }

  // ----- user actions ---------------------------------------------------------

  async test(id: string): Promise<void> {
    const p = this.profiles().find((x) => x.id === id);
    if (!p) throw new Error('Profile not found');
    await this.serial(() => this.activate(p, 'manual', null));
  }

  async stop(): Promise<void> {
    await this.serial(() => this.deactivate());
  }

  async save(input: unknown): Promise<GameProfile> {
    const raw = (input ?? {}) as { id?: unknown };
    const isNew = !(typeof raw.id === 'string' && this.profiles().some((p) => p.id === raw.id));
    const profile = parseGameProfile(input, `game:${randomBytes(8).toString('hex')}`);
    if (isNew && this.profiles().length >= 100) throw new Error('Profile limit reached');
    await this.store.update((d) => {
      const i = d.gameProfiles.findIndex((p) => p.id === profile.id);
      if (i >= 0) d.gameProfiles[i] = profile;
      else d.gameProfiles.push(profile);
    });
    // Re-apply if the edited profile is the active one.
    await this.serial(async () => {
      if (this.active?.profileId === profile.id) await this.activate(profile, this.active.reason, this.active.game);
    });
    return profile;
  }

  async remove(id: string): Promise<void> {
    await this.serial(async () => {
      if (this.active?.profileId === id) await this.deactivate();
    });
    await this.store.update((d) => {
      d.gameProfiles = d.gameProfiles.filter((p) => p.id !== id);
    });
  }

  /** The main screen's resolutions, for a profile's Resolution tab. */
  screenModes(): ScreenModes {
    return this.system.screenModes();
  }

  detect(): Promise<DetectedGame[]> {
    return this.opts.detect();
  }

  /** On quit: restore everything a running profile changed. */
  async shutdown(): Promise<void> {
    this.stopWatching();
    await this.serial(() => this.deactivate(false));
  }
}
