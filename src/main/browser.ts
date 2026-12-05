/**
 * Built-in browser. Each tab is a WebContentsView layered over the area the
 * renderer reserves for it.
 *
 * Isolation:
 *  - its own persistent session partition (cookies/cache never mix with the app)
 *  - sandboxed, context-isolated, no preload, no Node, no access to the app's IPC
 *  - only http:/https: navigation; popups open as tabs; <webview> refused
 *  - every permission request (camera, microphone, location, notifications,
 *    MIDI, USB, ...) is denied except fullscreen and copying to the clipboard
 */
import { type BrowserWindow, type Session, WebContentsView, session } from 'electron';
import { type SearchEngine, isWebUrl, resolveAddress } from '../shared/browser-url';
import type { BrowserState } from '../shared/types';
import { AppError } from './errors';

export const BROWSER_PARTITION = 'persist:deism-browser';
const MAX_TABS = 24;
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

interface Tab {
  id: number;
  view: WebContentsView;
}

let configuredSession: Session | null = null;

/** The browser's session, hardened once. */
export function browserSession(): Session {
  if (configuredSession) return configuredSession;
  const s = session.fromPartition(BROWSER_PARTITION);
  s.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  s.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  s.setDevicePermissionHandler(() => false);
  // Present as plain Chromium; some sites refuse unknown "Electron" user agents.
  s.setUserAgent(s.getUserAgent().replace(/\s(deism-studio|Electron)\/\S+/gi, ''));
  configuredSession = s;
  return s;
}

export class BrowserManager {
  private tabs: Tab[] = [];
  private activeId: number | null = null;
  private nextId = 1;
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  private visible = false;

  constructor(
    private readonly win: BrowserWindow,
    private readonly getEngine: () => SearchEngine,
    private readonly onChange: (state: BrowserState) => void,
    /** App shortcuts pressed while a web page has focus. */
    private readonly onShortcut: (name: 'palette' | 'newTab' | 'focusAddress') => void = () => undefined,
  ) {}

  state(): BrowserState {
    return {
      activeId: this.activeId,
      tabs: this.tabs.map(({ id, view }) => {
        const wc = view.webContents;
        const url = wc.getURL();
        return {
          id,
          url,
          title: wc.getTitle() && wc.getTitle() !== url ? wc.getTitle() : '',
          loading: wc.isLoading(),
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        };
      }),
    };
  }

  private emit = (): void => {
    if (!this.win.isDestroyed()) this.onChange(this.state());
  };

  private find(id: number): Tab {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) throw new AppError('VALIDATION', 'That tab no longer exists');
    return t;
  }

  private load(t: Tab, url: string): void {
    if (!isWebUrl(url)) throw new AppError('VALIDATION', 'Only http and https pages can be opened');
    void t.view.webContents.loadURL(url).catch(() => undefined); // failures surface via did-fail-load / title
  }

  newTab(input: string | null): BrowserState {
    if (this.tabs.length >= MAX_TABS) throw new AppError('VALIDATION', `You can open up to ${MAX_TABS} tabs`);
    let url: string | null = null;
    if (input) {
      url = resolveAddress(input, this.getEngine());
      if (!url) throw new AppError('VALIDATION', 'That address cannot be opened. Only http and https pages are allowed.');
    }
    const view = new WebContentsView({
      webPreferences: {
        session: browserSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        safeDialogs: true,
        spellcheck: true,
        devTools: false,
      },
    });
    view.setBackgroundColor('#0b0e14');
    // Rounded page corners so the native view never pokes out of the rounded window.
    (view as unknown as { setBorderRadius?: (r: number) => void }).setBorderRadius?.(14);
    const tab: Tab = { id: this.nextId++, view };
    const wc = view.webContents;
    const guard = (e: { preventDefault(): void }, url: string) => {
      if (!isWebUrl(url)) e.preventDefault();
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('will-frame-navigate', (e) => {
      if (!isWebUrl(e.url) && e.url !== 'about:blank' && !e.url.startsWith('about:srcdoc')) e.preventDefault();
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt || input.shift) return;
      const map: Record<string, 'palette' | 'newTab' | 'focusAddress'> = { k: 'palette', t: 'newTab', l: 'focusAddress' };
      const name = map[input.key.toLowerCase()];
      if (name) {
        e.preventDefault();
        this.win.webContents.focus();
        this.onShortcut(name);
      }
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url) && this.tabs.length < MAX_TABS) setImmediate(() => this.openUrlInNewTab(url));
      return { action: 'deny' };
    });
    for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page'] as const) {
      wc.on(ev as 'did-start-loading', this.emit);
    }
    this.tabs.push(tab);
    this.win.contentView.addChildView(view);
    this.activate(tab.id);
    if (url) this.load(tab, url);
    return this.state();
  }

  private openUrlInNewTab(url: string): void {
    try {
      this.newTab(url);
      this.emit();
    } catch {
      /* tab limit */
    }
  }

  closeTab(id: number): BrowserState {
    const t = this.find(id);
    const idx = this.tabs.indexOf(t);
    this.tabs.splice(idx, 1);
    this.win.contentView.removeChildView(t.view);
    t.view.webContents.close();
    if (this.activeId === id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this.activeId = null;
      if (next) this.activate(next.id);
    }
    this.layout();
    return this.state();
  }

  activate(id: number): BrowserState {
    this.find(id);
    this.activeId = id;
    this.layout();
    return this.state();
  }

  navigate(id: number, input: string): BrowserState {
    const url = resolveAddress(input, this.getEngine());
    if (!url) throw new AppError('VALIDATION', 'That address cannot be opened. Only http and https pages are allowed.');
    this.load(this.find(id), url);
    return this.state();
  }

  action(id: number, action: 'back' | 'forward' | 'reload' | 'stop'): BrowserState {
    const wc = this.find(id).view.webContents;
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    if (action === 'reload') wc.reload();
    if (action === 'stop') wc.stop();
    return this.state();
  }

  /** The renderer reports where the page area is and whether it may be shown. */
  setBounds(b: { x: number; y: number; width: number; height: number; visible: boolean }): void {
    this.bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
    this.visible = b.visible;
    this.layout();
  }

  private layout(): void {
    for (const t of this.tabs) {
      const show = this.visible && t.id === this.activeId && t.view.webContents.getURL() !== '';
      t.view.setVisible(show);
      if (show) t.view.setBounds(this.bounds);
    }
  }

  async clearData(): Promise<void> {
    const s = browserSession();
    await s.clearStorageData();
    await s.clearCache();
    for (const t of this.tabs) t.view.webContents.navigationHistory.clear();
  }

  // ----- automation (used by the AI bridge) ----------------------------------------

  /** The active tab, or a new blank one. */
  automationTab(): { id: number; wc: Electron.WebContents; visible: boolean } {
    let t = this.tabs.find((x) => x.id === this.activeId);
    if (!t) {
      this.newTab(null);
      t = this.tabs.find((x) => x.id === this.activeId)!;
      this.emit();
    }
    return { id: t.id, wc: t.view.webContents, visible: this.visible && t.view.webContents.getURL() !== '' };
  }

  tabContents(id: number): Electron.WebContents {
    return this.find(id).view.webContents;
  }

  /** Re-run layout after an automated navigation (a blank tab becomes visible). */
  refresh(): void {
    this.layout();
    this.emit();
  }

  destroy(): void {
    for (const t of this.tabs) t.view.webContents.close();
    this.tabs = [];
  }
}
