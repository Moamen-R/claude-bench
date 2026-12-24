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

const DANGEROUS_PATTERNS: readonly RegExp[] = [
  /[\r\n]/, // Prevents newline-based multiline command injection
  /[;&|`$]/, // Shell operators & command substitution
  /\b(rm\s+-rf|rmdir\s+\/s|del\s+\/f)\b/i,
  /\b(curl|wget|fetch)\b.*\|\s*(bash|sh|zsh|powershell|iex)/i,
  /\b(base64\s+-d|certutil\s+-decode)\b/i,
  /\b(sudo|su)\s+/i,
  />\s*(\/etc\/|\/dev\/|C:\\Windows\\)/i,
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

    if (item.mcpConfig) {
      const combined = [item.mcpConfig.command, ...item.mcpConfig.args].join(' ');
      const mcpCheck = this.validateInstallCommand(combined);
      if (!mcpCheck.safe) {
        issues.push(`MCP config command invalid: ${mcpCheck.reason}`);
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
