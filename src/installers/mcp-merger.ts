import { BackupManager, type BackupSession } from '../core/backup-manager.js';
import {
  formatErrorMessage,
  isPlainObject,
  isSafeRecordKey,
  readJsonObject,
  writeJsonAtomic,
} from '../core/fs-utils.js';
import type { MCPServerConfig } from '../core/schema.js';

export interface MergeOptions {
  dryRun?: boolean;
  force?: boolean;
  backupSession?: BackupSession;
}

export interface MergeResult {
  success: boolean;
  targetPath: string;
  serversAdded: string[];
  skipped?: string[];
  plannedChanges?: string[];
  diff?: string[];
  changed?: boolean;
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
    const { dryRun = false, force = false, backupSession } = options;

    try {
      for (const name of Object.keys(newServers)) {
        if (!isSafeRecordKey(name)) {
          return {
            success: false,
            targetPath: targetFilePath,
            serversAdded: [],
            dryRun,
            error: `Unsafe MCP server key rejected: "${name}".`,
          };
        }
        const env = newServers[name]?.env;
        if (env !== undefined) {
          for (const envKey of Object.keys(env)) {
            if (!isSafeRecordKey(envKey)) {
              return {
                success: false,
                targetPath: targetFilePath,
                serversAdded: [],
                dryRun,
                error: `Unsafe env key rejected for MCP server "${name}": "${envKey}".`,
              };
            }
          }
        }
      }

      const existing = await readJsonObject(targetFilePath, 'MCP config JSON');
      if (existing.exists && !existing.ok) {
        return {
          success: false,
          targetPath: targetFilePath,
          serversAdded: [],
          dryRun,
          error: existing.error,
        };
      }

      const config = existing.data;
      if (config.mcpServers !== undefined && !isPlainObject(config.mcpServers)) {
        return {
          success: false,
          targetPath: targetFilePath,
          serversAdded: [],
          dryRun,
          error: `Invalid MCP config JSON shape at ${targetFilePath}: expected "mcpServers" to be an object`,
        };
      }

      const mcpServers = isPlainObject(config.mcpServers) ? config.mcpServers : {};
      config.mcpServers = mcpServers;

      const serversAdded: string[] = [];
      const skipped: string[] = [];
      const plannedChanges: string[] = [];
      const diff: string[] = [];
      let changed = false;

      for (const [name, serverDef] of Object.entries(newServers)) {
        const exists = Object.prototype.hasOwnProperty.call(mcpServers, name);
        if (!exists || force) {
          mcpServers[name] = serverDef;
          serversAdded.push(name);
          const action = exists ? 'replace' : 'add';
          plannedChanges.push(`${action} mcpServers.${name} (${serverDef.command} ${serverDef.args.join(' ')})`);
          diff.push(`+ ${name}: ${serverDef.command} ${serverDef.args.join(' ')}`);
          changed = true;
          continue;
        }

        // Preserve existing user customization by default; merge only missing env keys.
        const currentEntry = mcpServers[name];
        const addedEnvKeys: string[] = [];
        if (isPlainObject(currentEntry) && serverDef.env && isPlainObject(serverDef.env)) {
          if (currentEntry.env !== undefined && !isPlainObject(currentEntry.env)) {
            skipped.push(name);
            continue;
          }
          const currentEnv = isPlainObject(currentEntry.env) ? currentEntry.env : {};
          for (const [envKey, envVal] of Object.entries(serverDef.env)) {
            if (!Object.prototype.hasOwnProperty.call(currentEnv, envKey)) {
              currentEnv[envKey] = envVal;
              addedEnvKeys.push(envKey);
            }
          }
          if (addedEnvKeys.length > 0) {
            currentEntry.env = currentEnv;
            plannedChanges.push(
              `merge missing env keys [${addedEnvKeys.join(', ')}] into mcpServers.${name}`
            );
            diff.push(`~ ${name}: +env [${addedEnvKeys.join(', ')}]`);
            changed = true;
          }
        }
        skipped.push(name);
      }

      if (dryRun) {
        return {
          success: true,
          targetPath: targetFilePath,
          serversAdded,
          skipped,
          plannedChanges,
          diff,
          changed,
          dryRun: true,
        };
      }

      if (!changed) {
        return {
          success: true,
          targetPath: targetFilePath,
          serversAdded,
          skipped,
          plannedChanges,
          diff,
          changed: false,
          dryRun: false,
        };
      }

      // Create backup only after validation passes and immediately before mutating.
      if (backupSession) {
        await backupSession.add(targetFilePath);
      } else {
        await this.backupManager.createBackup(targetFilePath);
      }
      await writeJsonAtomic(targetFilePath, config, { mode: 0o600 });

      return {
        success: true,
        targetPath: targetFilePath,
        serversAdded,
        skipped,
        plannedChanges,
        diff,
        changed: true,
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
