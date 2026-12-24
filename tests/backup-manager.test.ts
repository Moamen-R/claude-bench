import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { BackupManager } from '../src/core/backup-manager.js';

describe('BackupManager', () => {
  let tempBaseDir: string;
  let tempTargetFile: string;
  let backupDir: string;

  beforeEach(async () => {
    tempBaseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-test-'));
    tempTargetFile = path.join(tempBaseDir, 'settings.json');
    backupDir = path.join(tempBaseDir, 'backups');
    await fs.writeFile(tempTargetFile, JSON.stringify({ mcpServers: { oldServer: {} } }, null, 2));
  });

  afterEach(async () => {
    await fs.rm(tempBaseDir, { recursive: true, force: true });
  });

  it('creates a timestamped backup of an existing file', async () => {
    const manager = new BackupManager(backupDir);
    const backupRecord = await manager.createBackup(tempTargetFile);

    expect(backupRecord).not.toBeNull();
    expect(backupRecord?.originalPath).toBe(tempTargetFile);
    expect(await fs.stat(backupRecord!.backupPath)).toBeDefined();

    const backedUpContent = await fs.readFile(backupRecord!.backupPath, 'utf8');
    expect(JSON.parse(backedUpContent)).toEqual({ mcpServers: { oldServer: {} } });
  });

  it('returns null when backing up a non-existent file', async () => {
    const manager = new BackupManager(backupDir);
    const nonExistent = path.join(tempBaseDir, 'does-not-exist.json');
    const backupRecord = await manager.createBackup(nonExistent);

    expect(backupRecord).toBeNull();
  });

  it('rolls back to previous backup successfully', async () => {
    const manager = new BackupManager(backupDir);
    await manager.createBackup(tempTargetFile);

    // Mutate the target file
    await fs.writeFile(tempTargetFile, JSON.stringify({ mcpServers: { corrupted: true } }, null, 2));

    // Perform rollback
    const restored = await manager.rollbackLatest();
    expect(restored).toContain(tempTargetFile);

    // Verify restored content
    const restoredContent = await fs.readFile(tempTargetFile, 'utf8');
    expect(JSON.parse(restoredContent)).toEqual({ mcpServers: { oldServer: {} } });
  });

  it('creates unique snapshots even when backing up files concurrently', async () => {
    const otherDir = path.join(tempBaseDir, 'other');
    await fs.mkdir(otherDir, { recursive: true });
    const sameBasenameFile = path.join(otherDir, 'settings.json');
    await fs.writeFile(sameBasenameFile, JSON.stringify({ source: 'other' }, null, 2));

    const manager = new BackupManager(backupDir);
    const [first, second] = await Promise.all([
      manager.createBackup(tempTargetFile),
      manager.createBackup(sameBasenameFile),
    ]);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first!.id).not.toBe(second!.id);
    expect(first!.backupPath).not.toBe(second!.backupPath);
    expect(JSON.parse(await fs.readFile(second!.backupPath, 'utf8'))).toEqual({ source: 'other' });
  });

  it('rejects rollback when backup file fails integrity check', async () => {
    const manager = new BackupManager(backupDir);
    const record = await manager.createBackup(tempTargetFile);
    expect(record).not.toBeNull();

    // Tamper with the stored backup payload
    await fs.writeFile(record!.backupPath, '{"tampered":true}', 'utf8');
    await expect(manager.rollbackLatest()).rejects.toThrow('Backup integrity check failed');
  });

  it.skipIf(process.platform === 'win32')(
    'stores backup dirs as 0700, backup/manifest files as 0600, and restores original mode',
    async () => {
      await fs.chmod(tempTargetFile, 0o600);
      const manager = new BackupManager(backupDir);
      const record = await manager.createBackup(tempTargetFile);
      expect(record).not.toBeNull();

      const snapshotDir = path.dirname(record!.backupPath);
      expect((await fs.stat(backupDir)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(snapshotDir)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(record!.backupPath)).mode & 0o777).toBe(0o600);
      expect((await fs.stat(path.join(snapshotDir, 'manifest.json'))).mode & 0o777).toBe(0o600);

      await fs.writeFile(tempTargetFile, '{"mutated":true}');
      await fs.chmod(tempTargetFile, 0o644);
      await manager.rollbackLatest();
      expect((await fs.stat(tempTargetFile)).mode & 0o777).toBe(0o600);
    }
  );

  it('groups multiple files into a single snapshot via beginSnapshot() and handles duplicate basenames', async () => {
    const dirA = path.join(tempBaseDir, 'a');
    const dirB = path.join(tempBaseDir, 'b');
    await fs.mkdir(dirA, { recursive: true });
    await fs.mkdir(dirB, { recursive: true });
    const fileA = path.join(dirA, 'CLAUDE.md');
    const fileB = path.join(dirB, 'CLAUDE.md');
    await fs.writeFile(fileA, '# Original A');
    await fs.writeFile(fileB, '# Original B');

    const manager = new BackupManager(backupDir);
    const session = manager.beginSnapshot();
    const recA = await session.add(fileA);
    const recB = await session.add(fileB);
    // Re-adding the same file in one session preserves the original pre-session backup.
    await fs.writeFile(fileA, '# Intermediate A');
    const recAAgain = await session.add(fileA);

    expect(recA?.id).toBe(session.id);
    expect(recB?.id).toBe(session.id);
    expect(recA?.backupPath).not.toBe(recB?.backupPath);
    expect(recAAgain?.backupPath).toBe(recA?.backupPath);

    await fs.writeFile(fileA, '# Mutated A');
    await fs.writeFile(fileB, '# Mutated B');

    const preview = await manager.rollbackSnapshot(session.id, { dryRun: true });
    expect(preview).toEqual([fileA, fileB]);
    expect(await fs.readFile(fileA, 'utf8')).toBe('# Mutated A');

    const restored = await manager.rollbackLatest();
    expect(restored).toEqual([fileA, fileB]);
    expect(await fs.readFile(fileA, 'utf8')).toBe('# Original A');
    expect(await fs.readFile(fileB, 'utf8')).toBe('# Original B');
  });

  it('reverts already-restored records if a later record fails during rollbackSnapshot', async () => {
    const manager = new BackupManager(backupDir);
    const file1 = path.join(tempBaseDir, 'first.txt');
    const file2 = path.join(tempBaseDir, 'second.txt');
    await fs.writeFile(file1, 'ORIGINAL_1');
    await fs.writeFile(file2, 'ORIGINAL_2');

    const session = manager.beginSnapshot();
    await session.add(file1);
    await session.add(file2);

    await fs.writeFile(file1, 'DIRTY_1');
    // Replace second target with a directory so writeFileAtomic throws EISDIR
    await fs.rm(file2);
    await fs.mkdir(file2);

    await expect(manager.rollbackSnapshot(session.id)).rejects.toThrow();
    expect(await fs.readFile(file1, 'utf8')).toBe('DIRTY_1');
  });

  it('rejects manifest traversal, missing hashes, symlinked backups, and invalid snapshot IDs', async () => {
    const manager = new BackupManager(backupDir);
    await expect(manager.rollbackSnapshot('../evil')).rejects.toThrow('Invalid snapshot ID');

    const outsideSecret = path.join(tempBaseDir, 'outside.txt');
    await fs.writeFile(outsideSecret, 'TOP_SECRET');
    const badSnapId = 'snapshot-2026-01-01T00-00-00-000Z-deadbeef';
    const badSnapDir = path.join(backupDir, badSnapId);
    await fs.mkdir(badSnapDir, { recursive: true });
    await fs.writeFile(
      path.join(badSnapDir, 'manifest.json'),
      JSON.stringify({
        id: badSnapId,
        timestamp: '2026-01-01T00:00:00.000Z',
        records: [
          {
            id: badSnapId,
            originalPath: tempTargetFile,
            backupPath: outsideSecret,
            timestamp: '2026-01-01T00:00:00.000Z',
            hash: '0'.repeat(64),
          },
        ],
      })
    );

    await expect(manager.rollbackSnapshot(badSnapId)).rejects.toThrow(
      'Backup path escapes snapshot directory'
    );

    // Empty hash manifest should be rejected by Zod schema
    const emptyHashId = 'snapshot-2026-01-01T00-00-00-000Z-bad00000';
    const emptyHashDir = path.join(backupDir, emptyHashId);
    await fs.mkdir(emptyHashDir, { recursive: true });
    await fs.writeFile(path.join(emptyHashDir, 'settings.json'), '{}');
    await fs.writeFile(
      path.join(emptyHashDir, 'manifest.json'),
      JSON.stringify({
        id: emptyHashId,
        timestamp: '2026-01-01T00:00:00.000Z',
        records: [
          {
            id: emptyHashId,
            originalPath: tempTargetFile,
            backupPath: path.join(emptyHashDir, 'settings.json'),
            timestamp: '2026-01-01T00:00:00.000Z',
            hash: '',
          },
        ],
      })
    );

    await expect(manager.rollbackSnapshot(emptyHashId)).rejects.toThrow('invalid manifest');

    // Symlinked backup payload inside snapshot dir must be rejected
    const symSnap = await manager.createBackup(tempTargetFile);
    await fs.rm(symSnap!.backupPath);
    await fs.symlink(outsideSecret, symSnap!.backupPath);
    await expect(manager.rollbackSnapshot(symSnap!.id)).rejects.toThrow('not a regular file');
  });

  it('prunes old snapshots while never deleting the newest snapshot', async () => {
    const manager = new BackupManager(backupDir);
    for (let i = 0; i < 5; i++) {
      await manager.createBackup(tempTargetFile);
    }

    const removed = await manager.pruneSnapshots(2);
    expect(removed).toBe(3);
    expect((await manager.listSnapshots()).length).toBe(2);

    const removedToMin = await manager.pruneSnapshots(0);
    expect(removedToMin).toBe(1);
    expect((await manager.listSnapshots()).length).toBe(1);
  });
});
