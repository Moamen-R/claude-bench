import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WizardRunner } from '../src/cli/wizard.js';
import { BackupManager } from '../src/core/backup-manager.js';
import { OSDetector } from '../src/core/os-detector.js';
import { ClaudeInstaller } from '../src/installers/claude-installer.js';
import { OmniRouteInstaller } from '../src/installers/omniroute-installer.js';
import { NineRouterInstaller } from '../src/installers/ninerouter-installer.js';
import { SkillInstaller } from '../src/installers/skill-installer.js';
import { MCPConfigMerger } from '../src/installers/mcp-merger.js';
import { ClaudeMdGenerator } from '../src/generators/claude-md-generator.js';
import { SecurityAuditor } from '../src/core/security-auditor.js';

describe('WizardRunner', () => {
  let tmpDir: string;
  let globalSettingsPath: string;
  let desktopConfigPath: string;
  let projectMcpPath: string;
  let projectClaudeMdPath: string;
  let globalClaudeMdPath: string;
  let backupDir: string;
  let backupManager: BackupManager;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-wizard-'));
    globalSettingsPath = path.join(tmpDir, 'home', '.claude', 'settings.json');
    desktopConfigPath = path.join(tmpDir, 'home', '.config', 'Claude', 'claude_desktop_config.json');
    globalClaudeMdPath = path.join(tmpDir, 'home', '.claude', 'CLAUDE.md');
    projectMcpPath = path.join(tmpDir, 'project', '.mcp.json');
    projectClaudeMdPath = path.join(tmpDir, 'project', 'CLAUDE.md');
    backupDir = path.join(tmpDir, 'backups');
    backupManager = new BackupManager(backupDir);

    await fs.mkdir(path.dirname(globalSettingsPath), { recursive: true });
    await fs.mkdir(path.dirname(desktopConfigPath), { recursive: true });
    await fs.mkdir(path.dirname(projectMcpPath), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function createDeps() {
    const detector = {
      resolveConfigPaths: (scope: 'global' | 'project') =>
        scope === 'project'
          ? {
              claudeCodeSettings: projectMcpPath,
              claudeDesktopConfig: desktopConfigPath,
              skillsDir: path.join(tmpDir, 'project', '.claude', 'skills'),
              claudeMd: projectClaudeMdPath,
              backupDir,
            }
          : {
              claudeCodeSettings: globalSettingsPath,
              claudeDesktopConfig: desktopConfigPath,
              skillsDir: path.join(tmpDir, 'home', '.claude', 'skills'),
              claudeMd: globalClaudeMdPath,
              backupDir,
            },
      getPlatform: () => 'linux' as const,
      checkCommandExists: async () => true,
    } as unknown as OSDetector;

    const claudeInstaller = {
      install: vi.fn().mockResolvedValue({
        success: true,
        installed: ['Claude Code CLI'],
        skipped: ['Claude Code CLI'],
        warnings: ['Claude Desktop is not officially supported on linux.'],
        commandsExecuted: [],
        dryRun: true,
      }),
    } as unknown as ClaudeInstaller;

    const omnirouteInstaller = new OmniRouteInstaller(globalSettingsPath, backupManager);
    const nineRouterInstaller = new NineRouterInstaller(globalSettingsPath, backupManager);
    const skillInstaller = new SkillInstaller(new SecurityAuditor(), detector);
    const mcpMerger = new MCPConfigMerger(backupManager);
    const claudeMdGenerator = new ClaudeMdGenerator(backupManager);

    return {
      detector,
      backupManager,
      auditor: new SecurityAuditor(),
      claudeInstaller,
      omnirouteInstaller,
      nineRouterInstaller,
      skillInstaller,
      mcpMerger,
      claudeMdGenerator,
    };
  }

  it('uses a single run-scoped BackupSession so one rollback restores all mutated files', async () => {
    await fs.writeFile(globalSettingsPath, JSON.stringify({ env: { KEEP: '1' } }, null, 2));
    await fs.writeFile(desktopConfigPath, JSON.stringify({ mcpServers: { old: { command: 'echo', args: [] } } }, null, 2));
    await fs.writeFile(globalClaudeMdPath, '# Custom user rules\n');

    const deps = createDeps();
    vi.spyOn(deps.skillInstaller, 'installBatch').mockResolvedValue({
      success: true,
      installed: [],
      cached: [],
      failed: [],
      commandsExecuted: [],
      dryRun: false,
    });
    vi.spyOn(deps.omnirouteInstaller, 'configureGatewayRoute').mockImplementation(
      (mode, port, dryRun, session) =>
        new OmniRouteInstaller(globalSettingsPath, backupManager).configureGatewayRoute(
          mode,
          port,
          dryRun,
          session
        )
    );
    const wizard = new WizardRunner(deps);
    vi.spyOn(wizard, 'loadRegistry').mockReturnValue([
      {
        id: 'mcp-playwright',
        name: 'Playwright MCP',
        type: 'mcp',
        fields: ['fullstack'],
        repoUrl: 'https://github.com/microsoft/playwright-mcp',
        installCommand: 'npx -y @playwright/mcp',
        description: 'Playwright MCP',
        stars: 1000,
        trustScore: 95,
        mcpConfig: { command: 'npx', args: ['-y', '@playwright/mcp'] },
      },
    ]);

    await wizard.run({
      target: 'both',
      gateway: 'official',
      fields: ['fullstack'],
      scope: 'global',
      dryRun: false,
      yes: true,
    });

    const snapshots = await backupManager.listSnapshots();
    expect(snapshots).toHaveLength(1);
    const backedUpPaths = snapshots[0].records.map((r) => r.originalPath);
    expect(backedUpPaths).toContain(globalSettingsPath);
    expect(backedUpPaths).toContain(desktopConfigPath);
    expect(backedUpPaths).toContain(globalClaudeMdPath);

    // One rollback restores every mutated file in the run atomically.
    const restored = await backupManager.rollbackLatest();
    expect(restored).toHaveLength(3);
    expect(await fs.readFile(globalClaudeMdPath, 'utf8')).toBe('# Custom user rules\n');
    expect(JSON.parse(await fs.readFile(desktopConfigPath, 'utf8')).mcpServers['mcp-playwright']).toBeUndefined();
  });

  it('does not touch global desktop config when --scope project is selected', async () => {
    await fs.writeFile(desktopConfigPath, JSON.stringify({ mcpServers: {} }, null, 2));

    const deps = createDeps();
    vi.spyOn(deps.skillInstaller, 'installBatch').mockResolvedValue({
      success: true,
      installed: [],
      cached: [],
      failed: [],
      commandsExecuted: [],
      dryRun: false,
    });
    const wizard = new WizardRunner(deps);
    vi.spyOn(wizard, 'loadRegistry').mockReturnValue([
      {
        id: 'mcp-playwright',
        name: 'Playwright MCP',
        type: 'mcp',
        fields: ['fullstack'],
        repoUrl: 'https://github.com/microsoft/playwright-mcp',
        installCommand: 'npx -y @playwright/mcp',
        description: 'Playwright MCP',
        stars: 1000,
        trustScore: 95,
        mcpConfig: { command: 'npx', args: ['-y', '@playwright/mcp'] },
      },
    ]);

    await wizard.run({
      target: 'both',
      gateway: 'official',
      fields: ['fullstack'],
      scope: 'project',
      dryRun: false,
      yes: true,
    });

    const projectConfig = JSON.parse(await fs.readFile(projectMcpPath, 'utf8'));
    expect(projectConfig.mcpServers['mcp-playwright']).toBeDefined();
    const desktopConfig = JSON.parse(await fs.readFile(desktopConfigPath, 'utf8'));
    expect(desktopConfig.mcpServers['mcp-playwright']).toBeUndefined();
  });

  it('emits actionable dry-run plan box and summary table without creating backups', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const deps = createDeps();
    const wizard = new WizardRunner(deps);
    vi.spyOn(wizard, 'loadRegistry').mockReturnValue([
      {
        id: 'mcp-playwright',
        name: 'Playwright MCP',
        type: 'mcp',
        fields: ['fullstack'],
        repoUrl: 'https://github.com/microsoft/playwright-mcp',
        installCommand: 'npx -y @playwright/mcp',
        description: 'Playwright MCP',
        stars: 1000,
        trustScore: 95,
        mcpConfig: { command: 'npx', args: ['-y', '@playwright/mcp'] },
      },
    ]);

    await wizard.run({
      target: 'both',
      gateway: 'omniroute',
      port: 4123,
      fields: ['fullstack'],
      scope: 'global',
      dryRun: true,
      yes: true,
    });

    const output = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(output).toContain('DRY-RUN EXECUTION PLAN');
    expect(output).toContain('mcp-playwright');
    expect(output).toContain('CLAUDE-BENCH EXECUTION SUMMARY');
    expect(await backupManager.listSnapshots()).toHaveLength(0);
  });

  it('exits non-zero in non-TTY mode when required flags are missing without --yes', async () => {
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`EXIT:${code}`);
    }) as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const wizard = new WizardRunner(createDeps());
      await expect(wizard.run({ dryRun: true })).rejects.toThrow('EXIT:1');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('Non-interactive terminal');
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: origIsTTY, configurable: true });
    }
  });
});
