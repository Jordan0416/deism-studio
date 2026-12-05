/**
 * Runs the real resources/elevated-helper.ps1 in -TestMode (refused when
 * elevated) against a temp folder. This exercises its validation, hash
 * checks and atomic writes without UAC and without the real APO install.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBlock } from '../src/shared/config-block';
import { pathsFor } from '../src/main/apo/adapter';
import { stagePlan } from '../src/main/apo/elevate';
import { type PlanOp, sha256 } from '../src/main/apo/fsops';
import { type Env, STOCK_CONFIG, makeEnv } from './helpers';

const helper = path.resolve(__dirname, '..', 'resources', 'elevated-helper.ps1');
/** The helper refuses -TestMode when elevated (by design), e.g. on CI runners that run as admin. */
function isElevated(): boolean {
  try {
    execFileSync('net', ['session'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
const win = process.platform === 'win32' && !isElevated();

function runHelper(staged: { planPath: string; planSha256?: string }): { ok: boolean; code: string; message: string } {
  const { planPath, planSha256 } = staged;
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-PlanPath', planPath, '-TestMode'];
  if (planSha256) args.push('-PlanSha256', planSha256);
  try {
    execFileSync('powershell.exe', args, { stdio: 'pipe', windowsHide: true });
  } catch {
    /* exit code 1 -> read result */
  }
  return JSON.parse(readFileSync(path.join(path.dirname(planPath), 'result.json'), 'utf8').replace(/^\uFEFF/, ''));
}

let env: Env;
beforeEach(() => {
  env = makeEnv();
});
afterEach(() => env.cleanup());

describe.skipIf(!win)('elevated helper (test mode)', () => {
  const loc = () => ({ configDir: env.configDir, source: 'registry' as const });
  const stage = (plan: PlanOp[], name: string) => stagePlan(plan, pathsFor(env.configDir), loc(), path.join(env.userData, name), null);

  it('performs a connect plan with hash checks', async () => {
    const p = pathsFor(env.configDir);
    const newCfg = Buffer.from(STOCK_CONFIG.toString('latin1') + '\r\n' + buildBlock('\r\n'), 'latin1');
    const staged = await stage(
      [
        { type: 'ensureDir', target: p.ownedDir },
        { type: 'write', target: p.generatedFile, content: Buffer.from('# gen\r\n'), expect: { kind: 'absent' } },
        { type: 'write', target: p.configFile, content: newCfg, expect: { kind: 'sha256', value: sha256(STOCK_CONFIG) } },
      ],
      'stage1',
    );
    expect(runHelper(staged)).toMatchObject({ ok: true, code: 'OK' });
    expect(readFileSync(env.configFile).equals(newCfg)).toBe(true);
    expect(readFileSync(env.generatedFile, 'utf8')).toBe('# gen\r\n');
  });

  it('refuses to write when the target changed since it was checked', async () => {
    const p = pathsFor(env.configDir);
    const staged = await stage([{ type: 'write', target: p.configFile, content: Buffer.from('x'), expect: { kind: 'sha256', value: 'f'.repeat(64) } }], 'stage2');
    expect(runHelper(staged)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });

  it('refuses a plan or staged file swapped after staging', async () => {
    const p = pathsFor(env.configDir);
    const staged = await stage([{ type: 'write', target: p.configFile, content: Buffer.from('ok'), expect: { kind: 'any' } }], 'stage3');
    // Swap the staged bytes (e.g. to inject a VSTPlugin line).
    writeFileSync(path.join(path.dirname(staged.planPath), 'op0.bin'), 'VSTPlugin: Library C:\\evil.dll');
    let r = runHelper(staged);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/does not match the expected hash/);
    // Swap the plan itself.
    writeFileSync(staged.planPath, readFileSync(staged.planPath, 'utf8').replace('"any"', '"x"') + ' ');
    r = runHelper(staged);
    expect(r.message).toMatch(/Plan file does not match/);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });

  it('rejects targets outside its allow-list and unknown operations, even in a hand-edited plan', async () => {
    const p = pathsFor(env.configDir);
    const staged = await stage([{ type: 'write', target: p.generatedFile, content: Buffer.from('x'), expect: { kind: 'any' } }], 'stage4');
    const doc = JSON.parse(readFileSync(staged.planPath, 'utf8'));
    doc.ops[0].target = '..\\..\\evil.txt';
    writeFileSync(staged.planPath, JSON.stringify(doc));
    // No plan hash in test mode, so the allow-list itself must stop this.
    const r = runHelper({ planPath: staged.planPath });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/not allowed/);
    expect(existsSync(path.join(env.root, 'evil.txt'))).toBe(false);

    doc.ops[0] = { type: 'exec', target: 'config.txt', source: 'calc.exe' };
    writeFileSync(staged.planPath, JSON.stringify(doc));
    expect(runHelper({ planPath: staged.planPath }).message).toMatch(/Unknown operation/);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });

  it('accepts the empty "administrator test" plan and changes nothing', async () => {
    const { snapshotTree } = await import('./helpers');
    const before = snapshotTree(env.configDir);
    const staged = await stage([], 'stage-empty');
    expect(runHelper(staged)).toMatchObject({ ok: true, code: 'OK' });
    expect(snapshotTree(env.configDir)).toEqual(before);
  });

  it('performs a disconnect plan and removes the owned folder only when empty', async () => {
    const p = pathsFor(env.configDir);
    mkdirSync(p.ownedDir);
    writeFileSync(p.generatedFile, 'gen');
    const staged = await stage(
      [
        { type: 'delete', target: p.generatedFile, expect: { kind: 'sha256', value: sha256('gen') } },
        { type: 'removeDirIfEmpty', target: p.ownedDir },
      ],
      'stage5',
    );
    expect(runHelper(staged).ok).toBe(true);
    expect(existsSync(p.ownedDir)).toBe(false);
  });
});
