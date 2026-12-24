import { Command } from 'commander';
import pc from 'picocolors';
import { loadRegistrySeed } from '../registry/registry-loader.js';
import { WizardRunner } from './wizard.js';
import { printBanner, printDoctorReport } from './ui.js';
import { OSDetector } from '../core/os-detector.js';
import { BackupManager } from '../core/backup-manager.js';
import { SecurityAuditor } from '../core/security-auditor.js';
import { formatErrorMessage, readJsonObject, writeJsonAtomic } from '../core/fs-utils.js';
import { OmniRouteInstaller } from '../installers/omniroute-installer.js';
import { NineRouterInstaller } from '../installers/ninerouter-installer.js';
import { DEFAULT_GATEWAY_PORT, type GatewaySetupResult } from '../installers/gateway-config.js';
import { SkillInstaller } from '../installers/skill-installer.js';
import { MCPConfigMerger } from '../installers/mcp-merger.js';
import {
  CANONICAL_FIELDS,
  FieldIdSchema,
  GatewayModeSchema,
  InstallationTargetSchema,
  RegistryItemSchema,
  ScopeModeSchema,
  type FieldId,
  type GatewayMode,
  type InstallationTarget,
  type ScopeMode,
} from '../core/schema.js';
import { CLI_VERSION } from './version.js';

const program = new Command();
const detector = new OSDetector();
const backupManager = new BackupManager();
const fieldCount = CANONICAL_FIELDS.length;

function fail(message: string): never {
  console.error(pc.red(message));
  process.exit(1);
}

function parseScope(raw: string): ScopeMode {
  const parsed = ScopeModeSchema.safeParse(raw);
  if (!parsed.success) {
    fail(`Invalid scope "${raw}". Must be one of: ${ScopeModeSchema.options.join(', ')}.`);
  }
  return parsed.data;
}

function parseFieldsList(raw: string): FieldId[] {
  const tokens = raw
    .split(',')
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) {
    fail(`--fields must specify at least one valid field: ${CANONICAL_FIELDS.join(', ')}.`);
  }

  const invalid: string[] = [];
  const valid: FieldId[] = [];
  for (const token of tokens) {
    const parsed = FieldIdSchema.safeParse(token);
    if (!parsed.success) {
      invalid.push(token);
    } else if (!valid.includes(parsed.data)) {
      valid.push(parsed.data);
    }
  }

  if (invalid.length > 0) {
    fail(
      `Invalid field(s): ${invalid.join(', ')}. Must be among: ${CANONICAL_FIELDS.join(', ')}.`
    );
  }

  return valid;
}

async function checkJsonConfigHealth(
  name: string,
  filePath: string
): Promise<{ name: string; status: 'ok' | 'warn' | 'fail'; detail: string }> {
  const result = await readJsonObject(filePath, name);
  if (!result.exists) {
    return { name, status: 'ok', detail: 'File does not exist yet (clean state)' };
  }
  if (!result.ok) {
    return { name, status: 'fail', detail: 'CORRUPTED JSON syntax!' };
  }
  return { name, status: 'ok', detail: 'Valid JSON syntax' };
}

program
  .name('claude-bench')
  .description(
    `Production-grade CLI bootstrapper for Claude Code & Claude Desktop across ${fieldCount} professional fields`
  )
  .version(CLI_VERSION);

// Command: init
program
  .command('init')
  .description('Initialize and configure Claude environment interactively or via flags')
  .option('-t, --target <target>', 'Target application: cli, desktop, or both')
  .option('-g, --gateway <gateway>', 'Gateway routing mode: official, omniroute, or 9router')
  .option('-f, --fields <fields>', 'Comma-separated fields (e.g. fullstack,cybersecurity)')
  .option('-s, --scope <scope>', 'Installation scope: global or project', 'global')
  .option('--dry-run', 'Preview changes without modifying host system', false)
  .option('-y, --yes', 'Accept defaults automatically without prompting', false)
  .option('--force', 'Force re-installation of skills even if already present', false)
  .option('-c, --concurrency <number>', 'Concurrent installation workers (default: 4)', '4')
  .action(async (opts) => {
    printBanner();

    let target: InstallationTarget | undefined;
    if (opts.target !== undefined) {
      const parsed = InstallationTargetSchema.safeParse(opts.target);
      if (!parsed.success) {
        fail(
          `Invalid target "${opts.target}". Must be one of: ${InstallationTargetSchema.options.join(', ')}.`
        );
      }
      target = parsed.data;
    } else if (opts.yes) {
      target = 'both';
    }

    let gateway: GatewayMode | undefined;
    if (opts.gateway !== undefined) {
      const parsed = GatewayModeSchema.safeParse(opts.gateway);
      if (!parsed.success) {
        fail(
          `Invalid gateway "${opts.gateway}". Must be one of: ${GatewayModeSchema.options.join(', ')}.`
        );
      }
      gateway = parsed.data;
    } else if (opts.yes) {
      gateway = 'official';
    }

    let fields: FieldId[] | undefined;
    if (opts.fields !== undefined) {
      fields = parseFieldsList(String(opts.fields));
    } else if (opts.yes) {
      fields = ['fullstack'];
    }

    const scope = parseScope(String(opts.scope));
    const parsedConcurrency = Number(opts.concurrency);
    const concurrency =
      Number.isInteger(parsedConcurrency) && parsedConcurrency >= 1 ? parsedConcurrency : 4;

    const wizard = new WizardRunner();
    await wizard.run({
      target,
      gateway,
      fields,
      scope,
      dryRun: Boolean(opts.dryRun),
      yes: Boolean(opts.yes),
      force: Boolean(opts.force),
      concurrency,
    });
  });

