import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ClaudeInstaller } from '../src/installers/claude-installer.js';
import { OSDetector } from '../src/core/os-detector.js';

describe('ClaudeInstaller', () => {
  let detector: OSDetector;

  beforeEach(() => {
    detector = new OSDetector();
  });

  it('generates correct commands for macOS CLI install in dry-run', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('darwin');
    vi.spyOn(detector, 'checkCommandExists').mockResolvedValue(false);
    const installer = new ClaudeInstaller(detector);

    const result = await installer.install({
      target: 'cli',
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.commandsExecuted).toContain('curl -fsSL https://claude.ai/install.sh | bash');
    expect(result.installed).toContain('Claude Code CLI');
  });

  it('generates correct commands for Windows CLI install in dry-run', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('win32');
    vi.spyOn(detector, 'checkCommandExists').mockResolvedValue(false);
    const installer = new ClaudeInstaller(detector);

    const result = await installer.install({
      target: 'cli',
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.commandsExecuted).toContain('irm https://claude.ai/install.ps1 | iex');
  });

  it('generates correct commands for Windows Desktop install in dry-run', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('win32');
    const installer = new ClaudeInstaller(detector);

    const result = await installer.install({
      target: 'desktop',
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.commandsExecuted).toContain('winget install Anthropic.Claude --accept-source-agreements --accept-package-agreements');
    expect(result.installed).toContain('Claude Desktop');
  });

  it('generates correct commands for both targets in dry-run', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('darwin');
    const installer = new ClaudeInstaller(detector);

    const result = await installer.install({
      target: 'both',
      dryRun: true,
    });

    expect(result.installed).toContain('Claude Code CLI');
    expect(result.installed).toContain('Claude Desktop');
    expect(result.commandsExecuted.length).toBeGreaterThanOrEqual(2);
  });

  it('does not claim Claude Desktop is installed on Linux', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('linux');
    const installer = new ClaudeInstaller(detector);

    const result = await installer.install({
      target: 'desktop',
      dryRun: true,
    });

    expect(result.success).toBe(true);
    expect(result.installed).not.toContain('Claude Desktop');
    expect(result.warnings?.length).toBeGreaterThan(0);
  });

  it('skips remote bootstrap script when claude CLI is already installed unless force is true', async () => {
    vi.spyOn(detector, 'getPlatform').mockReturnValue('darwin');
    vi.spyOn(detector, 'checkCommandExists').mockResolvedValue(true);
    const installer = new ClaudeInstaller(detector);

    const skippedRes = await installer.install({
      target: 'cli',
      dryRun: true,
      force: false,
    });
    expect(skippedRes.success).toBe(true);
    expect(skippedRes.skipped).toContain('Claude Code CLI');
    expect(skippedRes.commandsExecuted).toHaveLength(0);

    const forcedRes = await installer.install({
      target: 'cli',
      dryRun: true,
      force: true,
    });
    expect(forcedRes.success).toBe(true);
    expect(forcedRes.commandsExecuted).toContain('curl -fsSL https://claude.ai/install.sh | bash');
  });
});
