/**
 * Narrowly scoped elevation. The renderer and main process always run as
 * the normal user. Only when Windows denies a write AND the user explicitly
 * clicks "Retry with administrator permission" do we stage the exact bytes
 * to write and run a fixed, bundled PowerShell helper through UAC.
 * No user-supplied strings are ever executed; paths travel as arguments.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AppError } from '../errors';
import type { ElevatedExecutor } from './adapter';
import { type AllowedTargets, type PlanOp, assertAllowed, sha256 } from './fsops';
import type { ApoLocation } from './locate';

/** Injected by scripts/build.mjs: SHA-256 of resources/elevated-helper.ps1. */
declare const __HELPER_SHA256__: string | undefined;
const EXPECTED_HELPER_SHA256: string | null = typeof __HELPER_SHA256__ === 'string' ? __HELPER_SHA256__ : null;

interface StagedOp {
  type: PlanOp['type'];
  target: string;
  source?: string;
  sourceSha256?: string;
  expectSha256?: string;
  expectAbsent?: boolean;
}

export interface StagedPlan {
  version: 1;
  configRoot: string;
  userSid: string | null;
  ops: StagedOp[];
}

/** Translate absolute plan targets into the helper's relative allow-list names. */
export function relativeTarget(abs: string, allowed: AllowedTargets): string {
  const n = (p: string) => path.resolve(p).toLowerCase();
  if (n(abs) === n(allowed.configFile)) return 'config.txt';
  if (n(abs) === n(allowed.ownedDir)) return 'DeismStudio';
  if (n(abs) === n(allowed.generatedFile)) return 'DeismStudio\\deism-studio.txt';
  throw new AppError('INVALID_DESTINATION', `Refusing to stage unexpected path: ${abs}`);
}

export async function stagePlan(
  plan: PlanOp[],
  allowed: AllowedTargets,
  loc: ApoLocation,
  stagingDir: string,
  userSid: string | null,
): Promise<{ planPath: string; planSha256: string }> {
  plan.forEach((op) => assertAllowed(op, allowed));
  await fs.mkdir(stagingDir, { recursive: true });
  const ops: StagedOp[] = [];
  let i = 0;
  for (const op of plan) {
    const s: StagedOp = { type: op.type, target: relativeTarget(op.target, allowed) };
    if (op.type === 'write') {
      s.source = `op${i++}.bin`;
      s.sourceSha256 = sha256(op.content);
      await fs.writeFile(path.join(stagingDir, s.source), op.content);
    }
    if (op.type === 'write' || op.type === 'delete') {
      if (op.expect.kind === 'absent') s.expectAbsent = true;
      else if (op.expect.kind === 'sha256') s.expectSha256 = op.expect.value;
    }
    ops.push(s);
  }
  const staged: StagedPlan = { version: 1, configRoot: loc.configDir, userSid, ops };
  const planPath = path.join(stagingDir, 'plan.json');
  const json = Buffer.from(JSON.stringify(staged, null, 2), 'utf8');
  await fs.writeFile(planPath, json);
  return { planPath, planSha256: sha256(json) };
}

/** Current user's SID via whoami (fixed arguments). */
export function currentUserSid(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      const m = /"(S-1-\d+(?:-\d+){1,14})"/.exec(stdout);
      resolve(m ? m[1]! : null);
    });
  });
}

// Fixed launcher. Paths come from environment variables of the *non-elevated*
// launcher and are passed to the elevated process as quoted arguments.
const LAUNCHER = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  "  $ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
  "  $argList = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('\"' + $env:DS_HELPER + '\"'), '-PlanPath', ('\"' + $env:DS_PLAN + '\"'), '-PlanSha256', $env:DS_PLAN_SHA)",
  '  $p = Start-Process -FilePath $ps -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $argList',
  '  exit $p.ExitCode',
  '} catch {',
  '  $e = $_.Exception',
  '  while ($e.InnerException) { $e = $e.InnerException }',
  "  if (($e.PSObject.Properties.Name -contains 'NativeErrorCode' -and $e.NativeErrorCode -eq 1223) -or $e.Message -match 'cancel') { exit 1223 }",
  '  [Console]::Error.WriteLine($e.Message)',
  '  exit 2',
  '}',
].join('\n');

function runLauncher(helperPath: string, planPath: string, planSha256: string): Promise<{ code: number; stderr: string }> {
  for (const p of [helperPath, planPath]) {
    if (!path.isAbsolute(p) || p.includes('"')) throw new AppError('ELEVATION_FAILED', 'Invalid helper path');
  }
  if (!/^[a-f0-9]{64}$/.test(planSha256)) throw new AppError('ELEVATION_FAILED', 'Invalid plan hash');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LAUNCHER],
      { windowsHide: true, timeout: 120_000, env: { ...process.env, DS_HELPER: helperPath, DS_PLAN: planPath, DS_PLAN_SHA: planSha256 } },
      (err, _stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 2) : 0;
        resolve({ code, stderr: String(stderr ?? '') });
      },
    );
  });
}

export function createElevatedExecutor(opts: { helperPath: string; stagingRoot: string }): ElevatedExecutor {
  return async (plan, allowed, loc) => {
    if (process.platform !== 'win32') throw new AppError('ELEVATION_FAILED', 'Elevation is only supported on Windows.');
    const dir = path.join(opts.stagingRoot, randomBytes(8).toString('hex'));
    try {
      // Refuse to elevate a helper script that differs from the one shipped.
      const helperBytes = await fs.readFile(opts.helperPath).catch(() => null);
      if (!helperBytes) throw new AppError('ELEVATION_FAILED', 'The elevation helper is missing from the installation.');
      if (EXPECTED_HELPER_SHA256 && sha256(helperBytes) !== EXPECTED_HELPER_SHA256) {
        throw new AppError('ELEVATION_FAILED', 'The elevation helper does not match this build. Reinstall Deism Studio.');
      }
      const sid = await currentUserSid();
      const { planPath, planSha256 } = await stagePlan(plan, allowed, loc, dir, sid);
      const { code, stderr } = await runLauncher(opts.helperPath, planPath, planSha256);
      if (code === 1223) throw new AppError('ELEVATION_CANCELLED', 'Administrator permission was not granted. Nothing was changed.');
      let result: { ok?: boolean; code?: string; message?: string } | null = null;
      try {
        result = JSON.parse((await fs.readFile(path.join(dir, 'result.json'), 'utf8')).replace(/^﻿/, ''));
      } catch {
        result = null;
      }
      if (result?.ok === true && code === 0) return;
      if (result?.code === 'CONFLICT') throw new AppError('CONFLICT', result.message ?? 'Files changed during the operation.');
      throw new AppError(
        'ELEVATION_FAILED',
        `The administrator operation failed: ${result?.message ?? (stderr.trim() || `exit code ${code}`)}`,
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
