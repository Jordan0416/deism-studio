/** Audio page: devices, defaults, volume/mute and mixer apps. Windows remembers every change itself. */
import { existsSync } from 'node:fs';
import type { AudioSnapshot } from '../../shared/types';
import { type InstalledEntry, KNOWN_MIXERS, matchVendors } from '../system/vendors';
import { type AudioBackend, isEndpointId } from './coreaudio';

export class AudioService {
  private mixerExe = new Map<string, string>();
  private error: string | null = null;

  constructor(
    private readonly backend: AudioBackend,
    private readonly opts: { installed: () => Promise<InstalledEntry[]>; processes: () => Promise<string[]> },
  ) {}

  async snapshot(): Promise<AudioSnapshot> {
    let endpoints: AudioSnapshot['endpoints'] = [];
    try {
      endpoints = await this.backend.list();
      this.error = null;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
    const [installed, procs] = await Promise.all([this.opts.installed().catch(() => []), this.opts.processes().catch(() => [])]);
    const mixers = matchVendors(installed, procs, existsSync, KNOWN_MIXERS);
    this.mixerExe = new Map(mixers.filter((m) => m.exe).map((m) => [m.id, m.exe!]));
    return { endpoints, dryRun: this.backend.dryRun, mixerApps: mixers.map(({ exe: _e, ...m }) => m), error: this.error };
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
    const list = await this.backend.list();
    if (!list.some((e) => e.id === id)) throw new Error('That device is not connected');
    await this.backend.setDefault(id);
  }

  close(): void {
    this.backend.close();
  }
}
