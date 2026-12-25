import { BrowserWindow, Menu, Notification, Tray, app, clipboard, dialog, globalShortcut, nativeImage, safeStorage, screen, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import accessKeys from '../../keys/access-keys.json';
import { IPC, type OpenTarget } from '../shared/ipc';
import { AccessManager, type KeyEntry } from './access';
import { ApoAdapter, pathsFor } from './apo/adapter';
import { listAudioDevices } from './apo/devices';
import { createElevatedExecutor } from './apo/elevate';
import { OVERRIDE_ENV, locateApo } from './apo/locate';
import { runBenchmark } from './apo/measure';
import { CoreAudio, DryRunAudio } from './audio/coreaudio';
import { AudioService } from './audio/service';
import { BrowserManager, browserSession } from './browser';
import { Controller, type LiveTools } from './controller';
import { AppError } from './errors';
import { detectGames } from './games/detect';
import { GameManager } from './games/manager';
import { registerIpc } from './ipc';
import { OpenRgbClient } from './rgb/openrgb';
import { DryRunOpenRgbApp, RealOpenRgbApp } from './rgb/openrgb-app';
import { DryRunBackend, RealBackend } from './system/backend';
import { PcCheckService, runWindowsPowerShell } from './pccheck/service';
import { FanController } from './system/fans';
import { DryRunFirmware, FirmwareService, RealFirmware } from './system/firmware';
import { HuntService, deismOwnItems, deismTrust, defaultHuntRoots, powershellInspector } from './security/hunt';
import { AppUpdates, DryRunUpdater, WingetUpdater, defaultBigFileRoots } from './optimize/extras';
import * as fsp from 'node:fs/promises';
import { CrashService, readCrashData, sampleCrashData } from './system/crashes';
import { DryRunDrs, GraphicsService, NvapiDrs, runJobElevated, runJobFile } from './system/nvidia';
import { AlertCenter } from './alerts';
import { crashAlerts, isCpuTempSensor } from '../shared/crash';
import type { AlertDraft } from '../shared/types';
import { KNOWN_GAMES, recommendations } from '../shared/system';
import { GAME_LIBRARY, pcInfoFrom } from '../shared/gamelib';
import { nvDef, nvValueLabel } from '../shared/nvidia';
import { DryRunFps, PRESENTMON_PINNED, PerfTracker, PresentMonFps, dryRunGpu, nvidiaSmiGpu, setupFingerprint } from './system/perf';
import { GameLibrary, steamPath } from './games/library';
import { BoostService, DryRunPriority, RealPriority } from './system/boost';

/**
 * A game's own logo from its install on this PC, as PNG (for games without Steam art).
 * .ico files are read by Electron at full size; an .exe's icon is copied out of its
 * resources into a temporary .ico first (Windows' file-icon call only gives 48 px).
 */
/** A sharp PNG from an .ico or .exe (the largest icon inside, up to 256 px), or null if it's smaller than minPx. */
async function iconFilePng(file: string, minPx: number): Promise<Buffer | null> {
  let icoPath = file;
  let tmp: string | null = null;
  try {
    if (/\.exe$/i.test(file)) {
      const r = await fileReader(file);
      const ico = await exeIconIco(r.read).finally(() => r.close());
      if (!ico) return null;
      tmp = path.join(app.getPath('temp'), `deism-logo-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ico`);
      await fsp.writeFile(tmp, ico);
      icoPath = tmp;
    }
    const img = nativeImage.createFromPath(icoPath);
    if (img.isEmpty() || img.getSize().width < minPx) return null;
    const size = img.getSize();
    return (size.width > 256 ? img.resize({ width: 256, quality: 'best' }) : img).toPNG();
  } catch {
    return null;
  } finally {
    if (tmp) await fsp.rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function gameLogo(name: string, exes: string[]): Promise<Buffer | null> {
  const file = await findGameIconFile(name, exes, realLocalIconDeps());
  return file ? iconFilePng(file, 64) : null; // smaller than 64 px doesn't look good on a card
}
const lhmPortEnv = Number(process.env.DEISM_STUDIO_LHM_PORT);
const lhmPort = process.env.DEISM_STUDIO_APO_CONFIG_DIR && Number.isInteger(lhmPortEnv) && lhmPortEnv > 1024 && lhmPortEnv < 65536 ? lhmPortEnv : null;
import { latencyTest, networkInfo } from './system/network';
import { listProcesses } from './system/processes';
import { listInstalled } from './system/vendors';
import { SystemService } from './system/service';
import { collectSpecs } from './system/specs';
import { Store } from './store';
import { Updater } from './updater';
import { DryRunSecurity, RealSecurity, SecurityService, runElevatedScript } from './security/security';
import { DryRunLhm, LHM_TASK, LhmManager, RealLhm, lhmHelperDir } from './system/lhm';
import { Optimizer, defaultCategories } from './optimize/optimizer';
import { SPEED_BASE, SpeedHistory, SpeedService } from './system/speedtest';
import { AiBridge } from './ai/bridge';
import { GameArt, STEAM_SOURCES } from './games/art';
import { epicArtFromLauncher, exeIconIco, fileReader, findGameIconFile, realLocalIconDeps } from './games/localart';
import { IconService } from './icons';
import { WATCH_SERVICES } from '../shared/watch';
import { DryRunMedia, WindowsMedia } from './audio/media';
import { OverlayManager, type OverlayWindow } from './overlay';
import { OVERLAY_HOTKEY, OVERLAY_HOTKEY_LABEL, type OverlayView, type Rect, isGameExe, overlayArea } from '../shared/overlay';
import { foregroundWindow } from './system/native';

const CLEANUP_FLAG = '--uninstall-cleanup';
const isCleanup = process.argv.includes(CLEANUP_FLAG);
/** Elevated helper run: apply one NVIDIA/CPU-priority job file the app wrote to its own temp folder, then exit. */
const NV_FLAG = '--nvidia-apply';
const nvJobFile = (() => {
  const i = process.argv.indexOf(NV_FLAG);
  const f = i >= 0 ? process.argv[i + 1] : undefined;
  return f && path.isAbsolute(f) && path.basename(f) === 'job.json' && /^deism-nv-/.test(path.basename(path.dirname(f))) ? f : null;
})();

// Isolated profile for automated tests; never used unless explicitly set.
const userDataOverride = process.env.DEISM_STUDIO_USER_DATA;
if (userDataOverride && path.isAbsolute(userDataOverride)) {
  app.setPath('userData', userDataOverride);
}

// Set by scripts/build.mjs: the PC checker and the relay Worker's code.
declare const __CHECKER_PS1__: string | undefined;
declare const __RELAY_WORKER__: string | undefined;
const dataDir = app.getPath('userData');
const backupDir = path.join(dataDir, 'backups');
const testOverrideDir = process.env[OVERRIDE_ENV] ? path.resolve(process.env[OVERRIDE_ENV]!) : null;
/** Test mode never changes the PC: system changes are simulated. */
const testMode = testOverrideDir !== null;
/** Real game pictures and site icons: always outside test mode; in test mode only for the picture check. */
const realArt = !testMode || process.env.DEISM_STUDIO_REAL_ART === '1';

function resourcePath(name: string, devRelative: string): string {
  return app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), devRelative);
}

function buildController(): { ctrl: Controller; store: Store } {
  const store = new Store(dataDir);
  const elevated = createElevatedExecutor({
    helperPath: resourcePath('elevated-helper.ps1', 'resources/elevated-helper.ps1'),
    stagingRoot: path.join(dataDir, 'elevation-staging'),
  });
  const adapter = new ApoAdapter({ locate: () => locateApo(), stateFile: path.join(dataDir, 'integration.json'), backupDir, elevated });
  const live: LiveTools = {
    listDevices: listAudioDevices,
    runBenchmark: (configDir, device) =>
      runBenchmark({
        benchmarkExe: path.join(path.dirname(configDir), 'Benchmark.exe'),
        workDir: path.join(app.getPath('temp'), 'deism-studio'),
        device: device ? { guid: device.guid, name: device.name, adapter: device.adapter } : null,
      }),
    probeElevation: async () => {
      const loc = await locateApo();
      if (!loc || loc.source === 'override') throw new AppError('NOT_INSTALLED', 'Equalizer APO was not found.');
      await elevated([], pathsFor(loc.configDir), loc);
    },
  };
  const ctrl = new Controller(store, adapter, { appVersion: app.getVersion(), dataDir, backupDir, testOverrideDir, live });
  return { ctrl, store };
}

async function runUninstallCleanup(): Promise<void> {
  let msg: string;
  try {
    const { ctrl, store } = buildController();
    await store.load();
    msg = await ctrl.uninstallCleanup();
  } catch (e) {
    msg = `Cleanup failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(path.join(dataDir, 'uninstall-cleanup.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* ignore */
  }
  app.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let browser: BrowserManager | null = null;
let tray: Tray | null = null;
let quitting = false;
let overlay: OverlayManager | null = null;

const rendererFile = path.join(__dirname, '..', 'renderer', 'index.html');
const rendererUrl = pathToFileURL(rendererFile).toString();
const send = (channel: string, payload: unknown) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
};

const overlayFile = path.join(__dirname, '..', 'renderer', 'overlay.html');

/** The overlay's window: never takes focus, clicks go through to the game, no taskbar button. */
function makeOverlayWindow(b: Rect): OverlayWindow {
  const w = new BrowserWindow({
    ...b,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Deism Studio overlay',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
      backgroundThrottling: false,
    },
  });
  w.setIgnoreMouseEvents(true);
  w.setAlwaysOnTop(true, 'screen-saver');
  let loaded = false;
  let pending: OverlayView | null = null;
  w.webContents.once('did-finish-load', () => {
    loaded = true;
    if (pending && !w.isDestroyed()) w.webContents.send(IPC.overlayUpdate, pending);
  });
  void w.loadFile(overlayFile);
  return {
    isDestroyed: () => w.isDestroyed(),
    isVisible: () => w.isVisible(),
    showInactive: () => w.showInactive(),
    hide: () => w.hide(),
    destroy: () => w.destroy(),
    getBounds: () => w.getBounds(),
    setBounds: (r) => w.setBounds(r),
    setAlwaysOnTop: (on, level) => w.setAlwaysOnTop(on, level),
    moveTop: () => w.moveTop(),
    send: (v) => {
      pending = v;
      if (loaded && !w.isDestroyed()) w.webContents.send(IPC.overlayUpdate, v);
    },
  };
}

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function pushState(ctrl: Controller, snapPromise?: Promise<unknown>): Promise<void> {
  try {
    send(IPC.stateChanged, await (snapPromise ?? ctrl.getState()));
  } catch (e) {
    console.error('[state] push failed', e);
  }
  refreshTray(ctrl);
}

let trayAccess: AccessManager | null = null;
let traySystem: SystemService | null = null;

function refreshTray(ctrl: Controller): void {
  if (!tray) return;
  const unlocked = trayAccess?.isUnlocked ?? false;
  tray.setToolTip(`Deism Studio${ctrl.bypassed ? ' (bypassed)' : ''}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Deism Studio', click: showWindow },
      { type: 'separator' },
      { label: 'Bypass', type: 'checkbox', checked: ctrl.bypassed, enabled: unlocked, click: () => void pushState(ctrl, ctrl.setBypass(!ctrl.bypassed)) },
      {
        label: 'Preset',
        enabled: unlocked,
        submenu: ctrl.presetList().map((p) => ({ label: p.name, type: 'radio' as const, checked: p.active, click: () => void pushState(ctrl, ctrl.applyPreset(p.id)) })),
      },
      { label: 'Reset screen colour', enabled: unlocked, click: () => traySystem?.resetColor() },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]),
  );
}

