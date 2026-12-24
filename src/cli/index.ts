import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import pc from 'picocolors';
import { loadRegistrySeed } from '../registry/registry-loader.js';
import { WizardRunner } from './wizard.js';
import { printBanner, printDoctorReport, renderPlan } from './ui.js';
import { OSDetector } from '../core/os-detector.js';
import { BackupManager } from '../core/backup-manager.js';
import { SecurityAuditor } from '../core/security-auditor.js';
import { runDiagnostics } from '../core/diagnostics.js';
import { exportProfileToFile, loadAndValidateProfile } from '../core/profile-manager.js';
import { formatErrorMessage, isPlainObject, isSafeRecordKey, readJsonObject } from '../core/fs-utils.js';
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
  MCPServerConfigSchema,
  RegistryItemSchema,
  ScopeModeSchema,
  type FieldId,
  type GatewayMode,
  type InstallationTarget,
  type MCPServerConfig,
  type ScopeMode,
} from '../core/schema.js';
import { CLI_VERSION } from './version.js';

const program = new Command();
const detector = new OSDetector();
const backupManager = new BackupManager();
const fieldCount = CANONICAL_FIELDS.length;
const MAX_CONCURRENCY = 10;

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

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`Invalid port: ${raw}. Must be an integer between 1 and 65535.`);
  }
  return port;
}

function parseConcurrency(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_CONCURRENCY) {
    fail(
      `Invalid concurrency "${raw}". Must be an integer between 1 and ${MAX_CONCURRENCY}.`
    );
  }
  return parsed;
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

