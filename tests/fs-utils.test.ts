import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  isPlainObject,
  isSafeRecordKey,
  readJsonObject,
  writeFileAtomic,
  writeJsonAtomic,
} from '../src/core/fs-utils.js';

describe('fs-utils', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-fsutils-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('isPlainObject accepts plain and null-prototype objects only', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);

    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(undefined)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(/regex/)).toBe(false);
    expect(isPlainObject('str')).toBe(false);
    expect(isPlainObject(42)).toBe(false);
  });

  it('isSafeRecordKey rejects prototype pollution keys', () => {
    expect(isSafeRecordKey('__proto__')).toBe(false);
    expect(isSafeRecordKey('constructor')).toBe(false);
    expect(isSafeRecordKey('prototype')).toBe(false);

    expect(isSafeRecordKey('mcp-playwright')).toBe(true);
    expect(isSafeRecordKey('ANTHROPIC_BASE_URL')).toBe(true);
  });

  it('readJsonObject handles missing, corrupted, non-object, and valid files', async () => {
    const missing = await readJsonObject(path.join(tempDir, 'missing.json'));
    expect(missing).toEqual({ exists: false, data: {} });

    const corruptPath = path.join(tempDir, 'corrupt.json');
    await fs.writeFile(corruptPath, '{bad json');
    const corrupt = await readJsonObject(corruptPath, 'settings');
    expect(corrupt.exists).toBe(true);
    expect('ok' in corrupt && corrupt.ok).toBe(false);

    const arrayPath = path.join(tempDir, 'array.json');
    await fs.writeFile(arrayPath, '[]');
    const arr = await readJsonObject(arrayPath, 'settings');
    expect(arr.exists).toBe(true);
    expect('ok' in arr && arr.ok).toBe(false);

    const validPath = path.join(tempDir, 'valid.json');
    await fs.writeFile(validPath, '{"ok":true}');
    const valid = await readJsonObject(validPath);
    expect(valid).toEqual({ exists: true, ok: true, data: { ok: true } });
  });

  it('writeFileAtomic preserves existing file mode and honors explicit mode', async () => {
    const target = path.join(tempDir, 'secret.json');
    await fs.writeFile(target, '{"v":1}', { mode: 0o600 });
    await fs.chmod(target, 0o600);

    await writeJsonAtomic(target, { v: 2 });
    if (process.platform !== 'win32') {
      expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await fs.readFile(target, 'utf8'))).toEqual({ v: 2 });

    const freshTarget = path.join(tempDir, 'fresh.json');
    await writeJsonAtomic(freshTarget, { fresh: true }, { mode: 0o600 });
    if (process.platform !== 'win32') {
      expect((await fs.stat(freshTarget)).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await fs.readFile(freshTarget, 'utf8'))).toEqual({ fresh: true });
  });

  it('writeFileAtomic falls back to copy + unlink on EXDEV and cleans up temp file', async () => {
    const target = path.join(tempDir, 'exdev.txt');
    const exdevError = Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' });
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(exdevError);

    await writeFileAtomic(target, 'cross-device-content', { mode: 0o600 });
    expect(await fs.readFile(target, 'utf8')).toBe('cross-device-content');
    if (process.platform !== 'win32') {
      expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
    }

    const files = await fs.readdir(tempDir);
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('writeFileAtomic cleans up temp file on non-EXDEV rename error', async () => {
    const target = path.join(tempDir, 'fail.txt');
    const permError = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(permError);

    await expect(writeFileAtomic(target, 'nope')).rejects.toThrow('EACCES');
    const files = await fs.readdir(tempDir);
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
