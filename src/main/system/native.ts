/**
 * Thin, typed Win32 bindings via koffi (no compiler, no admin, no drivers):
 *  - display enumeration and refresh rates (EnumDisplayDevices/EnumDisplaySettings)
 *  - temporary resolution changes for game profiles (ChangeDisplaySettingsEx, CDS_FULLSCREEN)
 *  - gamma ramps (Get/SetDeviceGammaRamp) for screen colour
 *  - mouse acceleration (SystemParametersInfo SPI_GET/SETMOUSE)
 *  - NVIDIA digital vibrance via nvapi64.dll (present with NVIDIA drivers)
 * Loaded lazily; every function fails soft when the API is unavailable.
 */
import type { DisplayInfo } from '../../shared/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Koffi = typeof import('koffi');
let k: Koffi | null = null;
let w: Record<string, any> | null = null;

function win(): Record<string, any> | null {
  if (process.platform !== 'win32') return null;
  if (w) return w;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    k = require('koffi') as Koffi;
    const user32 = k.load('user32.dll');
    const gdi32 = k.load('gdi32.dll');
    const DISPLAY_DEVICEW = k.struct('DS_DISPLAY_DEVICEW', {
      cb: 'uint32',
      DeviceName: k.array('char16_t', 32, 'String'),
      DeviceString: k.array('char16_t', 128, 'String'),
      StateFlags: 'uint32',
      DeviceID: k.array('char16_t', 128, 'String'),
      DeviceKey: k.array('char16_t', 128, 'String'),
    });
    const DEVMODEW = k.struct('DS_DEVMODEW', {
      dmDeviceName: k.array('char16_t', 32, 'String'),
      dmSpecVersion: 'uint16',
      dmDriverVersion: 'uint16',
      dmSize: 'uint16',
      dmDriverExtra: 'uint16',
      dmFields: 'uint32',
      // The display half of DEVMODE's union: dmPosition, dmDisplayOrientation, dmDisplayFixedOutput.
      dmPositionX: 'int32',
      dmPositionY: 'int32',
      dmDisplayOrientation: 'uint32',
      dmDisplayFixedOutput: 'uint32',
      dmColor: 'int16',
      dmDuplex: 'int16',
      dmYResolution: 'int16',
      dmTTOption: 'int16',
      dmCollate: 'int16',
      dmFormName: k.array('char16_t', 32, 'String'),
      dmLogPixels: 'uint16',
      dmBitsPerPel: 'uint32',
      dmPelsWidth: 'uint32',
      dmPelsHeight: 'uint32',
      dmDisplayFlags: 'uint32',
      dmDisplayFrequency: 'uint32',
      tail: k.array('uint32', 8),
    });
    const kernel32 = k.load('kernel32.dll');
    const RECT = k.struct('DS_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    w = {
      RECT,
      GetForegroundWindow: user32.func('void * __stdcall GetForegroundWindow()'),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(void *hwnd, _Out_ DS_RECT *rect)'),
      GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)'),
      OpenProcess: kernel32.func('void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(void *h, uint32 flags, _Out_ uint16_t *name, _Inout_ uint32_t *size)'),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *h)'),
      DISPLAY_DEVICEW,
      DEVMODEW,
      EnumDisplayDevicesW: user32.func('bool __stdcall EnumDisplayDevicesW(str16 lpDevice, uint32 iDevNum, _Inout_ DS_DISPLAY_DEVICEW *dd, uint32 flags)'),
      EnumDisplaySettingsW: user32.func('bool __stdcall EnumDisplaySettingsW(str16 name, uint32 mode, _Inout_ DS_DEVMODEW *dm)'),
      ChangeDisplaySettingsExW: user32.func('int32 __stdcall ChangeDisplaySettingsExW(str16 name, DS_DEVMODEW *dm, void *hwnd, uint32 flags, void *param)'),
      SystemParametersInfoW: user32.func('bool __stdcall SystemParametersInfoW(uint32 action, uint32 param, _Inout_ int32_t *pv, uint32 winIni)'),
      CreateDCW: gdi32.func('void * __stdcall CreateDCW(str16 driver, str16 device, str16 port, void *pdm)'),
      DeleteDC: gdi32.func('bool __stdcall DeleteDC(void *hdc)'),
      GetDeviceGammaRamp: gdi32.func('bool __stdcall GetDeviceGammaRamp(void *hdc, _Out_ uint16_t *ramp)'),
      SetDeviceGammaRamp: gdi32.func('bool __stdcall SetDeviceGammaRamp(void *hdc, uint16_t *ramp)'),
    };
    return w;
  } catch {
    return null;
  }
}

