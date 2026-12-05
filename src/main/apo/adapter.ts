/**
 * Equalizer APO integration.
 *
 * Owned resources:
 *   <configDir>\DeismStudio\              dedicated folder (created by us)
 *   <configDir>\DeismStudio\deism-studio.txt   generated filters
 *   one marker-delimited block appended to <configDir>\config.txt
 *
 * Every write goes through a preview token so the user has seen the exact
 * change, every privileged destination is allow-listed, and every write is
 * atomic and checked against the hash observed at preview time.
 */
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import {
  GENERATED_FILE_NAME,
  OWNED_DIR_NAME,
  analyzeConfig,
  detectEncodingProblem,
  insertBlock,
  inspectConfig,
  lineDiff,
  removeBlock,
  unsupportedEncodingMessage,
} from '../../shared/config-block';
import { isBypassContent, isGeneratedContent } from '../../shared/eq';
import type { ApoStatus, ConnectPreview, Problem } from '../../shared/types';
import { AppError, errnoCode, mapFsError } from '../errors';
import { type AllowedTargets, type Expect, type FsLike, type PlanOp, atomicWrite, executePlan, nodeFs, readOptional, sha256 } from './fsops';
import type { ApoLocation } from './locate';

export interface LocationState {
  addedSeparator: boolean;
  generatedSha256: string | null;
  connectedAt: string | null;
  lastAppliedAt: string | null;
}

interface StateFile {
  version: 1;
  locations: Record<string, LocationState>;
}

export type ElevatedExecutor = (plan: PlanOp[], allowed: AllowedTargets, loc: ApoLocation) => Promise<void>;

export interface AdapterDeps {
  locate: () => Promise<ApoLocation | null>;
  /** App-owned JSON file recording what we changed (in userData). */
  stateFile: string;
  /** App-owned folder for config.txt backups (in userData). */
  backupDir: string;
  fs?: FsLike;
  elevated?: ElevatedExecutor;
  now?: () => Date;
}

interface PendingPreview {
  action: 'connect' | 'disconnect';
  configDir: string;
  configHash: string;
  generatedHash: string | null;
  newConfig: Buffer | null;
  generatedContent: Buffer | null;
  addedSeparator: boolean;
  created: number;
}

const PREVIEW_TTL_MS = 10 * 60 * 1000;

export interface Paths extends AllowedTargets {
  configDir: string;
}

export function pathsFor(configDir: string): Paths {
  const ownedDir = path.join(configDir, OWNED_DIR_NAME);
  return {
    configDir,
    configFile: path.join(configDir, 'config.txt'),
    ownedDir,
    generatedFile: path.join(ownedDir, GENERATED_FILE_NAME),
  };
}

const bin = (b: Buffer) => b.toString('latin1');
const toBuf = (s: string) => Buffer.from(s, 'latin1');

export class ApoAdapter {
  private readonly fs: FsLike;
  private readonly now: () => Date;
  private readonly previews = new Map<string, PendingPreview>();

  constructor(private readonly deps: AdapterDeps) {
    this.fs = deps.fs ?? nodeFs;
    this.now = deps.now ?? (() => new Date());
  }

  // ----- state file -------------------------------------------------------

  private key(configDir: string): string {
    return path.resolve(configDir).toLowerCase();
  }

