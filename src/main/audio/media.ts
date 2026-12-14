/**
 * Music controls for Spotify (and any app that shows in Windows' media
 * overlay): now playing, play/pause, next, previous, Spotify's own app
 * volume, and search (opens Spotify's search).
 *
 *  - Now playing + transport: Windows' media session API
 *    (GlobalSystemMediaTransportControlsSessionManager). Works with the
 *    Spotify desktop app; no login or Premium needed.
 *  - Volume: the app's Core Audio session (ISimpleAudioVolume), the same
 *    slider as Windows' volume mixer.
 * One persistent PowerShell process answers JSON-line requests.
 * Inputs are fixed operations and numbers; no user text is executed.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MediaState } from '../../shared/types';

const CS = String.raw`
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices;
namespace DSMedia {
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { void EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devices); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { void GetCount(out uint n); void Item(uint i, out IMMDevice d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { void Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 { void GetAudioSessionControl(IntPtr a, int b, out IntPtr c); void GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c); void GetSessionEnumerator(out IAudioSessionEnumerator e); }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator { void GetCount(out int n); void GetSession(int i, out IAudioSessionControl2 s); }
  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    void GetState(out int s); void GetDisplayName(out IntPtr n); void SetDisplayName(IntPtr n, ref Guid g);
    void GetIconPath(out IntPtr p); void SetIconPath(IntPtr p, ref Guid g); void GetGroupingParam(out Guid g); void SetGroupingParam(ref Guid a, ref Guid b);
    void RegisterAudioSessionNotification(IntPtr n); void UnregisterAudioSessionNotification(IntPtr n);
    void GetSessionIdentifier(out IntPtr s); void GetSessionInstanceIdentifier(out IntPtr s); void GetProcessId(out uint pid);
  }
  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume { void SetMasterVolume(float l, ref Guid g); void GetMasterVolume(out float l); void SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); void GetMute([MarshalAs(UnmanagedType.Bool)] out bool m); }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class EnumeratorCom {}
  public static class AppVolume {
    static List<ISimpleAudioVolume> Find(string proc) {
      var list = new List<ISimpleAudioVolume>();
      var en = (IMMDeviceEnumerator)(new EnumeratorCom());
      IMMDeviceCollection col; en.EnumAudioEndpoints(0, 1, out col);
      uint n; col.GetCount(out n);
      for (uint i = 0; i < n; i++) {
        try {
          IMMDevice d; col.Item(i, out d);
          Guid iid = typeof(IAudioSessionManager2).GUID; object o; d.Activate(ref iid, 23, IntPtr.Zero, out o);
          IAudioSessionEnumerator se; ((IAudioSessionManager2)o).GetSessionEnumerator(out se);
          int c; se.GetCount(out c);
          for (int k = 0; k < c; k++) {
            try {
              IAudioSessionControl2 s; se.GetSession(k, out s);
              uint pid; s.GetProcessId(out pid);
              if (pid == 0) continue;
              if (string.Equals(Process.GetProcessById((int)pid).ProcessName, proc, StringComparison.OrdinalIgnoreCase)) list.Add((ISimpleAudioVolume)s);
            } catch { }
          }
        } catch { }
      }
      return list;
    }
    public static string List() { var sb = new System.Text.StringBuilder(); var en = (IMMDeviceEnumerator)(new EnumeratorCom()); IMMDeviceCollection col; en.EnumAudioEndpoints(0, 1, out col); uint n; col.GetCount(out n); for (uint i = 0; i < n; i++) { try { IMMDevice d; col.Item(i, out d); Guid iid = typeof(IAudioSessionManager2).GUID; object o; d.Activate(ref iid, 23, IntPtr.Zero, out o); IAudioSessionEnumerator se; ((IAudioSessionManager2)o).GetSessionEnumerator(out se); int c; se.GetCount(out c); for (int k = 0; k < c; k++) { try { IAudioSessionControl2 s; se.GetSession(k, out s); uint pid; s.GetProcessId(out pid); string name = pid == 0 ? "(system)" : Process.GetProcessById((int)pid).ProcessName; sb.Append(name).Append(';'); } catch (Exception e) { sb.Append("err:").Append(e.Message).Append(';'); } } } catch (Exception e) { sb.Append("deverr:").Append(e.Message).Append(';'); } } return sb.ToString(); }
    public static float Get(string proc) { foreach (var v in Find(proc)) { float l; v.GetMasterVolume(out l); return l; } return -1f; }
    public static int Set(string proc, float level) { var l = Find(proc); Guid g = Guid.Empty; foreach (var v in l) v.SetMasterVolume(level, ref g); return l.Count; }
  }
}
`;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CS}
'@
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); if (-not $task.Wait(5000)) { throw 'The media app did not answer' }; $task.Result }
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$mgr = Await ($mgrType::RequestAsync()) $mgrType
function Session {
  $s = @($mgr.GetSessions()) | Where-Object { $_.SourceAppUserModelId -match 'spotify' } | Select-Object -First 1
  if (-not $s) { $s = $mgr.GetCurrentSession() }
  return $s
}
function State($withThumb) {
  $s = Session
  $vol = [DSMedia.AppVolume]::Get('Spotify')
  $running = @(Get-Process -Name Spotify -ErrorAction SilentlyContinue).Count -gt 0
  if (-not $s) { return @{ found = $false; spotifyRunning = $running; volume = $vol } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $s.GetPlaybackInfo()
  $tl = $s.GetTimelineProperties()
  $thumb = $null
  if ($withThumb -and $p.Thumbnail) {
    try {
      # PowerShell sees the stream as a bare COM object, so call its interfaces through reflection.
      $st = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
      $size = [uint32][Math]::Min([Windows.Storage.Streams.IRandomAccessStream].GetProperty('Size').GetValue($st), 1500000)
      $ctype = [string][Windows.Storage.Streams.IContentTypeProvider].GetProperty('ContentType').GetValue($st)
      $in = [Windows.Storage.Streams.IRandomAccessStream].GetMethod('GetInputStreamAt').Invoke($st, @([uint64]0))
      $r = [Windows.Storage.Streams.DataReader]::new($in)
      $n = Await ($r.LoadAsync($size)) ([uint32])
      $bytes = New-Object byte[] $n
      $r.ReadBytes($bytes)
      if ($n -gt 0) { $thumb = 'data:' + $(if ($ctype) { $ctype } else { 'image/png' }) + ';base64,' + [Convert]::ToBase64String($bytes) }
    } catch { $thumb = $null }
  }
  return @{
    found = $true; app = [string]$s.SourceAppUserModelId; spotifyRunning = $running
    title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    playing = ([string]$pb.PlaybackStatus -eq 'Playing')
    canNext = [bool]$pb.Controls.IsNextEnabled; canPrev = [bool]$pb.Controls.IsPreviousEnabled
    position = $tl.Position.TotalSeconds; duration = $tl.EndTime.TotalSeconds
    volume = $vol; thumb = $thumb
  }
}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    $data = $null
    switch ([string]$req.op) {
      'state' { $data = State ([bool]$req.thumb) }
      'toggle' { $s = Session; if ($s) { $data = Await ($s.TryTogglePlayPauseAsync()) ([bool]) } }
      'next' { $s = Session; if ($s) { $data = Await ($s.TrySkipNextAsync()) ([bool]) } }
      'prev' { $s = Session; if ($s) { $data = Await ($s.TrySkipPreviousAsync()) ([bool]) } }
      'volume' { $data = [DSMedia.AppVolume]::Set('Spotify', [float]$req.value) }
      'sessions' { $data = [DSMedia.AppVolume]::List() }
      default { throw 'unknown op' }
    }
    $res = @{ id = $req.rid; ok = $true; data = $data }
  } catch {
    $res = @{ id = $(if ($req) { $req.rid } else { 0 }); ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine('DSJSON ' + ($res | ConvertTo-Json -Compress -Depth 4))
}
`;

export interface MediaBackend {
  readonly dryRun: boolean;
  state(withThumb: boolean): Promise<MediaState>;
  command(op: 'toggle' | 'next' | 'prev'): Promise<void>;
  setVolume(percent: number): Promise<void>;
  close(): void;
}

export function parseMediaState(raw: unknown): MediaState {
  const o = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : '');
  const vol = num(o.volume);
  const thumb = typeof o.thumb === 'string' && /^data:image\/(png|jpeg|jpg|bmp|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(o.thumb) ? o.thumb : null;
  return {
    found: o.found === true,
    app: str(o.app) || null,
    isSpotify: /spotify/i.test(str(o.app)),
    spotifyRunning: o.spotifyRunning === true,
    title: str(o.title),
    artist: str(o.artist),
    album: str(o.album),
    playing: o.playing === true,
    canNext: o.canNext !== false,
    canPrev: o.canPrev !== false,
    position: num(o.position),
    duration: num(o.duration) && num(o.duration)! > 0 ? num(o.duration) : null,
    volume: vol === null || vol < 0 ? null : Math.round(vol * 100),
    thumb,
  };
}

export class WindowsMedia implements MediaBackend {
  readonly dryRun = false;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private rid = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed) return this.proc;
    const dir = path.join(os.tmpdir(), 'deism-studio');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `media-helper-${createHash('sha256').update(SCRIPT).digest('hex').slice(0, 12)}.ps1`);
    writeFileSync(file, `﻿${SCRIPT}`, 'utf8');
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
          else w.reject(new Error(r.error ?? 'Media request failed'));
        } catch {
          /* ignore */
        }
      }
    });
    p.on('exit', () => {
      // An old helper (replaced after it got stuck) must not fail the new one's requests.
      if (this.proc !== p && this.proc !== null) return;
      this.proc = null;
      for (const w of this.waiting.values()) w.reject(new Error('Media helper stopped'));
      this.waiting.clear();
    });
    this.buf = '';
    this.proc = p;
    return p;
  }

  private request(op: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    if (process.platform !== 'win32') return Promise.reject(new Error('Media controls are Windows-only'));
    const p = this.ensure();
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiting.delete(rid);
        reject(new Error('Windows media controls did not respond'));
        // The helper answers one request at a time, so a stuck one blocks all the rest: start a fresh one.
        if (this.proc === p) {
          p.kill();
          this.proc = null;
        }
      }, 15_000);
      this.waiting.set(rid, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      p.stdin.write(`${JSON.stringify({ rid, op, ...extra })}\n`);
    });
  }

  async state(withThumb: boolean): Promise<MediaState> {
    return parseMediaState(await this.request('state', { thumb: withThumb }));
  }
  async command(op: 'toggle' | 'next' | 'prev'): Promise<void> {
    await this.request(op);
  }
  async setVolume(percent: number): Promise<void> {
    const n = (await this.request('volume', { value: Math.min(1, Math.max(0, percent / 100)) })) as number;
    if (!n) throw new Error('Spotify is not playing any sound right now, so its volume can’t be set yet.');
  }
  close(): void {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
  }
}

/** Test mode: a pretend player, so tests never pause or skip real music. */
export class DryRunMedia implements MediaBackend {
  readonly dryRun = true;
  readonly ops: string[] = [];
  private s: MediaState = { found: true, app: 'Spotify.exe', isSpotify: true, spotifyRunning: true, title: 'Test Track', artist: 'Deism Studio', album: 'Fixtures', playing: false, canNext: true, canPrev: true, position: 12, duration: 200, volume: 60, thumb: null };
  private n = 1;
  async state(): Promise<MediaState> {
    return { ...this.s };
  }
  async command(op: 'toggle' | 'next' | 'prev'): Promise<void> {
    this.ops.push(op);
    if (op === 'toggle') this.s.playing = !this.s.playing;
    else {
      this.n += op === 'next' ? 1 : -1;
      this.s = { ...this.s, title: `Test Track ${this.n}`, position: 0, playing: true };
    }
  }
  async setVolume(percent: number): Promise<void> {
    this.ops.push(`volume ${percent}`);
    this.s.volume = Math.round(percent);
  }
  close(): void {}
}
