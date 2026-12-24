import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { program } from '../src/cli/index.js';
import { CLI_VERSION } from '../src/cli/version.js';

const execFileAsync = promisify(execFile);
const cliEntry = path.resolve('dist/index.js');

async function runCli(
  args: string[],
  envOverrides: Record<string, string | undefined>,
  cwd?: string
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliEntry, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1', ...envOverrides },
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  }
}

describe('CLI Commands Interface', () => {
  it('registers all required subcommands on commander program', () => {
    const commands = program.commands.map((cmd) => cmd.name());

    expect(commands).toContain('init');
    expect(commands).toContain('list');
    expect(commands).toContain('add');
    expect(commands).toContain('switch-gateway');
    expect(commands).toContain('doctor');
    expect(commands).toContain('rollback');
    expect(commands).toContain('export');
    expect(commands).toContain('import');
    expect(commands).toContain('sync');
  });

  it('exposes correct options for init command', () => {
    const initCmd = program.commands.find((c) => c.name() === 'init');
    expect(initCmd).toBeDefined();

    const optionFlags = initCmd?.options.map((o) => o.flags);
    expect(optionFlags?.some((f) => f.includes('--target'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--gateway'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--port'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--fields'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--scope'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--profile'))).toBe(true);
    expect(optionFlags?.some((f) => f.includes('--dry-run'))).toBe(true);
  });

  it('exposes switch-gateway command with mode argument', () => {
    const switchCmd = program.commands.find((c) => c.name() === 'switch-gateway');
    expect(switchCmd).toBeDefined();
    expect(switchCmd?.description()).toContain('9router');
  });

  it('reports accurate canonical field count in program description', () => {
    expect(program.description()).toContain('13 professional fields');
  });
});

describe('CLI End-to-End (sandboxed)', () => {
  let sandboxDir: string;
  let tmpHome: string;
  let tmpAppData: string;
  let tmpProj: string;

  beforeEach(async () => {
    sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-cli-e2e-'));
    tmpHome = path.join(sandboxDir, 'home');
    tmpAppData = path.join(sandboxDir, 'appdata');
    tmpProj = path.join(sandboxDir, 'project');
    await fs.mkdir(path.join(tmpHome, '.claude'), { recursive: true });
    await fs.mkdir(tmpAppData, { recursive: true });
    await fs.mkdir(tmpProj, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(sandboxDir, { recursive: true, force: true });
  });

  function sandboxEnv() {
    return {
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      APPDATA: tmpAppData,
      NODE_ENV: 'test',
    };
  }

  it('executes --version even when NODE_ENV=test', async () => {
    const res = await runCli(['--version'], sandboxEnv(), tmpProj);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe(CLI_VERSION);
  });

  it('rejects invalid --concurrency values on init', async () => {
    for (const bad of ['0', '-1', 'abc', '1.5', '99']) {
      const res = await runCli(['init', '-y', '--dry-run', '--concurrency', bad], sandboxEnv(), tmpProj);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain('Invalid concurrency');
    }
  });

  it('supports doctor --json and exits non-zero when config JSON is corrupted', async () => {
    await fs.writeFile(path.join(tmpHome, '.claude', 'settings.json'), '{ broken json', 'utf8');
    const res = await runCli(['doctor', '--json'], sandboxEnv(), tmpProj);
    expect(res.exitCode).toBe(1);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.hasFailures).toBe(true);
    expect(parsed.checks.some((c: { status: string; name: string }) => c.name === 'Claude Settings JSON' && c.status === 'fail')).toBe(true);
  });

  it('handles switch-gateway dry-run, official port ignore, and rollback --list/--preview', async () => {
    const settingsPath = path.join(tmpHome, '.claude', 'settings.json');
    await fs.writeFile(settingsPath, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-keep' } }, null, 2));

    const dry = await runCli(['switch-gateway', 'omniroute', '-p', '4567', '--dry-run'], sandboxEnv(), tmpProj);
    expect(dry.exitCode).toBe(0);
    expect(dry.stdout).toContain('[dry-run]');

    const official = await runCli(['switch-gateway', 'official', '-p', '99999'], sandboxEnv(), tmpProj);
    expect(official.exitCode).toBe(0);

    const switched = await runCli(['switch-gateway', 'omniroute', '-p', '4567'], sandboxEnv(), tmpProj);
    expect(switched.exitCode).toBe(0);
    expect(switched.stdout).toContain('http://127.0.0.1:4567');

    const listed = await runCli(['rollback', '--list'], sandboxEnv(), tmpProj);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('snapshot-');

    const preview = await runCli(['rollback', '--preview'], sandboxEnv(), tmpProj);
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain('[dry-run]');
    // Preview must not have mutated settings.json
    expect(JSON.parse(await fs.readFile(settingsPath, 'utf8')).env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4567');
  });

  it('exports a secret-sanitized portable profile and imports it via dry-run', async () => {
    const settingsPath = path.join(tmpHome, '.claude', 'settings.json');
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200' },
        mcpServers: {
          playwright: {
            command: 'npx',
            args: ['-y', '@playwright/mcp'],
            env: { API_TOKEN: 'super-secret-value' },
          },
        },
      })
    );

    const outPath = path.join(tmpProj, 'team-profile.json');
    const exp = await runCli(['export', outPath, '-f', 'fullstack', '-g', 'omniroute'], sandboxEnv(), tmpProj);
    expect(exp.exitCode).toBe(0);

    const exported = JSON.parse(await fs.readFile(outPath, 'utf8'));
    expect(exported.configPaths).toBeUndefined();
    expect(exported.gatewayPort).toBe(4200);
    expect(exported.mcpServers.playwright.env.API_TOKEN).toBe('${API_TOKEN}');

    const imp = await runCli(['import', outPath, '--scope', 'project', '--dry-run'], sandboxEnv(), tmpProj);
    expect(imp.exitCode).toBe(0);
    expect(imp.stdout).toContain('DRY-RUN EXECUTION PLAN');

    const officialOut = path.join(tmpProj, 'default-profile.json');
    const expDefault = await runCli(['export', officialOut, '-f', 'fullstack'], sandboxEnv(), tmpProj);
    expect(expDefault.exitCode).toBe(0);
    expect(expDefault.stdout).toContain('Detected local ANTHROPIC_BASE_URL on port 4200');
    const defaultExported = JSON.parse(await fs.readFile(officialOut, 'utf8'));
    expect(defaultExported.gateway).toBe('official');
    expect(defaultExported.gatewayPort).toBeUndefined();
  });

  it('validates bundled registry honestly in sync command', async () => {
    const res = await runCli(['sync'], sandboxEnv(), tmpProj);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('verified items covering');
  });

  it('shows [dry-run] plan for add without mutating disk', async () => {
    const res = await runCli(['add', 'mcp-playwright', '--scope', 'project', '--dry-run'], sandboxEnv(), tmpProj);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain('[dry-run]');
    expect(res.stdout).toContain('DRY-RUN MCP PLAN');
    await expect(fs.access(path.join(tmpProj, '.mcp.json'))).rejects.toThrow();
  });
});
