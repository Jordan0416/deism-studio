/**
 * Narrow bridge between the sandboxed renderer and the main process. Each
 * method maps to exactly one validated IPC channel; no generic invoke, no
 * Node APIs and no file paths are exposed.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';

const call = (channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg);
const on = (channel: string, cb: (payload: unknown) => void) => {
  const listener = (_e: unknown, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const api = {
  getState: () => call(IPC.getState),
  updateCurve: (curve: unknown) => call(IPC.updateCurve, curve),
  setBypass: (on: boolean) => call(IPC.setBypass, on),
  resetCurve: () => call(IPC.resetCurve),
  applyPreset: (id: string) => call(IPC.applyPreset, id),
  savePreset: (name: string) => call(IPC.savePreset, { name }),
  overwritePreset: (id: string) => call(IPC.overwritePreset, id),
  renamePreset: (id: string, name: string) => call(IPC.renamePreset, { id, name }),
  deletePreset: (id: string) => call(IPC.deletePreset, id),
  importPresets: () => call(IPC.importPresets),
  exportPresets: (ids: string[]) => call(IPC.exportPresets, { ids }),
  updateSettings: (patch: unknown) => call(IPC.updateSettings, patch),
  refreshStatus: () => call(IPC.refreshStatus),
  previewConnect: () => call(IPC.previewConnect),
  connect: (token: string, elevate: boolean) => call(IPC.connect, { token, elevate }),
  previewDisconnect: () => call(IPC.previewDisconnect),
  disconnect: (token: string, elevate: boolean) => call(IPC.disconnect, { token, elevate }),
  applyNow: (force: boolean) => call(IPC.applyNow, { force }),
  openFolder: (which: string) => call(IPC.openFolder, which),
  measure: (deviceGuid: string | null) => call(IPC.measure, { deviceGuid }),
  probeElevation: () => call(IPC.probeElevation),
  cyclePreset: () => call(IPC.cyclePreset),
  access: {
    status: () => call(IPC.accessStatus),
    unlock: (key: string) => call(IPC.accessUnlock, key),
    forget: () => call(IPC.accessForget),
  },
  win: {
    action: (a: 'minimize' | 'maximize' | 'close') => call(IPC.windowAction, a),
    onChanged: (cb: (s: unknown) => void) => on(IPC.windowChanged, cb),
  },
  updates: {
    status: () => call(IPC.updateStatus),
    check: () => call(IPC.updateCheck),
    install: () => call(IPC.updateInstall),
    skip: () => call(IPC.updateSkip),
    onChanged: (cb: (s: unknown) => void) => on(IPC.updateChanged, cb),
  },
  system: {
    state: () => call(IPC.systemState),
    refreshSpecs: () => call(IPC.systemRefreshSpecs),
    setTweak: (id: string, onValue: boolean) => call(IPC.systemSetTweak, { id, on: onValue }),
    restoreTweaks: () => call(IPC.systemRestoreTweaks),
    setColor: (c: unknown) => call(IPC.systemSetColor, c),
    resetColor: () => call(IPC.systemResetColor),
    rgbConnect: () => call(IPC.systemRgbConnect),
    rgbSet: (color: string) => call(IPC.systemRgbSet, { color }),
    rgbRestore: () => call(IPC.systemRgbRestore),
    rgbLighting: (cfg: unknown) => call(IPC.systemRgbLighting, cfg),
    rgbInstall: () => call(IPC.systemRgbInstall),
    rgbStart: () => call(IPC.systemRgbStart),
    open: (target: string) => call(IPC.systemOpen, target),
    network: (refresh: boolean) => call(IPC.systemNetwork, refresh),
    boost: (on: boolean) => call(IPC.systemBoost, on),
    latency: (host: string | null) => call(IPC.systemLatency, { host }),
    usage: () => call(IPC.systemUsage),
  },
  security: {
    state: () => call(IPC.securityState),
    set: (id: string, on: boolean) => call(IPC.securitySet, { id, on }),
    fix: (id: string) => call(IPC.securityFix, id),
    scan: (kind: string) => call(IPC.securityScan, kind),
    scanState: () => call(IPC.securityScanState),
    cancelScan: () => call(IPC.securityScanCancel),
    deep: (force: boolean) => call(IPC.securityDeep, force),
    open: (page: string) => call(IPC.securityOpen, page),
  },
  copy: (text: string) => call(IPC.copyText, text),
  media: {
    state: (thumb: boolean) => call(IPC.mediaState, thumb),
    command: (op: string) => call(IPC.mediaCommand, op),
    volume: (v: number) => call(IPC.mediaVolume, v),
    search: (q: string) => call(IPC.mediaSearch, q),
  },
  ai: {
    state: () => call(IPC.aiState),
    reveal: () => call(IPC.aiReveal),
    regenerate: () => call(IPC.aiRegenerate),
    copy: (kind: string) => call(IPC.aiCopy, kind),
    onActivity: (cb: (a: unknown) => void) => on(IPC.aiActivity, cb),
  },
  speed: {
    state: () => call(IPC.speedState),
    start: () => call(IPC.speedStart),
    cancel: () => call(IPC.speedCancel),
    link: () => call(IPC.linkDiag),
    onProgress: (cb: (p: unknown) => void) => on(IPC.speedProgress, cb),
    onLink: (cb: (p: unknown) => void) => on(IPC.linkProgress, cb),
  },
  pc: {
    state: () => call(IPC.pcState),
    setRelay: (url: string) => call(IPC.pcSetRelay, url),
    testRelay: () => call(IPC.pcTestRelay),
    create: (label: string) => call(IPC.pcCreate, label),
    deleteCheck: (id: string) => call(IPC.pcDeleteCheck, id),
    copy: (what: 'secret' | 'relay' | 'link', id?: string) => call(IPC.pcCopy, what === 'link' ? { what, id } : { what }),
    saveFile: (id: string) => call(IPC.pcSaveFile, id),
    importFile: () => call(IPC.pcImport),
    sync: () => call(IPC.pcSync),
    onChanged: (cb: (s: unknown) => void) => on(IPC.pcChanged, cb),
    report: (id: string) => call(IPC.pcReport, id),
    deleteReport: (id: string) => call(IPC.pcDeleteReport, id),
    dmaPage: () => call(IPC.pcDmaPage),
    dmaStart: () => call(IPC.pcDmaStart),
    dmaScan: () => call(IPC.pcDmaScan),
    open: (link: 'cloudflare' | 'githubRepo' | 'githubToken') => call(IPC.pcOpen, link),
  },
  optimize: {
    state: () => call(IPC.optimizeState),
    analyze: () => call(IPC.optimizeAnalyze),
    clean: (ids: string[]) => call(IPC.optimizeClean, ids),
    cancel: () => call(IPC.optimizeCancel),
    flushDns: () => call(IPC.optimizeDns),
    startup: (id: string, enabled: boolean) => call(IPC.optimizeStartup, { id, enabled }),
  },
  audio: {
    state: (rescan?: boolean) => call(IPC.audioState, rescan === true),
    quick: () => call(IPC.audioQuick),
    setEnabled: (id: string, on: boolean) => call(IPC.audioSetEnabled, { id, muted: !on }),
    setVolume: (id: string, value: number) => call(IPC.audioSetVolume, { id, value }),
    setMute: (id: string, muted: boolean) => call(IPC.audioSetMute, { id, muted }),
    setDefault: (id: string) => call(IPC.audioSetDefault, id),
  },
  fans: {
    state: () => call(IPC.fansState),
    set: (id: string, percent: number | null) => call(IPC.fansSet, { id, percent }),
    curve: (id: string, curve: unknown) => call(IPC.fansCurve, { id, curve }),
    preset: (name: string) => call(IPC.fansPreset, name),
    setup: () => call(IPC.fansSetup),
    onHelper: (cb: (s: unknown) => void) => on(IPC.fansHelper, cb),
  },
  hunt: {
    state: () => call(IPC.huntState),
    start: () => call(IPC.huntStart),
    cancel: () => call(IPC.huntCancel),
    dismiss: (id: string) => call(IPC.huntDismiss, id),
    scan: (id: string) => call(IPC.huntScan, id),
    reveal: (id: string) => call(IPC.huntReveal, id),
    quarantine: (id: string) => call(IPC.huntQuarantine, id),
    quarantined: () => call(IPC.quarantineList),
    restore: (id: string) => call(IPC.quarantineRestore, id),
    purge: (id: string) => call(IPC.quarantinePurge, id),
    onChanged: (cb: (s: unknown) => void) => on(IPC.huntChanged, cb),
  },
  files: {
    big: () => call(IPC.bigFiles),
    reveal: (id: string) => call(IPC.bigFileReveal, id),
    trash: (id: string) => call(IPC.bigFileTrash, id),
  },
  apps: {
    updates: () => call(IPC.appUpdates),
    upgrade: (id: string) => call(IPC.appUpgrade, id),
  },
  crashes: {
    report: (refresh: boolean) => call(IPC.crashReport, refresh),
  },
  graphics: {
    state: () => call(IPC.nvState),
    applyGlobal: (change: unknown) => call(IPC.nvGlobalApply, change),
    game: (profileId: string) => call(IPC.gameTune, profileId),
    applyGame: (req: unknown) => call(IPC.gameTuneApply, req),
  },
  perf: {
    state: () => call(IPC.perfState),
    enableFps: () => call(IPC.perfEnableFps),
    remove: (q: unknown) => call(IPC.perfRemove, q),
    onChanged: (cb: (s: unknown) => void) => on(IPC.perfChanged, cb),
    overlayPreview: () => call(IPC.overlayPreview),
  },
  alerts: {
    state: () => call(IPC.alertsState),
    refresh: () => call(IPC.alertsRefresh),
    read: (ids: unknown) => call(IPC.alertsRead, ids),
    dismiss: (id: string) => call(IPC.alertsDismiss, id),
    clear: () => call(IPC.alertsClear),
    report: (where: string, message: string) => call(IPC.alertsReport, { where, message }),
    onChanged: (cb: (s: unknown) => void) => on(IPC.alertsChanged, cb),
    onOpen: (cb: (id: unknown) => void) => on(IPC.alertsOpen, cb),
  },
  firmware: {
    state: (refresh: boolean) => call(IPC.firmwareState, refresh),
    restart: (target: 'firmware' | 'advanced') => call(IPC.firmwareRestart, target),
  },
  games: {
    state: () => call(IPC.gamesState),
    detect: () => call(IPC.gamesDetect),
    screenModes: () => call(IPC.gamesScreenModes),
    save: (p: unknown) => call(IPC.gamesSave, p),
    remove: (id: string) => call(IPC.gamesDelete, id),
    test: (id: string) => call(IPC.gamesTest, id),
    stop: () => call(IPC.gamesStop),
    onChanged: (cb: (s: unknown) => void) => on(IPC.gamesChanged, cb),
    art: (q: unknown) => call(IPC.gamesArt, q),
    pickArt: (profileId: string) => call(IPC.gamesArtPick, profileId),
    library: (profileId: string) => call(IPC.gameLibrary, profileId),
    applySetup: (profileId: string, setup: string) => call(IPC.gameApplySetup, { id: profileId, setup }),
    share: (profileId: string) => call(IPC.gameShare, profileId),
    codePreview: (code: string) => call(IPC.gameCodePreview, code),
    codeApply: (code: string) => call(IPC.gameCodeApply, code),
  },
  boost: {
    status: () => call(IPC.boostStatus),
    onChanged: (cb: (s: unknown) => void) => on(IPC.boostChanged, cb),
  },
  icon: (key: string) => call(IPC.icon, key),
  onShortcut: (cb: (name: string) => void) => {
    const listener = (_e: unknown, name: unknown) => {
      if (name === 'palette' || name === 'newTab' || name === 'focusAddress' || name === 'showBrowser') cb(name);
    };
    ipcRenderer.on(IPC.shortcut, listener);
    return () => ipcRenderer.removeListener(IPC.shortcut, listener);
  },
  browser: {
    state: () => call(IPC.browserState),
    newTab: (input?: string) => call(IPC.browserNewTab, input ? { input } : undefined),
    closeTab: (id: number) => call(IPC.browserCloseTab, id),
    activate: (id: number) => call(IPC.browserActivate, id),
    navigate: (id: number, input: string) => call(IPC.browserNavigate, { id, input }),
    action: (id: number, action: string) => call(IPC.browserAction, { id, action }),
    setBounds: (b: { x: number; y: number; width: number; height: number; visible: boolean }) => call(IPC.browserBounds, b),
    clearData: () => call(IPC.browserClearData),
    onChanged: (cb: (state: unknown) => void) => {
      const listener = (_e: unknown, s: unknown) => cb(s);
      ipcRenderer.on(IPC.browserChanged, listener);
      return () => ipcRenderer.removeListener(IPC.browserChanged, listener);
    },
  },
  onStateChanged: (cb: (snapshot: unknown) => void) => {
    const listener = (_e: unknown, snap: unknown) => cb(snap);
    ipcRenderer.on(IPC.stateChanged, listener);
    return () => ipcRenderer.removeListener(IPC.stateChanged, listener);
  },
};

contextBridge.exposeInMainWorld('deism', api);

export type DeismApi = typeof api;
