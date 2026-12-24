import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { z } from 'zod';

import { writeFileAtomic, writeJsonAtomic } from './fs-utils.js';

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const SNAPSHOT_ID_REGEX = /^snapshot-[A-Za-z0-9-]+$/;
const DEFAULT_KEEP_SNAPSHOTS = 30;
const SECURE_DIR_MODE = 0o700;
const SECURE_FILE_MODE = 0o600;

export const BackupRecordSchema = z.object({
  id: z.string().min(1),
  originalPath: z.string().min(1),
  backupPath: z.string().min(1),
  timestamp: z.string().min(1),
  hash: z.string().regex(SHA256_HEX_REGEX),
  mode: z.number().int().min(0).max(0o777).optional(),
});
export type BackupRecord = z.infer<typeof BackupRecordSchema>;

export const BackupSnapshotSchema = z.object({
  id: z.string().regex(SNAPSHOT_ID_REGEX),
  timestamp: z.string().min(1),
  records: z.array(BackupRecordSchema),
});
export type BackupSnapshot = z.infer<typeof BackupSnapshotSchema>;

export interface BackupSession {
  readonly id: string;
  add(targetFilePath: string): Promise<BackupRecord | null>;
}

export interface RollbackOptions {
  file?: string;
  dryRun?: boolean;
}

function isContainedIn(candidatePath: string, parentDir: string): boolean {
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate.startsWith(resolvedParent + path.sep);
}

function isValidSnapshotId(snapshotId: string): boolean {
  return SNAPSHOT_ID_REGEX.test(snapshotId);
}

async function ensureSecureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true, mode: SECURE_DIR_MODE });
  await fs.chmod(dirPath, SECURE_DIR_MODE).catch(() => undefined);
}

interface PreRollbackState {
  existed: boolean;
  wasSymlink: boolean;
  symlinkTarget?: string;
  content?: Buffer;
  mode?: number;
}

interface StagedRestore {
  originalPath: string;
  content: Buffer;
  restoreMode: number;
  previous: PreRollbackState;
}

