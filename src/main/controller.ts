/**
 * Application controller: owns the persisted state, the Equalizer APO
 * adapter and the rules that connect them. No Electron imports, so it can
 * be exercised directly in tests.
 */
import {
  BAND_FREQUENCIES,
  type EqCurve,
  ValidationError,
  cloneCurve,
  curvesEqual,
  effectivePreamp,
  flatCurve,
  peakGain,
  requiredHeadroom,
  responseDb,
  serializeApo,
} from '../shared/eq';
import {
  BUILTIN_PRESETS,
  MAX_USER_PRESETS,
  type Preset,
  buildPresetFile,
  findBuiltin,
  parsePresetFile,
} from '../shared/presets';
import type { AppSnapshot, ApoStatus, AudioDevice, ConnectPreview, Measurement, Notice, Settings } from '../shared/types';
import { ApoAdapter } from './apo/adapter';
import { type DecodedWav, magnitudeDb, parseBenchmarkTrace } from './apo/measure';
import { AppError } from './errors';
import { Store, newUserPresetId } from './store';

export interface LiveTools {
  /** Read playback devices from the registry (read-only). */
  listDevices(): Promise<AudioDevice[] | null>;
  /** Run Equalizer APO's Benchmark on an impulse against the live config (read-only). */
  runBenchmark(configDir: string, device: AudioDevice | null): Promise<{ output: string; wav: DecodedWav }>;
  /** Launch the elevated helper with an empty plan (changes nothing). */
  probeElevation(): Promise<void>;
}

export interface ControllerOptions {
  appVersion: string;
  dataDir: string;
  backupDir: string;
  testOverrideDir: string | null;
  live?: LiveTools;
}

const DEVICE_CACHE_MS = 30_000;

export class Controller {
  private queue: Promise<unknown> = Promise.resolve();
  private notices: Notice[] = [];
  private applyNotice: Notice | null = null;
  private lastStatus: ApoStatus | null = null;
  private devices: { at: number; list: AudioDevice[] | null } | null = null;
  private lastMeasurement: Measurement | null = null;

  constructor(
    private readonly store: Store,
    private readonly adapter: ApoAdapter,
    private readonly opts: ControllerOptions,
  ) {}

  addNotices(n: Notice[]): void {
    this.notices.push(...n);
  }

  /** Latest game-profile message (replaces the previous one). */
  private transient: Notice | null = null;
  addTransientNotice(n: Notice): void {
    this.transient = n;
  }

  /** Serialize all operations that touch files. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private allPresets(): Preset[] {
    return [...BUILTIN_PRESETS.map((p) => ({ ...p, curve: cloneCurve(p.curve) })), ...this.store.get().userPresets];
  }

  private findPreset(id: string): Preset | undefined {
    return findBuiltin(id) ?? this.store.get().userPresets.find((p) => p.id === id);
  }

  private presetLabel(): string {
    const d = this.store.get();
    const p = d.activePresetId ? this.findPreset(d.activePresetId) : undefined;
    if (!p) return 'Custom';
    return curvesEqual(p.curve, d.curve) ? p.name : `${p.name} (modified)`;
  }

  /** The exact text our generated file should contain right now. */
  desiredGenerated(): string {
    const d = this.store.get();
    return serializeApo(d.curve, { autoHeadroom: d.settings.autoHeadroom, bypass: d.bypass, presetName: this.presetLabel() });
  }

  private get liveToolsAvailable(): boolean {
    return Boolean(this.opts.live) && !this.opts.testOverrideDir;
  }

  private async getDevices(force = false): Promise<AudioDevice[] | null> {
    if (!this.opts.live) return null;
    if (!force && this.devices && Date.now() - this.devices.at < DEVICE_CACHE_MS) return this.devices.list;
    const list = await this.opts.live.listDevices().catch(() => null);
    this.devices = { at: Date.now(), list };
    return list;
  }

