import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { MCPConfigMerger } from '../src/installers/mcp-merger.js';
import { BackupManager } from '../src/core/backup-manager.js';
import type { MCPServerConfig } from '../src/core/schema.js';

describe('MCPConfigMerger', () => {
  let tempBaseDir: string;
  let targetConfigFile: string;
  let backupDir: string;
  let backupManager: BackupManager;

  beforeEach(async () => {
    tempBaseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-mcp-'));
    targetConfigFile = path.join(tempBaseDir, 'settings.json');
    backupDir = path.join(tempBaseDir, 'backups');
    backupManager = new BackupManager(backupDir);

    // Seed existing config with prior user servers and settings
    await fs.writeFile(
      targetConfigFile,
      JSON.stringify(
        {
          permissions: { allow: ['bash'] },
          mcpServers: {
            existingServer: {
              command: 'node',
              args: ['existing.js'],
            },
          },
        },
        null,
        2
      )
    );
  });

  afterEach(async () => {
    await fs.rm(tempBaseDir, { recursive: true, force: true });
  });

  it('performs lossless deep merge of new MCP servers into target config', async () => {
    const merger = new MCPConfigMerger(backupManager);
    const newServers: Record<string, MCPServerConfig> = {
      playwright: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-playwright'],
      },
    };

    const result = await merger.mergeServers(targetConfigFile, newServers, { dryRun: false });

    expect(result.success).toBe(true);
    expect(result.serversAdded).toContain('playwright');

    const updated = JSON.parse(await fs.readFile(targetConfigFile, 'utf8'));
    // Preserves existing permissions
    expect(updated.permissions).toEqual({ allow: ['bash'] });
    // Preserves existing server
    expect(updated.mcpServers.existingServer).toBeDefined();
    // Adds new server
    expect(updated.mcpServers.playwright).toEqual({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-playwright'],
    });

    // Check backup was created
    const snapshots = await backupManager.listSnapshots();
    expect(snapshots.length).toBeGreaterThan(0);
  });

  it('dry-run reports changes without touching filesystem or creating backup', async () => {
    const merger = new MCPConfigMerger(backupManager);
    const newServers: Record<string, MCPServerConfig> = {
      postgres: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-postgres'],
      },
    };

    const result = await merger.mergeServers(targetConfigFile, newServers, { dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.serversAdded).toContain('postgres');

    const content = JSON.parse(await fs.readFile(targetConfigFile, 'utf8'));
    expect(content.mcpServers.postgres).toBeUndefined();

    const snapshots = await backupManager.listSnapshots();
    expect(snapshots.length).toBe(0);
  });

  it('refuses to overwrite malformed JSON and creates no backup', async () => {
    await fs.writeFile(targetConfigFile, '{ invalid json', 'utf8');
    const merger = new MCPConfigMerger(backupManager);
    const result = await merger.mergeServers(targetConfigFile, {
      postgres: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres'] },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Failed to parse existing MCP config JSON');
    expect(await fs.readFile(targetConfigFile, 'utf8')).toBe('{ invalid json');
    expect(await backupManager.listSnapshots()).toHaveLength(0);
  });

  it('rejects prototype-pollution server and env keys', async () => {
    const merger = new MCPConfigMerger(backupManager);
    const badKey = await merger.mergeServers(targetConfigFile, {
      ['__proto__']: { command: 'npx', args: ['-y', '@playwright/mcp'] },
    });
    expect(badKey.success).toBe(false);
    expect(badKey.error).toContain('Unsafe MCP server key');

    const badEnvKey = await merger.mergeServers(targetConfigFile, {
      playwright: {
        command: 'npx',
        args: ['-y', '@playwright/mcp'],
        env: { ['constructor']: 'bad' },
      },
    });
    expect(badEnvKey.success).toBe(false);
    expect(badEnvKey.error).toContain('Unsafe env key');
  });

  it('rejects non-object mcpServers without wiping it', async () => {
    await fs.writeFile(targetConfigFile, JSON.stringify({ mcpServers: ['bad'] }), 'utf8');
    const merger = new MCPConfigMerger(backupManager);
    const result = await merger.mergeServers(targetConfigFile, {
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp'] },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('expected "mcpServers" to be an object');
    const raw = JSON.parse(await fs.readFile(targetConfigFile, 'utf8'));
    expect(raw.mcpServers).toEqual(['bad']);
  });

  it('preserves existing customized MCP server and merges only missing env keys unless force is true', async () => {
    await fs.writeFile(
      targetConfigFile,
      JSON.stringify({
        mcpServers: {
          supabase: {
            command: 'custom-bin',
            args: ['--custom-flag'],
            env: { EXISTING: 'user-val', SHARED: 'keep-user' },
          },
        },
      }),
      'utf8'
    );
    const merger = new MCPConfigMerger(backupManager);
    const result = await merger.mergeServers(targetConfigFile, {
      supabase: {
        command: 'npx',
        args: ['-y', '@supabase/mcp-server-supabase'],
        env: { SHARED: 'new-default', MISSING_KEY: 'added' },
      },
    });
    expect(result.success).toBe(true);
    expect(result.skipped).toContain('supabase');
    expect(result.serversAdded).not.toContain('supabase');
    expect(result.changed).toBe(true);

    const updated = JSON.parse(await fs.readFile(targetConfigFile, 'utf8'));
    expect(updated.mcpServers.supabase).toEqual({
      command: 'custom-bin',
      args: ['--custom-flag'],
      env: { EXISTING: 'user-val', SHARED: 'keep-user', MISSING_KEY: 'added' },
    });

    // Re-running with same config is a no-op (no extra backup)
    const beforeCount = (await backupManager.listSnapshots()).length;
    const noop = await merger.mergeServers(targetConfigFile, {
      supabase: {
        command: 'npx',
        args: ['-y', '@supabase/mcp-server-supabase'],
        env: { SHARED: 'new-default', MISSING_KEY: 'added' },
      },
    });
    expect(noop.success).toBe(true);
    expect(noop.changed).toBe(false);
    expect((await backupManager.listSnapshots()).length).toBe(beforeCount);

    // Force replaces existing entry
    const forced = await merger.mergeServers(
      targetConfigFile,
      {
        supabase: {
          command: 'npx',
          args: ['-y', '@supabase/mcp-server-supabase'],
          env: { SHARED: 'forced-val' },
        },
      },
      { force: true }
    );
    expect(forced.success).toBe(true);
    expect(forced.serversAdded).toContain('supabase');
    const afterForce = JSON.parse(await fs.readFile(targetConfigFile, 'utf8'));
    expect(afterForce.mcpServers.supabase.command).toBe('npx');
    expect(afterForce.mcpServers.supabase.env).toEqual({ SHARED: 'forced-val' });
  });

  it('writes merged config with 0o600 permissions on POSIX and returns dry-run diff', async () => {
    const merger = new MCPConfigMerger(backupManager);
    const preview = await merger.mergeServers(
      targetConfigFile,
      { playwright: { command: 'npx', args: ['-y', '@playwright/mcp'] } },
      { dryRun: true }
    );
    expect(preview.diff?.[0]).toContain('playwright');
    expect(preview.changed).toBe(true);

    await merger.mergeServers(targetConfigFile, {
      playwright: { command: 'npx', args: ['-y', '@playwright/mcp'] },
    });
    if (process.platform !== 'win32') {
      const stat = await fs.stat(targetConfigFile);
      expect(stat.mode & 0o777).toBe(0o600);
    }
  });
});
