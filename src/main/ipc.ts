import { BrowserWindow, type IpcMainInvokeEvent, dialog, ipcMain, shell } from 'electron';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ValidationError } from '../shared/eq';
import {
  IPC,
  vApplyNow,
  vBool,
  vBounds,
  vNavigate,
  vNewTab,
  vTabAction,
  vTabId,
  vConnect,
  vCurve,
  vExportPresets,
  vFolder,
  vGameId,
  vAudioMute,
  vAudioVolume,
  vFanPreset,
  vFanSet,
  vProtectionSet,
  vFix,
  vScanKind,
  vCleanIds,
  vStartupToggle,
  vSecurityPage,
  vAiCopy,
  vArtQuery,
  vCopyText,
  vMediaCommand,
  vSearchText,
  vAudioVolumeOnly,
  vProfileId,
  vRestartTarget,
  type SECURITY_PAGES,
  vEndpoint,
  vHexColor,
  vLatency,
  vMeasure,
  vNone,
  vOpenTarget,
  vSetTweak,
  vWindowAction,
  type OpenTarget,
  vPresetId,
  vRenamePreset,
  vSavePreset,
  vSettingsPatch,
  vUserPresetId,
} from '../shared/ipc';
import { MAX_IMPORT_BYTES } from '../shared/presets';
import type { IpcResult } from '../shared/types';
import { parseDisplayColor } from '../shared/system';
import type { AccessManager } from './access';
import type { AudioService } from './audio/service';
import { FAN_PRESETS, type FanController } from './system/fans';
import type { BrowserManager } from './browser';
import type { GameManager } from './games/manager';
import type { SystemService } from './system/service';
import type { FirmwareService } from './system/firmware';
import type { Updater } from './updater';
import type { SecurityService } from './security/security';
import type { Optimizer } from './optimize/optimizer';
import { type SpeedService, linkDiagnostics } from './system/speedtest';
import type { AiBridge } from './ai/bridge';
import type { GameArt } from './games/art';
import type { MediaBackend } from './audio/media';
import type { SecurityView } from '../shared/types';

// An update found at launch can show (and be skipped) before the access key is entered.
const OPEN_WHILE_LOCKED = new Set<string>([IPC.accessStatus, IPC.accessUnlock, IPC.windowAction, IPC.updateStatus, IPC.updateSkip]);
import type { Controller } from './controller';
import { AppError } from './errors';

function toResult<T>(e: unknown): IpcResult<T> {
  if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message, canElevate: e.canElevate } };
  if (e instanceof ValidationError) return { ok: false, error: { code: 'VALIDATION', message: e.message } };
  console.error('[ipc] unexpected error', e);
  return { ok: false, error: { code: 'INTERNAL', message: e instanceof Error ? e.message : 'Unexpected error' } };
}

export interface IpcHooks {
  access: AccessManager;
  audio: AudioService;
  fans: FanController;
  firmware: FirmwareService;
  testMode: boolean;
  updater: Updater;
  system: SystemService;
  games: GameManager;
  onAccessChanged: () => void;
  windowAction: (a: 'minimize' | 'maximize' | 'close') => void;
  openTarget: (t: OpenTarget) => Promise<void>;
  browser: () => BrowserManager | null;
  /** After any successful request (e.g. to refresh the tray menu). */
  afterChange: () => void;
  /** After settings change (e.g. to re-register hotkeys). */
  onSettings: () => void;
  security: SecurityService;
  optimizer: Optimizer;
  speed: SpeedService;
  ai: AiBridge;
  art: GameArt;
  media: MediaBackend;
  /** Open Spotify (search text, or just the app). */
  openSpotify: (search: string | null) => Promise<void>;
  pickImage: () => Promise<string | null>;
  copyText: (text: string) => void;
  /** Folder/file picker for a custom scan (main-process dialog; the renderer never sends paths). */
  pickScanTarget: () => Promise<string | null>;
  openSecurityPage: (page: (typeof SECURITY_PAGES)[number]) => Promise<void>;
}

