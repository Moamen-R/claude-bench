import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { OmniRouteInstaller } from '../src/installers/omniroute-installer.js';

describe('OmniRouteInstaller', () => {
  let tempBaseDir: string;
  let settingsFile: string;

  beforeEach(async () => {
    tempBaseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-omniroute-'));
    settingsFile = path.join(tempBaseDir, 'settings.json');
    // Seed initial settings
    await fs.writeFile(
      settingsFile,
      JSON.stringify(
        {
          permissions: { allow: ['read'] },
          env: { EXISTING_KEY: 'keep-me' },
        },
        null,
        2
      )
    );
  });

  afterEach(async () => {
    await fs.rm(tempBaseDir, { recursive: true, force: true });
  });

  it('generates dry-run commands for OmniRoute setup without mutating filesystem', async () => {
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.setup({
      port: 4000,
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.commandsExecuted).toContain('npm install -g omniroute');
    expect(result.commandsExecuted.some((cmd) => cmd.includes('diegosouzapw/OmniRoute'))).toBe(true);
    expect(result.commandsExecuted.some((cmd) => cmd.includes('mayankjain1815-commits/OmniRoute'))).toBe(true);

    // Verify settings was NOT modified in dry-run
    const content = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    expect(content.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('merges ANTHROPIC_BASE_URL into settings.json without overwriting existing keys', async () => {
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.configureGatewayRoute('omniroute', 4000, false);

    expect(result.success).toBe(true);
    expect(result.gateway).toBe('omniroute');

    const content = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    expect(content.permissions).toEqual({ allow: ['read'] });
    expect(content.env.EXISTING_KEY).toBe('keep-me');
    expect(content.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4000');
  });

  it('removes ANTHROPIC_BASE_URL when switching back to official mode', async () => {
    const installer = new OmniRouteInstaller(settingsFile);
    // Set to omniroute first
    await installer.configureGatewayRoute('omniroute', 4000, false);
    // Switch to official
    const result = await installer.configureGatewayRoute('official', undefined, false);

    expect(result.success).toBe(true);
    expect(result.gateway).toBe('official');

    const content = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
    expect(content.env.EXISTING_KEY).toBe('keep-me');
    expect(content.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('rejects invalid ports gracefully', async () => {
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.setup({ port: 0, dryRun: true });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Invalid port');
  });

  it('returns failure on malformed settings JSON without destroying file', async () => {
    await fs.writeFile(settingsFile, '{ broken json');
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(result.success).toBe(false);
    expect(result.error).toContain('Failed to parse existing settings JSON');
    expect(await fs.readFile(settingsFile, 'utf8')).toBe('{ broken json');
  });

  it('creates an atomic backup before mutating settings.json', async () => {
    const { BackupManager } = await import('../src/core/backup-manager.js');
    const backupDir = path.join(tempBaseDir, 'backups');
    const backupManager = new BackupManager(backupDir);
    const installer = new OmniRouteInstaller(settingsFile, backupManager);

    const result = await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(result.success).toBe(true);
    const snapshots = await backupManager.listSnapshots();
    expect(snapshots).toHaveLength(1);
  });

  it('rejects non-object settings.env without wiping it', async () => {
    await fs.writeFile(settingsFile, JSON.stringify({ env: ['bad'] }), 'utf8');
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(result.success).toBe(false);
    expect(result.error).toContain('expected "env" to be an object');
    expect(JSON.parse(await fs.readFile(settingsFile, 'utf8')).env).toEqual(['bad']);
  });

  it('skips creating or writing settings.json for official mode no-op and duplicate route', async () => {
    const { BackupManager } = await import('../src/core/backup-manager.js');
    const backupManager = new BackupManager(path.join(tempBaseDir, 'backups'));
    const missingSettings = path.join(tempBaseDir, 'missing-settings.json');
    const installerMissing = new OmniRouteInstaller(missingSettings, backupManager);

    const noopMissing = await installerMissing.configureGatewayRoute('official', undefined, false);
    expect(noopMissing.success).toBe(true);
    expect(noopMissing.changed).toBe(false);
    await expect(fs.access(missingSettings)).rejects.toThrow();

    const installer = new OmniRouteInstaller(settingsFile, backupManager);
    const noopExisting = await installer.configureGatewayRoute('official', undefined, false);
    expect(noopExisting.success).toBe(true);
    expect(noopExisting.changed).toBe(false);
    expect(await backupManager.listSnapshots()).toHaveLength(0);

    await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(await backupManager.listSnapshots()).toHaveLength(1);
    const repeat = await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(repeat.success).toBe(true);
    expect(repeat.changed).toBe(false);
    expect(await backupManager.listSnapshots()).toHaveLength(1);
  });

  it('writes settings.json with mode 0o600 on POSIX', async () => {
    const installer = new OmniRouteInstaller(settingsFile);
    const result = await installer.configureGatewayRoute('omniroute', 4000, false);
    expect(result.success).toBe(true);
    if (process.platform !== 'win32') {
      const stat = await fs.stat(settingsFile);
      expect(stat.mode & 0o777).toBe(0o600);
    }
  });
});