export class BackupManager {
  private readonly baseDir: string;

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir || path.join(os.homedir(), '.claude-bench', 'backups');
  }

  beginSnapshot(): BackupSession {
    const now = new Date();
    const isoTimestamp = now.toISOString();
    const safeTimestamp = isoTimestamp.replace(/[:.]/g, '-');
    // Unique suffix prevents collisions when backing up files rapidly or with identical basenames.
    const uniqueSuffix = crypto.randomUUID().slice(0, 8);
    const snapshotId = `snapshot-${safeTimestamp}-${uniqueSuffix}`;
    const snapshotDir = path.join(this.baseDir, snapshotId);

    const records: BackupRecord[] = [];
    const byOriginalPath = new Map<string, BackupRecord>();
    const usedBackupNames = new Set<string>();
    let queue: Promise<unknown> = Promise.resolve();

    const addImpl = async (targetFilePath: string): Promise<BackupRecord | null> => {
      const resolvedOriginal = path.resolve(targetFilePath);
      const existingRecord = byOriginalPath.get(resolvedOriginal);
      if (existingRecord) {
        return existingRecord;
      }

      let stat;
      try {
        stat = await fs.stat(resolvedOriginal);
      } catch {
        return null;
      }

      const mode = stat.mode & 0o777;
      const content = await fs.readFile(resolvedOriginal);
      const hash = crypto.createHash('sha256').update(content).digest('hex');

      await ensureSecureDir(this.baseDir);
      await ensureSecureDir(snapshotDir);

      const baseName = path.basename(resolvedOriginal);
      let backupFileName = baseName;
      if (usedBackupNames.has(backupFileName)) {
        const pathHash = crypto.createHash('sha256').update(resolvedOriginal).digest('hex').slice(0, 8);
        backupFileName = `${pathHash}-${baseName}`;
      }
      usedBackupNames.add(backupFileName);

      const backupFilePath = path.join(snapshotDir, backupFileName);
      await writeFileAtomic(backupFilePath, content, { mode: SECURE_FILE_MODE, preserveMode: false });

      const record: BackupRecord = {
        id: snapshotId,
        originalPath: resolvedOriginal,
        backupPath: backupFilePath,
        timestamp: isoTimestamp,
        hash,
        mode,
      };

      records.push(record);
      byOriginalPath.set(resolvedOriginal, record);

      const snapshot: BackupSnapshot = {
        id: snapshotId,
        timestamp: isoTimestamp,
        records: [...records],
      };

      await writeJsonAtomic(path.join(snapshotDir, 'manifest.json'), snapshot, {
        mode: SECURE_FILE_MODE,
        preserveMode: false,
      });

      await this.pruneSnapshots(DEFAULT_KEEP_SNAPSHOTS, snapshotId);

      return record;
    };

    return {
      id: snapshotId,
      add(targetFilePath: string): Promise<BackupRecord | null> {
        const run = queue.then(() => addImpl(targetFilePath));
        queue = run.catch(() => undefined);
        return run;
      },
    };
  }

  async createBackup(targetFilePath: string): Promise<BackupRecord | null> {
    return this.beginSnapshot().add(targetFilePath);
  }

  async listSnapshots(): Promise<BackupSnapshot[]> {
    try {
      const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
      const snapshots: BackupSnapshot[] = [];

      for (const entry of entries) {
        if (!entry.isDirectory() || !isValidSnapshotId(entry.name)) {
          continue;
        }
        const manifestPath = path.join(this.baseDir, entry.name, 'manifest.json');
        try {
          const content = await fs.readFile(manifestPath, 'utf8');
          const parsed: unknown = JSON.parse(content);
          const validated = BackupSnapshotSchema.safeParse(parsed);
          if (validated.success && validated.data.id === entry.name) {
            snapshots.push(validated.data);
          }
        } catch {
          // ignore corrupted or incomplete snapshot
        }
      }

      return snapshots.sort(
        (a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id)
      );
    } catch {
      return [];
    }
  }

  async pruneSnapshots(keepCount = DEFAULT_KEEP_SNAPSHOTS, protectedId?: string): Promise<number> {
    const effectiveKeep = Math.max(1, Math.floor(keepCount));
    const snapshots = await this.listSnapshots();
    if (snapshots.length <= effectiveKeep) {
      return 0;
    }

    let deleted = 0;
    const candidates = snapshots.slice(effectiveKeep);
    for (const snapshot of candidates) {
      if (snapshot.id === protectedId || !isValidSnapshotId(snapshot.id)) {
        continue;
      }
      const snapshotDir = path.join(this.baseDir, snapshot.id);
      if (!isContainedIn(snapshotDir, this.baseDir)) {
        continue;
      }
      try {
        await fs.rm(snapshotDir, { recursive: true, force: true });
        deleted++;
      } catch {
        // ignore deletion failure for individual stale snapshots
      }
    }
    return deleted;
  }

  private async capturePreRollbackState(targetPath: string): Promise<PreRollbackState> {
    try {
      const lstat = await fs.lstat(targetPath);
      if (lstat.isSymbolicLink()) {
        return {
          existed: true,
          wasSymlink: true,
          symlinkTarget: await fs.readlink(targetPath),
        };
      }
      if (lstat.isFile()) {
        return {
          existed: true,
          wasSymlink: false,
          content: await fs.readFile(targetPath),
          mode: lstat.mode & 0o777,
        };
      }
      return { existed: true, wasSymlink: false };
    } catch {
      return { existed: false, wasSymlink: false };
    }
  }

  private async revertRestoredEntry(entry: StagedRestore): Promise<void> {
    const { originalPath, previous } = entry;
    if (!previous.existed) {
      await fs.rm(originalPath, { force: true }).catch(() => undefined);
      return;
    }
    if (previous.wasSymlink && previous.symlinkTarget !== undefined) {
      await fs.rm(originalPath, { force: true }).catch(() => undefined);
      await fs.symlink(previous.symlinkTarget, originalPath).catch(() => undefined);
      return;
    }
    if (previous.content !== undefined) {
      await writeFileAtomic(originalPath, previous.content, {
        mode: previous.mode,
        preserveMode: false,
      }).catch(() => undefined);
    }
  }

  async rollbackSnapshot(snapshotId: string, options: RollbackOptions = {}): Promise<string[]> {
    if (!isValidSnapshotId(snapshotId)) {
      throw new Error(`Invalid snapshot ID: ${snapshotId}`);
    }

    const snapshotDir = path.join(this.baseDir, snapshotId);
    if (!isContainedIn(snapshotDir, this.baseDir)) {
      throw new Error(`Snapshot path escapes backup directory: ${snapshotId}`);
    }

    const manifestPath = path.join(snapshotDir, 'manifest.json');
    let parsed: unknown;
    try {
      const raw = await fs.readFile(manifestPath, 'utf8');
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Backup snapshot "${snapshotId}" not found or manifest is corrupted.`);
    }

    const validated = BackupSnapshotSchema.safeParse(parsed);
    if (!validated.success || validated.data.id !== snapshotId) {
      throw new Error(`Backup snapshot "${snapshotId}" has an invalid manifest.`);
    }

    const snapshot = validated.data;
    const recordsToRestore = options.file
      ? snapshot.records.filter(
          (record) => path.resolve(record.originalPath) === path.resolve(options.file!)
        )
      : snapshot.records;

    if (recordsToRestore.length === 0) {
      throw new Error(
        options.file
          ? `File "${options.file}" was not found in snapshot "${snapshotId}".`
          : `Backup snapshot "${snapshotId}" contains no records.`
      );
    }

    const staged: StagedRestore[] = [];
    for (const record of recordsToRestore) {
      if (!isContainedIn(record.backupPath, snapshotDir)) {
        throw new Error(`Backup path escapes snapshot directory: ${record.backupPath}`);
      }

      const backupStat = await fs.lstat(record.backupPath);
      if (!backupStat.isFile() || backupStat.isSymbolicLink()) {
        throw new Error(`Backup file is not a regular file: ${record.backupPath}`);
      }

      const content = await fs.readFile(record.backupPath);
      const actualHash = crypto.createHash('sha256').update(content).digest('hex');
      if (actualHash !== record.hash.toLowerCase()) {
        throw new Error(`Backup integrity check failed for ${record.backupPath}.`);
      }

      const previous = await this.capturePreRollbackState(record.originalPath);
      staged.push({
        originalPath: path.resolve(record.originalPath),
        content,
        restoreMode: record.mode ?? SECURE_FILE_MODE,
        previous,
      });
    }

    if (options.dryRun) {
      return staged.map((entry) => entry.originalPath);
    }

    const applied: StagedRestore[] = [];
    try {
      for (const entry of staged) {
        await writeFileAtomic(entry.originalPath, entry.content, {
          mode: entry.restoreMode,
          preserveMode: false,
        });
        applied.push(entry);
      }
    } catch (err) {
      for (let i = applied.length - 1; i >= 0; i--) {
        await this.revertRestoredEntry(applied[i]);
      }
      throw err;
    }

    return applied.map((entry) => entry.originalPath);
  }

  async rollbackLatest(): Promise<string[]> {
    const snapshots = await this.listSnapshots();
    if (snapshots.length === 0) {
      throw new Error('No backup snapshots available for rollback.');
    }

    return this.rollbackSnapshot(snapshots[0].id);
  }
}