function createTray(ctrl: Controller): void {
  const iconFile = resourcePath('tray.png', 'build/icon.png');
  if (!existsSync(iconFile)) return;
  tray = new Tray(nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 }));
  tray.on('click', showWindow);
  refreshTray(ctrl);
}

/**
 * Open a Windows tool (fixed command lines only, never from the renderer). Goes through
 * "start" (ShellExecute) so Windows can ask for admin rights when the tool needs them:
 * starting Task Manager, Event Viewer etc. directly fails for them on a normal admin account.
 */
function launchWindowsTool(commandLine: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('cmd.exe', ['/d /c start "" ' + commandLine], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
    p.once('error', (e) => reject(new AppError('IO_ERROR', `Couldn't open it: ${e.message}`)));
    p.once('spawn', () => {
      p.unref();
      resolve();
    });
  });
}

/** Whether a game is being tracked (the overlay's hotkey is only taken while one is). */
let gameLive = false;
/** What applyHotkeys registered last, and which of those failed (each conflict is reported once). */
let hotkeysWanted = '';
let hotkeysFailedSaid = '';

function applyHotkeys(ctrl: Controller, access: AccessManager): void {
  const want: Array<{ accel: string; label: string; fn: () => void }> = [];
  if (access.isUnlocked) {
    if (ctrl.settings.globalHotkeys) {
      want.push({ accel: 'CommandOrControl+Alt+B', label: 'CommandOrControl+Alt+B', fn: () => void pushState(ctrl, ctrl.setBypass(!ctrl.bypassed)) });
      want.push({ accel: 'CommandOrControl+Alt+P', label: 'CommandOrControl+Alt+P', fn: () => void pushState(ctrl, ctrl.cyclePreset()) });
    }
    // The overlay's hotkey only while a game is being tracked: Ctrl+Alt is AltGr on many keyboards,
    // so holding it all the time would stop AltGr+O from typing a letter in every other app.
    // (Not in test mode: tests must not take keys from the user's PC.)
    if (ctrl.settings.overlay && overlay && gameLive && !testMode) want.push({ accel: OVERLAY_HOTKEY, label: OVERLAY_HOTKEY_LABEL, fn: () => overlay?.toggle() });
  }
  const key = want.map((h) => h.accel).join('|');
  if (key === hotkeysWanted) return; // nothing changed (settings saves call this often)
  hotkeysWanted = key;
  globalShortcut.unregisterAll();
  const failed = want.filter((h) => !globalShortcut.register(h.accel, h.fn)).map((h) => h.label);
  const said = failed.join(', ');
  if (said && said !== hotkeysFailedSaid) ctrl.addNotices([{ level: 'warning', message: `These hotkeys are already used by another program: ${said}` }]);
  hotkeysFailedSaid = said;
}

