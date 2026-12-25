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
  vPerfRemove,
  vAudioMute,
  vAudioVolume,
  vFanPreset,
  vFanSet,
  vFanCurve,
  vProtectionSet,
  vFix,
  vScanKind,
  vCleanIds,
  vStartupToggle,
  vSecurityPage,
  vAiCopy,
  vArtQuery,
  vIconKey,
  vCopyText,
  vMediaCommand,
  vSearchText,
  vAudioVolumeOnly,
  vProfileId,
  vRestartTarget,
  vHexId,
  vAlertId,
  vAlertIds,
  vAlertReport,
  vGameTuneApply,
  vApplySetup,
  type SECURITY_PAGES,
  vEndpoint,
  vHexColor,
  vLighting,
  vLatency,
  vMeasure,
  vNone,
  PC_LINKS,
  vPcCheckId,
  vPcCopy,
  vPcLink,
  vPcReportId,
  vPcText,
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
import type { HuntService } from './security/hunt';
import { type AppUpdates, type BigFile, type BigFileRoot, findBigFiles } from './optimize/extras';
import type { Updater } from './updater';
import type { SecurityService } from './security/security';
import type { Optimizer } from './optimize/optimizer';
import type { SpeedService } from './system/speedtest';
import type { AiBridge } from './ai/bridge';
import type { GameArt } from './games/art';
import type { MediaBackend } from './audio/media';
import type { SecurityView } from '../shared/types';
import type { CrashService } from './system/crashes';
import type { GraphicsService } from './system/nvidia';
import type { AlertCenter } from './alerts';
import type { PerfTracker } from './system/perf';
import type { GameLibrary } from './games/library';
import type { BoostService } from './system/boost';
import { type IconService, exeFromCommand } from './icons';
import type { LhmManager } from './system/lhm';
import type { PcCheckService } from './pccheck/service';
import { WATCH_SERVICES } from '../shared/watch';
import { QUICK_LINKS } from '../shared/browser-url';
import { vCpuPriority, vNvChange } from '../shared/nvidia';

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
  hunt: HuntService;
  bigFileRoots: BigFileRoot[];
  apps: AppUpdates;
  /** Move a file to the Recycle Bin (test mode: delete the fixture file instead). */
  trash: (p: string) => Promise<void>;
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
  crashes: CrashService;
  graphics: GraphicsService;
  alerts: AlertCenter;
  library: GameLibrary;
  boost: BoostService;
  icons: IconService;
  lhm: LhmManager;
  perf: PerfTracker;
  /** In-game overlay: show a preview for a few seconds. */
  overlayPreview: () => void;
  pc: PcCheckService;
  /** Save dialog for a check file (test mode: a file in the data folder). */
  saveCheckFile: (name: string, text: string) => Promise<string | null>;
  /** Open dialog for a report file the person sent back. */
  pickReportFile: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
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
        const r = toResult<T>(err);
        // Unexpected failures (not "you can't do that" answers) go to the notification center.
        if (!r.ok && r.error.code === 'INTERNAL') hooks.alerts.pushError(channel.replace(/^ds:/, '').replace(/-/g, ' '), r.error.message);
        return r;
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
      await hooks.boost.enable();
    } else {
      await ctrl.updateSettings({ gamingBoost: false });
      await hooks.boost.disable();
      if (ctrl.settings.allowSystemChanges) await sys.setBoost(false);
    }
    return { system: await sys.snapshot(), state: await ctrl.getState() };
  });
  // ----- fans (via LibreHardwareMonitor) ----------------------------------------
  const requireAllow = (what = 'make this change') => {
    if (!ctrl.settings.allowSystemChanges) throw new ValidationError(`Turn on "Allow changes to this PC" on the System page to ${what}.`);
  };
  handle(IPC.fansState, (a) => (vNone(a), hooks.fans.snapshot()), true);
  handle(IPC.fansSet, async (a) => {
    const r = vFanSet(a);
    requireAllow('adjust fans');
    await hooks.fans.set(r.id, r.percent); // saved, and re-applied after restarts
    return hooks.fans.snapshot();
  });
  handle(IPC.fansCurve, async (a) => {
    const r = vFanCurve(a);
    requireAllow('adjust fans');
    await hooks.fans.setCurve(r.id, r.curve); // saved; driven every 2 seconds from the temperature
    return hooks.fans.snapshot();
  });
  handle(IPC.fansPreset, async (a) => {
    const name = vFanPreset(a);
    requireAllow('adjust fans');
    const s = await hooks.fans.snapshot();
    if (!s.connected) throw new ValidationError(s.error ?? 'LibreHardwareMonitor is not connected.');
    for (const f of s.fans) if (f.controlId) await hooks.fans.set(f.controlId, FAN_PRESETS[name]!);
    return hooks.fans.snapshot();
  });
  // One-time LibreHardwareMonitor setup: the click here plus Windows' own permission prompt are the consent.
  handle(IPC.fansSetup, async (a) => {
    vNone(a);
    try {
      await hooks.lhm.setup();
    } catch (e) {
      throw new ValidationError(e instanceof Error ? e.message : String(e));
    }
    // Give LibreHardwareMonitor a moment to open its web server.
    for (let i = 0; i < 20; i++) {
      const s = await hooks.fans.snapshot();
      if (s.connected || hooks.testMode) return s;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return hooks.fans.snapshot();
  });
  // ----- threat hunt + quarantine (paths only ever come from the hunt's own results) -----
  const hunt = hooks.hunt;
  const huntFile = (a: unknown) => {
    const f = hunt.finding(vHexId(a));
    if (!f) throw new ValidationError('That item is no longer in the list. Run the hunt again.');
    if (!/^[a-z]:\\/i.test(f.path)) throw new ValidationError('This item has no file of its own to show or scan.');
    return f;
  };
  handle(IPC.huntState, (a) => (vNone(a), hunt.state()), true);
  handle(IPC.huntStart, (a) => {
    vNone(a);
    void hunt.start();
    return hunt.state();
  });
  handle(IPC.huntCancel, (a) => (vNone(a), hunt.cancel()));
  handle(IPC.huntDismiss, (a) => hunt.dismiss(vHexId(a)));
  handle(IPC.huntScan, (a) => hooks.security.startScan('custom', huntFile(a).path));
  handle(IPC.huntReveal, (a) => (shell.showItemInFolder(huntFile(a).path), true), true);
  handle(IPC.huntQuarantine, async (a) => {
    await hunt.quarantine(vHexId(a));
    return { hunt: hunt.state(), quarantine: await hunt.quarantined() };
  });
  handle(IPC.quarantineList, (a) => (vNone(a), hunt.quarantined()), true);
  handle(IPC.quarantineRestore, (a) => hunt.restore(vHexId(a)));
  handle(IPC.quarantinePurge, (a) => hunt.purge(vHexId(a)));
  // ----- big files (Recycle Bin, so it can be undone) and app updates (winget) -----
  let bigFiles: BigFile[] = [];
  const bigFile = (a: unknown) => {
    const f = bigFiles.find((x) => x.id === vHexId(a));
    if (!f) throw new ValidationError('That file is no longer in the list. Look again.');
    return f;
  };
  handle(IPC.bigFiles, async (a) => {
    vNone(a);
    const r = await findBigFiles(hooks.bigFileRoots);
    bigFiles = r.files;
    return r;
  }, true);
  handle(IPC.bigFileReveal, (a) => (shell.showItemInFolder(bigFile(a).path), true), true);
  handle(IPC.bigFileTrash, async (a) => {
    const f = bigFile(a);
    await hooks.trash(f.path);
    bigFiles = bigFiles.filter((x) => x.id !== f.id);
    return { files: bigFiles, scanned: 0 };
  });
  handle(IPC.appUpdates, async (a) => (vNone(a), { dryRun: hooks.apps.dryRun, apps: await hooks.apps.list() }), true);
  handle(IPC.appUpgrade, async (a) => {
    if (typeof a !== 'string' || !/^[A-Za-z0-9][\w.+-]{1,127}$/.test(a)) throw new ValidationError('Unknown app');
    return { dryRun: hooks.apps.dryRun, apps: await hooks.apps.upgrade(a) };
  });
  // ----- crashes (read-only) ------------------------------------------------------
  handle(IPC.crashReport, (a) => hooks.crashes.report(vBool(a, 'refresh')), true);
  // ----- NVIDIA settings and per-game CPU priority --------------------------------------
  const profileById = (id: string) => {
    const p = hooks.games.snapshot().profiles.find((x) => x.id === id);
    if (!p) throw new ValidationError('That game profile no longer exists');
    return p;
  };
  handle(IPC.nvState, (a) => (vNone(a), hooks.graphics.state()), true);
  handle(IPC.nvGlobalApply, async (a) => {
    const change = vNvChange(a);
    requireAllow('change NVIDIA settings');
    return hooks.graphics.applyGlobal(change);
  });
  handle(IPC.gameTune, (a) => hooks.graphics.gameView(profileById(vProfileId(a))), true);
  handle(IPC.gameTuneApply, async (a) => {
    const r = vGameTuneApply(a);
    const change = vNvChange(r.nvidia);
    const cpu = r.cpu === undefined ? undefined : vCpuPriority(r.cpu);
    requireAllow('change graphics settings');
    return hooks.graphics.applyGame(profileById(r.id), change, cpu);
  });
  // ----- game setups and share codes --------------------------------------------------------
  handle(IPC.gameLibrary, (a) => hooks.library.view(vProfileId(a)), true);
  handle(IPC.gameApplySetup, async (a) => {
    const r = vApplySetup(a);
    requireAllow('apply game settings');
    return hooks.library.applySetup(r.id, r.setup);
  });
  handle(IPC.gameShare, (a) => hooks.library.share(vProfileId(a)), true);
  // The code is the only thing sent; it is decoded and validated in the main process.
  handle(IPC.gameCodePreview, (a) => hooks.library.preview(a), true);
  handle(IPC.gameCodeApply, async (a) => {
    requireAllow('apply shared settings');
    return hooks.library.applyCode(a);
  });
  handle(IPC.boostStatus, (a) => (vNone(a), hooks.boost.status()), true);
  // ----- notification center ----------------------------------------------------------------
  handle(IPC.perfState, async (a) => (vNone(a), hooks.perf.refreshFps()), true);
  handle(IPC.perfEnableFps, (a) => (vNone(a), hooks.perf.enableFps()));
  handle(IPC.overlayPreview, (a) => (vNone(a), hooks.overlayPreview()));
  handle(IPC.perfRemove, (a) => {
    const r = vPerfRemove(a);
    return hooks.perf.remove(r.id, r.profileId);
  });
  handle(IPC.alertsState, (a) => (vNone(a), hooks.alerts.state()), true);
  handle(IPC.alertsRefresh, (a) => (vNone(a), hooks.alerts.refresh()), true);
  handle(IPC.alertsRead, (a) => hooks.alerts.markRead(vAlertIds(a)), true);
  handle(IPC.alertsDismiss, (a) => hooks.alerts.dismiss(vAlertId(a)), true);
  handle(IPC.alertsClear, (a) => (vNone(a), hooks.alerts.clearAll()), true);
  handle(IPC.alertsReport, (a) => {
    const r = vAlertReport(a);
    hooks.alerts.pushError(r.where, r.message);
    return true;
  }, true);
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
    requireAllow('change security settings');
    await sec.setProtection(r.id, r.on);
    return view();
  });
  handle(IPC.securityFix, async (a) => {
    const id = vFix(a);
    requireAllow(id === 'offline-scan' ? 'run an offline scan' : 'fix security settings');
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
  // Quiet: Cancel must work even while the clean request is still running.
  handle(IPC.optimizeCancel, (a) => (vNone(a), opt.cancel()), true);
  handle(IPC.optimizeDns, (a) => (vNone(a), opt.flushDns()));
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

  // ----- PC check -------------------------------------------------------------------
  const pc = hooks.pc;
  handle(IPC.pcState, (a) => (vNone(a), pc.state()), true);
  handle(IPC.pcSetRelay, (a) => pc.setRelay(vPcText(a, 200, 'Relay address')));
  handle(IPC.pcTestRelay, (a) => (vNone(a), pc.testRelay()));
  handle(IPC.pcCreate, (a) => pc.createCheck(vPcText(a, 60, 'Name')));
  handle(IPC.pcDeleteCheck, (a) => pc.deleteCheck(vPcCheckId(a)));
  handle(IPC.pcCopy, async (a) => {
    const c = vPcCopy(a);
    if (c.what === 'secret') hooks.copyText(await pc.secret());
    else if (c.what === 'relay') hooks.copyText(pc.relayCode());
    else {
      const link = (await pc.state()).checks.find((x) => x.id === c.id)?.link;
      if (!link) throw new ValidationError('Set up the relay first, or save the check as a file.');
      hooks.copyText(link);
    }
    return true;
  }, true);
  handle(IPC.pcSaveFile, async (a) => {
    const f = await pc.checkFile(vPcCheckId(a));
    return hooks.saveCheckFile(f.name, f.text);
  });
  handle(IPC.pcImport, async (a) => {
    vNone(a);
    const file = await hooks.pickReportFile();
    return file ? pc.importFile(file) : null;
  });
  handle(IPC.pcSync, (a) => (vNone(a), pc.sync()));
  handle(IPC.pcReport, (a) => pc.report(vPcReportId(a)), true);
  handle(IPC.pcDeleteReport, (a) => pc.deleteReport(vPcReportId(a)));
  handle(IPC.pcDmaPage, (a) => (vNone(a), pc.dmaPage()), true);
  handle(IPC.pcDmaStart, (a) => (vNone(a), pc.startDmaPage()), true);
  handle(IPC.pcDmaScan, (a) => (vNone(a), pc.scanDma()), true);
  handle(IPC.pcOpen, async (a) => (await hooks.openExternal(PC_LINKS[vPcLink(a)]), true), true);
  // ----- game pictures --------------------------------------------------------------
  handle(IPC.gamesArt, (a) => hooks.art.get(vArtQuery(a)), true);
  // Real pictures: URLs and program paths come from the app's own lists and detection.
  handle(IPC.icon, (a) => {
    const key = vIconKey(a);
    const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'watch') {
      const s = WATCH_SERVICES.find((x) => x.id === rest);
      return s ? hooks.icons.site(s.url) : null;
    }
    if (kind === 'link') {
      const q = QUICK_LINKS[Number(rest)];
      return q ? hooks.icons.site(q.url) : null;
    }
    if (kind === 'vendor') return hooks.icons.program(hooks.system.vendorPath(rest));
    if (kind === 'mixer') return hooks.icons.program(hooks.audio.mixerPath(rest));
    return hooks.icons.program(exeFromCommand(rest));
  }, true);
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
    return hooks.speed.link();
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
  handle(IPC.systemRgbLighting, async (a) => {
    sys.rgbLighting(vLighting(a));
    return sys.quickSnapshot();
  });
  handle(IPC.systemRgbInstall, async (a) => {
    vNone(a);
    await sys.rgbInstallApp();
    return sys.snapshot();
  });
  handle(IPC.systemRgbStart, async (a) => {
    vNone(a);
    await sys.rgbStartApp();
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
  handle(IPC.gamesScreenModes, (a) => (vNone(a), games.screenModes()));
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
