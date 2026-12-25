/**
 * PC check: a person you send a link to runs the checker (with their
 * consent). It lists recent downloads, executables in the usual hiding
 * places, the Recycle Bin, recently opened files, running programs and
 * drivers, and (as administrator) Prefetch and BAM records of what ran.
 * Paths have the user name taken out; no IP address, PC name or user name
 * is sent. The report is encrypted to the owner's key, so only the owner's
 * Deism Studio can read it. This file: the report format, its checks
 * (reports come from other people's PCs: untrusted), and the analysis.
 */

export const CHECK_ID = /^[0-9a-f]{32}$/;
/** Link code: check id + the owner's public key (P-256, uncompressed, base64url). */
export const CHECK_CODE = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{87})$/;

export interface PcFile {
  area: 'downloads' | 'desktop' | 'documents' | 'temp' | 'appdata' | 'localappdata' | 'programdata';
  path: string;
  name: string;
  size: number;
  modified: string | null;
  created: string | null;
  /** Site it was downloaded from (host only), from the file's Zone.Identifier. */
  from: string | null;
  signed: 'valid' | 'unsigned' | 'invalid' | null;
  publisher: string | null;
}

export interface PcReport {
  v: 1;
  checkId: string;
  createdAt: string;
  durationMs: number;
  /** The checker ran as administrator (Prefetch and BAM can be read). */
  admin: boolean;
  system: { os: string; build: string; bootTime: string | null; installDate: string | null };
  notes: string[];
  files: PcFile[];
  recycle: { name: string; from: string; deleted: string | null; size: number }[];
  recent: { name: string; target: string; opened: string | null; exists: boolean }[];
  processes: { name: string; path: string; signed: PcFile['signed']; publisher: string | null }[];
  drivers: { name: string; path: string; signed: PcFile['signed']; publisher: string | null }[];
  /** Programs Windows recorded as run (Prefetch); null when it couldn't be read. */
  prefetch: { name: string; lastRun: string | null }[] | null;
  /** Background Activity Moderator: programs run recently, with times; null when unreadable. */
  bam: { path: string; lastRun: string | null; exists: boolean }[] | null;
  /** Cheat-related addresses found in browser data (only those; nothing else of the history). */
  browser: { browser: string; url: string }[];
  /** Browsers whose history was looked at. */
  browsers: string[];
  /** Program, script and archive files deleted recently (the drive's change journal; administrator); null when not read. */
  deleted: { name: string; deleted: string | null }[] | null;
  /** Hardware for the DMA check; null in reports from older checks. */
  dma: PcDma | null;
}

/** A PCI device (all of them, connected now or before), or a USB device on the DMA list (only those). */
export interface PcDevice {
  bus: 'pci' | 'usb';
  name: string;
  /** Windows' device class (Net, Display, System...); '' when it has none. */
  cls: string;
  /** Vendor and device id, 4 hex digits each (USB: VID and PID). */
  ven: string;
  dev: string;
  /** PCI subsystem id, 8 hex digits (device, then vendor); '' when not given. */
  subsys: string;
  /** Windows' problem code: 0 works, 28 has no driver; '' text codes are mapped to numbers. */
  problem: number;
  /** Driver (service) name; '' when none. */
  driver: string;
  /** Connected now. False: Windows remembers it from before. */
  present: boolean;
  firstInstall: string | null;
  lastArrival: string | null;
  lastRemoval: string | null;
}
export interface PcDma {
  devices: PcDevice[];
  /** The PC supports DMA protection (IOMMU), per Device Guard; null when unknown. */
  dmaProtection: boolean | null;
  /** Virtualization-based security is running; null when unknown. */
  vbsRunning: boolean | null;
}

// ------------------------------------------------------------ checking ---

const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.slice(0, max) : '');
const strOrNull = (v: unknown, max = 400): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
const date = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const sig = (v: unknown): PcFile['signed'] => (v === 'valid' || v === 'unsigned' || v === 'invalid' ? v : null);
const list = <T>(v: unknown, max: number, f: (o: Record<string, unknown>) => T): T[] =>
  Array.isArray(v) ? v.slice(0, max).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').map(f) : [];