const ENUM_CURRENT = 0xffffffff;

/** The program file name (e.g. "game.exe") of the process that owns a window, or null. Read-only. */
function windowExe(f: Record<string, any>, h: unknown): string | null {
  const pid = new Uint32Array(1);
  f.GetWindowThreadProcessId(h, pid);
  if (!pid[0]) return null;
  const p = f.OpenProcess(0x1000, false, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!p) return null;
  try {
    const name = new Uint16Array(1024);
    const size = Uint32Array.of(name.length);
    if (!f.QueryFullProcessImageNameW(p, 0, name, size)) return null;
    const full = String.fromCharCode(...name.subarray(0, Math.min(size[0]!, name.length)));
    return full.split(/[\\/]/).pop() || null;
  } finally {
    f.CloseHandle(p);
  }
}

/**
 * The window in front (the game, while playing): its place on screen in physical
 * pixels and its program file name. Read-only.
 */
export function foregroundWindow(): { rect: { x: number; y: number; width: number; height: number }; exe: string | null } | null {
  const f = win();
  if (!f) return null;
  try {
    const h = f.GetForegroundWindow();
    if (!h) return null;
    const r: { left?: number; top?: number; right?: number; bottom?: number } = {};
    if (!f.GetWindowRect(h, r) || r.left === undefined || r.top === undefined || r.right === undefined || r.bottom === undefined) return null;
    const width = r.right - r.left;
    const height = r.bottom - r.top;
    if (width <= 0 || height <= 0) return null;
    let exe: string | null = null;
    try {
      exe = windowExe(f, h);
    } catch {
      exe = null;
    }
    return { rect: { x: r.left, y: r.top, width, height }, exe };
  } catch {
    return null;
  }
}

export function listDisplays(): DisplayInfo[] {
  const a = win();
  if (!a) return [];
  const out: DisplayInfo[] = [];
  for (let i = 0; i < 16; i++) {
    const dd: any = { cb: k!.sizeof(a.DISPLAY_DEVICEW) };
    if (!a.EnumDisplayDevicesW(null, i, dd, 0)) break;
    if (!(dd.StateFlags & 0x1)) continue; // attached to desktop
    const mon: any = { cb: k!.sizeof(a.DISPLAY_DEVICEW) };
    const monName = a.EnumDisplayDevicesW(dd.DeviceName, 0, mon, 0) ? String(mon.DeviceString) : '';
    const cur: any = { dmSize: k!.sizeof(a.DEVMODEW) };
    if (!a.EnumDisplaySettingsW(dd.DeviceName, ENUM_CURRENT, cur)) continue;
    let max = cur.dmDisplayFrequency;
    for (let m = 0; m < 2000; m++) {
      const dm: any = { dmSize: k!.sizeof(a.DEVMODEW) };
      if (!a.EnumDisplaySettingsW(dd.DeviceName, m, dm)) break;
      if (dm.dmPelsWidth === cur.dmPelsWidth && dm.dmPelsHeight === cur.dmPelsHeight) max = Math.max(max, dm.dmDisplayFrequency);
    }
    out.push({
      device: String(dd.DeviceName),
      name: monName && !/^generic/i.test(monName) ? monName : `Display ${out.length + 1}`,
      primary: Boolean(dd.StateFlags & 0x4),
      width: cur.dmPelsWidth,
      height: cur.dmPelsHeight,
      refreshHz: cur.dmDisplayFrequency,
      maxRefreshHz: max,
    });
  }
  return out;
}

// ----- display mode (resolution while playing) ---------------------------------

const DM_PELSWIDTH = 0x80000;
const DM_PELSHEIGHT = 0x100000;
const DM_DISPLAYFREQUENCY = 0x400000;
const DM_DISPLAYFIXEDOUTPUT = 0x20000000;
const DMDFO_STRETCH = 1;
const CDS_TEST = 0x2;
/** Temporary: not saved to Windows' display settings, so a restart or sign-out always puts the screen back. */
const CDS_FULLSCREEN = 0x4;

