import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import * as realFs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzeConfig, buildBlock } from '../src/shared/config-block';
import { flatCurve, serializeApo } from '../src/shared/eq';
import { ApoAdapter } from '../src/main/apo/adapter';
import { type FsLike, type PlanOp, executePlan } from '../src/main/apo/fsops';
import { AppError } from '../src/main/errors';
import { type Env, ODD_CONFIG, STOCK_CONFIG, listTmpFiles, makeAdapter, makeEnv, snapshotTree } from './helpers';

const FLAT = serializeApo(flatCurve(), { autoHeadroom: true, bypass: false, presetName: 'Flat' });
const BOOST = serializeApo({ preamp: 0, bands: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0], highPass: { enabled: true, frequency: 25 } }, { autoHeadroom: true, bypass: false });
const BYPASS = serializeApo(flatCurve(), { autoHeadroom: true, bypass: true });

async function connect(a: ApoAdapter, desired = FLAT) {
  const { token, preview } = await a.previewConnect(desired);
  await a.connect(token);
  return preview;
}
async function disconnect(a: ApoAdapter) {
  const { token, preview } = await a.previewDisconnect();
  await a.disconnect(token);
  return preview;
}
async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(AppError);
  await p.catch((e: AppError) => expect(e.code).toBe(code));
}

let env: Env;
beforeEach(() => {
  env = makeEnv();
});
afterEach(() => env.cleanup());

describe('dry-run preview', () => {
  it('writes nothing at all', async () => {
    const before = snapshotTree(env.root);
    const { preview } = await makeAdapter(env).previewConnect(FLAT);
    expect(snapshotTree(env.root)).toEqual(before);
    expect(preview.configChanges).toBe(true);
    expect(preview.generatedAction).toBe('create');
    expect(preview.backupPlanned).toBe(true);
    expect(preview.generatedContent).toBe(FLAT);
    expect(preview.existingIncludes).toEqual(['example.txt']);
    expect(preview.configDiff.filter((d) => d.kind === 'add').length).toBe(3);
  });
});