const AREAS: PcFile['area'][] = ['downloads', 'desktop', 'documents', 'temp', 'appdata', 'localappdata', 'programdata'];
/** No IP addresses get through, even inside names or paths. */
const noIp = (s: string) => s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]');

/** Check a decrypted report; anything malformed is dropped or emptied. */
export function cleanReport(v: unknown): PcReport | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 1 || typeof o.checkId !== 'string' || !CHECK_ID.test(o.checkId)) return null;
  const sys = (o.system && typeof o.system === 'object' ? o.system : {}) as Record<string, unknown>;
  const p = (x: unknown) => noIp(str(x, 500));
  return {
    v: 1,
    checkId: o.checkId,
    createdAt: date(o.createdAt) ?? new Date(0).toISOString(),
    durationMs: num(o.durationMs),
    admin: o.admin === true,
    system: { os: str(sys.os, 120), build: str(sys.build, 40), bootTime: date(sys.bootTime), installDate: date(sys.installDate) },
    notes: Array.isArray(o.notes) ? o.notes.slice(0, 20).filter((x): x is string => typeof x === 'string').map((x) => noIp(x.slice(0, 300))) : [],
    files: list(o.files, 1500, (f) => ({
      area: AREAS.includes(f.area as PcFile['area']) ? (f.area as PcFile['area']) : 'appdata',
      path: p(f.path),
      name: noIp(str(f.name, 260)),
      size: num(f.size),
      modified: date(f.modified),
      created: date(f.created),
      from: strOrNull(f.from, 120) && /^[a-z0-9.-]+$/i.test(str(f.from)) ? str(f.from, 120).toLowerCase() : null,
      signed: sig(f.signed),
      publisher: strOrNull(f.publisher, 120),
    })),
    recycle: list(o.recycle, 600, (r) => ({ name: noIp(str(r.name, 260)), from: p(r.from), deleted: date(r.deleted), size: num(r.size) })),
    recent: list(o.recent, 600, (r) => ({ name: noIp(str(r.name, 260)), target: p(r.target), opened: date(r.opened), exists: r.exists !== false })),
    processes: list(o.processes, 600, (r) => ({ name: str(r.name, 120), path: p(r.path), signed: sig(r.signed), publisher: strOrNull(r.publisher, 120) })),
    drivers: list(o.drivers, 800, (r) => ({ name: str(r.name, 120), path: p(r.path), signed: sig(r.signed), publisher: strOrNull(r.publisher, 120) })),
    prefetch: Array.isArray(o.prefetch) ? list(o.prefetch, 1500, (r) => ({ name: str(r.name, 120), lastRun: date(r.lastRun) })) : null,
    bam: Array.isArray(o.bam) ? list(o.bam, 800, (r) => ({ path: p(r.path), lastRun: date(r.lastRun), exists: r.exists !== false })) : null,
    browser: list(o.browser, 300, (r) => ({ browser: str(r.browser, 30), url: p(r.url).replace(/[\u0000-\u001f\u007f]/g, '') })).filter((x) => /^https?:\/\//i.test(x.url)),
    browsers: Array.isArray(o.browsers) ? o.browsers.filter((x): x is string => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 30)) : typeof o.browsers === 'string' ? [o.browsers.slice(0, 30)] : [],
    deleted: Array.isArray(o.deleted) ? list(o.deleted, 600, (r) => ({ name: noIp(str(r.name, 260)), deleted: date(r.deleted) })) : null,
    dma: cleanDma(o.dma),
  };
}