/** Every mode a display offers (32-bit colour), as reported by the driver. Read-only. */
export function displayModes(device: string): { width: number; height: number; hz: number }[] {
  const a = win();
  if (!a) return [];
  const out: { width: number; height: number; hz: number }[] = [];
  for (let m = 0; m < 4000; m++) {
    const dm: any = { dmSize: k!.sizeof(a.DEVMODEW) };
    if (!a.EnumDisplaySettingsW(device, m, dm)) break;
    if (dm.dmBitsPerPel === 32 || dm.dmBitsPerPel === 0) out.push({ width: dm.dmPelsWidth, height: dm.dmPelsHeight, hz: dm.dmDisplayFrequency });
  }
  return out;
}

/**
 * Switch a display to width×height at `hz`, temporarily (CDS_FULLSCREEN). With `stretch`
 * the driver is asked to stretch the picture to fill the screen; a driver that refuses
 * that gets the mode without it. With `test` nothing changes: Windows only says whether it would work.
 * Returns the DISP_CHANGE code (0 = done) and whether the stretch request went with it.
 */
export function setDisplayMode(device: string, m: { width: number; height: number; hz: number; stretch: boolean }, test = false): { code: number; stretched: boolean } {
  const a = win();
  if (!a) return { code: -1, stretched: false };
  const attempt = (stretch: boolean, flags: number): number => {
    const dm: any = { dmSize: k!.sizeof(a.DEVMODEW) };
    if (!a.EnumDisplaySettingsW(device, ENUM_CURRENT, dm)) return -1;
    dm.dmPelsWidth = m.width;
    dm.dmPelsHeight = m.height;
    dm.dmDisplayFrequency = m.hz;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | (stretch ? DM_DISPLAYFIXEDOUTPUT : 0);
    if (stretch) dm.dmDisplayFixedOutput = DMDFO_STRETCH;
    return a.ChangeDisplaySettingsExW(device, dm, null, flags, null) as number;
  };
  // Check first, so a mode the driver refuses never blanks the screen.
  let stretched = m.stretch && attempt(true, CDS_TEST) === 0;
  if (!stretched) {
    const code = attempt(false, CDS_TEST);
    if (code !== 0 || test) return { code, stretched: false };
  } else if (test) {
    return { code: 0, stretched: true };
  }
  const code = attempt(stretched, CDS_FULLSCREEN);
  if (code !== 0 && stretched) {
    stretched = false;
    return { code: attempt(false, CDS_FULLSCREEN), stretched };
  }
  return { code, stretched };
}

/** Put a display back to the mode saved in Windows' display settings (undoes setDisplayMode). */
export function resetDisplayMode(device: string): boolean {
  const a = win();
  if (!a) return false;
  return a.ChangeDisplaySettingsExW(device, null, null, 0, null) === 0;
}

function withDc<T>(device: string, fn: (hdc: unknown) => T): T | null {
  const a = win();
  if (!a) return null;
  const hdc = a.CreateDCW(null, device, null, null);
  if (!hdc) return null;
  try {
    return fn(hdc);
  } finally {
    a.DeleteDC(hdc);
  }
}

export function getGammaRamp(device: string): Uint16Array | null {
  const ramp = new Uint16Array(768);
  const ok = withDc(device, (hdc) => win()!.GetDeviceGammaRamp(hdc, ramp));
  return ok ? ramp : null;
}

export function setGammaRamp(device: string, ramp: Uint16Array): boolean {
  return withDc(device, (hdc) => Boolean(win()!.SetDeviceGammaRamp(hdc, ramp))) ?? false;
}

/** "Enhance pointer precision": SPI_GETMOUSE returns [threshold1, threshold2, acceleration]. */
export function getMouseAccel(): boolean | null {
  const a = win();
  if (!a) return null;
  const v = new Int32Array(3);
  return a.SystemParametersInfoW(0x0003, 0, v, 0) ? v[2] !== 0 : null;
}