describe('connect', () => {
  it('backs up config.txt, writes the generated file and appends one include block', async () => {
    const a = makeAdapter(env);
    await connect(a);
    const cfg = readFileSync(env.configFile);
    expect(cfg.subarray(0, STOCK_CONFIG.length).equals(STOCK_CONFIG)).toBe(true);
    expect(cfg.toString('latin1')).toBe(STOCK_CONFIG.toString('latin1') + '\r\n' + buildBlock('\r\n'));
    expect(readFileSync(env.generatedFile, 'latin1')).toBe(FLAT);
    const backups = readdirSync(env.backupDir);
    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(env.backupDir, backups[0]!)).equals(STOCK_CONFIG)).toBe(true);
    // Unrelated files untouched.
    expect(readFileSync(path.join(env.configDir, 'example.txt'), 'utf8')).toContain('PK Fc 1000');
    const st = await a.status(FLAT);
    expect(st.kind).toBe('connected');
    expect(st.inSync).toBe(true);
    expect(st.bypassActive).toBe(false);
  });

  it('is idempotent when repeated', async () => {
    const a = makeAdapter(env);
    await connect(a);
    const after1 = snapshotTree(env.root);
    const pv = await connect(a);
    expect(pv.configChanges).toBe(false);
    expect(pv.generatedAction).toBe('unchanged');
    expect(pv.backupPlanned).toBe(false);
    const after2 = snapshotTree(env.root);
    // integration.json timestamps may move; everything else is byte-identical.
    const strip = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).filter(([k]) => !k.endsWith('integration.json')));
    expect(strip(after2)).toEqual(strip(after1));
    expect(readFileSync(env.configFile, 'latin1').split('Include: DeismStudio').length - 1).toBe(1);
  });

  it('a fresh adapter (app restart) still sees the connection and stays idempotent', async () => {
    await connect(makeAdapter(env));
    const a2 = makeAdapter(env);
    expect((await a2.status(FLAT)).kind).toBe('connected');
    const pv = await connect(a2);
    expect(pv.configChanges).toBe(false);
  });

  it('rejects a stale preview if config.txt changed after it was shown', async () => {
    const a = makeAdapter(env);
    const { token } = await a.previewConnect(FLAT);
    const edited = Buffer.concat([STOCK_CONFIG, Buffer.from('\r\nPreamp: -1 dB', 'latin1')]);
    writeFileSync(env.configFile, edited);
    await expectCode(a.connect(token), 'PREVIEW_STALE');
    expect(readFileSync(env.configFile).equals(edited)).toBe(true);
    expect(existsSync(env.ownedDir)).toBe(false);
  });

  it('rejects unknown, reused or wrong-action tokens', async () => {
    const a = makeAdapter(env);
    await expectCode(a.connect('0'.repeat(32)), 'PREVIEW_STALE');
    const { token } = await a.previewConnect(FLAT);
    await a.connect(token);
    await expectCode(a.connect(token), 'PREVIEW_STALE');
    const d = await a.previewDisconnect();
    await expectCode(a.connect(d.token), 'PREVIEW_STALE');
  });

  it('refuses to touch a foreign file at the generated path', async () => {
    mkdirSync(env.ownedDir);
    writeFileSync(env.generatedFile, 'Preamp: -20 dB\r\n');
    await expectCode(makeAdapter(env).previewConnect(FLAT), 'CONFLICT');
  });

  it('refuses a tampered block', async () => {
    const tampered = STOCK_CONFIG.toString('latin1') + '\r\n' + buildBlock('\r\n').replace('Include: DeismStudio', 'Include: Other');
    writeFileSync(env.configFile, tampered, 'latin1');
    const a = makeAdapter(env);
    expect((await a.status(FLAT)).kind).toBe('conflict');
    await expectCode(a.previewConnect(FLAT), 'CONFLICT');
    await expectCode(a.previewDisconnect(), 'CONFLICT');
    expect(readFileSync(env.configFile, 'latin1')).toBe(tampered);
  });

  it('refuses UTF-16 config files', async () => {
    writeFileSync(env.configFile, Buffer.from('﻿Preamp: -6 dB', 'utf16le'));
    await expectCode(makeAdapter(env).previewConnect(FLAT), 'UNSUPPORTED_ENCODING');
  });
});

describe('apply (atomic updates)', () => {
  it('rewrites only the generated file, atomically, leaving no temp files', async () => {
    const a = makeAdapter(env);
    await connect(a);
    const cfgBefore = readFileSync(env.configFile);
    expect(await a.apply(BOOST)).toBe('written');
    expect(readFileSync(env.generatedFile, 'latin1')).toBe(BOOST);
    expect(readFileSync(env.configFile).equals(cfgBefore)).toBe(true);
    expect(listTmpFiles(env.root)).toEqual([]);
    expect(await a.apply(BOOST)).toBe('unchanged');
    expect((await a.status(BOOST)).inSync).toBe(true);
  });

  it('keeps the previous file intact if the final rename fails', async () => {
    const a0 = makeAdapter(env);
    await connect(a0);
    const failing: FsLike = {
      ...realFs,
      rename: (async (from: string, to: string) => {
        if (to === env.generatedFile) throw Object.assign(new Error('simulated crash'), { code: 'EIO' });
        return realFs.rename(from, to);
      }) as FsLike['rename'],
    };
    const a = makeAdapter(env, { fs: failing });
    await expect(a.apply(BOOST)).rejects.toThrow();
    expect(readFileSync(env.generatedFile, 'latin1')).toBe(FLAT);
    expect(listTmpFiles(env.root)).toEqual([]);
  });

  it('detects external edits and only overwrites when forced', async () => {
    const a = makeAdapter(env);
    await connect(a);
    writeFileSync(env.generatedFile, 'Preamp: +12 dB\r\n');
    const st = await a.status(FLAT);
    expect(st.kind).toBe('conflict');
    expect(st.problems.map((p) => p.code)).toContain('GENERATED_MODIFIED');
    await expectCode(a.apply(BOOST), 'CONFLICT');
    expect(readFileSync(env.generatedFile, 'utf8')).toBe('Preamp: +12 dB\r\n');
    await a.apply(BOOST, { force: true });
    expect(readFileSync(env.generatedFile, 'latin1')).toBe(BOOST);
    expect((await a.status(BOOST)).kind).toBe('connected');
  });

  it('reports a missing generated file and can recreate it', async () => {
    const a = makeAdapter(env);
    await connect(a);
    await realFs.rm(env.generatedFile);
    const st = await a.status(FLAT);
    expect(st.kind).toBe('conflict');
    expect(st.problems.map((p) => p.code)).toContain('GENERATED_MISSING');
    await a.apply(FLAT);
    expect((await a.status(FLAT)).kind).toBe('connected');
  });

  it('refuses to apply when not connected', async () => {
    await expectCode(makeAdapter(env).apply(FLAT), 'NOT_CONNECTED');
    expect(existsSync(env.ownedDir)).toBe(false);
  });

  it('bypass writes a file with no filters', async () => {
    const a = makeAdapter(env);
    await connect(a, BOOST);
    await a.apply(BYPASS);
    const text = readFileSync(env.generatedFile, 'latin1');
    expect(text.split('\r\n').filter((l) => l && !l.startsWith('#'))).toEqual([]);
    const st = await a.status(BYPASS);
    expect(st.kind).toBe('connected');
    expect(st.bypassActive).toBe(true);
  });
});