export function registerIpc(ctrl: Controller, getWindow: () => BrowserWindow | null, rendererUrlPrefix: string, hooks: IpcHooks): void {
  /** Only our own window's top frame, showing our own page, may call in. */
  const trusted = (e: IpcMainInvokeEvent): boolean => {
    const win = getWindow();
    return Boolean(
      win && e.sender === win.webContents && e.senderFrame && e.senderFrame === win.webContents.mainFrame &&
        e.senderFrame.url.startsWith(rendererUrlPrefix),
    );
  };

  const handle = <T>(channel: string, fn: (arg: unknown, e: IpcMainInvokeEvent) => Promise<T> | T, quiet = false) => {
    ipcMain.handle(channel, async (e, arg: unknown): Promise<IpcResult<T>> => {
      if (!trusted(e)) return { ok: false, error: { code: 'FORBIDDEN', message: 'Untrusted sender' } };
      // The access key gates everything except unlocking and the window buttons.
      if (!hooks.access.isUnlocked && !OPEN_WHILE_LOCKED.has(channel)) {
        return { ok: false, error: { code: 'LOCKED', message: 'Enter your access key first.' } };
      }
      try {
        const data = await fn(arg, e);
        if (!quiet) hooks.afterChange();
        return { ok: true, data };
      } catch (err) {
        return toResult<T>(err);
      }
    });
  };

  // ----- access ----------------------------------------------------------
  handle(IPC.accessStatus, (a) => (vNone(a), { ...hooks.access.status(), testMode: hooks.testMode }));
  handle(IPC.accessUnlock, async (a) => {
    const r = await hooks.access.unlock(a);
    if (r.ok) hooks.onAccessChanged();
    return r;
  });
  handle(IPC.accessForget, async (a) => {
    vNone(a);
    const s = await hooks.access.forget();
    hooks.onAccessChanged();
    return s;
  });
  handle(IPC.windowAction, (a) => (hooks.windowAction(vWindowAction(a)), true), true);

  // ----- updates -----------------------------------------------------------
  handle(IPC.updateStatus, (a) => (vNone(a), hooks.updater.get()));
  handle(IPC.updateCheck, (a) => (vNone(a), hooks.updater.check()));
  handle(IPC.updateInstall, (a) => (vNone(a), hooks.updater.installNow(), true));
  handle(IPC.updateSkip, (a) => (vNone(a), hooks.updater.skipLaunchUpdate()));

  // ----- system ----------------------------------------------------------------
  const sys = hooks.system;
  handle(IPC.systemState, (a) => (vNone(a), sys.snapshot()));
  handle(IPC.systemRefreshSpecs, async (a) => {
    vNone(a);
    await sys.getSpecs(true);
    return sys.snapshot();
  });
  handle(IPC.systemSetTweak, async (a) => {
    const r = vSetTweak(a);
    await sys.setTweak(r.id, r.on);
    return sys.snapshot();
  });
  handle(IPC.systemRestoreTweaks, async (a) => {
    vNone(a);
    await sys.restoreTweaks();
    return sys.snapshot();
  });
  handle(IPC.systemBoost, async (a) => {
    const on = vBool(a, 'on');
    if (on) {
      // Turning Boost on is the explicit consent to change Windows settings.
      await ctrl.updateSettings({ allowSystemChanges: true, gamingBoost: true });
      await sys.setBoost(true);
    } else {
      await ctrl.updateSettings({ gamingBoost: false });
      if (ctrl.settings.allowSystemChanges) await sys.setBoost(false);
    }
    return { system: await sys.snapshot(), state: await ctrl.getState() };
  });
  // ----- fans (via LibreHardwareMonitor) ----------------------------------------
  const requireAllow = () => {
    if (!ctrl.settings.allowSystemChanges) throw new ValidationError('Turn on "Allow changes to this PC" on the System page to adjust fans.');
  };
  handle(IPC.fansState, (a) => (vNone(a), hooks.fans.snapshot()), true);
  handle(IPC.fansSet, async (a) => {
    const r = vFanSet(a);
    requireAllow();
    await hooks.fans.set(r.id, r.percent); // saved, and re-applied after restarts
    return hooks.fans.snapshot();
  });
  handle(IPC.fansPreset, async (a) => {
    const name = vFanPreset(a);
    requireAllow();
    const s = await hooks.fans.snapshot();
    if (!s.connected) throw new ValidationError(s.error ?? 'LibreHardwareMonitor is not connected.');
    for (const f of s.fans) if (f.controlId) await hooks.fans.set(f.controlId, FAN_PRESETS[name]!);
    return hooks.fans.snapshot();
  });
  // ----- BIOS / firmware (read-only checks; restart is an explicit, confirmed action) -----
  handle(IPC.firmwareState, (a) => hooks.firmware.snapshot(vBool(a, 'refresh')), true);
  handle(IPC.firmwareRestart, (a) => hooks.firmware.restart(vRestartTarget(a)));
  // ----- security --------------------------------------------------------------
  const sec = hooks.security;
  const view = async (): Promise<SecurityView> => {
    const status = await sec.snapshot();
    return { status, drift: sec.drift(status), scan: sec.scan() };
  };
  handle(IPC.securityState, (a) => (vNone(a), view()), true);
  handle(IPC.securitySet, async (a) => {
    const r = vProtectionSet(a);
    requireAllow();
    await sec.setProtection(r.id, r.on);
    return view();
  });
  handle(IPC.securityFix, async (a) => {
    const id = vFix(a);
    requireAllow();
    await sec.fix(id);
    return view();
  });
  handle(IPC.securityScan, async (a) => {
    const kind = vScanKind(a);
    let target: string | null = null;
    if (kind === 'custom') {
      target = await hooks.pickScanTarget();
      if (!target) return sec.scan();
    }
    return sec.startScan(kind, target);
  });
  handle(IPC.securityScanState, (a) => (vNone(a), sec.scan()), true);
  handle(IPC.securityScanCancel, (a) => (vNone(a), sec.cancelScan()));
  handle(IPC.securityDeep, (a) => sec.deep(a === true));
  handle(IPC.securityOpen, async (a) => (await hooks.openSecurityPage(vSecurityPage(a)), true), true);

  // ----- clean & optimize --------------------------------------------------------
  const opt = hooks.optimizer;
  handle(IPC.optimizeState, async (a) => {
    vNone(a);
    const s = opt.snapshot();
    if (!s.startup.length && !s.drives.length) await opt.refreshStartup();
    return opt.snapshot();
  }, true);
  handle(IPC.optimizeAnalyze, (a) => (vNone(a), opt.analyze()));
  handle(IPC.optimizeClean, async (a) => {
    const ids = vCleanIds(a);
    const admin = opt.snapshot().categories.filter((c) => c.admin && ids.includes(c.id));
    if (admin.length) requireAllow();
    return opt.clean(ids);
  });
  handle(IPC.optimizeStartup, async (a) => {
    const r = vStartupToggle(a);
    requireAllow();
    return opt.setStartup(r.id, r.enabled);
  });
  handle(IPC.systemUsage, (a) => (vNone(a), opt.usage()), true);

  // ----- network speed test & link diagnostics ------------------------------------
  handle(IPC.speedState, (a) => (vNone(a), hooks.speed.state()), true);
  handle(IPC.speedStart, async (a) => {
    vNone(a);
    hooks.speed.start();
    return hooks.speed.state();
  });
  handle(IPC.speedCancel, async (a) => {
    vNone(a);
    hooks.speed.cancel();
    return hooks.speed.state();
  });
  // ----- music (Spotify / Windows media session) ----------------------------------------
  handle(IPC.mediaState, (a) => hooks.media.state(a === true), true);
  handle(IPC.mediaCommand, async (a) => {
    const op = vMediaCommand(a);
    if (op === 'open') await hooks.openSpotify(null);
    else await hooks.media.command(op);
    return hooks.media.state(false);
  }, true);
  handle(IPC.mediaVolume, async (a) => {
    await hooks.media.setVolume(vAudioVolumeOnly(a));
    return true;
  }, true);
  handle(IPC.mediaSearch, async (a) => (await hooks.openSpotify(vSearchText(a)), true), true);

  handle(IPC.copyText, (a) => (hooks.copyText(vCopyText(a)), true), true);

  // ----- game pictures --------------------------------------------------------------
  handle(IPC.gamesArt, (a) => hooks.art.get(vArtQuery(a)), true);
  handle(IPC.gamesArtPick, async (a) => {
    const id = vProfileId(a);
    const file = await hooks.pickImage();
    return file ? hooks.art.setCustom(id, file) : null;
  });

  // ----- AI bridge -------------------------------------------------------------------
  handle(IPC.aiState, (a) => (vNone(a), hooks.ai.state()), true);
  handle(IPC.aiReveal, (a) => (vNone(a), hooks.ai.revealToken()), true);
  handle(IPC.aiRegenerate, async (a) => {
    vNone(a);
    await hooks.ai.regenerate();
    return hooks.ai.state();
  });
  handle(IPC.aiCopy, async (a) => {
    hooks.copyText(await hooks.ai.snippet(vAiCopy(a)));
    return true;
  }, true);
  handle(IPC.linkDiag, async (a) => {
    vNone(a);
    const s = await hooks.speed.state();
    return linkDiagnostics(s.last?.downMbps ?? null);
  });

  handle(IPC.audioState, (a) => hooks.audio.snapshot(a === true));
  handle(IPC.audioQuick, (a) => (vNone(a), hooks.audio.quick()), true);
  handle(IPC.audioSetEnabled, async (a) => {
    const r = vAudioMute(a);
    await hooks.audio.setEnabled(r.id, !r.muted);
    return hooks.audio.quick();
  });
  handle(
    IPC.audioSetVolume,
    async (a) => {
      const r = vAudioVolume(a);
      await hooks.audio.setVolume(r.id, r.value);
      return true;
    },
    true,
  );
  handle(IPC.audioSetMute, async (a) => {
    const r = vAudioMute(a);
    await hooks.audio.setMute(r.id, r.muted);
    return hooks.audio.quick();
  });
  handle(IPC.audioSetDefault, async (a) => {
    await hooks.audio.setDefault(vEndpoint(a));
    return hooks.audio.quick();
  });
  handle(
    IPC.systemSetColor,
    async (a) => {
      const r = sys.applyColor(parseDisplayColor(a), true);
      return { snapshot: await sys.snapshot(), refused: r.refused };
    },
    true,
  );
  handle(IPC.systemResetColor, async (a) => {
    vNone(a);
    sys.resetColor();
    return sys.snapshot();
  });
  handle(IPC.systemRgbConnect, async (a) => {
    vNone(a);
    await sys.rgbConnect();
    return sys.snapshot();
  });
  handle(IPC.systemRgbSet, async (a) => {
    sys.rgbSetAll(vHexColor(a), true);
    return sys.snapshot();
  });
  handle(IPC.systemRgbRestore, async (a) => {
    vNone(a);
    sys.rgbRestore();
    return sys.snapshot();
  });
  handle(IPC.systemNetwork, (a) => sys.network(vBool(a, 'refresh')));
  handle(IPC.systemLatency, (a) => sys.runLatency(vLatency(a).host));
  handle(IPC.systemOpen, async (a) => {
    await hooks.openTarget(vOpenTarget(a));
    return true;
  });

  // ----- games -----------------------------------------------------------------
  const games = hooks.games;
  handle(IPC.gamesState, (a) => (vNone(a), games.snapshot()));
  handle(IPC.gamesDetect, (a) => (vNone(a), games.detect()));
  handle(IPC.gamesSave, async (a) => {
    await games.save(a);
    return games.snapshot();
  });
  handle(IPC.gamesDelete, async (a) => {
    await games.remove(vGameId(a));
    return games.snapshot();
  });
  handle(IPC.gamesTest, async (a) => {
    await games.test(vGameId(a));
    return games.snapshot();
  });
  handle(IPC.gamesStop, async (a) => {
    vNone(a);
    await games.stop();
    return games.snapshot();
  });

  handle(IPC.getState, (a) => (vNone(a), ctrl.getState()));
  handle(IPC.updateCurve, (a) => ctrl.updateCurve(vCurve(a)));
  handle(IPC.setBypass, (a) => ctrl.setBypass(vBool(a, 'bypass')));
  handle(IPC.resetCurve, (a) => (vNone(a), ctrl.resetCurve()));
  handle(IPC.applyPreset, (a) => ctrl.applyPreset(vPresetId(a)));
  handle(IPC.savePreset, (a) => ctrl.savePreset(vSavePreset(a).name));
  handle(IPC.overwritePreset, (a) => ctrl.overwritePreset(vUserPresetId(a)));
  handle(IPC.renamePreset, (a) => {
    const r = vRenamePreset(a);
    return ctrl.renamePreset(r.id, r.name);
  });
  handle(IPC.deletePreset, (a) => ctrl.deletePreset(vUserPresetId(a)));
  handle(IPC.updateSettings, async (a) => {
    await ctrl.updateSettings(vSettingsPatch(a));
    hooks.onSettings();
    return ctrl.getState(); // includes any hotkey-conflict notice
  });
  handle(IPC.cyclePreset, (a) => (vNone(a), ctrl.cyclePreset()));

  // ----- built-in browser (separate, sandboxed views; see browser.ts) -----
  const br = () => {
    const b = hooks.browser();
    if (!b) throw new ValidationError('The browser is not available');
    return b;
  };
  handle(IPC.browserState, (a) => (vNone(a), br().state()));
  handle(IPC.browserNewTab, (a) => br().newTab(vNewTab(a).input));
  handle(IPC.browserCloseTab, (a) => br().closeTab(vTabId(a)));
  handle(IPC.browserActivate, (a) => br().activate(vTabId(a)));
  handle(IPC.browserNavigate, (a) => {
    const r = vNavigate(a);
    return br().navigate(r.id, r.input);
  });
  handle(IPC.browserAction, (a) => {
    const r = vTabAction(a);
    return br().action(r.id, r.action);
  });
  handle(
    IPC.browserBounds,
    (a) => {
      br().setBounds(vBounds(a));
      return true;
    },
    true,
  );
  handle(IPC.browserClearData, async (a) => {
    vNone(a);
    await br().clearData();
    return br().state();
  });
  handle(IPC.refreshStatus, (a) => (vNone(a), ctrl.refreshStatus(true)));
  handle(IPC.measure, (a) => ctrl.measure(vMeasure(a).deviceGuid));
  handle(IPC.probeElevation, (a) => (vNone(a), ctrl.probeElevation()));
  handle(IPC.previewConnect, (a) => (vNone(a), ctrl.previewConnect()));
  handle(IPC.connect, (a) => {
    const r = vConnect(a);
    return ctrl.connect(r.token, r.elevate);
  });
  handle(IPC.previewDisconnect, (a) => (vNone(a), ctrl.previewDisconnect()));
  handle(IPC.disconnect, (a) => {
    const r = vConnect(a);
    return ctrl.disconnect(r.token, r.elevate);
  });
  handle(IPC.applyNow, (a) => ctrl.applyNow(vApplyNow(a).force));

  // File paths for import/export come only from native dialogs shown by the
  // main process - the renderer can never name a path.
  handle(IPC.importPresets, async (a) => {
    vNone(a);
    const win = getWindow();
    const opts = {
      title: 'Import presets',
      filters: [{ name: 'Deism Studio presets', extensions: ['json'] }],
      properties: ['openFile' as const],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length !== 1) return { cancelled: true as const };
    const file = res.filePaths[0]!;
    if (path.extname(file).toLowerCase() !== '.json') throw new ValidationError('Choose a .json preset file');
    const st = await fs.stat(file);
    if (!st.isFile()) throw new ValidationError('Not a file');
    if (st.size > MAX_IMPORT_BYTES) throw new ValidationError('File is too large to be a preset file');
    const text = await fs.readFile(file, 'utf8');
    const r = await ctrl.importPresetText(text);
    return { cancelled: false as const, imported: r.imported, warnings: r.warnings, snapshot: r.snapshot };
  });

  handle(IPC.exportPresets, async (a) => {
    const { ids } = vExportPresets(a);
    const text = ctrl.exportPresetText(ids);
    const win = getWindow();
    const opts = {
      title: 'Export presets',
      defaultPath: 'deism-studio-presets.json',
      filters: [{ name: 'Deism Studio presets', extensions: ['json'] }],
    };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return { cancelled: true as const };
    let file = res.filePath;
    if (path.extname(file).toLowerCase() !== '.json') file += '.json';
    await fs.writeFile(file, text, 'utf8');
    return { cancelled: false as const, file, count: ids.length };
  });

  handle(IPC.openFolder, async (a) => {
    const which = vFolder(a);
    const snap = await ctrl.getState();
    const target =
      which === 'data' ? snap.dataDir : which === 'backups' ? snap.backupDir : snap.apo.configDir;
    if (!target) throw new ValidationError('That folder is not available');
    await fs.mkdir(target, { recursive: true }).catch(() => undefined);
    const err = await shell.openPath(target);
    if (err) throw new ValidationError(err);
    return true;
  });
}
