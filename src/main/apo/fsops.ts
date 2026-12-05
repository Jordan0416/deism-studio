import { createHash, randomBytes } from 'node:crypto';
import * as realFs from 'node:fs/promises';
import * as path from 'node:path';
import { AppError, errnoCode } from '../errors';

/** The subset of fs/promises we use; injectable for failure tests. */
export type FsLike = Pick<
  typeof realFs,
  'readFile' | 'writeFile' | 'open' | 'rename' | 'rm' | 'mkdir' | 'stat' | 'readdir' | 'rmdir' | 'copyFile'
>;

export const nodeFs: FsLike = realFs;

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Read a file, returning null if it does not exist. */
export async function readOptional(fs: FsLike, file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return null;
    throw e;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Write via a temp file in the same directory, fsync, then rename over the
 * target. Readers (Equalizer APO) see either the old or the new file, never
 * a partial one. The temp file is removed on any failure.
 */
export async function atomicWrite(fs: FsLike, target: string, content: Buffer): Promise<void> {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  let created = false;
  try {
    const fh = await fs.open(tmp, 'wx');
    created = true;
    try {
      await fh.writeFile(content);
      await fh.sync();
    } finally {
      await fh.close();
    }
    // Equalizer APO may briefly hold the file open while reloading.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, target);
        created = false;
        break;
      } catch (e) {
        const code = errnoCode(e);
        if ((code === 'EBUSY' || code === 'EPERM') && attempt < 4) {
          await sleep(60 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
  } finally {
    if (created) await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
  const check = await fs.readFile(target);
  if (!check.equals(content)) {
    throw new AppError('IO_ERROR', `Verification after writing ${target} failed`);
  }
}

export type Expect = { kind: 'absent' } | { kind: 'sha256'; value: string } | { kind: 'any' };

export type PlanOp =
  | { type: 'ensureDir'; target: string }
  | { type: 'write'; target: string; content: Buffer; expect: Expect }
  | { type: 'delete'; target: string; expect: Expect }
  | { type: 'removeDirIfEmpty'; target: string };

export interface AllowedTargets {
  configFile: string;
  ownedDir: string;
  generatedFile: string;
}

function norm(p: string): string {
  return path.resolve(p).toLowerCase();
}

/** Every privileged destination must be one of exactly three paths. */
export function assertAllowed(op: PlanOp, allowed: AllowedTargets): void {
  const t = norm(op.target);
  const ok =
    (op.type === 'write' && (t === norm(allowed.configFile) || t === norm(allowed.generatedFile))) ||
    (op.type === 'delete' && t === norm(allowed.generatedFile)) ||
    ((op.type === 'ensureDir' || op.type === 'removeDirIfEmpty') && t === norm(allowed.ownedDir));
  if (!ok) throw new AppError('INVALID_DESTINATION', `Refusing ${op.type} on unexpected path: ${op.target}`);
}

export async function checkExpect(fs: FsLike, target: string, expect: Expect): Promise<void> {
  if (expect.kind === 'any') return;
  const cur = await readOptional(fs, target);
  if (expect.kind === 'absent') {
    if (cur !== null) throw new AppError('CONFLICT', `${target} appeared unexpectedly. Review the change again.`);
    return;
  }
  if (cur === null || sha256(cur) !== expect.value) {
    throw new AppError('CONFLICT', `${target} was changed by another program since it was checked. Review the change again.`);
  }
}

/** Execute a plan with the current process' permissions. */
export async function executePlan(fs: FsLike, plan: PlanOp[], allowed: AllowedTargets): Promise<void> {
  plan.forEach((op) => assertAllowed(op, allowed));
  for (const op of plan) {
    switch (op.type) {
      case 'ensureDir':
        await fs.mkdir(op.target, { recursive: false }).catch((e) => {
          if (errnoCode(e) !== 'EEXIST') throw e;
        });
        break;
      case 'write':
        await checkExpect(fs, op.target, op.expect);
        await atomicWrite(fs, op.target, op.content);
        break;
      case 'delete':
        await checkExpect(fs, op.target, op.expect);
        await fs.rm(op.target, { force: true });
        break;
      case 'removeDirIfEmpty': {
        let entries: string[];
        try {
          entries = await fs.readdir(op.target);
        } catch (e) {
          if (errnoCode(e) === 'ENOENT') break;
          throw e;
        }
        if (entries.length === 0) await fs.rmdir(op.target);
        break;
      }
    }
  }
}