  async snapshot(forceDevices = false): Promise<AppSnapshot> {
    const d = this.store.get();
    const [apo, devices] = await Promise.all([this.adapter.status(this.desiredGenerated()), this.getDevices(forceDevices)]);
    this.lastStatus = apo;
    const active = d.activePresetId ? this.findPreset(d.activePresetId) : undefined;
    const notices = [...this.notices];
    if (this.applyNotice) notices.push(this.applyNotice);
    if (this.transient) notices.push(this.transient);
    return {
      appVersion: this.opts.appVersion,
      curve: d.curve,
      bypass: d.bypass,
      activePresetId: active ? active.id : null,
      activePresetModified: active ? !curvesEqual(active.curve, d.curve) : false,
      presets: this.allPresets(),
      settings: d.settings,
      derived: {
        headroomDb: requiredHeadroom(d.curve),
        effectivePreampDb: effectivePreamp(d.curve, d.settings.autoHeadroom),
        peakGainDb: peakGain(d.curve, d.settings.autoHeadroom),
      },
      apo,
      devices,
      lastMeasurement: this.lastMeasurement,
      liveToolsAvailable: this.liveToolsAvailable,
      backupDir: this.opts.backupDir,
      dataDir: this.opts.dataDir,
      testOverrideDir: this.opts.testOverrideDir,
      notices,
    };
  }

  /** Status fingerprint used to decide whether to push an update. */
  statusKey(s: ApoStatus): string {
    return JSON.stringify({ ...s, checkedAt: undefined });
  }

  get previousStatus(): ApoStatus | null {
    return this.lastStatus;
  }

  /** While connected with live apply on, keep the generated file in sync. */
  private async liveApply(): Promise<void> {
    const d = this.store.get();
    if (!d.settings.liveApply) return;
    const desired = this.desiredGenerated();
    const st = await this.adapter.status(desired);
    if (st.kind !== 'connected' || st.inSync) return;
    try {
      await this.adapter.apply(desired);
      this.applyNotice = null;
    } catch (e) {
      this.applyNotice = { level: 'error', message: `Could not apply changes: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  private mutate(fn: (d: ReturnType<Store['get']>) => void): Promise<AppSnapshot> {
    return this.exclusive(async () => {
      await this.store.update(fn);
      await this.liveApply();
      return this.snapshot();
    });
  }

  getState(): Promise<AppSnapshot> {
    return this.exclusive(() => this.snapshot());
  }

  updateCurve(curve: EqCurve): Promise<AppSnapshot> {
    return this.mutate((d) => {
      d.curve = cloneCurve(curve);
    });
  }

  setBypass(bypass: boolean): Promise<AppSnapshot> {
    return this.mutate((d) => {
      d.bypass = bypass;
    });
  }

  resetCurve(): Promise<AppSnapshot> {
    return this.mutate((d) => {
      d.curve = flatCurve();
      d.activePresetId = 'builtin:flat';
    });
  }

  applyPreset(id: string): Promise<AppSnapshot> {
    const p = this.findPreset(id);
    if (!p) throw new ValidationError('That preset no longer exists');
    return this.mutate((d) => {
      d.curve = cloneCurve(p.curve);
      d.activePresetId = p.id;
    });
  }

  /** Current EQ (for game profiles to restore later). */
  eqState(): { curve: EqCurve; activePresetId: string | null } {
    const d = this.store.get();
    return { curve: cloneCurve(d.curve), activePresetId: d.activePresetId };
  }

  restoreEq(curve: EqCurve, activePresetId: string | null): Promise<AppSnapshot> {
    return this.mutate((d) => {
      d.curve = cloneCurve(curve);
      d.activePresetId = activePresetId;
    });
  }

  /** Apply the preset after the active one (wraps around). Used by the hotkey and tray. */
  cyclePreset(): Promise<AppSnapshot> {
    const all = this.allPresets();
    const idx = all.findIndex((p) => p.id === this.store.get().activePresetId);
    const next = all[(idx + 1) % all.length]!;
    return this.applyPreset(next.id);
  }

  presetList(): { id: string; name: string; active: boolean }[] {
    const active = this.store.get().activePresetId;
    return this.allPresets().map((p) => ({ id: p.id, name: p.name, active: p.id === active }));
  }

  get bypassed(): boolean {
    return this.store.get().bypass;
  }

  get settings(): Settings {
    return this.store.get().settings;
  }

  private assertUniqueName(name: string, exceptId?: string): void {
    const lower = name.toLowerCase();
    if (this.allPresets().some((p) => p.id !== exceptId && p.name.toLowerCase() === lower)) {
      throw new ValidationError(`A preset named "${name}" already exists`);
    }
  }

  savePreset(name: string): Promise<AppSnapshot> {
    this.assertUniqueName(name);
    if (this.store.get().userPresets.length >= MAX_USER_PRESETS) throw new ValidationError('Preset limit reached');
    return this.mutate((d) => {
      const id = newUserPresetId();
      d.userPresets.push({ id, name, builtIn: false, description: '', curve: cloneCurve(d.curve) });
      d.activePresetId = id;
    });
  }

  overwritePreset(id: string): Promise<AppSnapshot> {
    if (!this.store.get().userPresets.some((p) => p.id === id)) throw new ValidationError('Preset not found');
    return this.mutate((d) => {
      const p = d.userPresets.find((x) => x.id === id)!;
      p.curve = cloneCurve(d.curve);
      d.activePresetId = id;
    });
  }

  renamePreset(id: string, name: string): Promise<AppSnapshot> {
    if (!this.store.get().userPresets.some((p) => p.id === id)) throw new ValidationError('Preset not found');
    this.assertUniqueName(name, id);
    return this.mutate((d) => {
      d.userPresets.find((x) => x.id === id)!.name = name;
    });
  }

  deletePreset(id: string): Promise<AppSnapshot> {
    if (!this.store.get().userPresets.some((p) => p.id === id)) throw new ValidationError('Preset not found');
    return this.mutate((d) => {
      d.userPresets = d.userPresets.filter((p) => p.id !== id);
      if (d.activePresetId === id) d.activePresetId = null;
    });
  }

  /** Import validated presets; names that clash get a numeric suffix. */
  async importPresetText(text: string): Promise<{ snapshot: AppSnapshot; imported: number; warnings: string[] }> {
    let result: ReturnType<typeof parsePresetFile>;
    try {
      result = parsePresetFile(text);
    } catch (e) {
      throw e instanceof ValidationError ? new ValidationError(`Import failed: ${e.message}`) : e;
    }
    const existing = this.store.get().userPresets.length;
    if (existing + result.presets.length > MAX_USER_PRESETS) {
      throw new ValidationError(`Importing would exceed the limit of ${MAX_USER_PRESETS} presets`);
    }
    const taken = new Set(this.allPresets().map((p) => p.name.toLowerCase()));
    const added: Preset[] = result.presets.map((p) => {
      let name = p.name;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${p.name.slice(0, 34)} (${n})`;
      taken.add(name.toLowerCase());
      return { id: newUserPresetId(), name, builtIn: false, description: '', curve: p.curve };
    });
    const snapshot = await this.mutate((d) => {
      d.userPresets.push(...added);
    });
    return { snapshot, imported: added.length, warnings: result.warnings };
  }