describe('disconnect', () => {
  it('restores config.txt byte-for-byte and removes only owned files', async () => {
    const a = makeAdapter(env);
    const pristine = snapshotTree(env.configDir);
    await connect(a);
    await a.apply(BOOST);
    const pv = await disconnect(a);
    expect(pv.generatedAction).toBe('delete');
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
    expect(snapshotTree(env.configDir)).toEqual(pristine);
    expect((await a.status(FLAT)).kind).toBe('disconnected');
    // Backups are kept in app data.
    expect(readdirSync(env.backupDir)).toHaveLength(1);
  });

  it('restores odd encodings / BOM / trailing newline exactly', async () => {
    env.cleanup();
    env = makeEnv(ODD_CONFIG);
    const a = makeAdapter(env);
    await connect(a);
    await disconnect(a);
    expect(readFileSync(env.configFile).equals(ODD_CONFIG)).toBe(true);
  });

  it('keeps unrelated edits made to config.txt while connected', async () => {
    const a = makeAdapter(env);
    await connect(a);
    const cur = readFileSync(env.configFile, 'latin1');
    writeFileSync(env.configFile, 'Device: Speakers\r\n' + cur + 'Preamp: -2 dB\r\n', 'latin1');
    await disconnect(a);
    expect(readFileSync(env.configFile, 'latin1')).toBe('Device: Speakers\r\n' + STOCK_CONFIG.toString('latin1') + '\r\nPreamp: -2 dB\r\n');
  });

  it('leaves the folder if the user put other files in it', async () => {
    const a = makeAdapter(env);
    await connect(a);
    writeFileSync(path.join(env.ownedDir, 'notes.txt'), 'mine');
    await disconnect(a);
    expect(readFileSync(path.join(env.ownedDir, 'notes.txt'), 'utf8')).toBe('mine');
    expect(existsSync(env.generatedFile)).toBe(false);
  });

  it('saves an externally edited generated file to backups before deleting it', async () => {
    const a = makeAdapter(env);
    await connect(a);
    writeFileSync(env.generatedFile, 'Preamp: -1 dB\r\n');
    const pv = await disconnect(a);
    expect(pv.warnings.length).toBe(1);
    const saved = readdirSync(env.backupDir).filter((n) => n.startsWith('deism-studio-modified-'));
    expect(saved).toHaveLength(1);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });

  it('cleans up a leftover generated file when the block was removed by hand', async () => {
    const a = makeAdapter(env);
    await connect(a);
    writeFileSync(env.configFile, STOCK_CONFIG);
    const st = await a.status(FLAT);
    expect(st.kind).toBe('disconnected');
    expect(st.problems.map((p) => p.code)).toContain('LEFTOVER_FILE');
    const pv = await disconnect(a);
    expect(pv.configChanges).toBe(false);
    expect(existsSync(env.ownedDir)).toBe(false);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });
});

