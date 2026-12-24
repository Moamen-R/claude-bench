import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runDiagnostics } from '../src/core/diagnostics.js';
import type { OSDetector, ConfigPaths } from '../src/core/os-detector.js';

function createMockDetector(
  tmpRoot: string,
  commands: Record<string, boolean>
): OSDetector {
  const paths: ConfigPaths = {
    claudeCodeSettings: path.join(tmpRoot, 'home', '.claude', 'settings.json'),
    claudeDesktopConfig: path.join(tmpRoot, 'home', '.config', 'Claude', 'claude_desktop_config.json'),
    skillsDir: path.join(tmpRoot, 'home', '.claude', 'skills'),
    claudeMd: path.join(tmpRoot, 'home', '.claude', 'CLAUDE.md'),
    backupDir: path.join(tmpRoot, 'home', '.claude-bench', 'backups'),
  };

  return {
    checkCommandExists: vi.fn(async (cmd: string) => Boolean(commands[cmd])),
    resolveConfigPaths: vi.fn(() => paths),
  } as unknown as OSDetector;
}

describe('Diagnostics Engine', () => {
  let tmpRoot: string;
  let settingsPath: string;
  let desktopPath: string;
  let projectRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-diag-'));
    settingsPath = path.join(tmpRoot, 'home', '.claude', 'settings.json');
    desktopPath = path.join(tmpRoot, 'home', '.config', 'Claude', 'claude_desktop_config.json');
    projectRoot = path.join(tmpRoot, 'project');
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.mkdir(path.dirname(desktopPath), { recursive: true });
    await fs.mkdir(projectRoot, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('passes cleanly when runtimes, configs, and registry are valid', async () => {
    const detector = createMockDetector(tmpRoot, {
      git: true,
      claude: true,
      uvx: true,
      omniroute: true,
      '9router': true,
    });

    await fs.writeFile(settingsPath, JSON.stringify({ env: {} }), 'utf8');
    await fs.writeFile(desktopPath, JSON.stringify({ mcpServers: {} }), 'utf8');

    const report = await runDiagnostics({
      detector,
      projectRoot,
      probeDaemon: false,
      execVersion: async (bin) =>
        bin === 'git' ? 'git version 2.43.0' : '1.0.15 (Claude Code)',
    });

    expect(report.hasFailures).toBe(false);
    expect(report.checks.find((c) => c.name === 'Git Version Control')?.status).toBe('ok');
    expect(report.checks.find((c) => c.name === 'Git Version Control')?.detail).toContain('v2.43.0');
    expect(report.checks.find((c) => c.name === 'Claude Code CLI')?.detail).toContain('1.0.15');
    expect(report.checks.find((c) => c.name === 'uvx Runtime')?.status).toBe('ok');
    expect(report.checks.find((c) => c.name === 'Registry Catalog')?.status).toBe('ok');
  });

  it('warns on outdated git version (<2.30.0) and missing uvx', async () => {
    const detector = createMockDetector(tmpRoot, {
      git: true,
      claude: false,
      uvx: false,
    });

    const report = await runDiagnostics({
      detector,
      projectRoot,
      probeDaemon: false,
      execVersion: async (bin) => (bin === 'git' ? 'git version 2.25.1' : null),
    });

    expect(report.hasFailures).toBe(false);
    const git = report.checks.find((c) => c.name === 'Git Version Control');
    expect(git?.status).toBe('warn');
    expect(git?.detail).toContain('v2.25.1');
    expect(report.checks.find((c) => c.name === 'uvx Runtime')?.status).toBe('warn');
  });

  it('flags missing git and distinguishes invalid JSON syntax vs non-object root', async () => {
    const detector = createMockDetector(tmpRoot, { git: false });
    await fs.writeFile(settingsPath, '{ broken json', 'utf8');
    await fs.writeFile(desktopPath, '["array"]', 'utf8');
    await fs.writeFile(path.join(projectRoot, '.mcp.json'), '{ valid: false }', 'utf8');

    const report = await runDiagnostics({
      detector,
      projectRoot,
      probeDaemon: false,
    });

    expect(report.hasFailures).toBe(true);
    expect(report.checks.find((c) => c.name === 'Git Version Control')?.status).toBe('fail');
    expect(report.checks.find((c) => c.name === 'Claude Settings JSON')?.detail).toBe(
      'Invalid JSON syntax'
    );
    expect(report.checks.find((c) => c.name === 'Claude Desktop JSON')?.detail).toBe(
      'Expected JSON object at root'
    );
    expect(report.checks.find((c) => c.name === 'Project .mcp.json')?.status).toBe('fail');
  });

  it('probes local loopback gateway daemon without leaking tokens and skips remote hosts', async () => {
    const detector = createMockDetector(tmpRoot, { git: true });
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:4123',
          ANTHROPIC_AUTH_TOKEN: 'super-secret-token',
        },
      }),
      'utf8'
    );

    const okFetch = vi.fn(async () => new Response('ok', { status: 200 }));
    const okReport = await runDiagnostics({
      detector,
      projectRoot,
      fetchImpl: okFetch as unknown as typeof fetch,
      execVersion: async () => 'git version 2.40.0',
    });

    const daemonCheck = okReport.checks.find((c) => c.name === 'Gateway Daemon');
    expect(daemonCheck?.status).toBe('ok');
    expect(daemonCheck?.detail).toContain('http://127.0.0.1:4123');
    expect(JSON.stringify(okReport)).not.toContain('super-secret-token');
    expect(okFetch).toHaveBeenCalledTimes(1);

    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'https://api.example-proxy.com/v1' },
      }),
      'utf8'
    );
    const remoteFetch = vi.fn();
    const remoteReport = await runDiagnostics({
      detector,
      projectRoot,
      fetchImpl: remoteFetch as unknown as typeof fetch,
      execVersion: async () => 'git version 2.40.0',
    });

    expect(remoteFetch).not.toHaveBeenCalled();
    expect(remoteReport.checks.find((c) => c.name === 'Gateway Daemon')?.detail).toContain(
      'local probe skipped'
    );
  });

  it('warns when configured local gateway daemon is unreachable', async () => {
    const detector = createMockDetector(tmpRoot, { git: true });
    const failingFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });

    const report = await runDiagnostics({
      detector,
      projectRoot,
      gatewayPort: 4000,
      fetchImpl: failingFetch as unknown as typeof fetch,
      execVersion: async () => 'git version 2.40.0',
    });

    expect(report.hasFailures).toBe(false);
    const daemonCheck = report.checks.find((c) => c.name === 'Gateway Daemon');
    expect(daemonCheck?.status).toBe('warn');
    expect(daemonCheck?.detail).toContain('ECONNREFUSED');
  });

  it('includes Project .mcp.json check when scope is project even if file is absent', async () => {
    const detector = createMockDetector(tmpRoot, { git: true });
    const report = await runDiagnostics({
      detector,
      scope: 'project',
      projectRoot,
      probeDaemon: false,
      execVersion: async () => 'git version 2.40.0',
    });

    const projectCheck = report.checks.find((c) => c.name === 'Project .mcp.json');
    expect(projectCheck).toBeDefined();
    expect(projectCheck?.status).toBe('ok');
  });
});