  exportPresetText(ids: string[]): string {
    const presets = ids.map((id) => {
      const p = this.findPreset(id);
      if (!p) throw new ValidationError('A selected preset no longer exists');
      return p;
    });
    return JSON.stringify(buildPresetFile(presets, BAND_FREQUENCIES), null, 2) + '\n';
  }

  updateSettings(patch: Partial<Settings>): Promise<AppSnapshot> {
    return this.mutate((d) => {
      Object.assign(d.settings, patch);
    });
  }

  refreshStatus(forceDevices = false): Promise<AppSnapshot> {
    return this.exclusive(() => this.snapshot(forceDevices));
  }

  /**
   * Measure the live Equalizer APO chain with Benchmark.exe (read-only) and
   * compare against what Deism Studio's file should contribute.
   */
  measure(deviceGuid: string | null): Promise<AppSnapshot> {
    return this.exclusive(async () => {
      if (!this.liveToolsAvailable || !this.opts.live) {
        throw new AppError('VALIDATION', 'Measuring uses the real Equalizer APO configuration, so it is disabled in test mode.');
      }
      const st = await this.adapter.status(this.desiredGenerated());
      if (!st.configDir || !st.generatedFile) throw new AppError('NOT_INSTALLED', 'Equalizer APO was not found.');
      let device: AudioDevice | null = null;
      if (deviceGuid) {
        device = (await this.getDevices())?.find((x) => x.guid === deviceGuid.toLowerCase()) ?? null;
        if (!device) throw new ValidationError('That playback device is no longer available. Re-check and try again.');
      }
      const { output, wav } = await this.opts.live.runBenchmark(st.configDir, device);
      const trace = parseBenchmarkTrace(output, st.generatedFile);
      const d = this.store.get();
      const eff = effectivePreamp(d.curve, d.settings.autoHeadroom);
      const left = wav.channel(0);
      const bands = BAND_FREQUENCIES.map((freq) => ({
        freq,
        measuredDb: Math.round(magnitudeDb(left, wav.rate, freq) * 100) / 100,
        // Our file only contributes if the engine actually loaded it.
        expectedDb: trace.ourFileLoaded && !d.bypass ? Math.round((responseDb(freq, d.curve, wav.rate) + eff) * 100) / 100 : 0,
      }));
      const prev = this.lastMeasurement;
      let comparison: Measurement['comparison'] = null;
      if (prev && (prev.device?.guid ?? null) === (device?.guid ?? null)) {
        const cmp = bands.map((b, i) => ({
          freq: b.freq,
          measuredDelta: Math.round((b.measuredDb - prev.bands[i]!.measuredDb) * 100) / 100,
          expectedDelta: Math.round((b.expectedDb - prev.bands[i]!.expectedDb) * 100) / 100,
        }));
        comparison = {
          previousAt: prev.at,
          bands: cmp,
          maxErrorDb: Math.round(Math.max(...cmp.map((c) => Math.abs(c.measuredDelta - c.expectedDelta))) * 100) / 100,
          meaningful: cmp.some((c) => Math.abs(c.expectedDelta) >= 1),
        };
      }
      this.lastMeasurement = {
        at: new Date().toISOString(),
        device: device ? { guid: device.guid, name: device.name, adapter: device.adapter } : null,
        sampleRate: wav.rate,
        bypass: d.bypass,
        bands,
        ...trace,
        comparison,
      };
      return this.snapshot();
    });
  }

