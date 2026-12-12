/**
 * Per-game setups, the recommendation for this PC, the game's own settings
 * (read-only) and share codes. Applying a setup saves it in the game profile
 * (screen colour, power plan) and writes the NVIDIA/CPU-priority part through
 * GraphicsService, so it only takes effect while the game runs (driver
 * settings are per game anyway).
 */
import { execFile } from 'node:child_process';
import { ValidationError } from '../../shared/eq';
import { type GameLibraryView, type ResolvedSetup, type SharePreview, type SharedSetup, gameFor, pcInfoFrom, recommendSetup, setupsFor } from '../../shared/gamelib';
import { NV_KEYS, type GameTuneView, type NvChange, type NvKey } from '../../shared/nvidia';
import { NEUTRAL_COLOR, type GameProfile, type PcSpecs } from '../../shared/types';
import type { GraphicsService } from '../system/nvidia';
import { CONNECTED_GAMES, type ConfigRoots, readGameSettings } from './gameconfig';
import type { GameManager } from './manager';
import { decodeShare, encodeShare } from './sharecode';

/** Steam's install folder from the registry (HKCU, read-only). */
export function steamPath(): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) =>
    execFile('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      const m = err ? null : /SteamPath\s+REG_SZ\s+(.+)/i.exec(String(out));
      resolve(m ? m[1]!.trim().replace(/\//g, '\\') : null);
    }),
  );
}

export class GameLibrary {
  constructor(
    private readonly games: GameManager,
    private readonly graphics: GraphicsService,
    private readonly opts: {
      specs: () => Promise<PcSpecs | null>;
      /** null = don't read game settings files (test mode without fixtures). */
      roots: () => Promise<ConfigRoots | null>;
    },
  ) {}

  private profile(id: string): GameProfile {
    const p = this.games.snapshot().profiles.find((x) => x.id === id);
    if (!p) throw new ValidationError('That game profile no longer exists');
    return p;
  }

  async view(id: string): Promise<GameLibraryView> {
    const p = this.profile(id);
    const game = gameFor(p.exes);
    const pc = pcInfoFrom(await this.opts.specs().catch(() => null));
    const roots = await this.opts.roots().catch(() => null);
    const inGame = game && roots ? await readGameSettings(game, pc, roots).catch(() => null) : null;
    return { profileId: p.id, game, pc, setups: setupsFor(game, pc), recommended: recommendSetup(game, pc), inGame, connected: game !== null && CONNECTED_GAMES.includes(game.key) };
  }

  /** Apply a ready-made setup (or the recommendation) to a game. */
  async applySetup(id: string, setupId: string): Promise<{ profile: GameProfile; tune: GameTuneView }> {
    const v = await this.view(id);
    const s = setupId === 'recommended' ? v.recommended : v.setups.find((x) => x.id === setupId);
    if (!s) throw new ValidationError('Unknown setup');
    return this.applyResolved(this.profile(id), s);
  }

  private async applyResolved(p: GameProfile, s: Pick<ResolvedSetup, 'nvidia' | 'color' | 'cpu' | 'powerPlan'>): Promise<{ profile: GameProfile; tune: GameTuneView }> {
    const display = s.color ? { enabled: true, ...s.color } : { ...p.display, enabled: false };
    const profile = await this.games.save({ ...p, display, powerPlan: s.powerPlan });
    const change: NvChange = this.graphics.state().available ? s.nvidia : {};
    const tune = await this.graphics.applyGame(profile, change, s.cpu);
    return { profile, tune };
  }

  /** A code with this game's current setup. */
  async share(id: string): Promise<string> {
    const p = this.profile(id);
    if (!p.exes.length) throw new ValidationError('Add the game\'s program name (.exe) to the profile first.');
    const tune = await this.graphics.gameView(p);
    const nvidia: Partial<Record<NvKey, number | null>> = {};
    for (const x of tune.nvidia.values) if (x.value !== null && !x.nvidiaDefault) nvidia[x.key] = x.value;
    const setup: SharedSetup = {
      name: p.name,
      exes: p.exes,
      nvidia,
      color: p.display.enabled ? { brightness: p.display.brightness, contrast: p.display.contrast, gamma: p.display.gamma, temperature: p.display.temperature, vibrance: p.display.vibrance, hue: p.display.hue } : null,
      cpu: tune.cpuPriority,
      powerPlan: p.powerPlan,
      eqPresetId: p.eqPresetId?.startsWith('builtin:') ? p.eqPresetId : null,
    };
    return encodeShare(setup);
  }

  private match(s: SharedSetup): GameProfile | null {
    const ps = this.games.snapshot().profiles;
    const exes = new Set(s.exes.map((e) => e.toLowerCase()));
    return ps.find((p) => p.exes.some((e) => exes.has(e.toLowerCase()))) ?? ps.find((p) => p.name.toLowerCase() === s.name.toLowerCase()) ?? null;
  }

  preview(code: unknown): SharePreview {
    const setup = decodeShare(code);
    const m = this.match(setup);
    return { setup, matchId: m?.id ?? null, matchName: m?.name ?? null };
  }

  /** Create or update the game's profile from a code and apply it. */
  async applyCode(code: unknown): Promise<{ profile: GameProfile; tune: GameTuneView; created: boolean }> {
    const s = decodeShare(code);
    let p = this.match(s);
    const created = p === null;
    if (!p) {
      p = await this.games.save({
        name: s.name,
        exes: s.exes,
        enabled: true,
        eqPresetId: null,
        rgb: { enabled: false, color: '#5ee1ff' },
        display: { enabled: false, ...NEUTRAL_COLOR },
        powerPlan: 'unchanged',
        steamAppId: null,
      });
    } else {
      // Make sure the profile knows every program the code names.
      const have = new Set(p.exes.map((e) => e.toLowerCase()));
      const extra = s.exes.filter((e) => !have.has(e.toLowerCase()));
      if (extra.length) p = await this.games.save({ ...p, exes: [...p.exes, ...extra].slice(0, 12) });
    }
    if (s.eqPresetId) p = await this.games.save({ ...p, eqPresetId: s.eqPresetId });
    // Settings the code doesn't mention go back to the global/NVIDIA value, so the result matches the sender's.
    const nvidia = Object.fromEntries(NV_KEYS.map((k) => [k, s.nvidia[k] ?? null])) as Record<NvKey, number | null>;
    const r = await this.applyResolved(p, { nvidia, color: s.color, cpu: s.cpu, powerPlan: s.powerPlan });
    return { ...r, created };
  }
}
