import { isPlainObject, isSafeRecordKey } from './fs-utils.js';
import type { RegistryItem } from './schema.js';

export interface ValidationResult {
  safe: boolean;
  reason?: string;
}

export interface ItemAuditResult {
  valid: boolean;
  issues: string[];
}

export const MIN_TRUST_SCORE = 50;

const SAFE_BOOTSTRAP_COMMANDS = new Set([
  'curl -fsSL https://claude.ai/install.sh | bash',
  'irm https://claude.ai/install.ps1 | iex',
]);

const DANGEROUS_ENV_KEYS = new Set([
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'BASH_ENV',
  'ENV',
  'PATH',
  'HOME',
  'SHELL',
  'IFS',
]);

export function isDangerousEnvKey(key: string): boolean {
  return DANGEROUS_ENV_KEYS.has(key.toUpperCase());
}

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const FULLWIDTH_SHELL_PATTERN = /[\uFF00-\uFF5E\u2028\u2029]/;
const REMOTE_SCHEME_PATTERN = /(?:https?:\/\/|git\+|file:)/i;
const UNSAFE_FLAG_PATTERN = /(?:^|\s)(?:-e|--eval|-c|--command|--package|--manifest|--HEAD)(?=\s|$|=)/i;
const UNSAFE_ARG_FLAG_PATTERN = /^(?:-e|--eval|-c|--command|--package|--manifest|--HEAD)(?:=|$)/i;
const NPX_INTERPRETER_PATTERN =
  /^npx\s+(?:(?:-y|--yes)\s+)?(?:node|sh|bash|zsh|powershell|pwsh|cmd|python|python3|perl|ruby|deno|bun)(?=\s|$)/i;

const DANGEROUS_PATTERNS: readonly RegExp[] = [
  CONTROL_CHAR_PATTERN, // Prevents newline, tab, vertical-tab, NUL, and control char injection
  FULLWIDTH_SHELL_PATTERN, // Prevents fullwidth homoglyph punctuation and Unicode line separators
  /[;&|`$]/, // Shell operators & command substitution
  /[<>]/, // All input/output redirections
  /\b(rm\s+-rf|rmdir\s+\/s|del\s+\/f)\b/i,
  /\b(curl|wget|fetch)\b.*\|\s*(bash|sh|zsh|powershell|iex)/i,
  /\b(base64\s+-d|certutil\s+-decode)\b/i,
  /\b(sudo|su)\s+/i,
  REMOTE_SCHEME_PATTERN, // Unverified remote URLs/tarballs/git+ repos/file: URLs
  UNSAFE_FLAG_PATTERN, // Inline eval/command/manifest/package override flags
  NPX_INTERPRETER_PATTERN, // Arbitrary interpreter execution via npx
];

const DANGEROUS_ARG_PATTERNS: readonly RegExp[] = [
  CONTROL_CHAR_PATTERN,
  FULLWIDTH_SHELL_PATTERN,
  /[;&|`$<>]/,
  REMOTE_SCHEME_PATTERN,
  UNSAFE_ARG_FLAG_PATTERN,
];

const ALLOWED_COMMAND_PREFIXES: readonly string[] = [
  'npx -y skills add',
  'npx skills add',
  'npx ',
  'uvx ',
  'npm install -g',
  'uv tool install',
  'brew install',
  'winget install',
];

const ALLOWED_REPO_HOSTS = new Set(['github.com', 'gitlab.com']);

export class SecurityAuditor {
  validateInstallCommand(command: string): ValidationResult {
    if (!command || typeof command !== 'string') {
      return { safe: false, reason: 'Command must be a non-empty string.' };
    }

    const trimmed = command.trim();

    if (SAFE_BOOTSTRAP_COMMANDS.has(trimmed)) {
      return { safe: true };
    }

    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(trimmed)) {
        return {
          safe: false,
          reason: `Command contains forbidden shell pattern: ${pattern.source}`,
        };
      }
    }

    const hasAllowedPrefix = ALLOWED_COMMAND_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
    if (!hasAllowedPrefix) {
      return {
        safe: false,
        reason: 'Command does not start with an authorized package manager prefix.',
      };
    }

    return { safe: true };
  }

  validateRepoUrl(url: string): ValidationResult {
    if (!url || typeof url !== 'string') {
      return { safe: false, reason: 'URL must be a non-empty string.' };
    }

    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        return { safe: false, reason: 'Repository URL must use HTTPS.' };
      }
      if (parsed.username || parsed.password) {
        return { safe: false, reason: 'Repository URL must not contain embedded credentials.' };
      }
      // Exact hostname match to prevent subdomain spoofing (e.g. github.com.attacker.com)
      if (!ALLOWED_REPO_HOSTS.has(parsed.hostname.toLowerCase())) {
        return { safe: false, reason: 'Repository host must be github.com or gitlab.com.' };
      }
      return { safe: true };
    } catch {
      return { safe: false, reason: 'Invalid URL format.' };
    }
  }

  auditRegistryItem(item: RegistryItem): ItemAuditResult {
    if (!item || typeof item !== 'object') {
      return { valid: false, issues: ['Item must be an object.'] };
    }

    const issues: string[] = [];

    const cmdResult = this.validateInstallCommand(item.installCommand);
    if (!cmdResult.safe) {
      issues.push(`Install command invalid: ${cmdResult.reason}`);
    }

    const urlResult = this.validateRepoUrl(item.repoUrl);
    if (!urlResult.safe) {
      issues.push(`Repository URL invalid: ${urlResult.reason}`);
    }

    if (item.mcpConfig !== undefined) {
      if (
        !isPlainObject(item.mcpConfig) ||
        typeof item.mcpConfig.command !== 'string' ||
        item.mcpConfig.command.trim().length === 0 ||
        !Array.isArray(item.mcpConfig.args) ||
        !item.mcpConfig.args.every((arg) => typeof arg === 'string')
      ) {
        issues.push('MCP config invalid: must have non-empty command string and string args array.');
      } else {
        const combined = [item.mcpConfig.command, ...item.mcpConfig.args].join(' ');
        const mcpCheck = this.validateInstallCommand(combined);
        if (!mcpCheck.safe) {
          issues.push(`MCP config command invalid: ${mcpCheck.reason}`);
        } else {
          for (const arg of item.mcpConfig.args) {
            const unsafeArg = DANGEROUS_ARG_PATTERNS.find((pattern) => pattern.test(arg));
            if (unsafeArg) {
              issues.push(`MCP config argument invalid: forbidden pattern ${unsafeArg.source}`);
              break;
            }
          }
        }

        if (item.mcpConfig.env !== undefined) {
          if (!isPlainObject(item.mcpConfig.env)) {
            issues.push('MCP config env invalid: must be a plain object.');
          } else {
            for (const [key, value] of Object.entries(item.mcpConfig.env)) {
              if (!isSafeRecordKey(key)) {
                issues.push(`MCP config env key forbidden: ${key}`);
              } else if (isDangerousEnvKey(key)) {
                issues.push(`MCP config env key forbidden: ${key}`);
              }
              if (typeof value !== 'string' || /[\x00\r\n]/.test(value)) {
                issues.push(`MCP config env value invalid for key: ${key}`);
              }
            }
          }
        }
      }
    }

    const trustScore = typeof item.trustScore === 'number' ? item.trustScore : 0;
    if (trustScore < MIN_TRUST_SCORE) {
      issues.push(`Trust score ${trustScore} is below minimum required ${MIN_TRUST_SCORE}`);
    }

    return {
      valid: issues.length === 0,
      issues,
    };
  }
}
