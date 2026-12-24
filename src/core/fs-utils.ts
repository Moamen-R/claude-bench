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
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
 */
export async function writeFileAtomic(
  targetPath: string,
  content: string | Uint8Array,
  encoding?: BufferEncoding
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${suffix}.tmp`);

  try {
    if (typeof content === 'string') {
      await fs.writeFile(tempPath, content, encoding ?? 'utf8');
    } else {
      await fs.writeFile(tempPath, content);
    }
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function writeJsonAtomic(targetPath: string, data: unknown): Promise<void> {
  await writeFileAtomic(targetPath, JSON.stringify(data, null, 2), 'utf8');
}
