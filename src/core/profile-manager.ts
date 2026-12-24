import { CLI_VERSION } from '../cli/version.js';
import { isPlainObject, isSafeRecordKey, readJsonObject, writeJsonAtomic } from './fs-utils.js';
import {
  UserProfileSchema,
  type FieldId,
  type GatewayMode,
  type InstallationTarget,
  type MCPServerConfig,
  type ScopeMode,
  type UserProfile,
} from './schema.js';
import { SecurityAuditor, isDangerousEnvKey } from './security-auditor.js';

export interface ExportProfileInput {
  target?: InstallationTarget;
  gateway?: GatewayMode;
  gatewayPort?: number;
  fields?: FieldId[];
  scope?: ScopeMode;
  installedIds?: string[];
  mcpServers?: Record<string, MCPServerConfig>;
}

export type ProfileLoadResult =
  | { ok: true; profile: UserProfile }
  | { ok: false; error: string };

const SECRET_ENV_KEY_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH/i;
const ENV_PLACEHOLDER_PATTERN = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

function sanitizeEnv(env: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isSafeRecordKey(key)) {
      continue;
    }
    if (SECRET_ENV_KEY_PATTERN.test(key) && !ENV_PLACEHOLDER_PATTERN.test(value)) {
      sanitized[key] = `\${${key}}`;
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sanitizeMcpServers(
  servers: Record<string, MCPServerConfig>
): Record<string, MCPServerConfig> | undefined {
  const sanitized: Record<string, MCPServerConfig> = {};
  let count = 0;

  for (const [name, config] of Object.entries(servers)) {
    if (!isSafeRecordKey(name)) {
      continue;
    }
    const nextConfig: MCPServerConfig = {
      command: config.command,
      args: [...config.args],
    };
    if (config.env && Object.keys(config.env).length > 0) {
      nextConfig.env = sanitizeEnv(config.env);
    }
    sanitized[name] = nextConfig;
    count++;
  }

  return count > 0 ? sanitized : undefined;
}

/**
 * Constructs a portable, secret-redacted UserProfile with zero host paths.
 */
export function buildPortableProfile(input: ExportProfileInput): UserProfile {
  const rawFields = input.fields && input.fields.length > 0 ? input.fields : (['fullstack'] as FieldId[]);
  const fields = Array.from(new Set(rawFields));
  const installedIds =
    input.installedIds && input.installedIds.length > 0
      ? Array.from(new Set(input.installedIds.filter((id) => id.trim().length > 0)))
      : undefined;
  const mcpServers = input.mcpServers ? sanitizeMcpServers(input.mcpServers) : undefined;

  const candidate: Record<string, unknown> = {
    version: CLI_VERSION,
    target: input.target ?? 'both',
    gateway: input.gateway ?? 'official',
    fields,
    scope: input.scope ?? 'global',
    createdAt: new Date().toISOString(),
  };

  if (input.gatewayPort !== undefined) {
    candidate.gatewayPort = input.gatewayPort;
  }
  if (installedIds && installedIds.length > 0) {
    candidate.installedIds = installedIds;
  }
  if (mcpServers) {
    candidate.mcpServers = mcpServers;
  }

  return UserProfileSchema.parse(candidate);
}

/**
 * Builds and atomically writes a portable UserProfile JSON lockfile.
 */
export async function exportProfileToFile(
  filePath: string,
  input: ExportProfileInput
): Promise<UserProfile> {
  const profile = buildPortableProfile(input);
  await writeJsonAtomic(filePath, profile, { mode: 0o600 });
  return profile;
}

/**
 * Reads, strictly validates, and security-audits an imported team profile JSON file.
 */
export async function loadAndValidateProfile(
  filePath: string,
  auditor: SecurityAuditor = new SecurityAuditor()
): Promise<ProfileLoadResult> {
  const readResult = await readJsonObject(filePath, 'profile JSON');
  if (!readResult.exists) {
    return { ok: false, error: `Profile file not found at ${filePath}` };
  }
  if (!readResult.ok) {
    return { ok: false, error: readResult.error };
  }

  // Inspect raw own keys before Zod parsing so prototype-pollution keys cannot be silently dropped.
  const rawMcpServers = readResult.data.mcpServers;
  if (isPlainObject(rawMcpServers)) {
    for (const key of Object.keys(rawMcpServers)) {
      if (!isSafeRecordKey(key)) {
        return {
          ok: false,
          error: `Profile rejected: unsafe MCP server key "${key}".`,
        };
      }
      const rawServer = rawMcpServers[key];
      if (isPlainObject(rawServer) && isPlainObject(rawServer.env)) {
        for (const envKey of Object.keys(rawServer.env)) {
          if (!isSafeRecordKey(envKey)) {
            return {
              ok: false,
              error: `Profile rejected: unsafe env key "${envKey}" in MCP server "${key}".`,
            };
          }
        }
      }
    }
  }

  const parsed = UserProfileSchema.safeParse(readResult.data);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const issuePath = firstIssue?.path.join('.') || 'root';
    return {
      ok: false,
      error: `Invalid profile schema at "${issuePath}": ${firstIssue?.message || 'validation failed'}.`,
    };
  }

  const profile = parsed.data;
  if (profile.mcpServers) {
    for (const [serverName, config] of Object.entries(profile.mcpServers)) {
      if (!isSafeRecordKey(serverName)) {
        return {
          ok: false,
          error: `Profile rejected: unsafe MCP server key "${serverName}".`,
        };
      }

      const cmdString = [config.command, ...config.args].join(' ');
      const cmdCheck = auditor.validateInstallCommand(cmdString);
      if (!cmdCheck.safe) {
        return {
          ok: false,
          error: `Profile rejected: MCP server "${serverName}" failed security check: ${cmdCheck.reason}`,
        };
      }

      if (config.env) {
        for (const envKey of Object.keys(config.env)) {
          if (!isSafeRecordKey(envKey)) {
            return {
              ok: false,
              error: `Profile rejected: unsafe env key "${envKey}" in MCP server "${serverName}".`,
            };
          }
          if (isDangerousEnvKey(envKey)) {
            return {
              ok: false,
              error: `Profile rejected: forbidden env key "${envKey}" in MCP server "${serverName}".`,
            };
          }
        }
      }
    }
  }

  return { ok: true, profile };
}
