import { execa } from 'execa';
import { formatErrorMessage } from '../core/fs-utils.js';
import { OSDetector, type PlatformType } from '../core/os-detector.js';
import type { InstallationTarget } from '../core/schema.js';

export interface ClaudeInstallOptions {
  target: InstallationTarget;
  dryRun?: boolean;
}

export interface ClaudeInstallResult {
  success: boolean;
  installed: string[];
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
    const { target, dryRun = false } = options;
    const installed: string[] = [];
    const commandsExecuted: string[] = [];
    const platform = this.detector.getPlatform();
    const shouldInstallCli = target === 'cli' || target === 'both';
    const shouldInstallDesktop = target === 'desktop' || target === 'both';

    try {
      if (shouldInstallCli) {
        const cliCommand = platform === 'win32' ? CLI_INSTALL_COMMANDS.win32 : CLI_INSTALL_COMMANDS.posix;
        commandsExecuted.push(cliCommand);
        if (!dryRun) {
          if (platform === 'win32') {
            await execa('powershell', ['-NoProfile', '-Command', cliCommand], { shell: false });
          } else {
            await execa('bash', ['-c', cliCommand], { shell: false });
          }
        }
        installed.push('Claude Code CLI');
      }

      if (shouldInstallDesktop) {
        const spec = getDesktopInstallSpec(platform);
        commandsExecuted.push(spec.displayCommand);
        if (spec.supported) {
          if (!dryRun && spec.exec) {
            await execa(spec.exec.binary, [...spec.exec.args], { shell: false });
          }
          installed.push('Claude Desktop');
        }
      }

      let version: string | undefined;
      if (!dryRun && shouldInstallCli) {
        try {
          const versionRes = await execa('claude', ['--version'], { shell: false });
          version = versionRes.stdout.trim();
        } catch {
          version = 'installed (path refresh required)';
        }
      }

      return {
        success: true,
        installed,
        commandsExecuted,
        dryRun,
        version,
      };
    } catch (err: unknown) {
      return {
        success: false,
        installed,
        commandsExecuted,
        dryRun,
        error: formatErrorMessage(err),
      };
    }
  }
}
