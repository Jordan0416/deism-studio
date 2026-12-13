/**
 * OpenRGB the program: find it, start it with its SDK server on (in the tray),
 * and install it with winget (package OpenRGB.OpenRGB, the official MSI) when
 * the user presses Install. Test mode uses DryRunOpenRgbApp: nothing is
 * installed or started.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { WINGET_ARGS, winget } from '../optimize/extras';

export const OPENRGB_WINGET_ID = 'OpenRGB.OpenRGB';
/** Starts OpenRGB minimized to the tray with the SDK server on (port 6742). */
export const OPENRGB_ARGS = ['--server', '--startminimized'] as const;

export interface OpenRgbAppControl {
  readonly dryRun: boolean;
  /** Path of OpenRGB.exe, or null when it isn't installed. */
  find(): Promise<string | null>;
  running(): Promise<boolean>;
  start(): Promise<void>;
  install(): Promise<void>;
}

/** Where OpenRGB usually is: the MSI's Program Files folder, then where an uninstall entry says. */
export function openRgbCandidates(env: NodeJS.ProcessEnv, installed: { name: string; location: string }[] = []): string[] {
  const out: string[] = [];
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) {
    if (base) out.push(path.join(base, 'OpenRGB', 'OpenRGB.exe'));
  }
  for (const e of installed) if (/^OpenRGB\b/i.test(e.name) && /^[a-z]:\\/i.test(e.location)) out.push(path.join(e.location, 'OpenRGB.exe'));
  return [...new Set(out)];
}

export class RealOpenRgbApp implements OpenRgbAppControl {
  readonly dryRun = false;
  constructor(
    private readonly o: {
      processes: () => Promise<string[]>;
      installed: () => Promise<{ name: string; location: string }[]>;
      exists?: (p: string) => boolean;
    },
  ) {}

  async find(): Promise<string | null> {
    const exists = this.o.exists ?? existsSync;
    const list = openRgbCandidates(process.env, await this.o.installed().catch(() => []));
    return list.find((p) => exists(p)) ?? null;
  }

  async running(): Promise<boolean> {
    return (await this.o.processes()).some((p) => /^openrgb\.exe$/i.test(p));
  }

  async start(): Promise<void> {
    const exe = await this.find();
    if (!exe) throw new Error('OpenRGB isn\'t installed. Press Install OpenRGB first.');
    await new Promise<void>((resolve, reject) => {
      const p = spawn(exe, [...OPENRGB_ARGS], { cwd: path.dirname(exe), detached: true, stdio: 'ignore', windowsHide: true });
      p.once('error', (e) => reject(new Error(`OpenRGB didn't start: ${e.message}`)));
      p.once('spawn', () => {
        p.unref();
        resolve();
      });
    });
  }

  async install(): Promise<void> {
    const r = await winget(['install', '--id', OPENRGB_WINGET_ID, '--exact', '--silent', '--accept-package-agreements', ...WINGET_ARGS], 20 * 60_000);
    // 0 = installed; -1978335189 (0x8A15002B) = already installed, no newer version.
    if (r.code !== 0 && r.code !== -1978335189 && r.code !== 0x8a15002b && !(await this.find())) {
      const last = r.out.split(/\r?\n/).map((l) => l.split('\r').pop()!.trim()).filter(Boolean).pop() ?? '';
      throw new Error(last ? `winget: ${last.slice(0, 200)}` : `OpenRGB didn't install (code ${r.code}).`);
    }
  }
}

/** Test mode: pretends to install and start; never touches the PC. */
export class DryRunOpenRgbApp implements OpenRgbAppControl {
  readonly dryRun = true;
  installed = false;
  isRunning = false;
  calls: string[] = [];
  async find(): Promise<string | null> {
    return this.installed ? 'C:\\Program Files\\OpenRGB\\OpenRGB.exe' : null;
  }
  async running(): Promise<boolean> {
    return this.isRunning;
  }
  async start(): Promise<void> {
    this.calls.push('start');
    if (!this.installed) throw new Error('OpenRGB isn\'t installed. Press Install OpenRGB first.');
    this.isRunning = true;
  }
  async install(): Promise<void> {
    this.calls.push('install');
    await new Promise((r) => setTimeout(r, 300));
    this.installed = true;
  }
}