const HEX4 = /^[0-9A-F]{4}$/;
function cleanDma(v: unknown): PcDma | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const hex = (x: unknown, re: RegExp) => { const s = str(x, 8).toUpperCase(); return re.test(s) ? s : ''; };
  return {
    devices: list(o.devices, 400, (d) => ({
      bus: d.bus === 'usb' ? 'usb' as const : 'pci' as const,
      name: noIp(str(d.name, 120)),
      cls: str(d.cls, 40),
      ven: hex(d.ven, HEX4),
      dev: hex(d.dev, HEX4),
      subsys: hex(d.subsys, /^[0-9A-F]{8}$/),
      problem: num(d.problem),
      driver: str(d.driver, 60),
      present: d.present !== false,
      firstInstall: date(d.firstInstall),
      lastArrival: date(d.lastArrival),
      lastRemoval: date(d.lastRemoval),
    })).filter((d) => d.ven && d.dev),
    dmaProtection: typeof o.dmaProtection === 'boolean' ? o.dmaProtection : null,
    vbsRunning: typeof o.vbsRunning === 'boolean' ? o.vbsRunning : null,
  };
}

// ------------------------------------------------------------ analysis ---

export type FindingLevel = 'high' | 'medium' | 'info';
export interface PcFinding {
  level: FindingLevel;
  /** Where it was seen. */
  where: 'file' | 'recycle' | 'recent' | 'process' | 'driver' | 'prefetch' | 'bam' | 'browser' | 'deleted' | 'system' | 'dma';
  title: string;
  detail: string;
}

// ------------------------------------------------------------ DMA check ---
// A DMA cheat is a PCIe (or M.2) card, usually a Xilinx FPGA board, that reads game memory and
// sends it to a second PC. Good custom firmware copies a real device and software can't tell it
// apart; this finds default or careless firmware, the programs used with such cards, USB parts
// that come with them, and cards taken out shortly before the check.

/** Programs used to run, flash or test DMA cards (file, process and "ran" names). */
export const DMA_SOFTWARE = /pcileech|memprocfs|leechcore|leechagent|vmmdll|kmbox|dma ?(cheat|firmware|card|radar|esp)|captain ?dma|leet ?dma|pcie ?squirrel|screamer ?(pcie|m\.?2|dma)|enigma ?x1/i;
/** PCI vendors that make FPGAs. A gaming PC normally has no FPGA board at all. */
export const FPGA_VENDORS: Record<string, string> = { '10EE': 'Xilinx (AMD)', '1172': 'Altera (Intel FPGA)', '1204': 'Lattice', '1AA7': 'Microchip FPGA' };
/** Words in a PCI device name that point to a DMA card. */
const DMA_DEVICE_NAME = /xilinx|fpga|pcileech|screamer|squirrel|leet ?dma|captain ?dma|enigma|dma ?card/i;
/** USB parts that ship on DMA cards or are used to flash them: VID:PID → what it is, and how serious. */
export const DMA_USB: Record<string, [string, FindingLevel]> = {
  '0403:601E': ['FTDI FT601 USB 3.0 bridge: the data port on most DMA cards (Screamer, Squirrel, 35T/75T)', 'high'],
  '0403:601F': ['FTDI FT601 USB 3.0 bridge: the data port on most DMA cards (Screamer, Squirrel, 35T/75T)', 'high'],
  '1A86:55DB': ['WCH CH347 programmer: used to flash DMA card firmware (also by electronics hobbyists)', 'medium'],
  '1A86:55DD': ['WCH CH347 programmer: used to flash DMA card firmware (also by electronics hobbyists)', 'medium'],
  '1A86:55DE': ['WCH CH347 programmer: used to flash DMA card firmware (also by electronics hobbyists)', 'medium'],
};
/** Chipset and graphics vendors whose devices often lack a driver on ordinary PCs. */
const COMMON_VENDORS = new Set(['8086', '1022', '1002', '10DE']);
const PROBLEM_TEXT: Record<number, string> = { 1: 'not set up right', 10: "can't start", 18: 'needs its driver reinstalled', 22: 'turned off', 24: 'not present or not working', 28: 'has no driver', 31: 'not working', 43: 'stopped (error 43)', 52: "driver isn't signed" };