// Command: list
program
  .command('list')
  .description('List curated skills, plugins, and MCP servers across fields')
  .option('-f, --field <field>', 'Filter by specific professional field')
  .action((opts) => {
    printBanner();
    const items = loadRegistrySeed();
    let fieldFilter: FieldId | undefined;
    if (opts.field !== undefined) {
      const parsed = FieldIdSchema.safeParse(String(opts.field).trim().toLowerCase());
      if (!parsed.success) {
        fail(`Invalid field "${opts.field}". Must be among: ${CANONICAL_FIELDS.join(', ')}.`);
      }
      fieldFilter = parsed.data;
    }

    console.log(pc.bold(pc.cyan('=== Curated Claude Ecosystem Registry ===\n')));

    for (const field of CANONICAL_FIELDS) {
      if (fieldFilter && field !== fieldFilter) continue;

      const fieldItems = items.filter((i) => i.fields.includes(field));
      console.log(pc.bold(pc.yellow(`[Field: ${field.toUpperCase()}] (${fieldItems.length} items)`)));

      for (const item of fieldItems) {
        const typeTag = pc.magenta(`[${item.type.toUpperCase()}]`);
        const stars = pc.gray(`⭐ ${item.stars}`);
        console.log(`  ${typeTag} ${pc.bold(item.name)} (${item.id}) - ${stars}`);
        console.log(`     ${pc.dim(item.description)}`);
        console.log(`     ${pc.cyan(item.installCommand)}\n`);
      }
    }
  });

// Command: add
program
  .command('add <id>')
  .description('Install a specific skill or MCP server by ID')
  .option('-s, --scope <scope>', 'global or project', 'global')
  .option('--dry-run', 'Simulate installation', false)
  .action(async (id: string, opts) => {
    const scope = parseScope(String(opts.scope));
    const dryRun = Boolean(opts.dryRun);
    const items = loadRegistrySeed();
    const match = items.find((i) => i.id.toLowerCase() === id.toLowerCase());

    if (!match) {
      fail(
        `Item with ID "${id}" not found in registry. Run "claude-bench list" to view available items.`
      );
    }

    console.log(pc.cyan(`Installing ${match.name} (${match.id})...`));
    if (match.type === 'skill' || match.type === 'cli-anything') {
      const installer = new SkillInstaller(undefined, detector);
      const res = await installer.installBatch([match], { scope, dryRun });
      if (!res.success) {
        fail(` Failed: ${res.failed[0]?.error || 'Unknown error'}`);
      }
      console.log(pc.green(` Successfully installed skill ${match.name}`));
      return;
    }

    if (match.type === 'mcp' && match.mcpConfig) {
      const merger = new MCPConfigMerger(backupManager);
      const paths = detector.resolveConfigPaths(scope);
      const res = await merger.mergeServers(
        paths.claudeCodeSettings,
        { [match.id]: match.mcpConfig },
        { dryRun }
      );
      if (!res.success) {
        fail(` Failed to merge MCP server ${match.name}: ${res.error || 'Unknown error'}`);
      }
      console.log(pc.green(` Successfully merged MCP server ${match.name}`));
      return;
    }

    fail(`Item "${match.id}" (type: ${match.type}) does not have an automated installer.`);
  });

// Command: switch-gateway
program
  .command('switch-gateway <mode>')
  .description('Switch Claude Code gateway routing between official, omniroute, and 9router')
  .option('-p, --port <port>', 'Gateway local port', String(DEFAULT_GATEWAY_PORT))
  .option('--dry-run', 'Preview changes without modifying settings.json', false)
  .action(async (mode: string, opts) => {
    const parsedMode = GatewayModeSchema.safeParse(mode);
    if (!parsedMode.success) {
      fail(`Mode must be one of: ${GatewayModeSchema.options.join(', ')}.`);
    }

    const port = Number(opts.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      fail(`Invalid port: ${opts.port}. Must be an integer between 1 and 65535.`);
    }

    const dryRun = Boolean(opts.dryRun);
    let res: GatewaySetupResult;
    try {
      if (parsedMode.data === '9router') {
        const installer = new NineRouterInstaller(undefined, backupManager);
        res = await installer.configureGatewayRoute('9router', port, dryRun);
      } else {
        const installer = new OmniRouteInstaller(undefined, backupManager);
        const gatewayPort = parsedMode.data === 'official' ? undefined : port;
        res = await installer.configureGatewayRoute(parsedMode.data, gatewayPort, dryRun);
      }

      if (!res.success) {
        fail(` Failed to switch gateway: ${res.error || 'Unknown error'}`);
      }

      console.log(pc.green(` Successfully switched routing gateway to: ${pc.bold(parsedMode.data)}`));
      if (parsedMode.data === 'omniroute' || parsedMode.data === '9router') {
        console.log(pc.cyan(`   ANTHROPIC_BASE_URL set to ${res.daemonUrl}`));
      } else {
        console.log(pc.cyan('   ANTHROPIC_BASE_URL removed; official Anthropic endpoints active.'));
      }
    } catch (err: unknown) {
      fail(` Unexpected error switching gateway: ${formatErrorMessage(err)}`);
    }
  });

