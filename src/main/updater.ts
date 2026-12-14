/**
 * Auto-update from GitHub Releases via electron-updater. Enabled only in the
 * installed app when electron-builder generated app-update.yml (i.e. a GitHub
 * "publish" target is configured) and never in test mode. Updates download in
 * the background and install on the next restart (or when the user clicks
 * "Restart to update").
 */
import { spawn } from 'node:child_process';
import * as os from 'node:os';
import { app } from 'electron';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import type { UpdateStatus } from '../shared/types';
import { type LatestRelease, downloadInstaller, fetchLatestRelease, isNewer } from './manualUpdate';

export class Updater {
  private status: UpdateStatus;
  private updater: typeof import('electron-updater').autoUpdater | null = null;
  private launchPhase = true;
  private skipped = false;
  /** A copy that wasn't installed: updates run the setup program instead. */
  private manual = false;
  private manualRelease: LatestRelease | null = null;
  /** An update was downloaded and waits to be installed. */
  private downloaded = false;

  constructor(
    private readonly onStatus: (s: UpdateStatus) => void,
    testMode: boolean,
    private readonly launchEnabled: () => boolean = () => true,
  ) {
    const configured = app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    this.manual = app.isPackaged && !configured && !testMode;
    this.status = {
      state: (configured || this.manual) && !testMode ? 'idle' : 'disabled',
      currentVersion: app.getVersion(),
      reason: testMode ? 'Updates are off in test mode.' : !app.isPackaged ? 'Updates only run in the installed app.' : this.manual ? 'This copy wasn’t installed with the setup, so updating runs the installer.' : null,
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
    if (this.manual) {
      void this.check();
      setInterval(() => void this.check(), 6 * 60 * 60 * 1000).unref();
      return;
    }
    // Loaded lazily so dev/test runs never touch it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
    this.updater = autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    // Once an update is downloaded it stays ready: later checks (every 6 hours) must not hide it.
    autoUpdater.on('checking-for-update', () => {
      if (!this.downloaded) this.set({ state: 'checking', error: null });
    });
    autoUpdater.on('update-available', (i) => {
      const atLaunch = this.launchPhase && this.launchEnabled() && !this.skipped;
      this.launchPhase = false;
      this.set({ state: 'downloading', version: i.version, progress: 0, atLaunch });
    });
    autoUpdater.on('update-not-available', () => {
      this.launchPhase = false;
      if (!this.downloaded) this.set({ state: 'up-to-date', checkedAt: new Date().toISOString(), atLaunch: false });
    });
    autoUpdater.on('download-progress', (p) => this.set({ state: 'downloading', progress: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (i) => {
      this.downloaded = true;
      this.set({ state: 'ready', version: i.version, progress: 100, checkedAt: new Date().toISOString() });
      // Launch update: install silently and reopen on the new version.
      if (this.status.atLaunch && !this.skipped) setTimeout(() => this.installNow(), 900);
    });
    autoUpdater.on('error', (e) => {
      this.launchPhase = false;
      if (this.downloaded) this.set({ state: 'ready', progress: 100, error: null });
      else this.set({ state: 'error', error: e?.message?.split('\n')[0] ?? 'Update check failed', atLaunch: false });
    });
    // A slow check must never hold up opening the app.
    setTimeout(() => (this.launchPhase = false), 8000).unref();
    void this.check();
    setInterval(() => void this.check(), 6 * 60 * 60 * 1000).unref();
  }

  async check(): Promise<UpdateStatus> {
    if (this.manual) return this.manualCheck();
    if (!this.updater) return this.get();
    try {
      await this.updater.checkForUpdates();
    } catch (e) {
      if (this.downloaded) this.set({ state: 'ready', progress: 100, error: null });
      else this.set({ state: 'error', error: e instanceof Error ? e.message.split('\n')[0] : 'Update check failed' });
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
    if (this.manual) {
      void this.manualInstall();
      return;
    }
    // Silent install keeps the chosen folder; the app reopens afterwards.
    if (this.updater && (this.downloaded || this.status.state === 'ready')) this.updater.quitAndInstall(true, true);
  }

  private async manualCheck(): Promise<UpdateStatus> {
    if (this.status.state === 'downloading') return this.get();
    this.set({ state: 'checking', error: null });
    try {
      const rel = await fetchLatestRelease();
      const newer = isNewer(rel.version, app.getVersion());
      this.manualRelease = newer ? rel : null;
      this.set({ state: newer ? 'available' : 'up-to-date', version: newer ? rel.version : null, progress: null, checkedAt: new Date().toISOString() });
    } catch (e) {
      this.set({ state: 'error', error: e instanceof Error ? e.message : 'Update check failed' });
    }
    return this.get();
  }

  /** Download the installer (checksum-verified), start it, and close so it can replace this copy. */
  private async manualInstall(): Promise<void> {
    const rel = this.manualRelease;
    if (!rel || this.status.state === 'downloading') return;
    this.set({ state: 'downloading', progress: 0, error: null });
    try {
      const file = await downloadInstaller(rel, path.join(os.tmpdir(), 'deism-studio', 'update'), (pct) => this.set({ progress: pct }));
      // Only close once the installer really started (it may need admin rights, or be blocked).
      await new Promise<void>((resolve, reject) => {
        const p = spawn('cmd.exe', ['/d /c start "" "' + file + '"'], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
        p.once('error', reject);
        p.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('The installer couldn’t be started.'))));
      });
      this.set({ state: 'ready', progress: 100 });
      setTimeout(() => app.quit(), 800);
    } catch (e) {
      this.set({ state: 'available', progress: null, error: e instanceof Error ? e.message : 'Download failed' });
    }
  }
}