describe('missing installation and permission failures', () => {
  it('reports not-installed clearly', async () => {
    const a = new ApoAdapter({ locate: async () => null, stateFile: env.stateFile, backupDir: env.backupDir });
    const st = await a.status(FLAT);
    expect(st.kind).toBe('not-installed');
    await expectCode(a.previewConnect(FLAT), 'NOT_INSTALLED');
  });

  it('reports a missing config.txt', async () => {
    await realFs.rm(env.configFile);
    const a = makeAdapter(env);
    const st = await a.status(FLAT);
    expect(st.kind).toBe('error');
    expect(st.problems[0]!.code).toBe('CONFIG_MISSING');
    await expectCode(a.previewConnect(FLAT), 'CONFIG_MISSING');
  });

  const denyConfigDir = (): FsLike => ({
    ...realFs,
    open: (async (p: string, flags: string) => {
      if (path.dirname(String(p)).startsWith(env.configDir)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', path: p });
      return realFs.open(p, flags);
    }) as FsLike['open'],
    mkdir: (async (p: string, o?: unknown) => {
      if (String(p).startsWith(env.configDir)) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM', path: p });
      return realFs.mkdir(p, o as never);
    }) as FsLike['mkdir'],
  });

  it('maps permission errors and changes nothing', async () => {
    const before = readFileSync(env.configFile);
    const a = makeAdapter(env, { fs: denyConfigDir() });
    const { token } = await a.previewConnect(FLAT);
    const err = await a.connect(token).catch((e: AppError) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('PERMISSION_DENIED');
    expect((err as AppError).canElevate).toBe(false); // test override never offers elevation
    expect(readFileSync(env.configFile).equals(before)).toBe(true);
    expect(existsSync(env.ownedDir)).toBe(false);
  });

  it('offers elevation for a registry install and hands the exact plan to the elevated executor', async () => {
    let captured: PlanOp[] = [];
    const elevated = async (plan: PlanOp[]) => {
      captured = plan;
    };
    const a = makeAdapter(env, { fs: denyConfigDir(), elevated }, 'registry');
    const { token } = await a.previewConnect(FLAT);
    const err = await a.connect(token).catch((e: AppError) => e);
    expect((err as AppError).code).toBe('PERMISSION_DENIED');
    expect((err as AppError).canElevate).toBe(process.platform === 'win32');
    if (process.platform !== 'win32') return;
    await a.connect(token, { elevate: true });
    expect(captured.map((o) => [o.type, path.relative(env.configDir, o.target)])).toEqual([
      ['ensureDir', 'DeismStudio'],
      ['write', path.join('DeismStudio', 'deism-studio.txt')],
      ['write', 'config.txt'],
    ]);
    const cfgOp = captured[2] as Extract<PlanOp, { type: 'write' }>;
    expect(analyzeConfig(cfgOp.content.toString('latin1')).state).toBe('present');
    expect(cfgOp.expect.kind).toBe('sha256');
    // The fake executor wrote nothing, and this process did not either.
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
    // ...but the backup was taken before handing off.
    expect(readdirSync(env.backupDir)).toHaveLength(1);
  });

  it('never executes plan operations outside the three allowed paths', async () => {
    const allowed = {
      configFile: env.configFile,
      ownedDir: env.ownedDir,
      generatedFile: env.generatedFile,
    };
    const outside = path.join(env.configDir, 'example.txt');
    const plan: PlanOp[] = [{ type: 'write', target: outside, content: Buffer.from('x'), expect: { kind: 'any' } }];
    await expect(executePlan(realFs, plan, allowed)).rejects.toMatchObject({ code: 'INVALID_DESTINATION' });
    const traversal: PlanOp[] = [{ type: 'delete', target: path.join(env.ownedDir, '..', 'config.txt'), expect: { kind: 'any' } }];
    await expect(executePlan(realFs, traversal, allowed)).rejects.toMatchObject({ code: 'INVALID_DESTINATION' });
    expect(readFileSync(outside, 'utf8')).toContain('PK');
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });
});
