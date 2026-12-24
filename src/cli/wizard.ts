import * as p from '@clack/prompts';
import pc from 'picocolors';
import { loadRegistrySeed } from '../registry/registry-loader.js';
import {
  CANONICAL_FIELDS,
  type FieldId,
  type GatewayMode,
  type InstallationTarget,
  type MCPServerConfig,
  type ScopeMode,
  type RegistryItem,
} from '../core/schema.js';
import { OSDetector } from '../core/os-detector.js';
import { ClaudeInstaller } from '../installers/claude-installer.js';
import { OmniRouteInstaller } from '../installers/omniroute-installer.js';
import { NineRouterInstaller } from '../installers/ninerouter-installer.js';
import { DEFAULT_GATEWAY_PORT, type GatewaySetupResult } from '../installers/gateway-config.js';
import { SkillInstaller } from '../installers/skill-installer.js';
import { MCPConfigMerger } from '../installers/mcp-merger.js';
import { ClaudeMdGenerator } from '../generators/claude-md-generator.js';
import { BackupManager, type BackupSession } from '../core/backup-manager.js';
import { SecurityAuditor, isDangerousEnvKey } from '../core/security-auditor.js';
import { formatErrorMessage, isSafeRecordKey } from '../core/fs-utils.js';
import { theme, formatProgressBar, printSummaryTable, renderPlan } from './ui.js';

export interface WizardOptions {
  target?: InstallationTarget;
  gateway?: GatewayMode;
  port?: number;
  fields?: FieldId[];
  scope?: ScopeMode;
  dryRun?: boolean;
  yes?: boolean;
  force?: boolean;
  concurrency?: number;
  profilePath?: string;
  replaceClaudeMd?: boolean;
  mcpServers?: Record<string, MCPServerConfig>;
  skipTargetInstall?: boolean;
}

export interface WizardDependencies {
  detector?: OSDetector;
  backupManager?: BackupManager;
  auditor?: SecurityAuditor;
  claudeInstaller?: ClaudeInstaller;
  omnirouteInstaller?: OmniRouteInstaller;
  nineRouterInstaller?: NineRouterInstaller;
  skillInstaller?: SkillInstaller;
  mcpMerger?: MCPConfigMerger;
  claudeMdGenerator?: ClaudeMdGenerator;
}

const DEFAULT_CONCURRENCY = 4;

async function unwrapPrompt<T>(promptPromise: Promise<T | symbol>): Promise<T> {
  const result = await promptPromise;
  if (p.isCancel(result)) {
    p.cancel('Setup cancelled.');
    process.exit(0);
  }
  return result as T;
}

export class WizardRunner {
  private readonly detector: OSDetector;
  private readonly backupManager: BackupManager;
  private readonly auditor: SecurityAuditor;
  private readonly claudeInstaller: ClaudeInstaller;
  private readonly omnirouteInstaller: OmniRouteInstaller;
  private readonly nineRouterInstaller: NineRouterInstaller;
  private readonly skillInstaller: SkillInstaller;
  private readonly mcpMerger: MCPConfigMerger;
  private readonly claudeMdGenerator: ClaudeMdGenerator;

  constructor(deps: WizardDependencies = {}) {
    this.detector = deps.detector ?? new OSDetector();
    this.backupManager = deps.backupManager ?? new BackupManager();
    this.auditor = deps.auditor ?? new SecurityAuditor();
    this.claudeInstaller = deps.claudeInstaller ?? new ClaudeInstaller(this.detector);
    this.omnirouteInstaller =
      deps.omnirouteInstaller ?? new OmniRouteInstaller(undefined, this.backupManager);
    this.nineRouterInstaller =
      deps.nineRouterInstaller ?? new NineRouterInstaller(undefined, this.backupManager);
    this.skillInstaller = deps.skillInstaller ?? new SkillInstaller(this.auditor, this.detector);
    this.mcpMerger = deps.mcpMerger ?? new MCPConfigMerger(this.backupManager);
    this.claudeMdGenerator = deps.claudeMdGenerator ?? new ClaudeMdGenerator(this.backupManager);
  }