async function readActiveExportContext(scope: ScopeMode): Promise<{
  mcpServers?: Record<string, MCPServerConfig>;
  inferredPort?: number;
}> {
  const paths = detector.resolveConfigPaths(scope);
  const settingsRes = await readJsonObject(paths.claudeCodeSettings, 'settings JSON');
  if (!settingsRes.exists || !settingsRes.ok) {
    return {};
  }

  let mcpServers: Record<string, MCPServerConfig> | undefined;
  const rawMcp = settingsRes.data.mcpServers;
  if (isPlainObject(rawMcp)) {
    const extracted: Record<string, MCPServerConfig> = {};
    for (const [name, cfg] of Object.entries(rawMcp)) {
      if (!isSafeRecordKey(name)) continue;
      const parsed = MCPServerConfigSchema.safeParse(cfg);
      if (parsed.success) {
        extracted[name] = parsed.data;
      }
    }
    if (Object.keys(extracted).length > 0) {
      mcpServers = extracted;
    }
  }

  let inferredPort: number | undefined;
  const env = settingsRes.data.env;
  if (isPlainObject(env) && typeof env.ANTHROPIC_BASE_URL === 'string') {
    try {
      const parsedUrl = new URL(env.ANTHROPIC_BASE_URL);
      if (
        (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost') &&
        parsedUrl.port
      ) {
        const portNum = Number(parsedUrl.port);
        if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
          inferredPort = portNum;
        }
      }
    } catch {
      // Ignore malformed base URL when inferring export metadata.
    }
  }

  return { mcpServers, inferredPort };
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
  .option('-p, --port <port>', 'Local gateway daemon port', String(DEFAULT_GATEWAY_PORT))
  .option('-f, --fields <fields>', 'Comma-separated fields (e.g. fullstack,cybersecurity)')
  .option('-s, --scope <scope>', 'Installation scope: global or project')
  .option('--profile <file>', 'Load defaults from a portable JSON profile manifest')
  .option('--replace-claude-md', 'Replace entire CLAUDE.md instead of merging managed block', false)
  .option('--dry-run', 'Preview changes without modifying host system', false)
  .option('-y, --yes', 'Accept defaults automatically without prompting', false)
  .option('--force', 'Force re-installation of skills and overwrite existing MCP entries', false)
  .option('-c, --concurrency <number>', `Concurrent installation workers (1-${MAX_CONCURRENCY})`, '4')
  .action(async (opts, cmd: Command) => {
    printBanner();

    let profileMcpServers: Record<string, MCPServerConfig> | undefined;
    let profileTarget: InstallationTarget | undefined;
    let profileGateway: GatewayMode | undefined;
    let profilePort: number | undefined;
    let profileFields: FieldId[] | undefined;
    let profileScope: ScopeMode | undefined;

    if (opts.profile !== undefined) {
      const loaded = await loadAndValidateProfile(String(opts.profile));
      if (!loaded.ok) {
        fail(`Failed to load profile: ${loaded.error}`);
      }
      profileTarget = loaded.profile.target;
      profileGateway = loaded.profile.gateway;
      profilePort = loaded.profile.gatewayPort;
      profileFields = loaded.profile.fields;
      profileScope = loaded.profile.scope;
      profileMcpServers = loaded.profile.mcpServers;
    }

    let target: InstallationTarget | undefined;
    if (opts.target !== undefined) {
      const parsed = InstallationTargetSchema.safeParse(opts.target);
      if (!parsed.success) {
        fail(
          `Invalid target "${opts.target}". Must be one of: ${InstallationTargetSchema.options.join(', ')}.`
        );
      }
      target = parsed.data;
    } else if (profileTarget) {
      target = profileTarget;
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
    } else if (profileGateway) {
      gateway = profileGateway;
    } else if (opts.yes) {
      gateway = 'official';
    }

    const portSource = cmd.getOptionValueSource('port');
    const port =
      portSource === 'cli'
        ? parsePort(String(opts.port))
        : profilePort ?? parsePort(String(opts.port));

    let fields: FieldId[] | undefined;
    if (opts.fields !== undefined) {
      fields = parseFieldsList(String(opts.fields));
    } else if (profileFields && profileFields.length > 0) {
      fields = profileFields;
    } else if (opts.yes) {
      fields = ['fullstack'];
    }

    const scope: ScopeMode | undefined =
      opts.scope !== undefined
        ? parseScope(String(opts.scope))
        : profileScope ?? (opts.yes ? 'global' : undefined);

    const concurrency = parseConcurrency(String(opts.concurrency));

    const wizard = new WizardRunner();
    await wizard.run({
      target,
      gateway,
      port,
      fields,
      scope,
      dryRun: Boolean(opts.dryRun),
      yes: Boolean(opts.yes),
      force: Boolean(opts.force),
      concurrency,
      profilePath: opts.profile ? String(opts.profile) : undefined,
      replaceClaudeMd: Boolean(opts.replaceClaudeMd),
      mcpServers: profileMcpServers,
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

      if (fieldItems.length === 0) {
        console.log(`  ${pc.dim('No verified entries yet for this field.')}\n`);
        continue;
      }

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

    console.log(
      pc.cyan(`${dryRun ? '[dry-run] Previewing' : 'Installing'} ${match.name} (${match.id})...`)
    );
    if (match.type === 'skill' || match.type === 'cli-anything') {
      const installer = new SkillInstaller(undefined, detector);
      const res = await installer.installBatch([match], { scope, dryRun });
      if (!res.success) {
        fail(` Failed: ${res.failed[0]?.error || 'Unknown error'}`);
      }
      if (dryRun) {
        console.log(
          renderPlan(
            res.commandsExecuted.map((cmd) => `[skill] ${cmd}`),
            'DRY-RUN SKILL PLAN'
          )
        );
        return;
      }
      console.log(pc.green(` Successfully installed skill ${match.name}`));
      return;
    }

    if (match.type === 'mcp' && match.mcpConfig) {
      const auditor = new SecurityAuditor();
      const audit = auditor.auditRegistryItem(match);
      if (!audit.valid) {
        fail(`Security audit rejected MCP server "${match.id}": ${audit.issues.join('; ')}`);
      }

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

      if (dryRun) {
        const actions =
          res.diff && res.diff.length > 0
            ? res.diff.map((line) => `[mcp] ${paths.claudeCodeSettings}: ${line}`)
            : [`[mcp] ${paths.claudeCodeSettings}: no changes (existing entry preserved)`];
        console.log(renderPlan(actions, 'DRY-RUN MCP PLAN'));
        return;
      }

      if (res.skipped && res.skipped.includes(match.id)) {
        if (res.changed) {
          console.log(
            pc.yellow(
              ` Preserved existing "${match.id}" config in ${paths.claudeCodeSettings}; merged missing env keys only.`
            )
          );
        } else {
          console.log(
            pc.yellow(
              ` Skipped "${match.id}" — existing customized entry preserved in ${paths.claudeCodeSettings}.`
            )
          );
        }
        return;
      }

      console.log(
        pc.green(` Successfully merged MCP server ${match.name} into ${paths.claudeCodeSettings}`)
      );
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

    const isOfficial = parsedMode.data === 'official';
    const port = isOfficial ? DEFAULT_GATEWAY_PORT : parsePort(String(opts.port));
    const dryRun = Boolean(opts.dryRun);

    let res: GatewaySetupResult;
    try {
      if (parsedMode.data === '9router') {
        const installer = new NineRouterInstaller(undefined, backupManager);
        res = await installer.configureGatewayRoute('9router', port, dryRun);
      } else {
        const installer = new OmniRouteInstaller(undefined, backupManager);
        const gatewayPort = isOfficial ? undefined : port;
        res = await installer.configureGatewayRoute(parsedMode.data, gatewayPort, dryRun);
      }

      if (!res.success) {
        fail(` Failed to switch gateway: ${res.error || 'Unknown error'}`);
      }

      if (dryRun) {
        console.log(pc.yellow(`[dry-run] Would switch routing gateway to: ${pc.bold(parsedMode.data)}`));
        for (const cmd of res.commandsExecuted) {
          console.log(pc.dim(`   ${cmd}`));
        }
        return;
      }

      if (res.changed === false) {
        console.log(
          pc.cyan(` Routing gateway already set to ${pc.bold(parsedMode.data)} (no changes made).`)
        );
        return;
      }

      console.log(pc.green(` Successfully switched routing gateway to: ${pc.bold(parsedMode.data)}`));
      if (parsedMode.data === 'omniroute' || parsedMode.data === '9router') {
        console.log(pc.cyan(`   ANTHROPIC_BASE_URL set to ${res.daemonUrl}`));
        console.log(
          pc.dim(
            `   Start the local "${parsedMode.data}" daemon on port ${port} and restart Claude Code to apply.`
          )
        );
      } else {
        console.log(pc.cyan('   ANTHROPIC_BASE_URL removed; official Anthropic endpoints active.'));
        console.log(pc.dim('   Restart Claude Code to apply the change.'));
      }
    } catch (err: unknown) {
      fail(` Unexpected error switching gateway: ${formatErrorMessage(err)}`);
    }
  });

// Command: doctor
program
  .command('doctor')
  .description('Diagnose host environment, Claude installation, and config syntax')
  .option('--json', 'Output diagnostic report as JSON', false)
  .option('-s, --scope <scope>', 'Scope to include in diagnostics: global or project', 'global')
  .action(async (opts) => {
    const scope = parseScope(String(opts.scope));
    const report = await runDiagnostics({ scope, detector });

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printBanner();
      printDoctorReport(report.checks);
    }

    if (report.hasFailures) {
      process.exitCode = 1;
    }
  });

// Command: rollback
program
  .command('rollback')
  .description('Restore Claude configuration files from automatic backup snapshots')
  .option('--list', 'List available backup snapshots without restoring', false)
  .option('--id <snapshot>', 'Restore a specific snapshot by ID')
  .option('--file <path>', 'Restore only records matching this original file path')
  .option('--preview', 'Preview files that would be restored without modifying disk', false)
  .action(async (opts) => {
    try {
      if (opts.list) {
        const snapshots = await backupManager.listSnapshots();
        if (snapshots.length === 0) {
          console.log(pc.yellow('No backup snapshots found.'));
          return;
        }
        console.log(pc.bold(pc.cyan('Available backup snapshots (newest first):\n')));
        for (const snap of snapshots) {
          const files = snap.records.map((r) => r.originalPath).join(', ');
          console.log(`  • ${pc.bold(snap.id)} (${snap.timestamp})`);
          console.log(`    ${pc.dim(files)}`);
        }
        return;
      }

      const dryRun = Boolean(opts.preview);
      const fileFilter = opts.file ? String(opts.file) : undefined;
      let restored: string[];

      if (opts.id) {
        restored = await backupManager.rollbackSnapshot(String(opts.id), {
          file: fileFilter,
          dryRun,
        });
      } else if (fileFilter || dryRun) {
        const snapshots = await backupManager.listSnapshots();
        if (snapshots.length === 0) {
          throw new Error('No backup snapshots available for rollback.');
        }
        restored = await backupManager.rollbackSnapshot(snapshots[0].id, {
          file: fileFilter,
          dryRun,
        });
      } else {
        restored = await backupManager.rollbackLatest();
      }

      const label = dryRun
        ? '[dry-run] Would restore from backup snapshot:'
        : ' Successfully rolled back from backup snapshot:';
      console.log(dryRun ? pc.yellow(label) : pc.green(label));
      restored.forEach((r) => console.log(pc.cyan(`  • ${dryRun ? 'Would restore' : 'Restored'}: ${r}`)));
    } catch (err: unknown) {
      fail(`Rollback failed: ${formatErrorMessage(err)}`);
    }
  });

// Command: export
program
  .command('export [file]')
  .description('Export a portable, secret-sanitized setup profile JSON manifest')
  .option('-t, --target <target>', 'Target application: cli, desktop, or both')
  .option('-g, --gateway <gateway>', 'Gateway routing mode: official, omniroute, or 9router')
  .option('-p, --port <port>', 'Local gateway daemon port')
  .option('-f, --fields <fields>', 'Comma-separated fields to record in profile')
  .option('-s, --scope <scope>', 'Scope to read MCP servers from: global or project', 'global')
  .action(async (file = 'claude-profile.json', opts) => {
    try {
      const scope = parseScope(String(opts.scope));
      let target: InstallationTarget | undefined;
      if (opts.target !== undefined) {
        const parsed = InstallationTargetSchema.safeParse(opts.target);
        if (!parsed.success) {
          fail(
            `Invalid target "${opts.target}". Must be one of: ${InstallationTargetSchema.options.join(', ')}.`
          );
        }
        target = parsed.data;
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
      }

      const fields = opts.fields !== undefined ? parseFieldsList(String(opts.fields)) : undefined;
      const context = await readActiveExportContext(scope);
      const resolvedGateway: GatewayMode = gateway ?? 'official';
      const gatewayPort =
        opts.port !== undefined
          ? parsePort(String(opts.port))
          : resolvedGateway !== 'official'
            ? context.inferredPort
            : undefined;

      if (gateway === undefined && opts.port === undefined && context.inferredPort !== undefined) {
        console.log(
          pc.yellow(
            ` Note: Detected local ANTHROPIC_BASE_URL on port ${context.inferredPort}; pass --gateway <omniroute|9router> to include it in the exported profile.`
          )
        );
      }

      await exportProfileToFile(file, {
        target,
        gateway: resolvedGateway,
        gatewayPort,
        fields,
        scope,
        mcpServers: context.mcpServers,
      });

      console.log(pc.green(` Portable setup profile exported to ${pc.bold(file)}`));
    } catch (err: unknown) {
      fail(`Export failed: ${formatErrorMessage(err)}`);
    }
  });

// Command: import
program
  .command('import <file>')
  .description('Validate and apply a shared portable setup profile JSON manifest')
  .option('-s, --scope <scope>', 'Override installation scope: global or project')
  .option('--dry-run', 'Preview changes without modifying host system', false)
  .option('--force', 'Overwrite existing customized MCP server entries', false)
  .action(async (file: string, opts) => {
    printBanner();
    const loaded = await loadAndValidateProfile(file);
    if (!loaded.ok) {
      fail(`Import failed: ${loaded.error}`);
    }

    const profile = loaded.profile;
    const scope = opts.scope !== undefined ? parseScope(String(opts.scope)) : profile.scope;

    const wizard = new WizardRunner();
    await wizard.run({
      target: profile.target,
      gateway: profile.gateway,
      port: profile.gatewayPort ?? DEFAULT_GATEWAY_PORT,
      fields: profile.fields,
      scope,
      dryRun: Boolean(opts.dryRun),
      force: Boolean(opts.force),
      yes: true,
      skipTargetInstall: true,
      mcpServers: profile.mcpServers,
    });
  });

// Command: sync
program
  .command('sync')
  .description('Validate bundled skill and MCP registry catalog')
  .action(() => {
    const items = loadRegistrySeed();
    const auditor = new SecurityAuditor();
    const issues: string[] = [];
    const seenIds = new Set<string>();
    const fieldCounts = new Map<FieldId, number>();
    for (const f of CANONICAL_FIELDS) {
      fieldCounts.set(f, 0);
    }

    for (let idx = 0; idx < items.length; idx++) {
      const item: unknown = items[idx];
      if (!isPlainObject(item)) {
        issues.push(`index ${idx}: entry is not a plain object`);
        continue;
      }

      const schemaResult = RegistryItemSchema.safeParse(item);
      if (!schemaResult.success) {
        const rawId = typeof item.id === 'string' && item.id ? item.id : `index ${idx}`;
        issues.push(`${rawId}: schema validation failed`);
        continue;
      }

      const validItem = schemaResult.data;
      if (seenIds.has(validItem.id)) {
        issues.push(`${validItem.id}: duplicate registry ID`);
      } else {
        seenIds.add(validItem.id);
      }

      if (validItem.type === 'mcp' && !validItem.mcpConfig) {
        issues.push(`${validItem.id}: MCP item missing required mcpConfig`);
      }

      const auditResult = auditor.auditRegistryItem(validItem);
      if (!auditResult.valid) {
        issues.push(`${validItem.id}: ${auditResult.issues.join('; ')}`);
      }

      for (const f of validItem.fields) {
        fieldCounts.set(f, (fieldCounts.get(f) ?? 0) + 1);
      }
    }

    if (issues.length > 0) {
      fail(
        `Registry verification failed (${issues.length} issue(s)):\n  - ${issues.slice(0, 10).join('\n  - ')}`
      );
    }

    const coveredFields = Array.from(fieldCounts.values()).filter((c) => c > 0).length;
    const emptyFields = Array.from(fieldCounts.entries())
      .filter(([, c]) => c === 0)
      .map(([f]) => f);

    console.log(
      pc.green(
        ` Registry validated successfully. ${items.length} verified items covering ${coveredFields}/${fieldCount} fields.`
      )
    );
    if (emptyFields.length > 0) {
      console.log(pc.yellow(`   Fields with 0 verified entries: ${emptyFields.join(', ')}`));
    }
  });

export { program };

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectExecution) {
  program.parse(process.argv);
}