/** The DMA check page is there for this long after it's first opened, then it goes away. */
export const DMA_PAGE_MS = 3 * 3600_000;
export interface DmaPageState {
  /** When the page was first opened; null = not yet (the 3 hours haven't started). */
  startedAt: string | null;
  endsAt: string | null;
  expired: boolean;
}
export function dmaPageState(startedAt: string | null, now = Date.now()): DmaPageState {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(start)) return { startedAt: null, endsAt: null, expired: false };
  const end = start + DMA_PAGE_MS;
  // A start in the future means the clock was moved back: count it as over, not as more time.
  return { startedAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), expired: now >= end || start > now + 60_000 };
}
export interface DmaScanResult {
  scannedAt: string;
  durationMs: number;
  dma: PcDma;
  findings: PcFinding[];
}
const SCAN_START = '# >>> dma-scan';
const SCAN_END = '# <<< dma-scan';
/** The hardware part of the checker, run on its own to scan this PC; prints the result as JSON. */
export function dmaScanScript(checker: string): string | null {
  const a = checker.indexOf(SCAN_START);
  const b = checker.indexOf(SCAN_END);
  if (a < 0 || b < a) return null;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '$notes = New-Object System.Collections.Generic.List[object]',
    'function Write-Step([string]$t) { }',
    // This PC's own scan stays on this PC: nothing to take out.
    'function Protect-Text([string]$s) { return $s }',
    "function Format-When($d) { if ($d -is [datetime]) { return $d.ToUniversalTime().ToString('o') } return $null }",
    checker.slice(a, b),
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    // ToArray(), not @($notes): Windows PowerShell 5.1 fails on @() of an empty List here.
    "@{ dma = $dma; notes = $notes.ToArray() } | ConvertTo-Json -Depth 6 -Compress",
  ].join('\n');
}
/** Findings for a scan of this PC (the same rules as a report's DMA check). */
export function dmaScanResult(raw: unknown, scannedAt: string, durationMs: number): DmaScanResult | null {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const dma = cleanDma(o.dma);
  if (!dma) return null;
  const r = cleanReport({ v: 1, checkId: '0'.repeat(32), createdAt: scannedAt, durationMs, admin: false, system: {}, dma: o.dma })!;
  const order: Record<FindingLevel, number> = { high: 0, medium: 1, info: 2 };
  return { scannedAt, durationMs, dma, findings: dmaFindings(r).sort((x, y) => order[x.level] - order[y.level]) };
}

export function deviceId(d: PcDevice): string {
  return `${d.ven}:${d.dev}${d.subsys ? ` (sub ${d.subsys.slice(4)}:${d.subsys.slice(0, 4)})` : ''}`;
}

