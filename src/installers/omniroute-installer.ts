import path from 'node:path';
import os from 'node:os';
import { execa } from 'execa';
import { BackupManager, type BackupSession } from '../core/backup-manager.js';
import { formatErrorMessage } from '../core/fs-utils.js';
import type { GatewayMode } from '../core/schema.js';
import {
  DEFAULT_GATEWAY_PORT,
  applyGatewayRoute,
  validatePort,
  type GatewaySetupOptions,
  type GatewaySetupResult,
} from './gateway-config.js';

export type OmniRouteSetupOptions = GatewaySetupOptions;
export type OmniRouteSetupResult = GatewaySetupResult;

const OMNIROUTE_SKILLS: ReadonlyArray<readonly string[]> = [
  ['-y', 'skills', 'add', 'diegosouzapw/OmniRoute', '--skill', 'cli-serve', '--agent', 'claude-code'],
  ['-y', 'skills', 'add', 'mayankjain1815-commits/OmniRoute', '--skill', 'cli-models', '--agent', 'claude-code'],
];

export class OmniRouteInstaller {
  private readonly settingsFilePath: string;

  constructor(
    customSettingsPath?: string,
    private readonly backupManager: BackupManager = new BackupManager()
  ) {
    this.settingsFilePath =
      customSettingsPath || path.join(os.homedir(), '.claude', 'settings.json');
  }

  async setup(options: OmniRouteSetupOptions = {}): Promise<OmniRouteSetupResult> {
    const { port = DEFAULT_GATEWAY_PORT, dryRun = false, backupSession } = options;
    const commandsExecuted: string[] = [];

    try {
      validatePort(port);

      commandsExecuted.push('npm install -g omniroute');
      if (!dryRun) {
        await execa('npm', ['install', '-g', 'omniroute'], { shell: false });
      }

      for (const skillArgs of OMNIROUTE_SKILLS) {
        commandsExecuted.push(['npx', ...skillArgs].join(' '));
        if (!dryRun) {
          await execa('npx', [...skillArgs], { shell: false });
        }
      }

      const routeResult = await this.configureGatewayRoute('omniroute', port, dryRun, backupSession);
      if (!routeResult.success) {
        return {
          success: false,
          gateway: 'omniroute',
          commandsExecuted: [...commandsExecuted, ...routeResult.commandsExecuted],
          dryRun,
          error: routeResult.error,
        };
      }

      return {
        success: true,
        gateway: 'omniroute',
        commandsExecuted: [...commandsExecuted, ...routeResult.commandsExecuted],
        dryRun,
        daemonUrl: routeResult.daemonUrl,
        changed: routeResult.changed,
      };
    } catch (err: unknown) {
      return {
        success: false,
        gateway: 'omniroute',
        commandsExecuted,
        dryRun,
        error: formatErrorMessage(err),
      };
    }
  }

  async configureGatewayRoute(
    mode: GatewayMode,
    port = DEFAULT_GATEWAY_PORT,
    dryRun = false,
    backupSession?: BackupSession
  ): Promise<OmniRouteSetupResult> {
    return applyGatewayRoute({
      settingsFilePath: this.settingsFilePath,
      backupManager: this.backupManager,
      backupSession,
      mode,
      activeMode: 'omniroute',
      port,
      dryRun,
    });
  }
}
