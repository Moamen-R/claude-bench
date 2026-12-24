import path from 'node:path';
import { execa } from 'execa';
import { loadRegistrySeed } from '../registry/registry-loader.js';
import { formatErrorMessage, isPlainObject, readJsonObject } from './fs-utils.js';
import { OSDetector } from './os-detector.js';
import { RegistryItemSchema, type ScopeMode } from './schema.js';
import { buildGatewayUrl } from '../installers/gateway-config.js';

export interface DiagnosticCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

export interface DiagnosticsReport {
  checks: DiagnosticCheck[];
  hasFailures: boolean;
}

export interface DiagnosticsOptions {
  scope?: ScopeMode;
  projectRoot?: string;
  gatewayPort?: number;
  probeDaemon?: boolean;
  detector?: OSDetector;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  execVersion?: (binary: string, args: string[]) => Promise<string | null>;
}

const MIN_NODE_MAJOR = 20;
const MIN_GIT_MAJOR = 2;
const MIN_GIT_MINOR = 30;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

async function defaultExecVersion(binary: string, args: string[]): Promise<string | null> {
  try {
    const result = await execa(binary, args, {
      shell: false,
      timeout: DEFAULT_PROBE_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const text = result.stdout.trim() || result.stderr.trim();
    return text ? text.split('\n')[0].trim() : null;
  } catch {
    return null;
  }
}

function parseGitVersion(raw: string): { major: number; minor: number; display: string } | null {
  const match = raw.match(/git version\s+(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] ? `.${match[3]}` : '';
  return { major, minor, display: `v${major}.${minor}${patch}` };
}

function classifyJsonError(error: string): string {
  if (/expected an object/i.test(error)) {
    return 'Expected JSON object at root';
  }
  if (/Failed to parse/i.test(error)) {
    return 'Invalid JSON syntax';
  }
  return error;
}

async function checkJsonConfigHealth(
  name: string,
  filePath: string
): Promise<{ check: DiagnosticCheck; exists: boolean; data?: Record<string, unknown> }> {
  const result = await readJsonObject(filePath, name);
  if (!result.exists) {
    return {
      exists: false,
      check: { name, status: 'ok', detail: 'File does not exist yet (clean state)' },
    };
  }
  if (!result.ok) {
    return {
      exists: true,
      check: { name, status: 'fail', detail: classifyJsonError(result.error) },
    };
  }
  return {
    exists: true,
    data: result.data,
    check: { name, status: 'ok', detail: 'Valid JSON object' },
  };
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

async function probeLocalGateway(
  targetUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<DiagnosticCheck> {
  const name = 'Gateway Daemon';
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { name, status: 'fail', detail: 'Invalid ANTHROPIC_BASE_URL configured' };
  }

  if (!isLoopbackHost(parsed.hostname)) {
    return {
      name,
      status: 'ok',
      detail: `Configured remote endpoint (${parsed.hostname}); local probe skipped`,
    };
  }

  const probeOrigin = `${parsed.protocol}//${parsed.host}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(probeOrigin, {
      method: 'GET',
      signal: controller.signal,
    });
    return {
      name,
      status: 'ok',
      detail: `Reachable at ${probeOrigin} (HTTP ${response.status})`,
    };
  } catch (err: unknown) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? `timed out after ${timeoutMs}ms`
        : formatErrorMessage(err);
    return {
      name,
      status: 'warn',
      detail: `Not reachable at ${probeOrigin} (${reason})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function checkRegistryIntegrity(): DiagnosticCheck {
  const name = 'Registry Catalog';
  try {
    const items = loadRegistrySeed();
    if (!Array.isArray(items) || items.length === 0) {
      return { name, status: 'fail', detail: 'Registry catalog is empty' };
    }

    let invalidCount = 0;
    for (const item of items) {
      if (!RegistryItemSchema.safeParse(item).success) {
        invalidCount++;
      }
    }

    if (invalidCount > 0) {
      return {
        name,
        status: 'fail',
        detail: `${invalidCount} of ${items.length} registry item(s) failed schema validation`,
      };
    }

    return {
      name,
      status: 'ok',
      detail: `${items.length} valid registry items loaded`,
    };
  } catch (err: unknown) {
    return {
      name,
      status: 'fail',
      detail: `Failed to load registry: ${formatErrorMessage(err)}`,
    };
  }
}

/**
 * Runs read-only environment, config, gateway, and registry diagnostics.
 */
export async function runDiagnostics(options: DiagnosticsOptions = {}): Promise<DiagnosticsReport> {
  const detector = options.detector ?? new OSDetector();
  const scope = options.scope ?? 'global';
  const projectRoot = options.projectRoot ?? process.cwd();
  const probeDaemon = options.probeDaemon ?? true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const execVersion = options.execVersion ?? defaultExecVersion;

  const nodeVer = process.version;
  const nodeMajor = parseInt(nodeVer.replace(/^v/, '').split('.')[0], 10);

  const [gitExists, claudeExists, uvxExists, omnirouteExists, nineRouterExists] = await Promise.all([
    detector.checkCommandExists('git'),
    detector.checkCommandExists('claude'),
    detector.checkCommandExists('uvx'),
    detector.checkCommandExists('omniroute'),
    detector.checkCommandExists('9router'),
  ]);

  const [gitRawVersion, claudeRawVersion] = await Promise.all([
    gitExists ? execVersion('git', ['--version']) : Promise.resolve(null),
    claudeExists ? execVersion('claude', ['--version']) : Promise.resolve(null),
  ]);

  const globalPaths = detector.resolveConfigPaths('global');
  const projectMcpPath = path.join(projectRoot, '.mcp.json');

  const [settingsResult, desktopResult, projectMcpResult] = await Promise.all([
    checkJsonConfigHealth('Claude Settings JSON', globalPaths.claudeCodeSettings),
    checkJsonConfigHealth('Claude Desktop JSON', globalPaths.claudeDesktopConfig),
    checkJsonConfigHealth('Project .mcp.json', projectMcpPath),
  ]);

  let gitCheck: DiagnosticCheck;
  if (!gitExists) {
    gitCheck = { name: 'Git Version Control', status: 'fail', detail: 'Not found on PATH' };
  } else if (gitRawVersion) {
    const parsedGit = parseGitVersion(gitRawVersion);
    if (!parsedGit) {
      gitCheck = {
        name: 'Git Version Control',
        status: 'ok',
        detail: `Found on PATH (${gitRawVersion})`,
      };
    } else if (
      parsedGit.major > MIN_GIT_MAJOR ||
      (parsedGit.major === MIN_GIT_MAJOR && parsedGit.minor >= MIN_GIT_MINOR)
    ) {
      gitCheck = {
        name: 'Git Version Control',
        status: 'ok',
        detail: `${parsedGit.display} (Minimum: ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR}.0)`,
      };
    } else {
      gitCheck = {
        name: 'Git Version Control',
        status: 'warn',
        detail: `${parsedGit.display} (Recommended: >= ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR}.0)`,
      };
    }
  } else {
    gitCheck = { name: 'Git Version Control', status: 'ok', detail: 'Found on PATH' };
  }

  const checks: DiagnosticCheck[] = [
    {
      name: 'Node.js Runtime',
      status: nodeMajor >= MIN_NODE_MAJOR ? 'ok' : 'fail',
      detail: `${nodeVer} (Minimum: v${MIN_NODE_MAJOR}.0.0)`,
    },
    gitCheck,
    {
      name: 'Claude Code CLI',
      status: claudeExists ? 'ok' : 'warn',
      detail: claudeExists
        ? claudeRawVersion
          ? `Installed (${claudeRawVersion})`
          : 'Installed on PATH'
        : 'Not found on PATH (run "claude-bench init" to install)',
    },
    {
      name: 'uvx Runtime',
      status: uvxExists ? 'ok' : 'warn',
      detail: uvxExists
        ? 'Installed on PATH'
        : 'Not found on PATH (required for Python MCP servers)',
    },
    {
      name: 'OmniRoute CLI',
      status: omnirouteExists ? 'ok' : 'warn',
      detail: omnirouteExists
        ? 'Installed globally'
        : 'Not installed (optional for OmniRoute gateway)',
    },
    {
      name: '9router CLI',
      status: nineRouterExists ? 'ok' : 'warn',
      detail: nineRouterExists
        ? 'Installed globally'
        : 'Not installed (optional for 9router gateway)',
    },
  ];

  // Probe local gateway daemon when explicitly requested or configured in global settings.json.
  if (probeDaemon) {
    const envBlock = settingsResult.data && isPlainObject(settingsResult.data.env)
      ? settingsResult.data.env
      : undefined;
    const configuredBaseUrl =
      envBlock && typeof envBlock.ANTHROPIC_BASE_URL === 'string'
        ? envBlock.ANTHROPIC_BASE_URL.trim()
        : undefined;

    const targetUrl =
      options.gatewayPort !== undefined
        ? buildGatewayUrl(options.gatewayPort)
        : configuredBaseUrl;

    if (targetUrl) {
      checks.push(await probeLocalGateway(targetUrl, timeoutMs, fetchImpl));
    }
  }

  checks.push(settingsResult.check, desktopResult.check);

  if (scope === 'project' || projectMcpResult.exists) {
    checks.push(projectMcpResult.check);
  }

  checks.push(checkRegistryIntegrity());

  return {
    checks,
    hasFailures: checks.some((c) => c.status === 'fail'),
  };
}
