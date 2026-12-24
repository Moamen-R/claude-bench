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
import { BackupManager } from '../core/backup-manager.js';
import { formatErrorMessage } from '../core/fs-utils.js';
import { theme, formatProgressBar } from './ui.js';

export interface WizardOptions {
  target?: InstallationTarget;
  gateway?: GatewayMode;
  fields?: FieldId[];
  scope?: ScopeMode;
  dryRun?: boolean;
  yes?: boolean;
  force?: boolean;
  concurrency?: number;
}

export interface WizardDependencies {
  detector?: OSDetector;
  backupManager?: BackupManager;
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
  private readonly claudeInstaller: ClaudeInstaller;
  private readonly omnirouteInstaller: OmniRouteInstaller;
  private readonly nineRouterInstaller: NineRouterInstaller;
  private readonly skillInstaller: SkillInstaller;
  private readonly mcpMerger: MCPConfigMerger;
  private readonly claudeMdGenerator: ClaudeMdGenerator;

  constructor(deps: WizardDependencies = {}) {
    this.detector = deps.detector ?? new OSDetector();
    this.backupManager = deps.backupManager ?? new BackupManager();
    this.claudeInstaller = deps.claudeInstaller ?? new ClaudeInstaller(this.detector);
    this.omnirouteInstaller =
      deps.omnirouteInstaller ?? new OmniRouteInstaller(undefined, this.backupManager);
    this.nineRouterInstaller =
      deps.nineRouterInstaller ?? new NineRouterInstaller(undefined, this.backupManager);
    this.skillInstaller = deps.skillInstaller ?? new SkillInstaller(undefined, this.detector);
    this.mcpMerger = deps.mcpMerger ?? new MCPConfigMerger(this.backupManager);
    this.claudeMdGenerator = deps.claudeMdGenerator ?? new ClaudeMdGenerator(this.backupManager);
  }

  loadRegistry(): RegistryItem[] {
    return loadRegistrySeed();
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

  private async configureGateway(gateway: GatewayMode, dryRun: boolean): Promise<GatewaySetupResult> {
    if (gateway === 'omniroute') {
      return this.omnirouteInstaller.setup({ port: DEFAULT_GATEWAY_PORT, dryRun });
    }
    if (gateway === '9router') {
      return this.nineRouterInstaller.setup({ port: DEFAULT_GATEWAY_PORT, dryRun });
    }
    return this.omnirouteInstaller.configureGatewayRoute('official', undefined, dryRun);
  }

  private failStep(spinner: ReturnType<typeof p.spinner>, title: string, detail: string): never {
    spinner.stop(pc.red(title));
    console.error(pc.red(detail));
    process.exit(1);
  }

  async run(options: WizardOptions = {}): Promise<void> {
    const { dryRun = false } = options;

    p.intro(
      `${theme.coral('◖')}${theme.coralBg(pc.bold(pc.white(' claude-bench setup wizard ')))}${theme.coral('◗')}`
    );

    const target = await this.resolveTarget(options.target);
    const gateway = await this.resolveGateway(options.gateway);
    const selectedFields = await this.resolveFields(options.fields);
    const scope = await this.resolveScope(options.scope);

    const s = p.spinner();

    // Step A: Target Installer
    s.start(`Configuring Claude targets (${target})...`);
    const targetResult = await this.claudeInstaller.install({ target, dryRun });
    if (!targetResult.success) {
      this.failStep(
        s,
        `Target configuration failed (${target}).`,
        targetResult.error || 'Unknown error installing Claude targets'
      );
    }
    s.stop(
      dryRun
        ? `[dry-run] Target configuration preview complete (${target}).`
        : `Target configuration complete (${target}).`
    );

    // Step B: Gateway Configuration
    s.start(`Configuring routing gateway (${gateway})...`);
    try {
      const gatewayResult = await this.configureGateway(gateway, dryRun);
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
          : `Gateway route configured (${gateway}).`
      );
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
      p.log.info('No skills required for selected fields.');
    } else {
      s.start(`Installing ${skillItems.length} curated skills and harnesses...`);
      const installResult = await this.skillInstaller.installBatch(skillItems, {
        scope,
        dryRun,
        force: options.force,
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

      const parts: string[] = [`${installResult.installed.length} ready`];
      if (installResult.cached.length > 0) parts.push(`${installResult.cached.length} cached`);
      if (installResult.failed.length > 0) parts.push(`${installResult.failed.length} failed`);
      s.stop(
        dryRun
          ? `[dry-run] Skills preview complete: ${parts.join(', ')}.`
          : `Skills configured: ${parts.join(', ')}.`
      );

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

    // Step E: Merge MCP Servers
    const mcpDict: Record<string, MCPServerConfig> = {};
    for (const item of relevantItems) {
      if (item.type === 'mcp' && item.mcpConfig) {
        mcpDict[item.id] = item.mcpConfig;
      }
    }
    const mcpCount = Object.keys(mcpDict).length;
    const configPaths = this.detector.resolveConfigPaths(scope);

    s.start(`Merging ${mcpCount} MCP servers into configuration...`);
    const mergeTargets = [configPaths.claudeCodeSettings];
    if (target === 'desktop' || target === 'both') {
      mergeTargets.push(configPaths.claudeDesktopConfig);
    }

    for (const targetPath of mergeTargets) {
      const mergeResult = await this.mcpMerger.mergeServers(targetPath, mcpDict, { dryRun });
      if (!mergeResult.success) {
        this.failStep(
          s,
          `Failed to merge MCP servers into ${targetPath}.`,
          mergeResult.error || 'Unknown error merging MCP configuration'
        );
      }
    }
    s.stop(
      dryRun
        ? `[dry-run] Would merge ${mcpCount} MCP servers.`
        : `Merged ${mcpCount} MCP servers.`
    );

    // Step F: Generate CLAUDE.md
    s.start('Generating tailored CLAUDE.md blueprint...');
    await this.claudeMdGenerator.writeToFile(configPaths.claudeMd, selectedFields, dryRun);
    s.stop(
      dryRun
        ? `[dry-run] Would write CLAUDE.md to ${configPaths.claudeMd}`
        : `CLAUDE.md created at ${configPaths.claudeMd}`
    );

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