/** DMA findings from the hardware list. */
export function dmaFindings(r: PcReport): PcFinding[] {
  const out: PcFinding[] = [];
  const add = (level: FindingLevel, title: string, detail: string) => out.push({ level, where: 'dma', title, detail });
  const dma = r.dma;
  if (!dma) return out;
  const at = Date.parse(r.createdAt);
  for (const d of dma.devices) {
    const was = d.present ? '' : ' Not connected now: Windows remembers it from before';
    const removed = !d.present && d.lastRemoval ? `${was}, removed ${when(d.lastRemoval)}.` : was ? `${was}.` : '';
    if (d.bus === 'usb') {
      const u = DMA_USB[`${d.ven}:${d.dev}`];
      const named = DMA_SOFTWARE.test(d.name) || DMA_DEVICE_NAME.test(d.name);
      if (u) add(d.present ? u[1] : u[1] === 'high' ? 'medium' : 'info', d.name || 'USB device', `${u[0]} · USB ${d.ven}:${d.dev}.${removed}`);
      else if (named) add(d.present ? 'high' : 'medium', d.name, `USB device with a DMA name · USB ${d.ven}:${d.dev}.${removed}`);
      continue;
    }
    const subVen = d.subsys.slice(4);
    const fpga = FPGA_VENDORS[d.ven] ?? FPGA_VENDORS[subVen];
    if (fpga) {
      add(d.present ? 'high' : 'medium', d.name || 'PCI device', `${fpga} FPGA on PCIe${FPGA_VENDORS[d.ven] ? '' : ' (in the subsystem id: the firmware copies another device but kept the FPGA maker)'} · ${deviceId(d)}. DMA cheat cards are FPGA boards; gaming PCs normally have none.${removed}`);
      continue;
    }
    if (DMA_DEVICE_NAME.test(d.name)) {
      add(d.present ? 'high' : 'medium', d.name, `PCI device with a DMA card name · ${deviceId(d)}.${removed}`);
      continue;
    }
    if (d.present && d.problem && d.problem !== 45) {
      const why = PROBLEM_TEXT[d.problem] ?? `problem code ${d.problem}`;
      if (COMMON_VENDORS.has(d.ven)) add('info', d.name || 'PCI device', `PCI device that ${why} · ${deviceId(d)}. Usually a missing chipset driver.`);
      else add('medium', d.name || 'PCI device', `PCI device that ${why} · ${deviceId(d)}. Often a missing driver, but DMA cards with copied ids show up like this too: look at what's in the PCIe and M.2 slots.`);
    }
    if (!d.present && d.lastRemoval && Number.isFinite(at)) {
      const ago = at - Date.parse(d.lastRemoval);
      if (ago >= 0 && ago < 48 * 3600_000) add('medium', d.name || 'PCI device', `PCI device removed ${Math.max(1, Math.round(ago / 3600_000))} h before the check (${when(d.lastRemoval)}) · ${deviceId(d)}. A card taken out just before a check is worth asking about.`);
    }
  }
  if (dma.dmaProtection === false) add('info', 'No DMA protection', "This PC doesn't offer DMA protection (IOMMU off in the BIOS, or not supported). It mostly guards hot-plug ports, so it doesn't rule a card in or out.");
  return out;
}

/** Names of cheats, loaders, injectors and spoofers (word-ish matches on the file name). */
export const CHEAT_WORDS: [RegExp, string][] = [
  [DMA_SOFTWARE, 'DMA cheat software'],
  [/aim ?bot|trigger ?bot|silent ?aim|wall ?hack|no ?recoil|rapid ?fire|spinbot|bhop ?script/i, 'cheat feature in the name'],
  [/(^|[^a-z])(cheat|cheats|hack|hacks|hacked|esp)([^a-z0-9]|$)/i, 'cheat or hack in the name'],
  // Not "inject" alone: .NET apps ship DependencyInjection.dll.
  [/injector|dll ?inject|manual ?map|^inject(ion)?\.(exe|dll)$/i, 'injector'],
  [/(^|[^a-z])loader([^a-z]|$)/i, 'loader'],
  [/spoof(er)?|hwid|serial ?changer|unban/i, 'ban evasion (spoofer)'],
  [/kdmapper|kd ?mapper|drvmap|mapper\.exe/i, 'kernel driver mapper'],
  [/bypass|anti ?cheat ?(killer|disabler)|eac ?bypass|be ?bypass|vanguard ?bypass/i, 'anti-cheat bypass'],
  [/(^|[^a-z])(vape|doomsday|entropy|whiteout|liquidbounce|wurst|meteor ?client|aristois|impact ?client|sigma ?client|rise ?client)([^a-z]|$)/i, 'known Minecraft cheat client'],
  [/(^|[^a-z])(skript|interium|onetap|neverlose|gamesense|fatality|aimware|primordial|osiris|unknowncheats)([^a-z]|$)/i, 'known cheat brand'],
];

/** Tools that aren't cheats but are used to make or hide them. */
export const TOOL_WORDS: [RegExp, string][] = [
  [/cheat ?engine|cheatengine/i, 'Cheat Engine (memory editor)'],
  [/extreme ?injector|xenos|gh ?injector|process ?hacker|system ?informer/i, 'process tool / injector'],
  [/x64dbg|x32dbg|ollydbg|ida(64)?\.exe|reclass|dnspy|scylla/i, 'debugger / reverse-engineering tool'],
  [/autohotkey|\.ahk$/i, 'AutoHotkey (macros)'],
];

