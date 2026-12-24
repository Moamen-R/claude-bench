import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

import { isPlainObject, writeFileAtomic, writeJsonAtomic } from './fs-utils.js';

export interface BackupRecord {
  id: string;
  originalPath: string;
  backupPath: string;
  timestamp: string;
  hash: string;
}

export interface BackupSnapshot {
  id: string;
  timestamp: string;
  records: BackupRecord[];
}

function isValidSnapshot(value: unknown): value is BackupSnapshot {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    typeof value.timestamp === 'string' &&
    Array.isArray(value.records)
  );
}

export class BackupManager {
  private readonly baseDir: string;

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir || path.join(os.homedir(), '.claude-bench', 'backups');
  }

  async createBackup(targetFilePath: string): Promise<BackupRecord | null> {
    try {
      await fs.access(targetFilePath);
    } catch {
      return null;
    }

    const content = await fs.readFile(targetFilePath);
    const hash = crypto.createHash('sha256').update(content).digest('hex');

    const now = new Date();
    const isoTimestamp = now.toISOString();
    const safeTimestamp = isoTimestamp.replace(/[:.]/g, '-');
    // Unique suffix prevents collisions when backing up files rapidly or with identical basenames.
    const uniqueSuffix = crypto.randomUUID().slice(0, 8);
    const snapshotId = `snapshot-${safeTimestamp}-${uniqueSuffix}`;
    const snapshotDir = path.join(this.baseDir, snapshotId);

    const fileName = path.basename(targetFilePath);
    const backupFilePath = path.join(snapshotDir, fileName);

    await writeFileAtomic(backupFilePath, content);

    const record: BackupRecord = {
      id: snapshotId,
      originalPath: path.resolve(targetFilePath),
      backupPath: backupFilePath,
      timestamp: isoTimestamp,
      hash,
    };

    const snapshot: BackupSnapshot = {
      id: snapshotId,
      timestamp: isoTimestamp,
      records: [record],
    };

    await writeJsonAtomic(path.join(snapshotDir, 'manifest.json'), snapshot);

    return record;
  }

  async listSnapshots(): Promise<BackupSnapshot[]> {
    try {
      const entries = await fs.readdir(this.baseDir, { withFileTypes: true });
      const snapshots: BackupSnapshot[] = [];

      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('snapshot-')) {
          continue;
        }
        const manifestPath = path.join(this.baseDir, entry.name, 'manifest.json');
        try {
          const content = await fs.readFile(manifestPath, 'utf8');
          const parsed: unknown = JSON.parse(content);
          if (isValidSnapshot(parsed)) {
            snapshots.push(parsed);
          }
        } catch {
          // ignore corrupted or incomplete snapshot
        }
      }

      return snapshots.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    } catch {
      return [];
    }
  }

  async rollbackLatest(): Promise<string[]> {
    const snapshots = await this.listSnapshots();
    if (snapshots.length === 0) {
      throw new Error('No backup snapshots available for rollback.');
    }

    const latest = snapshots[0];
    const staged: Array<{ originalPath: string; content: Buffer }> = [];

    for (const record of latest.records) {
      const content = await fs.readFile(record.backupPath);
      if (record.hash) {
        const actualHash = crypto.createHash('sha256').update(content).digest('hex');
        if (actualHash !== record.hash) {
          throw new Error(`Backup integrity check failed for ${record.backupPath}.`);
        }
      }
      staged.push({ originalPath: record.originalPath, content });
    }

    const restoredPaths: string[] = [];
    for (const entry of staged) {
      await writeFileAtomic(entry.originalPath, entry.content);
      restoredPaths.push(entry.originalPath);
    }

    return restoredPaths;
  }
}
