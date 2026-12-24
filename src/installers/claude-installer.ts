import { execa } from 'execa';
import { formatErrorMessage } from '../core/fs-utils.js';
import { OSDetector, type PlatformType } from '../core/os-detector.js';
import type { InstallationTarget } from '../core/schema.js';

export interface ClaudeInstallOptions {
  target: InstallationTarget;
  dryRun?: boolean;
  force?: boolean;
}

export interface ClaudeInstallResult {
  success: boolean;
  installed: string[];
  skipped?: string[];
  warnings?: string[];
  commandsExecuted: string[];
  dryRun: boolean;
  version?: string;
  error?: string;
}

const CLI_INSTALL_COMMANDS = {
  win32: 'irm https://claude.ai/install.ps1 | iex',
  posix: 'curl -fsSL https://claude.ai/install.sh | bash',
} as const;

const WINGET_DESKTOP_ARGS = [
  'install',
  'Anthropic.Claude',
  '--accept-source-agreements',
  '--accept-package-agreements',
] as const;

function getDesktopInstallSpec(platform: PlatformType): {
  displayCommand: string;
  exec?: { binary: string; args: readonly string[] };
  supported: boolean;
} {
  if (platform === 'darwin') {
    return {
      displayCommand: 'brew install --cask claude',
      exec: { binary: 'brew', args: ['install', '--cask', 'claude'] },
      supported: true,
    };
  }
  if (platform === 'win32') {
    return {
      displayCommand: `winget ${WINGET_DESKTOP_ARGS.join(' ')}`,
      exec: { binary: 'winget', args: WINGET_DESKTOP_ARGS },
      supported: true,
    };
  }
  return {
    displayCommand:
      'echo "Claude Desktop is officially supported on macOS and Windows. Use Claude Code CLI on Linux."',
    supported: false,
  };
}

export class ClaudeInstaller {
  constructor(private readonly detector: OSDetector = new OSDetector()) {}

  async install(options: ClaudeInstallOptions): Promise<ClaudeInstallResult> {
    const { target, dryRun = false, force = false } = options;
    const installed: string[] = [];
    const skipped: string[] = [];
    const warnings: string[] = [];
    const commandsExecuted: string[] = [];
    const platform = this.detector.getPlatform();
    const shouldInstallCli = target === 'cli' || target === 'both';
    const shouldInstallDesktop = target === 'desktop' || target === 'both';

    try {
      let skippedCli = false;
      if (shouldInstallCli) {
        const alreadyInstalled = !force && (await this.detector.checkCommandExists('claude'));
        if (alreadyInstalled) {
          skippedCli = true;
          skipped.push('Claude Code CLI');
          installed.push('Claude Code CLI');
        } else {
          const cliCommand =
            platform === 'win32' ? CLI_INSTALL_COMMANDS.win32 : CLI_INSTALL_COMMANDS.posix;
          commandsExecuted.push(cliCommand);
          if (!dryRun) {
            if (platform === 'win32') {
              const hasPwsh = await this.detector.checkCommandExists('pwsh');
              const shellBin = hasPwsh ? 'pwsh' : 'powershell';
              await execa(shellBin, ['-NoProfile', '-Command', cliCommand], { shell: false });
            } else {
              await execa('bash', ['-c', cliCommand], { shell: false });
            }
          }
          installed.push('Claude Code CLI');
        }
      }

      if (shouldInstallDesktop) {
        const spec = getDesktopInstallSpec(platform);
        commandsExecuted.push(spec.displayCommand);
        if (spec.supported) {
          if (!dryRun && spec.exec) {
            await execa(spec.exec.binary, [...spec.exec.args], { shell: false });
          }
          installed.push('Claude Desktop');
        } else {
          warnings.push(
            `Claude Desktop is officially supported only on macOS and Windows; skipping Desktop install on ${platform}.`
          );
        }
      }

      let version: string | undefined;
      if (!dryRun && shouldInstallCli) {
        try {
          const versionRes = await execa('claude', ['--version'], { shell: false });
          version = versionRes.stdout.trim();
        } catch {
          version = skippedCli ? 'already installed' : 'installed (path refresh required)';
        }
      }

      return {
        success: true,
        installed,
        skipped,
        warnings,
        commandsExecuted,
        dryRun,
        version,
      };
    } catch (err: unknown) {
      return {
        success: false,
        installed,
        skipped,
        warnings,
        commandsExecuted,
        dryRun,
        error: formatErrorMessage(err),
      };
    }
  }
}