/** Drivers that cheats load to reach the kernel (vulnerable or cheat-made). */
export const BAD_DRIVERS: [RegExp, string, FindingLevel][] = [
  [/^dbk(32|64)/i, 'Cheat Engine\'s kernel driver', 'high'],
  [/^(iqvw64e|capcom|gdrv|rtcore(32|64)|mhyprot\d?|aswarpot|asio64|winio64|ene\.sys|amifldrv64)/i, 'vulnerable driver often used to load cheats', 'medium'],
  [/^(kprocesshacker|procexp)/i, 'process tool driver', 'info'],
];

/** Sites that sell cheats or spoofers (seen in browser data: serious). */
export const CHEAT_SELLERS = /(^|\.)(aimjunkies\.com|iwantcheats\.net|engineowning\.to|skycheats\.com|wallhax\.com|artificialaiming\.net|interwebz\.cc|securecheats\.com|lavicheats\.com|cheatautomation\.com|battlelog\.co|phantomoverlay\.io|ring-1\.io|veterancheats\.com|x22cheats\.com|aimware\.net|onetap\.com|neverlose\.cc|gamesense\.pub|fatality\.win|primordial\.dev|skeet\.cc|vape\.gg|cosmocheats\.com)$/i;
/** Cheat forums and tool sites (to review: also read by people who don't cheat). */
export const CHEAT_FORUMS = /(^|\.)(unknowncheats\.me|mpgh\.net|elitepvpers\.com|guidedhacking\.com|ownedcore\.com|hackforums\.net|d3scene\.com|cheatengine\.org)$/i;
const HOST_WORDS = /cheat(?!sheet|ography)|aimbot|wallhack|triggerbot|spoofer|injector/i;
const QUERY_WORDS = /aimbot|wallhack|triggerbot|spoofer|injector|cheats?(?! ?sheet)|esp hack|no recoil|unlock all|hwid ?ban/i;

/** What a browser address found by the check means, or null. */
export function siteHit(url: string): { level: FindingLevel; title: string; reason: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (CHEAT_SELLERS.test(host)) return { level: 'high', title: host, reason: 'visited a site that sells cheats or spoofers' };
  if (CHEAT_FORUMS.test(host)) return { level: 'medium', title: host, reason: 'visited a cheat forum or cheat-tool site' };
  if (HOST_WORDS.test(host)) return { level: 'medium', title: host, reason: 'visited a site with a cheat word in its name' };
  for (const k of ['q', 'query', 'search_query', 'p', 'text', 'wd']) {
    const q = u.searchParams.get(k);
    if (q && QUERY_WORDS.test(q)) return { level: 'medium', title: `Searched “${q.slice(0, 80)}”`, reason: `searched for cheats on ${host}` };
  }
  return null;
}