  /** Check the UAC/elevated-helper path without changing any file. */
  async probeElevation(): Promise<{ ok: true }> {
    if (!this.liveToolsAvailable || !this.opts.live) {
      throw new AppError('VALIDATION', 'The administrator test uses the real Equalizer APO install, so it is disabled in test mode.');
    }
    await this.opts.live.probeElevation();
    return { ok: true };
  }

  previewConnect(): Promise<ConnectPreview> {
    return this.exclusive(async () => (await this.adapter.previewConnect(this.desiredGenerated())).preview);
  }

  connect(token: string, elevate: boolean): Promise<AppSnapshot> {
    return this.exclusive(async () => {
      await this.adapter.connect(token, { elevate });
      this.applyNotice = null;
      return this.snapshot();
    });
  }

  previewDisconnect(): Promise<ConnectPreview> {
    return this.exclusive(async () => (await this.adapter.previewDisconnect()).preview);
  }

  disconnect(token: string, elevate: boolean): Promise<AppSnapshot> {
    return this.exclusive(async () => {
      await this.adapter.disconnect(token, { elevate });
      this.applyNotice = null;
      return this.snapshot();
    });
  }

  applyNow(force: boolean): Promise<AppSnapshot> {
    return this.exclusive(async () => {
      await this.adapter.apply(this.desiredGenerated(), { force });
      this.applyNotice = null;
      return this.snapshot();
    });
  }

  /** Used by the uninstaller: remove our block/file if they are intact. */
  async uninstallCleanup(): Promise<string> {
    const st = await this.adapter.status(this.desiredGenerated());
    if (st.kind === 'not-installed') return 'Equalizer APO not found; nothing to clean up.';
    try {
      const { token, preview } = await this.adapter.previewDisconnect();
      if (!preview.configChanges && preview.generatedAction === 'none') return 'Not connected; nothing to clean up.';
      await this.adapter.disconnect(token);
      return 'Removed the Deism Studio include block and generated file.';
    } catch (e) {
      if (e instanceof AppError) return `Cleanup skipped (${e.code}): ${e.message}`;
      throw e;
    }
  }
}