// Command: doctor
program
  .command('doctor')
  .description('Diagnose host environment, Claude installation, and config syntax')
  .action(async () => {
    printBanner();

    const nodeVer = process.version;
    const major = parseInt(nodeVer.replace(/^v/, '').split('.')[0], 10);

    const [gitExists, claudeExists, omnirouteExists, nineRouterExists] = await Promise.all([
      detector.checkCommandExists('git'),
      detector.checkCommandExists('claude'),
      detector.checkCommandExists('omniroute'),
      detector.checkCommandExists('9router'),
    ]);

    const paths = detector.resolveConfigPaths('global');
    const [settingsCheck, desktopCheck] = await Promise.all([
      checkJsonConfigHealth('Claude Settings JSON Syntax', paths.claudeCodeSettings),
      checkJsonConfigHealth('Claude Desktop JSON Syntax', paths.claudeDesktopConfig),
    ]);

    printDoctorReport([
      {
        name: 'Node.js Runtime',
        status: major >= 20 ? 'ok' : 'fail',
        detail: `${nodeVer} (Minimum: v20.0.0)`,
      },
      {
        name: 'Git Version Control',
        status: gitExists ? 'ok' : 'fail',
        detail: gitExists ? 'Found on PATH' : 'Not found on PATH',
      },
      {
        name: 'Claude Code CLI',
        status: claudeExists ? 'ok' : 'warn',
        detail: claudeExists ? 'Installed on PATH' : 'Not found on PATH (run "claude-bench init" to install)',
      },
      {
        name: 'OmniRoute CLI',
        status: omnirouteExists ? 'ok' : 'warn',
        detail: omnirouteExists ? 'Installed globally' : 'Not installed (optional for OmniRoute gateway)',
      },
      {
        name: '9router CLI',
        status: nineRouterExists ? 'ok' : 'warn',
        detail: nineRouterExists ? 'Installed globally' : 'Not installed (optional for 9router gateway)',
      },
      settingsCheck,
      desktopCheck,
    ]);
  });

// Command: rollback
program
  .command('rollback')
  .description('Restore Claude configuration files from the latest automatic backup')
  .action(async () => {
    try {
      const restored = await backupManager.rollbackLatest();
      console.log(pc.green(' Successfully rolled back to latest backup:'));
      restored.forEach((r) => console.log(pc.cyan(`  • Restored: ${r}`)));
    } catch (err: unknown) {
      fail(`Rollback failed: ${formatErrorMessage(err)}`);
    }
  });

// Command: export
program
  .command('export [file]')
  .description('Export current setup profile into a shareable JSON lockfile')
  .action(async (file = 'claude-profile.json') => {
    try {
      const profile = {
        version: CLI_VERSION,
        exportedAt: new Date().toISOString(),
        platform: detector.getPlatform(),
        configPaths: detector.resolveConfigPaths('global'),
      };
      await writeJsonAtomic(file, profile);
      console.log(pc.green(` Setup profile exported to ${pc.bold(file)}`));
    } catch (err: unknown) {
      fail(`Export failed: ${formatErrorMessage(err)}`);
    }
  });

// Command: sync
program
  .command('sync')
  .description('Synchronize and verify skill registry catalog')
  .action(() => {
    const items = loadRegistrySeed();
    const auditor = new SecurityAuditor();
    const issues: string[] = [];

    for (const item of items) {
      const schemaResult = RegistryItemSchema.safeParse(item);
      if (!schemaResult.success) {
        issues.push(`${item.id || 'unknown'}: schema validation failed`);
        continue;
      }
      const auditResult = auditor.auditRegistryItem(schemaResult.data);
      if (!auditResult.valid) {
        issues.push(`${schemaResult.data.id}: ${auditResult.issues.join('; ')}`);
      }
    }

    if (issues.length > 0) {
      fail(`Registry verification failed (${issues.length} issue(s)):\n  - ${issues.slice(0, 10).join('\n  - ')}`);
    }

    console.log(
      pc.green(
        ` Registry synchronized successfully. ${items.length} verified items active across all ${fieldCount} fields.`
      )
    );
  });

export { program };

// Automatically parse arguments when executed as main CLI outside test environment
if (process.env.NODE_ENV !== 'test') {
  program.parse(process.argv);
}
