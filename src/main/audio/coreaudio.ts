/**
 * Windows audio devices (any PC): list playback/recording endpoints, read and
 * set volume and mute, and choose the default headphones/speakers and mic.
 *
 * Uses Core Audio (IMMDeviceEnumerator, IAudioEndpointVolume) and the
 * IPolicyConfig interface that Windows' own Sound settings use for "Set as
 * default". A single PowerShell process compiles the small C# interop once and
 * then answers JSON-line requests, so sliders respond quickly.
 * Endpoint ids are validated; no user text is ever executed.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AudioEndpoint } from '../../shared/types';

const CS = String.raw`
using System; using System.Runtime.InteropServices;
namespace DSAudio {
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    void EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
    void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    void Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    void OpenPropertyStore(int access, out IntPtr store);
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    void GetState(out int state);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    void RegisterControlChangeNotify(IntPtr n); void UnregisterControlChangeNotify(IntPtr n);
    void GetChannelCount(out uint c);
    void SetMasterVolumeLevel(float db, ref Guid ctx);
    void SetMasterVolumeLevelScalar(float level, ref Guid ctx);
    void GetMasterVolumeLevel(out float db);
    void GetMasterVolumeLevelScalar(out float level);
    void SetChannelVolumeLevel(uint ch, float db, ref Guid ctx);
    void SetChannelVolumeLevelScalar(uint ch, float level, ref Guid ctx);
    void GetChannelVolumeLevel(uint ch, out float db);
    void GetChannelVolumeLevelScalar(uint ch, out float level);
    void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    void GetMixFormat(IntPtr a, IntPtr b); void GetDeviceFormat(IntPtr a, int b, IntPtr c); void ResetDeviceFormat(IntPtr a);
    void SetDeviceFormat(IntPtr a, IntPtr b, IntPtr c); void GetProcessingPeriod(IntPtr a, int b, IntPtr c, IntPtr d);
    void SetProcessingPeriod(IntPtr a, IntPtr b); void GetShareMode(IntPtr a, IntPtr b); void SetShareMode(IntPtr a, IntPtr b);
    void GetPropertyValue(IntPtr a, IntPtr b, IntPtr c); void SetPropertyValue(IntPtr a, IntPtr b, IntPtr c);
    void SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    void SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumeratorCom {}
  [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigCom {}
  public static class Audio {
    static IMMDeviceEnumerator En() { return (IMMDeviceEnumerator)(new EnumeratorCom()); }
    public static string DefaultId(int flow) { try { IMMDevice d; En().GetDefaultAudioEndpoint(flow, 0, out d); string id; d.GetId(out id); return id; } catch { return null; } }
    static IAudioEndpointVolume Vol(string id) { IMMDevice d; En().GetDevice(id, out d); Guid iid = typeof(IAudioEndpointVolume).GUID; object o; d.Activate(ref iid, 23, IntPtr.Zero, out o); return (IAudioEndpointVolume)o; }
    public static float GetVolume(string id) { float v; Vol(id).GetMasterVolumeLevelScalar(out v); return v; }
    public static bool GetMute(string id) { bool m; Vol(id).GetMute(out m); return m; }
    public static void SetVolume(string id, float v) { Guid g = Guid.Empty; Vol(id).SetMasterVolumeLevelScalar(v, ref g); }
    public static void SetMute(string id, bool m) { Guid g = Guid.Empty; Vol(id).SetMute(m, ref g); }
    public static void SetDefault(string id) { IPolicyConfig p = (IPolicyConfig)(new PolicyConfigCom()); for (int r = 0; r < 3; r++) p.SetDefaultEndpoint(id, r); }
    public static void SetEnabled(string id, bool on) { IPolicyConfig p = (IPolicyConfig)(new PolicyConfigCom()); p.SetEndpointVisibility(id, on ? 1 : 0); }
  }
}
`;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CS}
'@
function List {
  $out = @()
  foreach ($flow in @(@{ key = 'Render'; prefix = '{0.0.0.00000000}.'; name = 'output'; n = 0 }, @{ key = 'Capture'; prefix = '{0.0.1.00000000}.'; name = 'input'; n = 1 })) {
    $def = [DSAudio.Audio]::DefaultId($flow.n)
    foreach ($k in Get-ChildItem -LiteralPath "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\$($flow.key)" -ErrorAction SilentlyContinue) {
      $p = Get-ItemProperty -LiteralPath $k.PSPath
      $st = ($p.DeviceState -band 0xF)
      if ($st -ne 1 -and $st -ne 2 -and $st -ne 8) { continue }
      $pr = Get-ItemProperty -LiteralPath (Join-Path $k.PSPath 'Properties') -ErrorAction SilentlyContinue
      $fx = Get-ItemProperty -LiteralPath (Join-Path $k.PSPath 'FxProperties') -ErrorAction SilentlyContinue
      $apo = $false
      if ($fx) { $apo = @($fx.PSObject.Properties | Where-Object { "$($_.Value)" -match 'EACD2258-FCAC-4FF4-B36D-419E924A6D79' }).Count -gt 0 }
      $id = $flow.prefix + $k.PSChildName.ToLower()
      $vol = $null; $mute = $null
      if ($st -eq 1) { try { $vol = [DSAudio.Audio]::GetVolume($id); $mute = [DSAudio.Audio]::GetMute($id) } catch { } }
      $out += [pscustomobject]@{ id = $id; flow = $flow.name; name = [string]$pr.'{a45c254e-df1c-4efd-8020-67d146a850e0},2'; adapter = [string]$pr.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6'; isDefault = ($def -eq $id); volume = $vol; muted = $mute; apoEnabled = $apo; state = $(if ($st -eq 1) { 'active' } elseif ($st -eq 2) { 'disabled' } else { 'unplugged' }) }
    }
  }
  return ,$out
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    $data = $null
    switch ([string]$req.op) {
      'list' { $data = List }
      'setVolume' { [DSAudio.Audio]::SetVolume([string]$req.id, [float]$req.value) }
      'setMute' { [DSAudio.Audio]::SetMute([string]$req.id, [bool]$req.value) }
      'setDefault' { [DSAudio.Audio]::SetDefault([string]$req.id) }
      'setEnabled' { [DSAudio.Audio]::SetEnabled([string]$req.id, [bool]$req.value) }
      default { throw 'unknown op' }
    }
    $res = @{ id = $req.rid; ok = $true; data = $data }
  } catch {
    $res = @{ id = $(if ($req) { $req.rid } else { 0 }); ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine('DSJSON ' + ($res | ConvertTo-Json -Compress -Depth 5))
}
`;

const ID_RE = /^\{0\.0\.[01]\.00000000\}\.\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/;

export function isEndpointId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

export interface AudioBackend {
  readonly dryRun: boolean;
  list(): Promise<AudioEndpoint[]>;
  setVolume(id: string, percent: number): Promise<void>;
  setMute(id: string, muted: boolean): Promise<void>;
  setDefault(id: string): Promise<void>;
  setEnabled(id: string, on: boolean): Promise<void>;
  close(): void;
}

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 120) : '');

export function parseEndpoints(raw: unknown): AudioEndpoint[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object' && isEndpointId((o as Record<string, unknown>).id))
    .map((o) => ({
      id: String(o.id),
      flow: o.flow === 'input' ? 'input' : 'output',
      name: clean(o.name) || 'Audio device',
      adapter: clean(o.adapter),
      isDefault: o.isDefault === true,
      volume: typeof o.volume === 'number' ? Math.round(o.volume * 100) : null,
      muted: typeof o.muted === 'boolean' ? o.muted : null,
      apoEnabled: o.apoEnabled === true,
      state: o.state === 'disabled' || o.state === 'unplugged' ? o.state : 'active',
    }));
}

export class CoreAudio implements AudioBackend {
  readonly dryRun: boolean = false;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private rid = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed) return this.proc;
    // The fixed helper script runs from a temp file so stdin stays free for requests.
    const dir = path.join(os.tmpdir(), 'deism-studio');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `audio-helper-${createHash('sha256').update(SCRIPT).digest('hex').slice(0, 12)}.ps1`);
    writeFileSync(file, '﻿' + SCRIPT, 'utf8');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true });
    p.stdout.setEncoding('utf8');
    // Writing to a helper that just stopped must not crash the app (its requests fail on 'exit').
    p.stdin.on('error', () => undefined);
    p.on('error', () => undefined);
    p.stdout.on('data', (d: string) => {
      if (this.proc !== p) return;
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line.startsWith('DSJSON ')) continue;
        try {
          const r = JSON.parse(line.slice(7)) as { id: number; ok: boolean; data?: unknown; error?: string };
          const w = this.waiting.get(r.id);
          if (!w) continue;
          this.waiting.delete(r.id);
          if (r.ok) w.resolve(r.data);
          else w.reject(new Error(r.error ?? 'Audio request failed'));
        } catch {
          /* ignore malformed */
        }
      }
    });
    p.on('exit', () => {
      if (this.proc !== p && this.proc !== null) return;
      this.proc = null;
      for (const w of this.waiting.values()) w.reject(new Error('Audio helper stopped'));
      this.waiting.clear();
    });
    this.buf = '';
    this.proc = p;
    return p;
  }

  private request(op: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    if (process.platform !== 'win32') return Promise.reject(new Error('Audio control is Windows-only'));
    const p = this.ensure();
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiting.delete(rid);
        reject(new Error('Windows audio did not respond'));
        // One request at a time: a stuck helper would block every later one, so start a fresh one.
        if (this.proc === p) {
          p.kill();
          this.proc = null;
        }
      }, 20_000);
      this.waiting.set(rid, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      p.stdin.write(JSON.stringify({ rid, op, ...extra }) + '\n');
    });
  }

  async list(): Promise<AudioEndpoint[]> {
    return parseEndpoints(await this.request('list'));
  }
  async setVolume(id: string, percent: number): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Invalid device');
    await this.request('setVolume', { id, value: Math.min(1, Math.max(0, percent / 100)) });
  }
  async setMute(id: string, muted: boolean): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Invalid device');
    await this.request('setMute', { id, value: muted });
  }
  async setDefault(id: string): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Invalid device');
    await this.request('setDefault', { id });
  }
  async setEnabled(id: string, on: boolean): Promise<void> {
    if (!isEndpointId(id)) throw new Error('Invalid device');
    await this.request('setEnabled', { id, value: on });
  }
  close(): void {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
  }
}

