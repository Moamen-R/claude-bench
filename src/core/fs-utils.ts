import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

export function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const DANGEROUS_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeRecordKey(key: string): boolean {
  return !DANGEROUS_RECORD_KEYS.has(key);
}

export interface WriteFileOptions {
  mode?: number;
  preserveMode?: boolean;
  encoding?: BufferEncoding;
}

export type JsonReadResult =
  | { exists: false; data: Record<string, unknown> }
  | { exists: true; ok: true; data: Record<string, unknown> }
  | { exists: true; ok: false; error: string };

/**
 * Reads a JSON file and validates that its root value is a plain object.
 * Missing files (ENOENT) are reported cleanly without throwing; malformed JSON
 * or non-object payloads return an explicit error so callers never silently
 * overwrite corrupted user configuration files.
 */
export async function readJsonObject(filePath: string, label = 'JSON'): Promise<JsonReadResult> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === 'ENOENT') {
      return { exists: false, data: {} };
    }
    return {
      exists: true,
      ok: false,
      error: `Failed to read ${label} at ${filePath}: ${formatErrorMessage(err)}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    return {
      exists: true,
      ok: false,
      error: `Failed to parse existing ${label} at ${filePath}: ${formatErrorMessage(err)}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      exists: true,
      ok: false,
      error: `Invalid ${label} shape at ${filePath}: expected an object`,
    };
  }

  return { exists: true, ok: true, data: parsed };
}

/**
 * Writes content atomically by staging to a sibling temp file and renaming into place.
 * Preserves the target file's existing permissions unless an explicit mode is provided,
 * and falls back to copy + unlink when rename crosses filesystems (EXDEV).
 */
export async function writeFileAtomic(
  targetPath: string,
  content: string | Uint8Array,
  encodingOrOptions?: BufferEncoding | WriteFileOptions
): Promise<void> {
  const opts: WriteFileOptions =
    typeof encodingOrOptions === 'string'
      ? { encoding: encodingOrOptions }
      : (encodingOrOptions ?? {});
  const encoding = opts.encoding ?? 'utf8';
  const preserveMode = opts.preserveMode !== false;

  let resolvedMode: number | undefined = opts.mode;
  if (resolvedMode === undefined && preserveMode) {
    try {
      const stat = await fs.stat(targetPath);
      resolvedMode = stat.mode & 0o777;
    } catch {
      // Target file does not exist yet or cannot be stat'd; use default umask.
    }
  }

  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${suffix}.tmp`);

  try {
    if (typeof content === 'string') {
      await fs.writeFile(
        tempPath,
        content,
        resolvedMode !== undefined ? { encoding, mode: resolvedMode } : { encoding }
      );
    } else {
      await fs.writeFile(tempPath, content, resolvedMode !== undefined ? { mode: resolvedMode } : undefined);
    }

    if (resolvedMode !== undefined) {
      await fs.chmod(tempPath, resolvedMode).catch(() => undefined);
    }

    try {
      await fs.rename(tempPath, targetPath);
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'EXDEV') {
        await fs.copyFile(tempPath, targetPath);
        if (resolvedMode !== undefined) {
          await fs.chmod(targetPath, resolvedMode).catch(() => undefined);
        }
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
        return;
      }
      throw err;
    }
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function writeJsonAtomic(
  targetPath: string,
  data: unknown,
  options?: Omit<WriteFileOptions, 'encoding'>
): Promise<void> {
  await writeFileAtomic(targetPath, JSON.stringify(data, null, 2), {
    ...options,
    encoding: 'utf8',
  });
}