  private async readState(): Promise<StateFile> {
    const raw = await readOptional(this.fs, this.deps.stateFile).catch(() => null);
    if (!raw) return { version: 1, locations: {} };
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as StateFile;
      if (parsed?.version !== 1 || typeof parsed.locations !== 'object' || parsed.locations === null) throw new Error();
      return parsed;
    } catch {
      return { version: 1, locations: {} };
    }
  }

  async getLocationState(configDir: string): Promise<LocationState> {
    const s = await this.readState();
    const l = s.locations[this.key(configDir)];
    return {
      addedSeparator: l?.addedSeparator === true,
      generatedSha256: typeof l?.generatedSha256 === 'string' ? l.generatedSha256 : null,
      connectedAt: typeof l?.connectedAt === 'string' ? l.connectedAt : null,
      lastAppliedAt: typeof l?.lastAppliedAt === 'string' ? l.lastAppliedAt : null,
    };
  }

  private async saveLocationState(configDir: string, ls: LocationState | null): Promise<void> {
    const s = await this.readState();
    if (ls) s.locations[this.key(configDir)] = ls;
    else delete s.locations[this.key(configDir)];
    await this.fs.mkdir(path.dirname(this.deps.stateFile), { recursive: true });
    await atomicWrite(this.fs, this.deps.stateFile, Buffer.from(JSON.stringify(s, null, 2), 'utf8'));
  }

  // ----- helpers ----------------------------------------------------------

  private async requireLocation(): Promise<{ loc: ApoLocation; p: Paths }> {
    const loc = await this.deps.locate();
    if (!loc) {
      throw new AppError(
        'NOT_INSTALLED',
        'Equalizer APO was not found. Install it from its official project page, enable it for your playback device with its Configurator, then click Re-check.',
      );
    }
    return { loc, p: pathsFor(loc.configDir) };
  }

  private canElevate(loc: ApoLocation): boolean {
    return Boolean(this.deps.elevated) && loc.source !== 'override' && process.platform === 'win32';
  }

  private async readConfig(p: Paths, loc: ApoLocation): Promise<Buffer> {
    try {
      return await this.fs.readFile(p.configFile);
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') {
        throw new AppError(
          'CONFIG_MISSING',
          `Equalizer APO's config.txt is missing at ${p.configFile}. Open Equalizer APO's Editor once to recreate it.`,
        );
      }
      throw mapFsError(e, p.configFile, this.canElevate(loc));
    }
  }

  private async readGenerated(p: Paths): Promise<Buffer | null> {
    return readOptional(this.fs, p.generatedFile);
  }

  private async backupConfig(config: Buffer): Promise<string> {
    const hash = sha256(config).slice(0, 12);
    await this.fs.mkdir(this.deps.backupDir, { recursive: true });
    const existing = await this.fs.readdir(this.deps.backupDir);
    const found = existing.find((n) => n.startsWith('config-') && n.endsWith(`-${hash}.txt`));
    if (found) return path.join(this.deps.backupDir, found);
    const ts = this.now().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
    const file = path.join(this.deps.backupDir, `config-${ts}-${hash}.txt`);
    await atomicWrite(this.fs, file, config);
    return file;
  }

  private async hasBackupFor(config: Buffer): Promise<boolean> {
    const hash = sha256(config).slice(0, 12);
    try {
      return (await this.fs.readdir(this.deps.backupDir)).some((n) => n.endsWith(`-${hash}.txt`));
    } catch {
      return false;
    }
  }

  private async run(plan: PlanOp[], p: Paths, loc: ApoLocation, elevate: boolean): Promise<void> {
    if (elevate) {
      if (!this.canElevate(loc) || !this.deps.elevated) {
        throw new AppError('ELEVATION_FAILED', 'Administrator retry is not available for this location.');
      }
      await this.deps.elevated(plan, p, loc);
      return;
    }
    try {
      await executePlan(this.fs, plan, p);
    } catch (e) {
      const target = (e as { path?: string })?.path ?? p.configFile;
      throw mapFsError(e, target, this.canElevate(loc));
    }
  }

  private takePreview(token: string, action: PendingPreview['action'], configDir: string): PendingPreview {
    const pv = this.previews.get(token);
    if (!pv || pv.action !== action || this.key(pv.configDir) !== this.key(configDir) || Date.now() - pv.created > PREVIEW_TTL_MS) {
      throw new AppError('PREVIEW_STALE', 'This preview has expired. Open the preview again to review the change.');
    }
    return pv;
  }

  private newToken(pv: PendingPreview): string {
    for (const [t, v] of this.previews) if (Date.now() - v.created > PREVIEW_TTL_MS) this.previews.delete(t);
    const token = randomBytes(16).toString('hex');
    this.previews.set(token, pv);
    return token;
  }

  // ----- status -----------------------------------------------------------

  /** Derive the connection state from the files on disk, never from a cached flag. */
  async status(desiredGenerated: string): Promise<ApoStatus> {
    const base: ApoStatus = {
      kind: 'disconnected',
      source: null,
      configDir: null,
      configFile: null,
      generatedFile: null,
      bypassActive: false,
      inSync: false,
      connectedAt: null,
      lastAppliedAt: null,
      problems: [],
      checkedAt: this.now().toISOString(),
    };
    const loc = await this.deps.locate();
    if (!loc) {
      return {
        ...base,
        kind: 'not-installed',
        problems: [{ code: 'NOT_INSTALLED', message: 'Equalizer APO was not found on this PC.' }],
      };
    }
    const p = pathsFor(loc.configDir);
    Object.assign(base, { source: loc.source, configDir: p.configDir, configFile: p.configFile, generatedFile: p.generatedFile });
    let config: Buffer;
    let generated: Buffer | null;
    try {
      config = await this.readConfig(p, loc);
      generated = await this.readGenerated(p);
    } catch (e) {
      const err = e instanceof AppError ? e : mapFsError(e, p.configFile, false);
      return { ...base, kind: 'error', problems: [{ code: err.code, message: err.message }] };
    }
    const ls = await this.getLocationState(loc.configDir);
    base.connectedAt = ls.connectedAt;
    base.lastAppliedAt = ls.lastAppliedAt;
    const problems: Problem[] = [];
    const enc = detectEncodingProblem(bin(config));
    if (enc) problems.push({ code: 'UNSUPPORTED_ENCODING', message: unsupportedEncodingMessage(enc) });
    const a = analyzeConfig(bin(config));
    if (generated) {
      base.bypassActive = isBypassContent(bin(generated));
      base.inSync = bin(generated) === desiredGenerated;
    }

    if (a.state === 'conflict') {
      problems.push({ code: 'BLOCK_MODIFIED', message: `${a.reason}. Fix or remove the block in config.txt manually, then Re-check.` });
      return { ...base, kind: 'conflict', problems };
    }
    if (a.state === 'absent') {
      if (generated) {
        problems.push({
          code: 'LEFTOVER_FILE',
          message: 'A generated file exists but config.txt does not include it, so it has no effect. Connect again or disconnect to clean it up.',
        });
      }
      return { ...base, kind: enc ? 'error' : 'disconnected', problems };
    }
    // Block present.
    if (!generated) {
      problems.push({
        code: 'GENERATED_MISSING',
        message: 'config.txt includes the Deism Studio file, but the file is missing. Apply again to recreate it, or disconnect.',
      });
      return { ...base, kind: 'conflict', problems };
    }
    const genHash = sha256(generated);
    if (ls.generatedSha256 && genHash !== ls.generatedSha256) {
      problems.push({
        code: 'GENERATED_MODIFIED',
        message: 'The generated file was changed outside Deism Studio. Applying will overwrite those edits.',
      });
      return { ...base, kind: 'conflict', problems };
    }
    if (!ls.generatedSha256 && !isGeneratedContent(bin(generated))) {
      problems.push({ code: 'GENERATED_FOREIGN', message: 'The file at the Deism Studio path was not written by this app.' });
      return { ...base, kind: 'conflict', problems };
    }
    return { ...base, kind: 'connected', problems };
  }

  // ----- connect ----------------------------------------------------------

  /** Dry run: compute exactly what connecting would change. Writes nothing. */
  async previewConnect(desiredGenerated: string): Promise<{ token: string; preview: ConnectPreview }> {
    const { loc, p } = await this.requireLocation();
    const config = await this.readConfig(p, loc);
    const text = bin(config);
    const enc = detectEncodingProblem(text);
    if (enc) throw new AppError('UNSUPPORTED_ENCODING', unsupportedEncodingMessage(enc));
    const a = analyzeConfig(text);
    if (a.state === 'conflict') throw new AppError('CONFLICT', `${a.reason}. Fix it in config.txt before connecting.`);
    const generated = await this.readGenerated(p);
    const ls = await this.getLocationState(loc.configDir);
    if (generated && !isGeneratedContent(bin(generated)) && sha256(generated) !== ls.generatedSha256) {
      throw new AppError('CONFLICT', `${p.generatedFile} exists but was not written by Deism Studio. Move it away first.`);
    }
    const ins = insertBlock(text);
    const insights = inspectConfig(text);
    const desiredBuf = toBuf(desiredGenerated);
    const generatedAction = !generated ? 'create' : generated.equals(desiredBuf) ? 'unchanged' : 'update';
    const backupPlanned = ins.changed && !(await this.hasBackupFor(config));
    const pv: PendingPreview = {
      action: 'connect',
      configDir: loc.configDir,
      configHash: sha256(config),
      generatedHash: generated ? sha256(generated) : null,
      newConfig: ins.changed ? toBuf(ins.text) : null,
      generatedContent: desiredBuf,
      addedSeparator: ins.addedSeparator,
      created: Date.now(),
    };
    const token = this.newToken(pv);
    return {
      token,
      preview: {
        token,
        action: 'connect',
        configFile: p.configFile,
        generatedFile: p.generatedFile,
        configChanges: ins.changed,
        configDiff: lineDiff(text, ins.text),
        generatedContent: desiredGenerated,
        generatedAction,
        backupPlanned,
        backupDir: this.deps.backupDir,
        existingIncludes: insights.includes,
        warnings: insights.warnings,
      },
    };
  }

  /** Perform the previewed connect. Idempotent when already connected. */
  async connect(token: string, opts: { elevate?: boolean } = {}): Promise<void> {
    const { loc, p } = await this.requireLocation();
    const pv = this.takePreview(token, 'connect', loc.configDir);
    const config = await this.readConfig(p, loc);
    if (sha256(config) !== pv.configHash) {
      this.previews.delete(token);
      throw new AppError('PREVIEW_STALE', 'config.txt changed after the preview was shown. Review the change again.');
    }
    const generated = await this.readGenerated(p);
    if ((generated ? sha256(generated) : null) !== pv.generatedHash) {
      this.previews.delete(token);
      throw new AppError('PREVIEW_STALE', 'The generated file changed after the preview was shown. Review the change again.');
    }
    // Back up before the first (and any later) modification of config.txt.
    if (pv.newConfig) await this.backupConfig(config);

    const content = pv.generatedContent!;
    const plan: PlanOp[] = [{ type: 'ensureDir', target: p.ownedDir }];
    if (!generated || !generated.equals(content)) {
      plan.push({
        type: 'write',
        target: p.generatedFile,
        content,
        expect: pv.generatedHash ? { kind: 'sha256', value: pv.generatedHash } : { kind: 'absent' },
      });
    }
    // Generated file first, then the include, so APO never includes a missing file.
    if (pv.newConfig) {
      plan.push({ type: 'write', target: p.configFile, content: pv.newConfig, expect: { kind: 'sha256', value: pv.configHash } });
    }
    try {
      await this.run(plan, p, loc, opts.elevate === true);
    } catch (e) {
      // Best-effort cleanup of a file we just created if the include could not be added.
      if (!pv.generatedHash && !opts.elevate) {
        const after = await this.readConfig(p, loc).catch(() => null);
        if (after && analyzeConfig(bin(after)).state === 'absent') {
          await executePlan(this.fs, [
            { type: 'delete', target: p.generatedFile, expect: { kind: 'sha256', value: sha256(content) } },
            { type: 'removeDirIfEmpty', target: p.ownedDir },
          ], p).catch(() => undefined);
        }
      }
      throw e;
    }
    this.previews.delete(token);
    const prev = await this.getLocationState(loc.configDir);
    const nowIso = this.now().toISOString();
    await this.saveLocationState(loc.configDir, {
      addedSeparator: pv.newConfig ? pv.addedSeparator : prev.addedSeparator,
      generatedSha256: sha256(content),
      connectedAt: pv.newConfig || !prev.connectedAt ? nowIso : prev.connectedAt,
      lastAppliedAt: nowIso,
    });
  }

  // ----- apply ------------------------------------------------------------

  /**
   * Rewrite only the generated file (config.txt is untouched). Requires an
   * intact include block. Refuses to overwrite external edits unless forced.
   */
  async apply(desiredGenerated: string, opts: { force?: boolean } = {}): Promise<'written' | 'unchanged'> {
    const { loc, p } = await this.requireLocation();
    const config = await this.readConfig(p, loc);
    const a = analyzeConfig(bin(config));
    if (a.state !== 'present') {
      throw new AppError(
        a.state === 'conflict' ? 'CONFLICT' : 'NOT_CONNECTED',
        a.state === 'conflict' ? `${a.reason}.` : 'Not connected to Equalizer APO. Use Connect first.',
      );
    }
    const ls = await this.getLocationState(loc.configDir);
    const generated = await this.readGenerated(p);
    const content = toBuf(desiredGenerated);
    if (generated && generated.equals(content)) {
      if (ls.generatedSha256 !== sha256(content)) {
        await this.saveLocationState(loc.configDir, { ...ls, generatedSha256: sha256(content) });
      }
      return 'unchanged';
    }
    let expect: Expect;
    if (!generated) {
      expect = { kind: 'absent' };
    } else {
      const h = sha256(generated);
      const ours = ls.generatedSha256 ? h === ls.generatedSha256 : isGeneratedContent(bin(generated));
      if (!ours && !opts.force) {
        throw new AppError('CONFLICT', 'The generated file was edited outside Deism Studio. Choose "Overwrite" to replace it.');
      }
      expect = { kind: 'sha256', value: h };
    }
    const plan: PlanOp[] = [
      { type: 'ensureDir', target: p.ownedDir },
      { type: 'write', target: p.generatedFile, content, expect },
    ];
    await this.run(plan, p, loc, false);
    await this.saveLocationState(loc.configDir, {
      ...ls,
      generatedSha256: sha256(content),
      lastAppliedAt: this.now().toISOString(),
    });
    return 'written';
  }

  // ----- disconnect -------------------------------------------------------

  async previewDisconnect(): Promise<{ token: string; preview: ConnectPreview }> {
    const { loc, p } = await this.requireLocation();
    const config = await this.readConfig(p, loc);
    const text = bin(config);
    const a = analyzeConfig(text);
    if (a.state === 'conflict') {
      throw new AppError(
        'CONFLICT',
        `${a.reason}. Deism Studio will not guess which lines are its own - remove the block manually in Equalizer APO's Editor (backups are in the Settings page).`,
      );
    }
    const ls = await this.getLocationState(loc.configDir);
    const rem = removeBlock(text, ls.addedSeparator);
    const generated = await this.readGenerated(p);
    const pv: PendingPreview = {
      action: 'disconnect',
      configDir: loc.configDir,
      configHash: sha256(config),
      generatedHash: generated ? sha256(generated) : null,
      newConfig: rem.changed ? toBuf(rem.text) : null,
      generatedContent: null,
      addedSeparator: ls.addedSeparator,
      created: Date.now(),
    };
    const token = this.newToken(pv);
    const warnings: string[] = [];
    if (generated && ls.generatedSha256 && sha256(generated) !== ls.generatedSha256) {
      warnings.push('The generated file was edited outside the app. A copy will be saved to the backups folder before it is deleted.');
    }
    return {
      token,
      preview: {
        token,
        action: 'disconnect',
        configFile: p.configFile,
        generatedFile: p.generatedFile,
        configChanges: rem.changed,
        configDiff: lineDiff(text, rem.text),
        generatedContent: null,
        generatedAction: generated ? 'delete' : 'none',
        backupPlanned: false,
        backupDir: this.deps.backupDir,
        existingIncludes: inspectConfig(text).includes,
        warnings,
      },
    };
  }

  /** Remove only what we own: our block, our generated file, our folder if empty. */
  async disconnect(token: string, opts: { elevate?: boolean } = {}): Promise<void> {
    const { loc, p } = await this.requireLocation();
    const pv = this.takePreview(token, 'disconnect', loc.configDir);
    const config = await this.readConfig(p, loc);
    const generated = await this.readGenerated(p);
    if (sha256(config) !== pv.configHash || (generated ? sha256(generated) : null) !== pv.generatedHash) {
      this.previews.delete(token);
      throw new AppError('PREVIEW_STALE', 'Files changed after the preview was shown. Review the change again.');
    }
    const ls = await this.getLocationState(loc.configDir);
    if (generated && ls.generatedSha256 && sha256(generated) !== ls.generatedSha256) {
      await this.fs.mkdir(this.deps.backupDir, { recursive: true });
      const ts = this.now().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
      await atomicWrite(this.fs, path.join(this.deps.backupDir, `deism-studio-modified-${ts}.txt`), generated);
    }
    const plan: PlanOp[] = [];
    // Remove the include first so APO never references a missing file.
    if (pv.newConfig) {
      plan.push({ type: 'write', target: p.configFile, content: pv.newConfig, expect: { kind: 'sha256', value: pv.configHash } });
    }
    if (generated) plan.push({ type: 'delete', target: p.generatedFile, expect: { kind: 'sha256', value: pv.generatedHash! } });
    plan.push({ type: 'removeDirIfEmpty', target: p.ownedDir });
    await this.run(plan, p, loc, opts.elevate === true);
    this.previews.delete(token);
    await this.saveLocationState(loc.configDir, null);
  }
}