function createWindow(ctrl: Controller): void {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 880,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    // Frameless + transparent so the window itself has rounded corners (CSS).
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    hasShadow: true,
    skipTaskbar: testMode,
    title: 'Deism Studio',
    icon: app.isPackaged ? undefined : path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  // In test mode, never steal focus (e.g. from a game the user is playing).
  mainWindow.once('ready-to-show', () => (testMode ? mainWindow?.showInactive() : mainWindow?.show()));
  // Test windows appear on the user's screen while tests run: let real mouse clicks pass through them
  // (tests drive the page through the DevTools protocol, which is unaffected).
  if (testMode) mainWindow.setIgnoreMouseEvents(true);
  mainWindow.on('close', (e) => {
    if (!quitting && tray && ctrl.settings.closeToTray) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    // The overlay window must not keep the app running once the main window is gone.
    overlay?.close();
    browser?.destroy();
    browser = null;
    mainWindow = null;
  });
  const winState = () => send(IPC.windowChanged, { maximized: Boolean(mainWindow?.isMaximized()) });
  mainWindow.on('maximize', winState);
  mainWindow.on('unmaximize', winState);
  mainWindow.on('focus', () => void pushStatusIfChanged(ctrl));
  browser = new BrowserManager(
    mainWindow,
    () => ctrl.settings.searchEngine,
    (state) => send(IPC.browserChanged, state),
    (name) => send(IPC.shortcut, name),
  );
  void mainWindow.loadFile(rendererFile);
}

async function pushStatusIfChanged(ctrl: Controller): Promise<void> {
  if (!mainWindow || !trayAccess?.isUnlocked) return;
  const before = ctrl.previousStatus;
  try {
    const snap = await ctrl.refreshStatus();
    if (!before || ctrl.statusKey(before) !== ctrl.statusKey(snap.apo)) send(IPC.stateChanged, snap);
  } catch (e) {
    console.error('[status] refresh failed', e);
  }
}