  loadRegistry(): RegistryItem[] {
    return loadRegistrySeed();
  }

  private assertInteractiveOrComplete(options: WizardOptions): void {
    if (process.stdin.isTTY || options.yes) {
      return;
    }

    const missing: string[] = [];
    if (!options.target) missing.push('--target <cli|desktop|both>');
    if (!options.gateway) missing.push('--gateway <official|omniroute|9router>');
    if (!options.fields || options.fields.length === 0) missing.push('--fields <field,...>');
    if (!options.scope) missing.push('--scope <global|project>');

    if (missing.length > 0) {
      console.error(
        pc.red(
          `Non-interactive terminal detected and required option(s) are missing: ${missing.join(', ')}.`
        )
      );
      console.error(
        pc.dim(
          'Re-run with --yes for defaults or pass all required flags explicitly (see "claude-bench init --help").'
        )
      );
      process.exit(1);
    }
  }

  private async resolveTarget(existing?: InstallationTarget): Promise<InstallationTarget> {
    if (existing) return existing;
    return unwrapPrompt(
      p.select<InstallationTarget>({
        message: 'Select installation target:',
        options: [
          { value: 'cli', label: 'Claude Code CLI (Official terminal agent)' },
          { value: 'desktop', label: 'Claude Desktop App (Official GUI app)' },
          { value: 'both', label: 'Both (CLI + Desktop)' },
        ],
      })
    );
  }

  private async resolveGateway(existing?: GatewayMode): Promise<GatewayMode> {
    if (existing) return existing;
    return unwrapPrompt(
      p.select<GatewayMode>({
        message: 'Select routing & authentication mode:',
        options: [
          { value: 'official', label: 'Official Anthropic Authentication (/login or API Key)' },
          { value: 'omniroute', label: 'OmniRoute Gateway (Multi-provider routing, local daemon)' },
          { value: '9router', label: '9router Gateway (Multi-provider routing, local daemon)' },
        ],
      })
    );
  }

  private async resolveFields(existing?: FieldId[]): Promise<FieldId[]> {
    if (existing && existing.length > 0) {
      return Array.from(new Set(existing));
    }
    const picked = await unwrapPrompt(
      p.multiselect<FieldId>({
        message: 'Select your professional field(s) to tailor skills & MCPs:',
        options: CANONICAL_FIELDS.map((f) => ({
          value: f,
          label: f.replace(/-/g, ' ').toUpperCase(),
        })),
        required: true,
      })
    );
    return Array.from(new Set(picked));
  }

  private async resolveScope(existing?: ScopeMode): Promise<ScopeMode> {
    if (existing) return existing;
    return unwrapPrompt(
      p.select<ScopeMode>({
        message: 'Select installation scope:',
        options: [
          { value: 'global', label: 'Global (~/.claude/ - available across all projects)' },
          { value: 'project', label: 'Project-local (./.claude/ and ./.mcp.json in current directory)' },
        ],
      })
    );
  }

  private async configureGateway(
    gateway: GatewayMode,
    port: number,
    dryRun: boolean,
    backupSession?: BackupSession
  ): Promise<GatewaySetupResult> {
    if (gateway === 'omniroute') {
      return this.omnirouteInstaller.setup({ port, dryRun, backupSession });
    }
    if (gateway === '9router') {
      return this.nineRouterInstaller.setup({ port, dryRun, backupSession });
    }
    return this.omnirouteInstaller.configureGatewayRoute('official', undefined, dryRun, backupSession);
  }

  private failStep(spinner: ReturnType<typeof p.spinner>, title: string, detail: string): never {
    spinner.stop(pc.red(title));
    console.error(pc.red(detail));
    process.exit(1);
  }

