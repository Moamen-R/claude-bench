import { BackupManager, type BackupSession } from '../core/backup-manager.js';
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
  backupSession?: BackupSession;
}

export interface GatewaySetupResult {
  success: boolean;
  gateway: GatewayMode;
  commandsExecuted: string[];
  dryRun: boolean;
  daemonUrl?: string;
  changed?: boolean;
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
  backupSession?: BackupSession;
  mode: GatewayMode;
  activeMode: Exclude<GatewayMode, 'official'>;
  port?: number;
  dryRun?: boolean;
}): Promise<GatewaySetupResult> {
  const {
    settingsFilePath,
    backupManager,
    backupSession,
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
    if (settings.env !== undefined && !isPlainObject(settings.env)) {
      return {
        success: false,
        gateway: mode,
        commandsExecuted: [],
        dryRun: false,
        error: `Invalid settings JSON shape at ${settingsFilePath}: expected "env" to be an object`,
      };
    }

    const env = isPlainObject(settings.env) ? settings.env : {};
    const hasBaseUrl = Object.prototype.hasOwnProperty.call(env, 'ANTHROPIC_BASE_URL');

    if (!isProxyMode) {
      // Official mode is a no-op when settings.json doesn't exist or ANTHROPIC_BASE_URL is already absent.
      if (!existing.exists || !hasBaseUrl) {
        return {
          success: true,
          gateway: mode,
          commandsExecuted: [],
          dryRun: false,
          changed: false,
        };
      }
      delete env.ANTHROPIC_BASE_URL;
      settings.env = env;
    } else {
      const targetUrl = buildGatewayUrl(port);
      if (hasBaseUrl && env.ANTHROPIC_BASE_URL === targetUrl) {
        return {
          success: true,
          gateway: mode,
          commandsExecuted: [],
          dryRun: false,
          daemonUrl: targetUrl,
          changed: false,
        };
      }
      env.ANTHROPIC_BASE_URL = targetUrl;
      settings.env = env;
    }

    if (backupSession) {
      await backupSession.add(settingsFilePath);
    } else {
      await backupManager.createBackup(settingsFilePath);
    }
    await writeJsonAtomic(settingsFilePath, settings, { mode: 0o600 });

    return {
      success: true,
      gateway: mode,
      commandsExecuted: [],
      dryRun: false,
      daemonUrl,
      changed: true,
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