/** Reads real devices, keeps every change in memory (test mode). */
export class DryRunAudio implements AudioBackend {
  readonly dryRun = true;
  readonly writes: string[] = [];
  private overlay = new Map<string, Partial<AudioEndpoint>>();
  private defaults: { output?: string; input?: string } = {};
  constructor(private readonly base: AudioBackend | null, private readonly fake: AudioEndpoint[] = []) {}
  async list(): Promise<AudioEndpoint[]> {
    const list = this.base ? await this.base.list() : this.fake.map((e) => ({ ...e }));
    return list.map((e) => {
      const o = { ...e, ...this.overlay.get(e.id) };
      const d = this.defaults[e.flow];
      return d ? { ...o, isDefault: o.id === d } : o;
    });
  }
  async setVolume(id: string, percent: number): Promise<void> {
    this.overlay.set(id, { ...this.overlay.get(id), volume: Math.round(percent) });
    this.writes.push(`volume ${id} ${percent}`);
  }
  async setMute(id: string, muted: boolean): Promise<void> {
    this.overlay.set(id, { ...this.overlay.get(id), muted });
    this.writes.push(`mute ${id} ${muted}`);
  }
  async setDefault(id: string): Promise<void> {
    this.defaults[id.startsWith('{0.0.1.') ? 'input' : 'output'] = id;
    this.writes.push(`default ${id}`);
  }
  async setEnabled(id: string, on: boolean): Promise<void> {
    this.overlay.set(id, { ...this.overlay.get(id), state: on ? 'active' : 'disabled' });
    this.writes.push(`enabled ${id} ${on}`);
  }
  close(): void {
    this.base?.close();
  }
}