function hardenSessions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const browserSes = browserSession();
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
    if (contents.session === browserSes) return;
    contents.on('will-navigate', (ev, url) => {
      if (url !== rendererUrl) ev.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

const APP_ID = 'local.deismstudio.app'; // same as electron-builder appId
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

/**
 * Make sure Windows search / the Start menu can find the app, also when it is
 * run without the installer (e.g. from an unzipped folder). Creates or repairs
 * the per-user Start menu shortcut; the installer's own shortcut has the same
 * name, so nothing is duplicated.
 */
function ensureStartMenuShortcut(): void {
  if (!app.isPackaged || testMode || process.platform !== 'win32') return;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Deism Studio.lnk');
    let ok = false;
    if (existsSync(lnk)) {
      try {
        const cur = shell.readShortcutLink(lnk);
        ok = Boolean(cur.target) && existsSync(cur.target);
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      shell.writeShortcutLink(lnk, existsSync(lnk) ? 'replace' : 'create', {
        target: process.execPath,
        cwd: path.dirname(process.execPath),
        description: 'Deism Studio',
        icon: process.execPath,
        iconIndex: 0,
        appUserModelId: APP_ID,
      });
    }
  } catch (e) {
    console.error('[shortcut]', e);
  }
}

if (isCleanup) {
  app.whenReady().then(runUninstallCleanup, () => app.exit(0));
} else if (process.argv.includes(NV_FLAG)) {
  app.whenReady().then(() => (nvJobFile ? runJobFile(nvJobFile) : undefined)).finally(() => app.exit(0));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => {
    quitting = true;
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    ensureStartMenuShortcut();
    hardenSessions();
    const { ctrl, store } = buildController();
    ctrl.addNotices(await store.load());

    const access = new AccessManager(accessKeys as KeyEntry[], path.join(dataDir, 'access.bin'), safeStorage, !app.isPackaged);
    await access.init();
    trayAccess = access;

    const backend = testMode ? new DryRunBackend(new RealBackend()) : new RealBackend();
    const orgbEnv = Number(process.env.DEISM_STUDIO_OPENRGB_PORT);
    const openRgbTestPort = Number.isInteger(orgbEnv) && orgbEnv > 1024 && orgbEnv < 65536 ? orgbEnv : 1;
    const system = new SystemService(backend, path.join(dataDir, 'system-state.json'), {
      allow: () => store.get().settings.allowSystemChanges,
      collectSpecs: (b) => collectSpecs(b.displays()),
      // Test mode talks only to a fake OpenRGB given by DEISM_STUDIO_OPENRGB_PORT (else nothing answers),
      // so tests never change this PC's real lights. Installing and starting OpenRGB is simulated there.
      rgbFactory: () => new OpenRgbClient('127.0.0.1', testMode ? openRgbTestPort : 6742),
      openRgbApp: testMode ? new DryRunOpenRgbApp() : new RealOpenRgbApp({ processes: listProcesses, installed: listInstalled }),
      cpuTemp: async () => {
        const s = await fans.snapshot();
        const cpu = s.temps.filter((t) => t.celsius !== null && isCpuTempSensor(t));
        return cpu.length ? Math.max(...cpu.map((t) => t.celsius!)) : null;
      },
      processes: listProcesses,
      installed: listInstalled,
      network: networkInfo,
      latency: latencyTest,
    });
    await system.load();
    traySystem = system;

    /** Test mode only: a made-up running game for Gaming Boost, auto-switch and performance tracking. */
    const fakeGame = testMode && process.env.DEISM_STUDIO_FAKE_GAME && /^[\w .()-]{1,80}\.exe$/i.test(process.env.DEISM_STUDIO_FAKE_GAME) ? process.env.DEISM_STUDIO_FAKE_GAME : null;
    const games = new GameManager(
      store,
      { eqState: () => ctrl.eqState(), applyPreset: (id) => ctrl.applyPreset(id), restoreEq: (c, id) => ctrl.restoreEq(c, id) },
      system,
      {
        processes: fakeGame ? async () => [...(await listProcesses()), fakeGame] : listProcesses,
        detect: detectGames,
        onChange: () => {
          const n = games.takeNotice();
          if (n) ctrl.addTransientNotice(n);
          send(IPC.gamesChanged, games.snapshot());
          void pushState(ctrl);
        },
      },
    );

    const audio = new AudioService(testMode ? new DryRunAudio(new CoreAudio()) : new CoreAudio(), { installed: listInstalled, processes: listProcesses });
    const updater = new Updater((s) => send(IPC.updateChanged, s), testMode, () => store.get().settings.updateOnLaunch);
    // Test mode: real read-only status, every change and scan simulated.
    const security = new SecurityService(testMode ? new DryRunSecurity(new RealSecurity()) : new RealSecurity(), path.join(dataDir, 'security-state.json'));
    // Test mode: cleanup runs inside DEISM_STUDIO_CLEAN_ROOT if given, otherwise it is simulated.
    const cleanRootEnv = process.env.DEISM_STUDIO_CLEAN_ROOT;
    const cleanRoot = testMode && cleanRootEnv && path.isAbsolute(cleanRootEnv) ? cleanRootEnv : null;
    // Test mode: speed tests only against a local fake server (DEISM_STUDIO_SPEED_URL), never the internet.
    const speedEnv = process.env.DEISM_STUDIO_SPEED_URL;
    const speedBase = testMode ? (speedEnv && /^http:\/\/127\.0\.0\.1:\d+$/.test(speedEnv) ? speedEnv : null) : SPEED_BASE;
    const speed = new SpeedService(new SpeedHistory(path.join(dataDir, 'speed-history.json')), speedBase, (p) => send(IPC.speedProgress, p), testMode ? { downloadMs: 2500, uploadMs: 2000, pings: 5 } : {}, {
      // Test mode: the link check reads the adapters and pings the router (read-only, local) but never the internet.
      internet: !testMode,
      onProgress: (p) => send(IPC.linkProgress, p),
    });
    // AI bridge (off unless the user turns it on). Test mode uses another port so it never clashes with a real instance.
    const aiPortEnv = Number(process.env.DEISM_STUDIO_AI_PORT);
    const ai = new AiBridge({
      dataDir,
      vault: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) },
      browser: () => browser,
      engine: () => ctrl.settings.searchEngine,
      isUnlocked: () => access.isUnlocked,
      onActivity: (a) => send(IPC.aiActivity, a),
      showBrowser: () => send(IPC.shortcut, 'showBrowser'),
      port: testMode ? (Number.isInteger(aiPortEnv) && aiPortEnv > 1024 && aiPortEnv < 65536 ? aiPortEnv : 47822) : undefined,
      version: app.getVersion(),
    });
    // PC check (owner side). Test mode talks only to a relay on this PC.
    const pcVault = { available: () => safeStorage.isEncryptionAvailable(), encrypt: (s: string) => safeStorage.encryptString(s), decrypt: (b: Buffer) => safeStorage.decryptString(b) };
    const pc = new PcCheckService({
      dataDir,
      vault: pcVault,
      checker: typeof __CHECKER_PS1__ === 'string' ? __CHECKER_PS1__ : '',
      relayWorker: typeof __RELAY_WORKER__ === 'string' ? __RELAY_WORKER__ : '',
      fetch: testMode
        ? (url, init) => (/^http:\/\/127\.0\.0\.1:\d+\//.test(url) ? fetch(url, init) : Promise.reject(new Error('Test mode only talks to a relay on this PC.')))
        : undefined,
      // Test mode never scans this PC: it reads DEISM_STUDIO_DMA_SCAN (a saved scan), or a plain sample.
      runScript: testMode
        ? async () => {
            const f = process.env.DEISM_STUDIO_DMA_SCAN;
            if (f && path.isAbsolute(f)) return fsp.readFile(f, 'utf8');
            return JSON.stringify({ dma: { devices: [{ bus: 'pci', name: 'Test graphics card', cls: 'Display', ven: '10DE', dev: '2704', subsys: '', problem: 0, driver: 'nvlddmkm', present: true }], dmaProtection: true, vbsRunning: true }, notes: [] });
          }
        : runWindowsPowerShell,
    });    const media = testMode ? new DryRunMedia() : new WindowsMedia();
    const syncAi = () => void (access.isUnlocked && store.get().settings.aiBridge ? ai.start() : ai.stop()).catch(() => undefined);
    const optimizer = new Optimizer(defaultCategories(process.env, cleanRoot), { dryRun: testMode && !cleanRoot, fixture: cleanRoot !== null });
    // Fan speeds the user picks are saved and put back after LibreHardwareMonitor or the PC restarts.
    // Test mode reads/writes only a fake LibreHardwareMonitor given by DEISM_STUDIO_LHM_PORT; without one
    // it contacts nothing, so the real fan helper running on this PC never shows up in tests.
    // LibreHardwareMonitor sets itself up on the first start (one permission prompt, once the window
    // is up) and is then kept running with no prompts: whenever fans aren't connected, its task runs
    // a launcher that fixes and restarts it. Test mode: dry run only (no winget, downloads, schtasks
    // or prompts), and automatic setup only when DEISM_STUDIO_LHM_AUTOSETUP=1.
    const lhm = new LhmManager(testMode ? new DryRunLhm() : new RealLhm(runElevatedScript), {
      minKickGapMs: testMode ? 0 : 60_000,
      auto: !testMode || process.env.DEISM_STUDIO_LHM_AUTOSETUP === '1',
      stateFile: path.join(dataDir, 'lhm.json'),
      onChange: (s) => send(IPC.fansHelper, s),
    });
    await lhm.load();
    const fans = new FanController(lhmPort ?? (() => lhm.port()), {
      file: path.join(dataDir, 'fans.json'),
      writes: !testMode || lhmPort !== null,
      reads: !testMode || lhmPort !== null,
      allow: () => store.get().settings.allowSystemChanges,
      helper: lhm,
    });
    await fans.load();
    // Connect fans at launch (starts LibreHardwareMonitor if it was set up and isn't running).
    void lhm.refresh().then(() => fans.snapshot()).catch(() => undefined);
    // Once the window is on screen, automatic setup may ask Windows for permission (never before:
    // a prompt with no window behind it looks suspicious).
    {
      let waited = 0;
      const armTimer = setInterval(() => {
        waited++;
        if (!mainWindow?.isVisible() && waited < 120) return;
        clearInterval(armTimer);
        setTimeout(() => {
          lhm.arm();
          void fans.snapshot().catch(() => undefined);
        }, testMode ? 500 : 4000).unref();
      }, 1000);
      armTimer.unref();
    }
    // Threat hunt: test mode looks only inside a fixture folder (DEISM_STUDIO_HUNT_ROOT), never at the real PC, and skips scheduled tasks.
    const fixtureDir = (v: string | undefined) => (testMode && v && path.isAbsolute(v) ? v : null);
    const huntFixture = fixtureDir(process.env.DEISM_STUDIO_HUNT_ROOT);
    // Deism Studio's own parts show up in the hunt as safe, with the reason.
    const ownParts = { appExe: process.execPath, helperDir: lhmHelperDir(), helperTask: LHM_TASK, presentMon: testMode ? null : path.join(dataDir, 'tools', PRESENTMON_PINNED.file) };
    const hunt = new HuntService({
      roots: testMode && !huntFixture ? [] : defaultHuntRoots(process.env, huntFixture),
      inspector: powershellInspector,
      tasks: !testMode,
      quarantineDir: path.join(dataDir, 'quarantine'),
      dryRun: testMode,
      skip: [process.execPath],
      trust: deismTrust(ownParts),
      own: () => deismOwnItems(ownParts),
      onChange: (s) => send(IPC.huntChanged, s),
    });
    // Big files: test mode only inside DEISM_STUDIO_FILES_ROOT. App updates: simulated in test mode.
    const filesFixture = fixtureDir(process.env.DEISM_STUDIO_FILES_ROOT);
    const bigFileRoots = testMode && !filesFixture ? [] : defaultBigFileRoots(process.env, filesFixture);
    const apps = new AppUpdates(testMode ? new DryRunUpdater() : new WingetUpdater());
    // BIOS / firmware: read-only checks; "Restart into BIOS" is simulated in test mode.
    const firmware = new FirmwareService(testMode ? new DryRunFirmware() : new RealFirmware(), path.join(dataDir, 'firmware-last.json'));
    // Crashes: the real event log (read-only); test mode uses a fixed sample and a fixed PC description.
    const crashes = new CrashService({
      read: testMode ? async () => sampleCrashData() : readCrashData,
      context: async () => {
        if (testMode) return { cpuName: 'Intel(R) Core(TM) i9-14900K', microcode: '0x129', gpuNames: ['NVIDIA GeForce RTX 4080'], memoryBelowRated: true };
        const s = await system.getSpecs();
        const xmp = recommendations(s, []).find((r) => r.id === 'ram-xmp');
        return { cpuName: s.cpu?.name ?? null, microcode: s.cpu?.microcode ?? null, gpuNames: s.gpus.map((g) => g.name), memoryBelowRated: xmp ? xmp.level !== 'good' : null };
      },
      dryRun: testMode,
    });
    // NVIDIA settings: real driver (read freely, save through the admin prompt if needed); test mode: in-memory driver.
    const graphics = new GraphicsService(testMode ? new DryRunDrs() : new NvapiDrs(), {
      elevate: (job) => runJobElevated(job, app.isPackaged ? { exe: process.execPath, args: [] } : { exe: process.execPath, args: [app.getAppPath()] }),
    });
    // Game setups: the game's own settings files are only read. Test mode reads only a fixture folder (DEISM_STUDIO_GAMECFG_ROOT).
    const gameCfgFixture = fixtureDir(process.env.DEISM_STUDIO_GAMECFG_ROOT);
    const library = new GameLibrary(games, graphics, {
      specs: () => (testMode ? Promise.resolve(null) : system.getSpecs()),
      roots: async () => {
        if (testMode) return gameCfgFixture ? { documents: path.join(gameCfgFixture, 'Documents'), localAppData: path.join(gameCfgFixture, 'LocalAppData'), steam: path.join(gameCfgFixture, 'Steam') } : null;
        return { documents: app.getPath('documents'), localAppData: process.env.LOCALAPPDATA ?? path.join(app.getPath('home'), 'AppData', 'Local'), steam: await steamPath() };
      },
    });
    // Gaming Boost's real work: game priority, background apps, NVIDIA power. Test mode: a made-up process list, priorities only in memory.
        const boost = new BoostService(
      testMode
        ? new DryRunPriority(async () => [{ name: 'explorer.exe', pid: 1000 }, { name: 'chrome.exe', pid: 1001 }, { name: 'OneDrive.exe', pid: 1002 }, { name: 'Discord.exe', pid: 1003 }, ...(fakeGame ? [{ name: fakeGame, pid: 1100 }] : [])])
        : new RealPriority(),
      {
        file: path.join(dataDir, 'boost-state.json'),
        games: () => [
          ...store.get().gameProfiles.filter((p) => p.enabled).flatMap((p) => p.exes),
          ...GAME_LIBRARY.flatMap((g) => g.exes),
          ...KNOWN_GAMES.flatMap((g) => g.exes),
        ],
        nvidia: { power: () => graphics.boostPower(), setPower: (v) => graphics.setBoostPower(v) },
        onChange: (s) => send(IPC.boostChanged, s),
        selfPid: process.pid,
        intervalMs: testMode ? 800 : 4000,
      },
    );
    await boost.load();
    // Game performance: fps (PresentMon), CPU/GPU load and temperatures per play session.
    // Test mode: simulated frames and GPU numbers; no download, no permission prompt.
    let cpuTempC: number | null = null;
    let perfRevSent = -1;
    const perf = new PerfTracker({
      current: () => {
        const g = games.snapshot();
        if (g.activeReason !== 'game' || !g.activeProfileId || !g.runningGame) return null;
        const p = g.profiles.find((x) => x.id === g.activeProfileId);
        return p ? { profileId: p.id, game: p.name, exe: g.runningGame } : null;
      },
      gpu: testMode ? dryRunGpu : nvidiaSmiGpu,
      cpuTemp: () => cpuTempC,
      setup: async (profileId) => {
        const p = store.get().gameProfiles.find((x) => x.id === profileId);
        if (!p) return { key: 'unknown', label: 'Unknown settings', capFps: null };
        const tune = await graphics.gameView(p).catch(() => null);
        const nv = (tune?.nvidia.values ?? []).filter((v) => v.value !== null).map((v) => [v.key, v.value] as const);
        const boostOn = boost.status().on;
        const words = [
          ...nv.map(([k, v]) => `${nvDef(k).label}: ${nvValueLabel(k, v)}`),
          tune?.cpuPriority ? `CPU priority ${tune.cpuPriority === 'high' ? 'High' : 'Above normal'}` : null,
          p.powerPlan !== 'unchanged' ? (p.powerPlan === 'high' ? 'High performance plan' : 'Balanced plan') : null,
          boostOn ? 'Gaming Boost on' : null,
        ].filter((x): x is string => Boolean(x));
        const cap = tune?.nvidia.values.find((v) => v.key === 'maxFps')?.value ?? tune?.nvidia.global.find((v) => v.key === 'maxFps')?.value ?? null;
        return { key: setupFingerprint({ nv, cpu: tune?.cpuPriority ?? null, plan: p.powerPlan, boostOn }), label: words.length ? words.join(', ') : 'Default settings', capFps: cap && cap > 0 ? cap : null };
      },
      refreshHz: async () => (testMode ? 165 : pcInfoFrom(await system.getSpecs().catch(() => null)).refreshHz),
      fps: testMode ? new DryRunFps() : new PresentMonFps(path.join(dataDir, 'tools'), (script) => runElevatedScript(script)),
      file: path.join(dataDir, 'perf-sessions.json'),
      // The session list (large) goes only when it changed; live ticks carry just the live numbers.
      onChange: () => {
        const st = perf.state();
        const full = perf.rev !== perfRevSent;
        perfRevSent = perf.rev;
        send(IPC.perfChanged, full ? st : { ...st, sessions: null });
        if (Boolean(st.live) !== gameLive) {
          gameLive = Boolean(st.live);
          applyHotkeys(ctrl, access);
        }
        overlay?.refresh();
      },
      tickMs: testMode ? 1000 : undefined,
      minSeconds: testMode ? 5 : undefined,
    });
    await perf.load();
    perf.start();
    // CPU temperature for the sessions, from the fan helper, only while a game is being tracked.
    setInterval(() => {
      if (!perf.state().live) return;
      void fans.snapshot().then((s) => {
        const cpu = s.temps.filter((t) => t.celsius !== null && isCpuTempSensor(t));
        cpuTempC = cpu.length ? Math.max(...cpu.map((t) => t.celsius!)) : null;
      }, () => undefined);
    }, 10_000).unref();
    app.on('before-quit', () => void perf.flush());
    // In-game overlay: a see-through, click-through window on top of the game (nothing is injected into it).
    // Test mode: only for the overlay's own e2e test, so other tests see just the main window.
    const overlayOk = !testMode || process.env.DEISM_STUDIO_E2E_OVERLAY === '1';
    let screenAt = 0;
    let screenRect: Rect | null = null;
    /** Where the overlay goes for the current game: set while the game's own window is in front. */
    let gameArea: Rect | null = null;
    overlay = new OverlayManager({
      settings: () => store.get().settings,
      live: () => perf.state().live,
      media: () => media.state(false),
      allowed: () => overlayOk && access.isUnlocked,
      // (Test mode: whether the test window has focus depends on the PC running the tests; the rule is unit-tested.)
      appFocused: () => !testMode && Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
      // The screen the game is on, looked up at most every 2 seconds. Only the game's own window
      // moves it: alt-tabbing to another app on another screen leaves the overlay with the game.
      screenFor: () => {
        if (screenRect && Date.now() - screenAt < 2000) return screenRect;
        screenAt = Date.now();
        if (!perf.state().live) gameArea = null;
        if (testMode) return (screenRect = overlayArea(screen.getPrimaryDisplay(), null));
        // Deism Studio in front ("Show preview"): the screen it is on.
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return (screenRect = overlayArea(screen.getDisplayMatching(mainWindow.getBounds()), null));
        const fg = foregroundWindow();
        const g = games.snapshot();
        const exes = g.profiles.find((p) => p.id === g.activeProfileId)?.exes ?? [];
        if (fg && isGameExe(fg.exe, exes)) {
          const r = screen.screenToDipRect(null, fg.rect);
          gameArea = overlayArea(screen.getDisplayMatching(r), r);
        }
        return (screenRect = gameArea ?? overlayArea(screen.getPrimaryDisplay(), null));
      },
      create: (b) => makeOverlayWindow(b),
    });
    // Notification center: everything that needs attention, in one list.
    let appUpdateCache: { at: number; drafts: AlertDraft[] } | null = null;
    const alerts = new AlertCenter(path.join(dataDir, 'alerts.json'), {
      sources: [
        { name: 'crash', collect: async () => crashAlerts(await crashes.report(true)) },
        {
          name: 'security',
          collect: async () =>
            (await security.deep(false)).findings
              .filter((f) => f.severity === 'high')
              .map((f): AlertDraft => ({ id: `sec:${f.id}`.slice(0, 100), level: 'bad', source: 'security', title: f.title, detail: f.detail, action: { label: 'Open Security', page: 'security', section: 'sec-findings' } })),
        },
        {
          name: 'hunt',
          collect: async () => {
            const hi = hunt.state().findings.filter((f) => f.severity === 'high');
            return hi.length
              ? [{ id: `hunt:${hi.map((f) => f.id).sort().join('').slice(0, 64)}`, level: 'bad', source: 'security', title: `${hi.length} hidden program${hi.length === 1 ? '' : 's'} need${hi.length === 1 ? 's' : ''} a look`, detail: hi.slice(0, 3).map((f) => f.name).join(', '), action: { label: 'Review', page: 'security', section: 'sec-hunt' } }]
              : [];
          },
        },
        {
          name: 'bios',
          collect: async () =>
            (await firmware.snapshot(false)).checks
              .filter((c) => c.status === 'change')
              .map((c): AlertDraft => ({ id: `bios:${c.id}`, level: 'warn', source: 'todo', title: `BIOS: ${c.title}`, detail: c.reading, action: { label: 'Show me how', page: 'system', section: 'sys-bios' } })),
        },
        {
          name: 'system',
          collect: async () =>
            (await system.snapshot()).recommendations
              .filter((r) => r.level === 'warn')
              .map((r): AlertDraft => ({ id: `rec:${r.id}`.slice(0, 100), level: 'warn', source: 'system', title: r.title, detail: r.detail, action: { label: 'Open System', page: 'system', section: 'sys-performance' } })),
        },
        {
          name: 'apps',
          collect: async () => {
            // winget takes a while: at most every 6 hours.
            if (appUpdateCache && Date.now() - appUpdateCache.at < 6 * 3600_000) return appUpdateCache.drafts;
            const list = await apps.list();
            const drafts: AlertDraft[] = list.length
              ? [{ id: `apps:${list.map((a) => `${a.id}@${a.available}`).sort().join(',').slice(0, 100).replace(/[^\w:.\-]/g, '')}`, level: 'info', source: 'updates', title: `${list.length} app update${list.length === 1 ? '' : 's'} available`, detail: list.slice(0, 4).map((a) => a.name).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : ''), action: { label: 'Update apps', page: 'optimize', section: 'opt-apps' } }]
              : [];
            appUpdateCache = { at: Date.now(), drafts };
            return drafts;
          },
        },
        {
          name: 'updater',
          collect: async () => {
            const u = updater.get();
            return (u.state === 'ready' || u.state === 'available') && u.version
              ? [{ id: `upd:${u.version.replace(/[^\w.\-]/g, '')}`, level: 'info', source: 'updates', title: `Deism Studio ${u.version} is ${u.state === 'ready' ? 'ready to install' : 'available'}`, detail: u.state === 'ready' ? 'It installs when you restart the app.' : 'Open Settings → Updates to get it.', action: { label: 'Open Updates', page: 'settings', section: 'sec-updates' } }]
              : [];
          },
        },
      ],
      onChange: (s) => send(IPC.alertsChanged, s),
      onNew: (fresh) => {
        // A Windows notification for urgent ones, only while the app is in the background.
        if (testMode || !store.get().settings.desktopAlerts || !Notification.isSupported()) return;
        if (mainWindow?.isFocused()) return;
        const urgent = fresh.filter((a) => a.level === 'bad');
        if (!urgent.length) return;
        const first = urgent[0]!;
        const n = new Notification({ title: urgent.length > 1 ? `${first.title} (+${urgent.length - 1} more)` : first.title, body: first.detail.slice(0, 180), silent: false });
        n.on('click', () => {
          showWindow();
          send(IPC.alertsOpen, first.id);
        });
        n.show();
      },
    });
    await alerts.load();

    let alertTimer: NodeJS.Timeout | null = null;
    const onUnlocked = () => {
      if (access.isUnlocked) {
        games.start();
        void system.getSpecs();
        // Re-apply what the user turned on last time (Boost, screen colour, RGB).
        void system.startup(store.get().settings.gamingBoost).catch(() => undefined);
        if (store.get().settings.gamingBoost && store.get().settings.allowSystemChanges) void boost.enable().catch(() => undefined);
        void fans.reapply().catch(() => undefined);
        // Keep the user's security choices (only re-applied when it needs no prompt).
        if (store.get().settings.keepSecurityChoices) void security.reapply().catch(() => undefined);
        syncAi();
        applyHotkeys(ctrl, access);
        // Notifications: a first look shortly after start (the checks run in the background), then every 30 minutes.
        if (!alertTimer) {
          setTimeout(() => void alerts.refresh(), testMode ? 1500 : 30_000).unref();
          alertTimer = setInterval(() => void (access.isUnlocked ? alerts.refresh() : null), 30 * 60_000);
          alertTimer.unref();
        }
      } else {
        games.stopWatching();
        applyHotkeys(ctrl, access); // locked: none
        void ai.stop();
        // Curves only run while unlocked: hand those fans back to automatic control meanwhile.
        void fans.releaseCurves().catch(() => undefined);
      }
      refreshTray(ctrl);
    };

    let allowWas = store.get().settings.allowSystemChanges;
    registerIpc(ctrl, () => mainWindow, rendererUrl, {
      lhm,
      perf,
      overlayPreview: () => overlay?.preview(),
      pc,
      saveCheckFile: async (name, text) => {
        if (testMode) {
          const out = path.join(dataDir, 'exports', name);
          await fsp.mkdir(path.dirname(out), { recursive: true });
          await fsp.writeFile(out, text);
          return out;
        }
        if (!mainWindow) return null;
        const r = await dialog.showSaveDialog(mainWindow, { title: 'Save the PC check', defaultPath: path.join(app.getPath('downloads'), name), filters: [{ name: 'PC check', extensions: ['cmd'] }] });
        if (r.canceled || !r.filePath) return null;
        await fsp.writeFile(r.filePath, text);
        shell.showItemInFolder(r.filePath);
        return r.filePath;
      },
      pickReportFile: async () => {
        if (testMode) return process.env.DEISM_STUDIO_PC_REPORT || null;
        if (!mainWindow) return null;
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Open a PC check report', properties: ['openFile', 'dontAddToRecent'], filters: [{ name: 'PC check report', extensions: ['dspc'] }] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      openExternal: async (url) => {
        if (!testMode) await shell.openExternal(url);
      },
      access,
      audio,
      fans,
      firmware,
      hunt,
      bigFileRoots,
      apps,
      trash: (p) => (testMode ? fsp.rm(p, { force: true }) : shell.trashItem(p)),
      // DEISM_STUDIO_FORCE_TITLE lets one e2e test see the "press any key" screen.
      testMode: testMode && !process.env.DEISM_STUDIO_FORCE_TITLE,
      updater,
      system,
      games,
      onAccessChanged: onUnlocked,
      windowAction: (a) => {
        if (!mainWindow) return;
        if (a === 'minimize') mainWindow.minimize();
        else if (a === 'maximize') (mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize());
        else mainWindow.close();
      },
      openTarget: async (t: OpenTarget) => {
        if (t.startsWith('mixer:')) {
          const exe = audio.mixerPath(t.slice(6));
          if (!exe) throw new AppError('NOT_INSTALLED', 'That app was not found on this PC.');
          const err = await shell.openPath(exe);
          if (err) throw new AppError('IO_ERROR', err);
        } else if (t.startsWith('vendor:')) {
          // The path comes from Deism Studio's own registry detection, never from the renderer.
          const exe = system.vendorPath(t.slice(7));
          if (!exe) throw new AppError('NOT_INSTALLED', 'That app was not found on this PC.');
          const err = await shell.openPath(exe);
          if (err) throw new AppError('IO_ERROR', err);
        } else if (t === 'openrgb-site') {
          await shell.openExternal('https://openrgb.org/');
        } else if (t.startsWith('watch:')) {
          // Only URLs from the fixed service list.
          const svc = WATCH_SERVICES.find((s) => s.id === t.slice(6));
          if (!svc) throw new AppError('VALIDATION', 'Unknown service');
          await shell.openExternal(svc.url);
        } else if (t === 'taskmgr') {
          await launchWindowsTool('taskmgr.exe /0 /startup');
        } else if (t === 'taskschd') {
          await launchWindowsTool('taskschd.msc');
        } else if (t === 'eventvwr') {
          await launchWindowsTool('eventvwr.msc');
        } else if (t === 'reliability') {
          await launchWindowsTool('perfmon.exe /rel');
        } else if (t === 'mdsched') {
          // Windows Memory Diagnostic asks itself whether to restart now or at the next start.
          if (!testMode) await launchWindowsTool('mdsched.exe');
        } else if (t === 'lhm-site') {
          await shell.openExternal('https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases');
        } else if (t === 'equalizerapo-site') {
          await shell.openExternal('https://sourceforge.net/projects/equalizerapo/');
        } else {
          await shell.openExternal(t);
        }
      },
      browser: () => browser,
      afterChange: () => refreshTray(ctrl),
      onSettings: () => {
        // "Allow changes to this PC" turned off: curve fans go back to automatic control.
        const allowNow = store.get().settings.allowSystemChanges;
        if (allowWas && !allowNow) void fans.releaseCurves().catch(() => undefined);
        allowWas = allowNow;
        applyHotkeys(ctrl, access);
        overlay?.refresh();
        void games.poll();
        syncAi();
      },
      security,
      optimizer,
      speed,
      ai,
      // Test mode: no downloads, and no logos read from games installed on the real PC, unless
      // DEISM_STUDIO_REAL_ART=1 (the picture check; downloading and reading icons change nothing).
      art: new GameArt(path.join(dataDir, 'game-art'), realArt ? STEAM_SOURCES : null, realArt ? (name) => gameLogo(name, store.get().gameProfiles.find((p) => p.name.toLowerCase() === name.toLowerCase())?.exes ?? []) : null, realArt ? (name) => epicArtFromLauncher(name) : null),
      // Site icons are downloaded from each site (not in test mode, same exception); program icons come from Windows.
      icons: new IconService(path.join(dataDir, 'icons'), realArt ? (url, init) => fetch(url, init) : null, async (exe) => {
        // The program's own icon at full size (up to 256 px); Windows' shell icon (32-48 px) only as a fallback.
        const png = await iconFilePng(exe, 48);
        if (png) return `data:image/png;base64,${png.toString('base64')}`;
        const img = await app.getFileIcon(exe, { size: 'large' });
        return img.isEmpty() ? null : img.toDataURL();
      }),
      pickImage: async () => {
        if (!mainWindow) return null;
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a picture', properties: ['openFile', 'dontAddToRecent'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      copyText: (text) => clipboard.writeText(text),
      // Test mode: a pretend player, so tests never pause or skip real music.
      media,
      openSpotify: async (search) => {
        if (testMode) return;
        const hasApp = Boolean(app.getApplicationNameForProtocol('spotify://'));
        if (search === null) await shell.openExternal(hasApp ? 'spotify:' : 'https://open.spotify.com/');
        else await shell.openExternal(hasApp ? `spotify:search:${encodeURIComponent(search)}` : `https://open.spotify.com/search/${encodeURIComponent(search)}`);
      },
      pickScanTarget: async () => {
        if (!mainWindow) return null;
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a folder to scan', properties: ['openDirectory', 'dontAddToRecent'] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      },
      openSecurityPage: async (pg) => {
        const uri = { threats: 'windowsdefender://threat', virus: 'windowsdefender://threatsettings', firewall: 'windowsdefender://network', apps: 'windowsdefender://appbrowser', update: 'ms-settings:windowsupdate' }[pg];
        await shell.openExternal(uri);
      },
      crashes,
      graphics,
      alerts,
      library,
      boost,
    });

    createWindow(ctrl);
    createTray(ctrl);
    onUnlocked();
    updater.start();
    if (testMode && process.env.DEISM_STUDIO_FAKE_UPDATE === '1') setTimeout(() => updater.simulateLaunchUpdate(), 500);
    setInterval(() => void pushStatusIfChanged(ctrl), 10_000).unref();
    // Saved fan speeds: put them back if LibreHardwareMonitor restarted (it forgets them).
    // Every minute: check fans (starts LibreHardwareMonitor again if it stopped) and put saved speeds back.
    setInterval(() => void fans.snapshot().then((s) => (access.isUnlocked ? fans.reapply(s) : 0)).catch(() => undefined), 60_000).unref();
    // Fan curves: follow their temperatures every 2 seconds (nothing to do without curves).
    setInterval(() => {
      if (access.isUnlocked && Object.keys(fans.savedCurves).length) void fans.tickCurves().catch(() => undefined);
    }, 2000).unref();
    // Lighting: reconnect to OpenRGB (and show the lighting again) if it was closed or restarted.
    setInterval(() => {
      if (access.isUnlocked) void system.rgbWatch().catch(() => undefined);
    }, 15_000).unref();
    // PC checks: new reports download by themselves every 2 minutes while a check made in the
    // last 14 days may still get one, with a notification. (Not in test mode: no relay there.)
    let pcSyncing = false;
    setInterval(() => {
      if (testMode || pcSyncing || !access.isUnlocked) return;
      pcSyncing = true;
      void pc
        .state()
        .then(async (s) => {
          if (!s.relay || !s.relayOk || !s.checks.some((c) => Date.now() - Date.parse(c.createdAt) < 14 * 86_400_000)) return;
          const r = await pc.sync();
          if (!r.fresh.length) return;
          send(IPC.pcChanged, r.state);
          if (!store.get().settings.desktopAlerts || !Notification.isSupported() || mainWindow?.isFocused()) return;
          const first = r.fresh[0]!;
          const verdict = first.verdict === 'suspicious' ? 'Suspicious' : first.verdict === 'review' ? 'Needs a look' : 'Nothing found';
          const n = new Notification({ title: r.fresh.length > 1 ? `${r.fresh.length} new PC check reports` : `PC check report: ${first.label}`, body: `${verdict}. ${first.high} serious, ${first.medium} to review.`, silent: false });
          n.on('click', () => {
            showWindow();
            send(IPC.pcChanged, { ...r.state, open: first.id });
          });
          n.show();
        })
        .catch(() => undefined)
        .finally(() => {
          pcSyncing = false;
        });
    }, 2 * 60_000).unref();

    let cleaned = false;
    app.on('will-quit', (e) => {
      globalShortcut.unregisterAll();
      if (cleaned) return;
      // Put back anything a game profile or the System page changed.
      e.preventDefault();
      cleaned = true;
      // Never hang on exit: quit for real after cleanup or after 3 s at most.
      const fallback = setTimeout(() => app.exit(0), 3000);
      // The game session being tracked is saved (and frame counting stopped) before quitting.
      void Promise.all([games.shutdown().catch(() => undefined), perf.flush().catch(() => undefined), fans.releaseCurves().catch(() => undefined)])
        .finally(() => {
          boost.shutdown();
          system.shutdown();
          audio.close();
          media.close();
          void ai.stop();
          overlay?.close();
          clearTimeout(fallback);
          // Re-quit on a later tick; app.quit() inside will-quit processing is ignored.
          setTimeout(() => app.quit(), 0);
        });
    });
  });
  app.on('window-all-closed', () => app.quit());
}