export function setMouseAccel(on: boolean): boolean {
  const a = win();
  if (!a) return false;
  const v = Int32Array.from(on ? [6, 10, 1] : [0, 0, 0]);
  return Boolean(a.SystemParametersInfoW(0x0004, 0, v, 0x1 | 0x2)); // SPIF_UPDATEINIFILE | SPIF_SENDCHANGE
}

/**
 * The Sticky Keys (Shift x5), Filter Keys (hold right Shift) and Toggle Keys
 * (hold Num Lock) shortcuts: the "do you want to turn on…" pop-ups that throw
 * you out of games. True if any of the three shortcuts is active.
 * SPI_GET/SETSTICKYKEYS 0x3A/0x3B, FILTERKEYS 0x32/0x33, TOGGLEKEYS 0x34/0x35;
 * the shortcut flag is 0x4 in all three structs (the first field is cbSize, then dwFlags).
 */
const ACCESS_KEYS = [
  { get: 0x3a, set: 0x3b, size: 2 },
  { get: 0x32, set: 0x33, size: 6 },
  { get: 0x34, set: 0x35, size: 2 },
] as const;
const HOTKEYACTIVE = 0x4;

export function getAccessibilityShortcuts(): boolean | null {
  const a = win();
  if (!a) return null;
  let any = false;
  for (const k of ACCESS_KEYS) {
    const v = new Int32Array(k.size);
    v[0] = k.size * 4;
    if (!a.SystemParametersInfoW(k.get, v[0], v, 0)) return null;
    if (v[1]! & HOTKEYACTIVE) any = true;
  }
  return any;
}

export function setAccessibilityShortcuts(on: boolean): boolean {
  const a = win();
  if (!a) return false;
  let ok = true;
  for (const k of ACCESS_KEYS) {
    const v = new Int32Array(k.size);
    v[0] = k.size * 4;
    if (!a.SystemParametersInfoW(k.get, v[0], v, 0)) {
      ok = false;
      continue;
    }
    v[1] = on ? v[1]! | HOTKEYACTIVE : v[1]! & ~HOTKEYACTIVE;
    if (!a.SystemParametersInfoW(k.set, v[0], v, 0x1 | 0x2)) ok = false;
  }
  return ok;
}

// ----- NVIDIA digital vibrance (NVAPI) ------------------------------------

let nv: {
  handles: unknown[];
  get: (h: unknown) => { cur: number; max: number } | null;
  set: (h: unknown, lvl: number) => boolean;
  /** Hue angle 0..359 (the NVIDIA Control Panel's "Hue"); null when this driver lacks it. */
  getHue: ((h: unknown) => number | null) | null;
  setHue: ((h: unknown, angle: number) => boolean) | null;
} | null | undefined;

function nvapi() {
  if (nv !== undefined) return nv;
  nv = null;
  if (!win()) return nv;
  try {
    const lib = k!.load('nvapi64.dll');
    const qi = lib.func('void * __cdecl nvapi_QueryInterface(uint32 id)');
    const INFO = k!.struct('DS_NV_DVC_INFO', { version: 'uint32', currentLevel: 'int32', minLevel: 'int32', maxLevel: 'int32' });
    const pInit = k!.proto('int __cdecl DS_NvInit()');
    const pEnum = k!.proto('int __cdecl DS_NvEnum(int i, _Out_ void **h)');
    const pGet = k!.proto('int __cdecl DS_NvGetDVC(void *h, uint32 out, _Inout_ DS_NV_DVC_INFO *info)');
    const pSet = k!.proto('int __cdecl DS_NvSetDVC(void *h, uint32 out, int level)');
    const HUE = k!.struct('DS_NV_HUE_INFO', { version: 'uint32', currentHueAngle: 'uint32', defaultHueAngle: 'uint32' });
    const pGetHue = k!.proto('int __cdecl DS_NvGetHUE(void *h, uint32 out, _Inout_ DS_NV_HUE_INFO *info)');
    const pSetHue = k!.proto('int __cdecl DS_NvSetHUE(void *h, uint32 out, uint32 angle)');
    const fn = (id: number) => qi(id);
    const init = fn(0x0150e828);
    if (!init || k!.call(init, pInit) !== 0) return nv;
    const fEnum = fn(0x9abdd40d);
    const fGet = fn(0x4085de45);
    const fSet = fn(0x172409b4);
    const fGetHue = fn(0x95b64341); // NvAPI_GetHUEInfo
    const fSetHue = fn(0xf5a0f22c); // NvAPI_SetHUEAngle
    if (!fEnum || !fGet || !fSet) return nv;
    const handles: unknown[] = [];
    for (let i = 0; i < 8; i++) {
      const h = [null];
      if (k!.call(fEnum, pEnum, i, h) !== 0) break;
      handles.push(h[0]);
    }
    const size = k!.sizeof(INFO);
    nv = {
      handles,
      get: (h) => {
        const info: any = { version: size | (1 << 16) };
        return k!.call(fGet, pGet, h, 0, info) === 0 ? { cur: info.currentLevel, max: info.maxLevel } : null;
      },
      set: (h, lvl) => k!.call(fSet, pSet, h, 0, lvl) === 0,
      getHue: fGetHue
        ? (h) => {
            const info: any = { version: k!.sizeof(HUE) | (1 << 16) };
            return k!.call(fGetHue, pGetHue, h, 0, info) === 0 ? info.currentHueAngle % 360 : null;
          }
        : null,
      setHue: fGetHue && fSetHue ? (h, angle) => k!.call(fSetHue, pSetHue, h, 0, ((Math.round(angle) % 360) + 360) % 360) === 0 : null,
    };
  } catch {
    nv = null;
  }
  return nv;
}

