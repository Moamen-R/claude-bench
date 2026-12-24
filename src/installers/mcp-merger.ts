import { BackupManager } from '../core/backup-manager.js';
import {
  formatErrorMessage,
  isPlainObject,
  readJsonObject,
  writeJsonAtomic,
} from '../core/fs-utils.js';
import type { MCPServerConfig } from '../core/schema.js';

export interface MergeOptions {
  dryRun?: boolean;
}

export interface MergeResult {
  success: boolean;
  targetPath: string;
  serversAdded: string[];
  dryRun: boolean;
  error?: string;
}

export class MCPConfigMerger {
  constructor(private readonly backupManager: BackupManager = new BackupManager()) {}

  async mergeServers(
    targetFilePath: string,
    newServers: Record<string, MCPServerConfig>,
    options: MergeOptions = {}
  ): Promise<MergeResult> {
    const { dryRun = false } = options;
    const serversAdded = Object.keys(newServers);

    if (dryRun) {
      return {
        success: true,
        targetPath: targetFilePath,
        serversAdded,
        dryRun: true,
      };
    }

    try {
      const existing = await readJsonObject(targetFilePath, 'MCP config JSON');
      if (existing.exists && !existing.ok) {
        return {
          success: false,
          targetPath: targetFilePath,
          serversAdded: [],
          dryRun: false,
          error: existing.error,
        };
      }

      const config = existing.data;
      const mcpServers = isPlainObject(config.mcpServers) ? config.mcpServers : {};
      config.mcpServers = mcpServers;

      for (const [name, serverDef] of Object.entries(newServers)) {
        mcpServers[name] = serverDef;
      }

      // Create backup only after validation passes and immediately before mutating.
      await this.backupManager.createBackup(targetFilePath);
      await writeJsonAtomic(targetFilePath, config);

      return {
        success: true,
        targetPath: targetFilePath,
        serversAdded,
        dryRun: false,
      };
    } catch (err: unknown) {
      return {
        success: false,
        targetPath: targetFilePath,
        serversAdded: [],
        dryRun,
        error: formatErrorMessage(err),
      };
    }
  }
}
