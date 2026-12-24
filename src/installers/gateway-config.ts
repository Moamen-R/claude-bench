import { BackupManager } from '../core/backup-manager.js';
import {
  formatErrorMessage,
  isPlainObject,
  readJsonObject,
  writeJsonAtomic,
} from '../core/fs-utils.js';
import type { GatewayMode } from '../core/schema.js';

export const DEFAULT_GATEWAY_PORT = 4000;

export interface GatewaySetupOptions {
  port?: number;
  dryRun?: boolean;
}

export interface GatewaySetupResult {
  success: boolean;
  gateway: GatewayMode;
  commandsExecuted: string[];
  dryRun: boolean;
  daemonUrl?: string;
  error?: string;
}

export function validatePort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${port}. Port must be an integer between 1 and 65535.`);
  }
}

export function buildGatewayUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * Safely configures or removes ANTHROPIC_BASE_URL in Claude's settings.json.
 * Validates ports and existing JSON shape, creates an atomic backup before
 * mutation, and writes updates atomically so user settings are never lost.
 */
export async function applyGatewayRoute(params: {
  settingsFilePath: string;
  backupManager: BackupManager;
  mode: GatewayMode;
  activeMode: Exclude<GatewayMode, 'official'>;
  port?: number;
  dryRun?: boolean;
}): Promise<GatewaySetupResult> {
  const {
    settingsFilePath,
    backupManager,
    mode,
    activeMode,
    port = DEFAULT_GATEWAY_PORT,
    dryRun = false,
  } = params;

  try {
    const isProxyMode = mode === activeMode;
    if (isProxyMode) {
      validatePort(port);
    }

    const daemonUrl = isProxyMode ? buildGatewayUrl(port) : undefined;

    if (dryRun) {
      return {
        success: true,
        gateway: mode,
        commandsExecuted: [
          isProxyMode
            ? `Inject ANTHROPIC_BASE_URL=${daemonUrl} into ${settingsFilePath}`
            : `Remove ANTHROPIC_BASE_URL from ${settingsFilePath}`,
        ],
        dryRun: true,
        daemonUrl,
      };
    }

    const existing = await readJsonObject(settingsFilePath, 'settings JSON');
    if (existing.exists && !existing.ok) {
      return {
        success: false,
        gateway: mode,
        commandsExecuted: [],
        dryRun: false,
        error: existing.error,
      };
    }

    const settings = existing.data;
    const env = isPlainObject(settings.env) ? settings.env : {};
    settings.env = env;

    if (isProxyMode) {
      env.ANTHROPIC_BASE_URL = buildGatewayUrl(port);
    } else {
      delete env.ANTHROPIC_BASE_URL;
    }

    await backupManager.createBackup(settingsFilePath);
    await writeJsonAtomic(settingsFilePath, settings);

    return {
      success: true,
      gateway: mode,
      commandsExecuted: [],
      dryRun: false,
      daemonUrl,
    };
  } catch (err: unknown) {
    return {
      success: false,
      gateway: mode,
      commandsExecuted: [],
      dryRun,
      error: formatErrorMessage(err),
    };
  }
}
