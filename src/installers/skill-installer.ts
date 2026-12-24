import fs from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { formatErrorMessage } from '../core/fs-utils.js';
import { SecurityAuditor } from '../core/security-auditor.js';
import { OSDetector } from '../core/os-detector.js';
import type { RegistryItem, ScopeMode } from '../core/schema.js';

export interface SkillProgressEvent {
  completed: number;
  total: number;
  currentItem: string;
  status: 'installing' | 'installed' | 'cached' | 'failed';
  installedCount: number;
  cachedCount: number;
  failedCount: number;
  error?: string;
}

export type SkillProgressCallback = (progress: SkillProgressEvent) => void;

export interface SkillInstallOptions {
  scope?: ScopeMode;
  dryRun?: boolean;
  concurrency?: number;
  timeoutMs?: number;
  force?: boolean;
  onProgress?: SkillProgressCallback;
}

export interface SkillInstallFailure {
  item: string;
  error: string;
}

export interface SkillInstallBatchResult {
  success: boolean;
  installed: string[];
  cached: string[];
  failed: SkillInstallFailure[];
  commandsExecuted: string[];
  dryRun: boolean;
}

const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 10;
const DEFAULT_TIMEOUT_MS = 45000;

function isTimedOutError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'timedOut' in err &&
    Boolean((err as { timedOut: unknown }).timedOut)
  );
}

function isSkillsCliInvocation(binary: string, args: readonly string[]): boolean {
  if (binary === 'skills' || binary.endsWith('/skills')) {
    return true;
  }
  if (binary === 'npx' || binary.endsWith('/npx')) {
    return args[0] === 'skills' || ((args[0] === '-y' || args[0] === '--yes') && args[1] === 'skills');
  }
  return false;
}

function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (ch === '\\' && !inSingle && i + 1 < input.length) {
      current += input[++i];
      hasToken = true;
      continue;
    }

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

const SCOPE_FLAGS = new Set(['-g', '--global', '-p', '--project']);

export class SkillInstaller {
  constructor(
    private readonly auditor: SecurityAuditor = new SecurityAuditor(),
    private readonly detector: OSDetector = new OSDetector()
  ) {}

  extractSkillName(item: RegistryItem): string {
    const match = item.installCommand.match(/--skill\s+([^\s]+)/);
    if (match?.[1]) {
      return match[1];
    }
    const repoMatch = item.installCommand.match(/skills\s+add\s+([^\s]+)/);
    if (repoMatch?.[1]) {
      const lastSegment = repoMatch[1].split('/').filter(Boolean).at(-1);
      if (lastSegment) {
        return lastSegment;
      }
    }
    return item.id;
  }

  isSkillCached(item: RegistryItem, skillsDir: string): boolean {
    const skillName = this.extractSkillName(item);
    const resolvedSkillsDir = path.resolve(skillsDir);
    const candidates = [
      path.join(resolvedSkillsDir, skillName),
      path.join(resolvedSkillsDir, item.id),
    ];

    for (const targetPath of candidates) {
      const resolvedTarget = path.resolve(targetPath);
      if (!resolvedTarget.startsWith(resolvedSkillsDir + path.sep)) {
        continue;
      }
      try {
        if (fs.statSync(resolvedTarget).isDirectory() && fs.readdirSync(resolvedTarget).length > 0) {
          return true;
        }
      } catch {
        // Directory missing or unreadable; continue checking next candidate.
      }
    }
    return false;
  }

  buildInstallArgs(
    item: RegistryItem,
    options: SkillInstallOptions = {}
  ): { binary: string; args: string[] } {
    const tokens = tokenizeCommand(item.installCommand.trim());
    const binary = tokens[0] ?? '';
    let args = tokens.slice(1);

    if (isSkillsCliInvocation(binary, args)) {
      if (!args.includes('-y') && !args.includes('--yes')) {
        args.push('-y');
      }

      if (options.scope === 'global' || options.scope === 'project') {
        args = args.filter((arg) => !SCOPE_FLAGS.has(arg));
        args.push(options.scope === 'global' ? '-g' : '-p');
      }
    }

    return { binary, args };
  }

  async installBatch(
    items: RegistryItem[],
    options: SkillInstallOptions = {}
  ): Promise<SkillInstallBatchResult> {
    const {
      dryRun = false,
      scope = 'global',
      concurrency = DEFAULT_CONCURRENCY,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      force = false,
      onProgress,
    } = options;

    const installed: string[] = [];
    const cached: string[] = [];
    const failed: SkillInstallFailure[] = [];
    const commandsExecuted: string[] = [];

    const total = items.length;
    let completed = 0;

    const skillsDir = this.detector.resolveConfigPaths(scope).skillsDir;

    const notify = (
      currentItem: string,
      status: SkillProgressEvent['status'],
      error?: string
    ) => {
      onProgress?.({
        completed,
        total,
        currentItem,
        status,
        installedCount: installed.length,
        cachedCount: cached.length,
        failedCount: failed.length,
        error,
      });
    };

    const validItems: RegistryItem[] = [];
    for (const item of items) {
      const audit = this.auditor.auditRegistryItem(item);
      if (!audit.valid) {
        const errorMsg = audit.issues.join('; ');
        completed++;
        failed.push({ item: item.id, error: errorMsg });
        notify(item.name || item.id, 'failed', errorMsg);
      } else {
        validItems.push(item);
      }
    }

    const limit = Math.max(1, Math.min(concurrency, MAX_CONCURRENCY));
    let nextIndex = 0;

    const processItem = async (item: RegistryItem): Promise<void> => {
      const label = item.name || item.id;
      const { binary, args } = this.buildInstallArgs(item, { scope });
      const commandStr = [binary, ...args].join(' ');

      if (dryRun) {
        commandsExecuted.push(commandStr);
        installed.push(item.id);
        completed++;
        notify(label, 'installed');
        return;
      }

      if (!force && this.isSkillCached(item, skillsDir)) {
        cached.push(item.id);
        installed.push(item.id);
        completed++;
        notify(label, 'cached');
        return;
      }

      commandsExecuted.push(commandStr);
      notify(label, 'installing');

      try {
        await execa(binary, args, {
          shell: false,
          timeout: timeoutMs,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        installed.push(item.id);
        completed++;
        notify(label, 'installed');
      } catch (err: unknown) {
        const errorMsg = isTimedOutError(err)
          ? `Timed out after ${timeoutMs}ms`
          : formatErrorMessage(err);
        failed.push({ item: item.id, error: errorMsg });
        completed++;
        notify(label, 'failed', errorMsg);
      }
    };

    const workerCount = Math.min(limit, validItems.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < validItems.length) {
        const item = validItems[nextIndex++];
        await processItem(item);
      }
    });

    await Promise.all(workers);

    return {
      success: failed.length === 0,
      installed,
      cached,
      failed,
      commandsExecuted,
      dryRun,
    };
  }
}
