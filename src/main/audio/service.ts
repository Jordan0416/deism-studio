/**
 * Audio page: devices, defaults, volume/mute, enable/disable, mixer apps.
 * Windows remembers every change itself. Clicks use the fast endpoints-only
 * path; the slower installed-programs scan runs only on a full refresh.
 */
import { existsSync } from 'node:fs';
import type { AudioSnapshot, VendorApp } from '../../shared/types';
import { type InstalledEntry, KNOWN_MIXERS, matchVendors } from '../system/vendors';
import { type AudioBackend, isEndpointId } from './coreaudio';

export class AudioService {
  private mixerExe = new Map<string, string>();
  private mixers: VendorApp[] = [];
  private mixersAt = 0;
  private error: string | null = null;

  constructor(
    private readonly backend: AudioBackend,
    private readonly opts: { installed: () => Promise<InstalledEntry[]>; processes: () => Promise<string[]> },
  ) {}

  private async refreshMixers(force: boolean): Promise<void> {
    if (!force && Date.now() - this.mixersAt < 60_000) return;
    const [installed, procs] = await Promise.all([this.opts.installed().catch(() => []), this.opts.processes().catch(() => [])]);
    const found = matchVendors(installed, procs, existsSync, KNOWN_MIXERS);
    this.mixerExe = new Map(found.filter((m) => m.exe).map((m) => [m.id, m.exe!]));
    this.mixers = found.map(({ exe: _e, ...m }) => m);
    this.mixersAt = Date.now();
  }

  /** Full snapshot (devices + mixer apps). `rescanApps` forces the slower installed-programs scan. */
  async snapshot(rescanApps = false): Promise<AudioSnapshot> {
    const [endpoints] = await Promise.all([this.endpoints(), this.refreshMixers(rescanApps)]);
    return { endpoints, dryRun: this.backend.dryRun, mixerApps: this.mixers, error: this.error };
  }

  /** Fast path used after clicks and for auto-refresh. */
  async quick(): Promise<AudioSnapshot> {
    return { endpoints: await this.endpoints(), dryRun: this.backend.dryRun, mixerApps: this.mixers, error: this.error };
  }

  private async endpoints(): Promise<AudioSnapshot['endpoints']> {
    try {
      const list = await this.backend.list();
      this.error = null;
      return list;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return [];
    }
  }

  mixerPath(id: string): string | null {
    const p = this.mixerExe.get(id);
    return p && existsSync(p) ? p : null;
  }

  async setVolume(id: string, percent: number): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Unknown audio device');
    await this.backend.setVolume(id, Math.round(Math.min(100, Math.max(0, percent))));
  }

  async setMute(id: string, muted: boolean): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Unknown audio device');
    await this.backend.setMute(id, muted);
  }

  async setDefault(id: string): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Unknown audio device');
    await this.backend.setDefault(id);
  }

  /** Turn a device on or off in Windows (same as Sound settings > Enable / Disable). */
  async setEnabled(id: string, on: boolean): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Unknown audio device');
    await this.backend.setEnabled(id, on);
  }

  close(): void {
    this.backend.close();
  }
}
