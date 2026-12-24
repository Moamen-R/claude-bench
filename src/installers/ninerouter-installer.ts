import path from 'node:path';
import os from 'node:os';
import { execa } from 'execa';
import { BackupManager } from '../core/backup-manager.js';
import { formatErrorMessage } from '../core/fs-utils.js';
import type { GatewayMode } from '../core/schema.js';
import {
  DEFAULT_GATEWAY_PORT,
  applyGatewayRoute,
  validatePort,
  type GatewaySetupOptions,
  type GatewaySetupResult,
} from './gateway-config.js';

export type NineRouterSetupOptions = GatewaySetupOptions;
export type NineRouterSetupResult = GatewaySetupResult;

export class NineRouterInstaller {
  private readonly settingsFilePath: string;

  constructor(
    customSettingsPath?: string,
    private readonly backupManager: BackupManager = new BackupManager()
  ) {
    this.settingsFilePath =
      customSettingsPath || path.join(os.homedir(), '.claude', 'settings.json');
  }

  async setup(options: NineRouterSetupOptions = {}): Promise<NineRouterSetupResult> {
    const { port = DEFAULT_GATEWAY_PORT, dryRun = false } = options;
    const commandsExecuted: string[] = [];

    try {
      validatePort(port);

      commandsExecuted.push('npm install -g 9router');
      if (!dryRun) {
        await execa('npm', ['install', '-g', '9router'], { shell: false });
      }

      const routeResult = await this.configureGatewayRoute('9router', port, dryRun);
      if (!routeResult.success) {
        return {
          success: false,
          gateway: '9router',
          commandsExecuted: [...commandsExecuted, ...routeResult.commandsExecuted],
          dryRun,
          error: routeResult.error,
        };
      }

      return {
        success: true,
        gateway: '9router',
        commandsExecuted: [...commandsExecuted, ...routeResult.commandsExecuted],
        dryRun,
        daemonUrl: routeResult.daemonUrl,
      };
    } catch (err: unknown) {
      return {
        success: false,
        gateway: '9router',
        commandsExecuted,
        dryRun,
        error: formatErrorMessage(err),
      };
    }
  }

  async configureGatewayRoute(
    mode: GatewayMode,
    port = DEFAULT_GATEWAY_PORT,
    dryRun = false
  ): Promise<NineRouterSetupResult> {
    return applyGatewayRoute({
      settingsFilePath: this.settingsFilePath,
      backupManager: this.backupManager,
      mode,
      activeMode: '9router',
      port,
      dryRun,
    });
  }
}
