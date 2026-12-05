/**
 * Auto-update from GitHub Releases via electron-updater. Enabled only in the
 * installed app when electron-builder generated app-update.yml (i.e. a GitHub
 * "publish" target is configured) and never in test mode. Updates download in
 * the background and install on the next restart (or when the user clicks
 * "Restart to update").
 */
import { app } from 'electron';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import type { UpdateStatus } from '../shared/types';

export class Updater {
  private status: UpdateStatus;
  private updater: typeof import('electron-updater').autoUpdater | null = null;
  private launchPhase = true;
  private skipped = false;

  constructor(
    private readonly onStatus: (s: UpdateStatus) => void,
    testMode: boolean,
    private readonly launchEnabled: () => boolean = () => true,
  ) {
    const configured = app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    this.status = {
      state: configured && !testMode ? 'idle' : 'disabled',
      currentVersion: app.getVersion(),
      reason: testMode ? 'Updates are off in test mode.' : !app.isPackaged ? 'Updates only run in the installed app.' : !configured ? 'This build is not linked to a GitHub repository yet.' : null,
      version: null,
      progress: null,
      error: null,
      checkedAt: null,
      atLaunch: false,
    };
  }

  get(): UpdateStatus {
    return { ...this.status };
  }

  private set(p: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...p };
    this.onStatus(this.get());
  }

  /** Test mode only: pretend a launch update is downloading (nothing is downloaded or installed). */
  simulateLaunchUpdate(): void {
    let pct = 0;
    this.set({ state: 'downloading', version: '9.9.9', progress: 0, atLaunch: true });
    const t = setInterval(() => {
      if (this.skipped) return clearInterval(t);
      pct = Math.min(95, pct + 5);
      this.set({ progress: pct });
    }, 400);
  }

  start(): void {
    if (this.status.state === 'disabled') return;
    // Loaded lazily so dev/test runs never touch it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
    this.updater = autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking', error: null }));
    autoUpdater.on('update-available', (i) => {
      const atLaunch = this.launchPhase && this.launchEnabled() && !this.skipped;
      this.launchPhase = false;
      this.set({ state: 'downloading', version: i.version, progress: 0, atLaunch });
    });
    autoUpdater.on('update-not-available', () => {
      this.launchPhase = false;
      this.set({ state: 'up-to-date', checkedAt: new Date().toISOString(), atLaunch: false });
    });
    autoUpdater.on('download-progress', (p) => this.set({ state: 'downloading', progress: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (i) => {
      this.set({ state: 'ready', version: i.version, progress: 100, checkedAt: new Date().toISOString() });
      // Launch update: install silently and reopen on the new version.
      if (this.status.atLaunch && !this.skipped) setTimeout(() => this.installNow(), 900);
    });
    autoUpdater.on('error', (e) => {
      this.launchPhase = false;
      this.set({ state: 'error', error: e?.message?.split('\n')[0] ?? 'Update check failed', atLaunch: false });
    });
    // A slow check must never hold up opening the app.
    setTimeout(() => (this.launchPhase = false), 8000).unref();
    void this.check();
    setInterval(() => void this.check(), 6 * 60 * 60 * 1000).unref();
  }

  async check(): Promise<UpdateStatus> {
    if (!this.updater) return this.get();
    try {
      await this.updater.checkForUpdates();
    } catch (e) {
      this.set({ state: 'error', error: e instanceof Error ? e.message.split('\n')[0] : 'Update check failed' });
    }
    return this.get();
  }

  /** Keep using this version for now; the downloaded update installs when the app is closed. */
  skipLaunchUpdate(): UpdateStatus {
    this.skipped = true;
    this.set({ atLaunch: false });
    return this.get();
  }

  installNow(): void {
    // Silent install keeps the chosen folder; the app reopens afterwards.
    if (this.updater && this.status.state === 'ready') this.updater.quitAndInstall(true, true);
  }
}
