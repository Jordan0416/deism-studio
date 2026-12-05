export type ErrorCode =
  | 'NOT_INSTALLED'
  | 'CONFIG_MISSING'
  | 'PERMISSION_DENIED'
  | 'CONFLICT'
  | 'PREVIEW_STALE'
  | 'UNSUPPORTED_ENCODING'
  | 'FILE_BUSY'
  | 'ELEVATION_CANCELLED'
  | 'ELEVATION_FAILED'
  | 'NOT_CONNECTED'
  | 'VALIDATION'
  | 'IO_ERROR'
  | 'INVALID_DESTINATION';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly canElevate: boolean;
  constructor(code: ErrorCode, message: string, opts: { canElevate?: boolean; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.canElevate = opts.canElevate ?? false;
  }
}

export function errnoCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

/** Translate a Node filesystem error into a user-facing AppError. */
export function mapFsError(e: unknown, file: string, canElevate: boolean): AppError {
  if (e instanceof AppError) return e;
  const code = errnoCode(e);
  if (code === 'EACCES' || code === 'EPERM') {
    return new AppError(
      'PERMISSION_DENIED',
      `Windows denied write access to ${file}. ${
        canElevate ? 'You can retry with administrator permission for this one operation.' : ''
      }`.trim(),
      { canElevate, cause: e },
    );
  }
  if (code === 'EBUSY') {
    return new AppError('FILE_BUSY', `${file} is locked by another program. Close Equalizer APO's Editor and try again.`, {
      cause: e,
    });
  }
  if (code === 'ENOENT') {
    return new AppError('CONFIG_MISSING', `${file} was not found.`, { cause: e });
  }
  const msg = e instanceof Error ? e.message : String(e);
  return new AppError('IO_ERROR', `File operation failed for ${file}: ${msg}`, { cause: e });
}