  private validateExternalMcpServers(
    servers: Record<string, MCPServerConfig>
  ): { valid: Record<string, MCPServerConfig>; rejected: Array<{ id: string; reason: string }> } {
    const valid: Record<string, MCPServerConfig> = {};
    const rejected: Array<{ id: string; reason: string }> = [];

    for (const [serverId, config] of Object.entries(servers)) {
      if (!isSafeRecordKey(serverId)) {
        rejected.push({ id: serverId, reason: `Unsafe server key "${serverId}"` });
        continue;
      }
      const cmdCheck = this.auditor.validateInstallCommand([config.command, ...config.args].join(' '));
      if (!cmdCheck.safe) {
        rejected.push({ id: serverId, reason: cmdCheck.reason || 'Failed command audit' });
        continue;
      }
      if (config.env) {
        const badKey = Object.keys(config.env).find((k) => !isSafeRecordKey(k) || isDangerousEnvKey(k));
        if (badKey) {
          rejected.push({ id: serverId, reason: `Forbidden env key "${badKey}"` });
          continue;
        }
      }
      valid[serverId] = config;
    }

    return { valid, rejected };
  }

  async run(options: WizardOptions = {}): Promise<void> {
    const {
      dryRun = false,
      force = false,
      port = DEFAULT_GATEWAY_PORT,
      replaceClaudeMd = false,
      skipTargetInstall = false,
    } = options;

    this.assertInteractiveOrComplete(options);

    p.intro(
      `${theme.coral('◖')}${theme.coralBg(pc.bold(pc.white(' claude-bench setup wizard ')))}${theme.coral('◗')}`
    );

    const target = await this.resolveTarget(options.target);
    const gateway = await this.resolveGateway(options.gateway);
    const selectedFields = await this.resolveFields(options.fields);
    const scope = await this.resolveScope(options.scope);

    const backupSession = dryRun ? undefined : this.backupManager.beginSnapshot();
    const planActions: string[] = [];
    let totalInstalledCount = 0;

    const s = p.spinner();

    // Step A: Target Installer
    if (skipTargetInstall) {
      p.log.info('Skipping Claude binary installation (profile import mode).');
    } else {
      s.start(`Configuring Claude targets (${target})...`);
      const targetResult = await this.claudeInstaller.install({ target, dryRun, force });
      if (!targetResult.success) {
        this.failStep(
          s,
          `Target configuration failed (${target}).`,
          targetResult.error || 'Unknown error installing Claude targets'
        );
      }

      const targetNotes: string[] = [];
      if (targetResult.skipped && targetResult.skipped.length > 0) {
        targetNotes.push(`already installed: ${targetResult.skipped.join(', ')}`);
      }
      const statusPrefix = dryRun ? '[dry-run] Target preview complete' : 'Target configuration complete';
      s.stop(
        targetNotes.length > 0
          ? `${statusPrefix} (${target}; ${targetNotes.join('; ')}).`
          : `${statusPrefix} (${target}).`
      );

      for (const warning of targetResult.warnings ?? []) {
        p.log.warn(warning);
      }

      if (dryRun) {
        for (const cmd of targetResult.commandsExecuted) {
          if (cmd.startsWith('echo "Claude Desktop')) {
            planActions.push('[target] skip Claude Desktop (not officially supported on this platform)');
          } else {
            planActions.push(`[target] ${cmd}`);
          }
        }
        for (const skipped of targetResult.skipped ?? []) {
          planActions.push(`[target] skip ${skipped} (already on PATH)`);
        }
      }
    }

    // Step B: Gateway Configuration
    if (scope === 'project' && gateway !== 'official') {
      p.log.warn(
        `Gateway routing (${gateway}) updates the global ~/.claude/settings.json; ANTHROPIC_BASE_URL is not project-scoped.`
      );
    }

    s.start(`Configuring routing gateway (${gateway})...`);
    try {
      const gatewayResult = await this.configureGateway(gateway, port, dryRun, backupSession);
      if (!gatewayResult.success) {
        this.failStep(
          s,
          `Gateway configuration failed (${gateway}).`,
          gatewayResult.error || 'Unknown error configuring gateway'
        );
      }
      s.stop(
        dryRun
          ? `[dry-run] Gateway route preview complete (${gateway}).`
          : gatewayResult.changed === false
            ? `Gateway route already set (${gateway}).`
            : `Gateway route configured (${gateway}).`
      );

      if (dryRun) {
        for (const cmd of gatewayResult.commandsExecuted) {
          planActions.push(`[gateway] ${cmd}`);
        }
      } else if (gateway !== 'official') {
        p.log.info(
          `Start the local "${gateway}" daemon on port ${port} and restart Claude Code to apply routing.`
        );
      }
    } catch (err: unknown) {
      this.failStep(s, `Gateway configuration failed (${gateway}).`, formatErrorMessage(err));
    }

    // Step C: Filter Registry Items
    const registry = this.loadRegistry();
    const relevantItems = registry.filter((item) =>
      item.fields.some((f) => selectedFields.includes(f))
    );

    // Step D: Install Skills & CLI-Anything Harnesses
    const skillItems = relevantItems.filter((i) => i.type === 'skill' || i.type === 'cli-anything');
    if (skillItems.length === 0) {
      p.log.info('No skills in the bundled catalog match the selected fields.');
    } else {
      s.start(`Installing ${skillItems.length} curated skills and harnesses...`);
      const installResult = await this.skillInstaller.installBatch(skillItems, {
        scope,
        dryRun,
        force,
        concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
        onProgress: (progress) => {
          const bar = formatProgressBar(progress.completed, progress.total, 16);
          const currentLabel =
            progress.currentItem.length > 25
              ? progress.currentItem.slice(0, 22) + '...'
              : progress.currentItem;
          s.message(`[${progress.completed}/${progress.total}] ${bar} ${currentLabel}`);
        },
      });

      totalInstalledCount += installResult.installed.length;
      const parts: string[] = [`${installResult.installed.length} ready`];
      if (installResult.cached.length > 0) parts.push(`${installResult.cached.length} cached`);
      if (installResult.failed.length > 0) parts.push(`${installResult.failed.length} failed`);
      s.stop(
        dryRun
          ? `[dry-run] Skills preview complete: ${parts.join(', ')}.`
          : `Skills configured: ${parts.join(', ')}.`
      );

      if (dryRun) {
        const previewLimit = 10;
        for (const cmd of installResult.commandsExecuted.slice(0, previewLimit)) {
          planActions.push(`[skill] ${cmd}`);
        }
        if (installResult.commandsExecuted.length > previewLimit) {
          planActions.push(
            `[skill] ...and ${installResult.commandsExecuted.length - previewLimit} more skill command(s)`
          );
        }
      }

      if (installResult.failed.length > 0 && !dryRun) {
        console.log(pc.yellow(`\n  ▲ ${installResult.failed.length} skills could not be installed:`));
        for (const failure of installResult.failed.slice(0, 5)) {
          console.log(pc.dim(`    - ${failure.item}: ${failure.error.split('\n')[0]}`));
        }
        if (installResult.failed.length > 5) {
          console.log(pc.dim(`    ...and ${installResult.failed.length - 5} more`));
        }
        console.log();
      }
    }

    // Step E: Audit & Merge MCP Servers
    const mcpDict: Record<string, MCPServerConfig> = {};
    const rejectedMcps: Array<{ id: string; reason: string }> = [];

    for (const item of relevantItems) {
      if (item.type === 'mcp' && item.mcpConfig) {
        const audit = this.auditor.auditRegistryItem(item);
        if (!audit.valid) {
          rejectedMcps.push({ id: item.id, reason: audit.issues.join('; ') });
          continue;
        }
        mcpDict[item.id] = item.mcpConfig;
      }
    }

    if (options.mcpServers) {
      const externalCheck = this.validateExternalMcpServers(options.mcpServers);
      rejectedMcps.push(...externalCheck.rejected);
      Object.assign(mcpDict, externalCheck.valid);
    }

    if (rejectedMcps.length > 0) {
      for (const rej of rejectedMcps) {
        p.log.warn(`Skipped MCP "${rej.id}" (failed security audit): ${rej.reason}`);
      }
    }

    const mcpCount = Object.keys(mcpDict).length;
    const configPaths = this.detector.resolveConfigPaths(scope);
    const mergeTargets: string[] = [];

    if (target === 'cli' || target === 'both') {
      mergeTargets.push(configPaths.claudeCodeSettings);
    }
    if (target === 'desktop' || target === 'both') {
      if (scope === 'project') {
        p.log.info(
          `Skipping global Claude Desktop config (${configPaths.claudeDesktopConfig}) because --scope project was selected.`
        );
      } else {
        mergeTargets.push(configPaths.claudeDesktopConfig);
      }
    }

    if (mergeTargets.length === 0) {
      p.log.warn('No MCP config targets apply for --scope project with --target desktop.');
    } else if (mcpCount === 0) {
      p.log.info('No MCP servers to merge for selected fields.');
    } else {
      s.start(`Merging ${mcpCount} MCP servers into ${mergeTargets.length} config target(s)...`);
      let mergedTotal = 0;
      let skippedTotal = 0;
      for (const targetPath of mergeTargets) {
        const mergeResult = await this.mcpMerger.mergeServers(targetPath, mcpDict, {
          dryRun,
          force,
          backupSession,
        });
        if (!mergeResult.success) {
          this.failStep(
            s,
            `Failed to merge MCP servers into ${targetPath}.`,
            mergeResult.error || 'Unknown error merging MCP configuration'
          );
        }
        mergedTotal += mergeResult.serversAdded.length;
        skippedTotal += mergeResult.skipped?.length ?? 0;

        if (dryRun) {
          if (mergeResult.diff && mergeResult.diff.length > 0) {
            for (const line of mergeResult.diff) {
              planActions.push(`[mcp] ${targetPath}: ${line}`);
            }
          } else {
            planActions.push(`[mcp] ${targetPath}: no changes (all entries preserved)`);
          }
        }
      }
      totalInstalledCount += mergedTotal > 0 ? Math.min(mcpCount, mergedTotal) : 0;
      const summaryParts = [`${mcpCount} evaluated`];
      if (skippedTotal > 0) summaryParts.push(`${skippedTotal} existing preserved`);
      s.stop(
        dryRun
          ? `[dry-run] Would merge MCP servers (${summaryParts.join(', ')}).`
          : `Merged MCP servers (${summaryParts.join(', ')}).`
      );
    }

    // Step F: Generate / Merge CLAUDE.md
    s.start('Generating tailored CLAUDE.md blueprint...');
    const mdResult = await this.claudeMdGenerator.writeToFile(
      configPaths.claudeMd,
      selectedFields,
      dryRun,
      { backupSession, replace: replaceClaudeMd }
    );
    s.stop(
      dryRun
        ? mdResult.changed === false
          ? `[dry-run] CLAUDE.md already up to date at ${configPaths.claudeMd}`
          : `[dry-run] Would ${replaceClaudeMd ? 'replace' : 'merge'} CLAUDE.md at ${configPaths.claudeMd}`
        : mdResult.changed === false
          ? `CLAUDE.md already up to date at ${configPaths.claudeMd}`
          : `CLAUDE.md updated at ${configPaths.claudeMd}`
    );

    if (dryRun) {
      planActions.push(
        mdResult.changed === false
          ? `[claude-md] ${configPaths.claudeMd}: already up to date`
          : `[claude-md] ${replaceClaudeMd ? 'replace' : 'merge managed block'} in ${configPaths.claudeMd}`
      );
      console.log();
      console.log(renderPlan(planActions));
    }

    printSummaryTable({
      target,
      gateway,
      fields: selectedFields,
      scope,
      installedCount: totalInstalledCount,
      backupPath: backupSession ? `Snapshot ID: ${backupSession.id}` : undefined,
      dryRun,
    });

    p.outro(
      pc.bold(
        pc.green(
          dryRun
            ? ` Dry-run complete! Would tailor Claude for: ${selectedFields.join(', ')}`
            : ` Setup successfully completed! Claude is now tailored for: ${selectedFields.join(', ')}`
        )
      )
    );
  }
}