/** Current vibrance per NVIDIA display: level and the driver's maximum level. */
export function getVibrance(): { cur: number; max: number }[] | null {
  const n = nvapi();
  if (!n || !n.handles.length) return null;
  const out = n.handles.map((h) => n.get(h)).filter((x): x is { cur: number; max: number } => x !== null);
  return out.length ? out : null;
}

export function setVibranceLevels(levels: number[]): boolean {
  const n = nvapi();
  if (!n) return false;
  return n.handles.every((h, i) => (levels[i] === undefined ? true : n.set(h, levels[i]!)));
}

/** Current hue angle per NVIDIA display, or null when unsupported. */
export function getHue(): number[] | null {
  const n = nvapi();
  if (!n || !n.getHue || !n.handles.length) return null;
  const out = n.handles.map((h) => n.getHue!(h));
  return out.every((x): x is number => x !== null) ? out : null;
}

export function setHueAngles(angles: number[]): boolean {
  const n = nvapi();
  if (!n || !n.setHue) return false;
  return n.handles.every((h, i) => (angles[i] === undefined ? true : n.setHue!(h, angles[i]!)));
}
// ----- process priority (kernel32) ----------------------------------------------------

let kp: { open: any; close: any; get: any; set: any } | null | undefined;

function kernel(): typeof kp {
  if (kp !== undefined) return kp;
  kp = null;
  if (!win()) return kp;
  try {
    const kernel32 = k!.load('kernel32.dll');
    kp = {
      open: kernel32.func('void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      close: kernel32.func('bool __stdcall CloseHandle(void *h)'),
      get: kernel32.func('uint32 __stdcall GetPriorityClass(void *h)'),
      set: kernel32.func('bool __stdcall SetPriorityClass(void *h, uint32 cls)'),
    };
  } catch {
    kp = null;
  }
  return kp;
}

const PROCESS_SET_INFORMATION = 0x0200;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

function withProcess<T>(pid: number, fn: (h: unknown) => T): T | null {
  const a = kernel();
  if (!a || !Number.isInteger(pid) || pid <= 4) return null;
  const h = a.open(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!h) return null; // another user's or a protected process
  try {
    return fn(h);
  } finally {
    a.close(h);
  }
}

/** Windows priority class of a process (0x20 normal, 0x80 high, …), or null if it can't be opened. */
export function getPriorityClass(pid: number): number | null {
  const v = withProcess(pid, (h) => kernel()!.get(h) as number);
  return v ? v : null;
}

/** Only the classes Deism Studio uses; never realtime. */
export function setPriorityClass(pid: number, cls: number): boolean {
  if (![0x20, 0x80, 0x4000, 0x8000].includes(cls)) return false;
  return withProcess(pid, (h) => kernel()!.set(h, cls) as boolean) === true;
}