/** Short fingerprint of the check script, so Deism Studio can tell when the relay runs an older one. */
export function checkerTag(text: string): string {
  // Line endings differ between a checkout and the built copy; hash the text alone.
  const s = text.replace(/\r\n/g, '\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Folders where a program that ran and then vanished is worth a mention (not Program Files or Windows). */
const USER_PLACES = /\\Users\\|\\Temp\\|\\Downloads\\|\\Desktop\\|^%USERPROFILE%/i;

const EXEC = /\.(exe|dll|sys|jar|bat|cmd|ps1|vbs|ahk|scr|msi)$/i;
const ARCHIVE = /\.(zip|rar|7z|tar|gz)$/i;
const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function nameHit(name: string): { reason: string; tool: boolean } | null {
  const n = name.replace(/\.(lnk|pf)$/i, '');
  for (const [re, why] of CHEAT_WORDS) if (re.test(n)) return { reason: why, tool: false };
  for (const [re, why] of TOOL_WORDS) if (re.test(n)) return { reason: why, tool: true };
  return null;
}

/** Turn a report into findings, most serious first, and a verdict. */
export function analyzePcReport(r: PcReport): { verdict: 'suspicious' | 'review' | 'clean'; findings: PcFinding[] } {
  const out: PcFinding[] = [];
  const add = (level: FindingLevel, where: PcFinding['where'], title: string, detail: string) => out.push({ level, where, title, detail });
  for (const f of r.files) {
    const hit = nameHit(f.name);
    if (hit && (EXEC.test(f.name) || ARCHIVE.test(f.name))) add(hit.tool ? 'medium' : 'high', 'file', f.name, `${hit.reason} · ${f.path}${f.from ? ` · downloaded from ${f.from}` : ''}`);
    else if (/\.(exe|dll|sys)$/i.test(f.name) && f.signed !== 'valid' && (f.area === 'temp' || f.area === 'appdata' || f.area === 'localappdata')) add('info', 'file', f.name, `unsigned program in ${f.area === 'temp' ? 'Temp' : 'AppData'} · ${f.path}`);
  }
  for (const d of r.recycle) {
    const hit = nameHit(d.name);
    if (hit) add(hit.tool ? 'medium' : 'high', 'recycle', d.name, `deleted${d.deleted ? ` ${when(d.deleted)}` : ''} · ${hit.reason} · was in ${d.from}`);
  }
  for (const x of r.recent) {
    const hit = nameHit(x.name) ?? nameHit(base(x.target));
    if (hit) add(hit.tool ? 'medium' : 'high', 'recent', x.name, `recently opened${x.exists ? '' : ' and since deleted'} · ${hit.reason} · ${x.target}`);
  }
  for (const p of [...(r.prefetch ?? [])]) {
    const hit = nameHit(p.name);
    if (hit) add(hit.tool ? 'medium' : 'high', 'prefetch', p.name.replace(/-[0-9A-F]{8}\.pf$/i, ''), `ran on this PC (Prefetch)${p.lastRun ? `, last ${when(p.lastRun)}` : ''} · ${hit.reason}`);
  }
  for (const b of r.bam ?? []) {
    const hit = nameHit(base(b.path));
    if (hit) add(hit.tool ? 'medium' : 'high', 'bam', base(b.path), `ran recently (BAM)${b.lastRun ? `, ${when(b.lastRun)}` : ''}${b.exists ? '' : ' and has since been deleted'} · ${hit.reason} · ${b.path}`);
    else if (!b.exists && /\.exe$/i.test(b.path) && USER_PLACES.test(b.path)) add('info', 'deleted', base(b.path), `ran${b.lastRun ? ` ${when(b.lastRun)}` : ''}, then was deleted · ${b.path}`);
  }
  for (const s of r.browser) {
    const site = siteHit(s.url);
    if (site) add(site.level, 'browser', site.title, `${site.reason} · ${s.browser} · ${s.url}`);
  }
  let binEmptied = 0;
  let binLast: string | null = null;
  for (const d of r.deleted ?? []) {
    // Emptying the Recycle Bin deletes its "$R…" copies, which keep the original extension.
    if (/^\$R[A-Z0-9]{6}/i.test(d.name)) {
      binEmptied++;
      if (d.deleted && (!binLast || d.deleted > binLast)) binLast = d.deleted;
      continue;
    }
    const hit = nameHit(d.name.replace(/-[0-9A-F]{8}\.pf$/i, ''));
    if (hit) add(hit.tool ? 'medium' : 'high', 'deleted', d.name.replace(/-[0-9A-F]{8}\.pf$/i, ''), `deleted${d.deleted ? ` ${when(d.deleted)}` : ''}${/\.pf$/i.test(d.name) ? ' (its Prefetch record was deleted)' : ''} · ${hit.reason}`);
  }
  if (binEmptied) {
    const recent = binLast !== null && Date.parse(r.createdAt) - Date.parse(binLast) < 24 * 3600_000;
    add(recent ? 'medium' : 'info', 'deleted', 'Recycle Bin emptied', `${binEmptied} program or archive file${binEmptied === 1 ? '' : 's'} removed from the Recycle Bin${binLast ? `, last ${when(binLast)}` : ''}${recent ? ', within a day of the check' : ''}. Their names aren't recorded once the bin is emptied.`);
  }
  for (const p of r.processes) {
    const hit = nameHit(p.name);
    if (hit) add(hit.tool ? 'medium' : 'high', 'process', p.name, `running during the check · ${hit.reason} · ${p.path}`);
    else if (p.signed === 'unsigned' || p.signed === 'invalid') add('info', 'process', p.name, `running, ${p.signed === 'invalid' ? 'broken signature' : 'not signed'} · ${p.path}`);
  }
  for (const d of r.drivers) {
    const bad = BAD_DRIVERS.find(([re]) => re.test(base(d.path)) || re.test(d.name));
    if (bad) add(bad[2], 'driver', d.name, `${bad[1]} · loaded · ${d.path}`);
    else if (d.signed === 'unsigned' || d.signed === 'invalid') add('medium', 'driver', d.name, `loaded driver ${d.signed === 'invalid' ? 'with a broken signature' : 'that isn\'t signed'} · ${d.path}`);
  }
  const boot = r.system.bootTime ? Date.parse(r.system.bootTime) : NaN;
  const at = Date.parse(r.createdAt);
  if (Number.isFinite(boot) && Number.isFinite(at) && at - boot < 30 * 60_000 && at >= boot) add('info', 'system', 'Restarted just before the check', `The PC started ${Math.round((at - boot) / 60_000)} min before the check. A restart clears running programs and some traces.`);
  out.push(...dmaFindings(r));
  if (!r.admin) add('info', 'system', 'Run without administrator', 'Prefetch, BAM (records of what ran) and the list of recently deleted files couldn\'t be read: they said No to administrator. Ask them to run it again and choose Yes.');
  const order: Record<FindingLevel, number> = { high: 0, medium: 1, info: 2 };
  out.sort((a, b) => order[a.level] - order[b.level]);
  const verdict = out.some((f) => f.level === 'high') ? 'suspicious' : out.some((f) => f.level === 'medium') ? 'review' : 'clean';
  return { verdict, findings: out.slice(0, 400) };
}

// ------------------------------------------------------------ owner UI ---

export interface PcCheckEntry {
  id: string;
  label: string;
  createdAt: string;
  /** Link to send (null until a relay is set). */
  link: string | null;
  reports: number;
}
export interface PcReportSummary {
  id: string;
  checkId: string;
  label: string;
  receivedAt: string;
  createdAt: string;
  verdict: 'suspicious' | 'review' | 'clean';
  high: number;
  medium: number;
  info: number;
  files: number;
  admin: boolean;
  source: 'relay' | 'file';
}
export interface PcCheckState {
  relay: string;
  /** Result of the last relay test: null = not tested. */
  relayOk: boolean | null;
  relayMsg: string;
  /** Keys are protected by Windows (DPAPI); false = kept in memory only. */
  keySaved: boolean;
  /** Set when a saved key couldn't be opened and a new one was made. */
  keyNote: string;
  checks: PcCheckEntry[];
  reports: PcReportSummary[];
  lastSync: string | null;
  /** The relay runs an older check than this Deism Studio: paste the relay code again. */
  relayOld: boolean;
}
export interface PcReportView {
  summary: PcReportSummary;
  report: PcReport;
  findings: PcFinding[];
}

export const RELAY_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/;
/** Relay addresses Deism accepts: https, or http on this PC (tests). */
export function cleanRelayUrl(v: string): string | null {
  const s = v.trim().replace(/\/+$/, '');
  if (!s) return '';
  if (RELAY_URL.test(s) || /^http:\/\/127\.0\.0\.1:\d+$/.test(s)) return s;
  return null;
}