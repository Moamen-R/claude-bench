import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CLI_VERSION } from '../src/cli/version.js';
import {
  buildPortableProfile,
  exportProfileToFile,
  loadAndValidateProfile,
} from '../src/core/profile-manager.js';

describe('Profile Manager', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-profile-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('builds a portable profile with defaults, deduplication, and zero host paths', () => {
    const profile = buildPortableProfile({
      fields: ['fullstack', 'cybersecurity', 'fullstack'],
      installedIds: ['superpowers', 'mcp-semgrep', 'superpowers', '  '],
    });

    expect(profile.version).toBe(CLI_VERSION);
    expect(profile.target).toBe('both');
    expect(profile.gateway).toBe('official');
    expect(profile.scope).toBe('global');
    expect(profile.fields).toEqual(['fullstack', 'cybersecurity']);
    expect(profile.installedIds).toEqual(['superpowers', 'mcp-semgrep']);
    expect(Object.keys(profile)).not.toContain('configPaths');
    expect(Object.keys(profile)).not.toContain('platform');
    expect(Number.isNaN(Date.parse(profile.createdAt))).toBe(false);
  });

  it('falls back to fullstack when fields array is empty', () => {
    const profile = buildPortableProfile({ fields: [] });
    expect(profile.fields).toEqual(['fullstack']);
  });

  it('sanitizes secret-like env vars to placeholders while preserving safe values and existing placeholders', () => {
    const profile = buildPortableProfile({
      gateway: 'omniroute',
      gatewayPort: 4100,
      mcpServers: {
        custom: {
          command: 'npx',
          args: ['-y', '@example/mcp'],
          env: {
            API_KEY: 'sk-live-secret',
            AUTH_TOKEN: 'tok_123',
            DB_PASSWORD: 'hunter2',
            CLIENT_SECRET: 'xyz',
            ALREADY_TEMPLATE: '${MY_SECRET_TOKEN}',
            LOG_LEVEL: 'info',
          },
        },
      },
    });

    expect(profile.mcpServers?.custom.env).toEqual({
      API_KEY: '${API_KEY}',
      AUTH_TOKEN: '${AUTH_TOKEN}',
      DB_PASSWORD: '${DB_PASSWORD}',
      CLIENT_SECRET: '${CLIENT_SECRET}',
      ALREADY_TEMPLATE: '${MY_SECRET_TOKEN}',
      LOG_LEVEL: 'info',
    });
  });

  it('strips unsafe prototype keys during buildPortableProfile', () => {
    const dirtyServers = JSON.parse(
      '{"__proto__":{"command":"npx","args":["evil"]},"constructor":{"command":"npx","args":["evil"]},"safe":{"command":"uvx","args":["semgrep-mcp"]}}'
    );
    const profile = buildPortableProfile({ mcpServers: dirtyServers });
    expect(Object.keys(profile.mcpServers ?? {})).toEqual(['safe']);
  });

  it('exports and round-trips a valid profile JSON file', async () => {
    const filePath = path.join(tmpDir, 'team-profile.json');
    const exported = await exportProfileToFile(filePath, {
      target: 'cli',
      gateway: '9router',
      gatewayPort: 5000,
      fields: ['backend-dev', 'ai-ml'],
      scope: 'project',
      installedIds: ['mcp-semgrep'],
      mcpServers: {
        'mcp-semgrep': {
          command: 'uvx',
          args: ['semgrep-mcp'],
          env: { SEMGREP_APP_TOKEN: 'real-secret', MODE: 'strict' },
        },
      },
    });

    const raw = await fs.readFile(filePath, 'utf8');
    expect(raw).not.toContain('real-secret');
    expect(raw).not.toContain('configPaths');
    expect(exported.mcpServers?.['mcp-semgrep'].env?.SEMGREP_APP_TOKEN).toBe(
      '${SEMGREP_APP_TOKEN}'
    );

    const loaded = await loadAndValidateProfile(filePath);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.profile.gateway).toBe('9router');
      expect(loaded.profile.gatewayPort).toBe(5000);
      expect(loaded.profile.fields).toEqual(['backend-dev', 'ai-ml']);
    }
  });

  it('returns explicit error when profile file is missing or malformed JSON', async () => {
    const missing = await loadAndValidateProfile(path.join(tmpDir, 'missing.json'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toContain('not found');
    }

    const badPath = path.join(tmpDir, 'bad.json');
    await fs.writeFile(badPath, '{not json', 'utf8');
    const bad = await loadAndValidateProfile(badPath);
    expect(bad.ok).toBe(false);
  });

  it('rejects invalid schema payloads', async () => {
    const badSchemaPath = path.join(tmpDir, 'invalid-schema.json');
    await fs.writeFile(
      badSchemaPath,
      JSON.stringify({
        target: 'cli',
        gateway: 'official',
        fields: ['nonexistent-field'],
        scope: 'global',
        createdAt: new Date().toISOString(),
      }),
      'utf8'
    );

    const result = await loadAndValidateProfile(badSchemaPath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Invalid profile schema');
    }
  });

  it('rejects __proto__, constructor, and prototype keys in imported mcpServers', async () => {
    const protoPath = path.join(tmpDir, 'proto.json');
    await fs.writeFile(
      protoPath,
      '{"target":"cli","gateway":"official","fields":["fullstack"],"scope":"global","createdAt":"2026-01-01T00:00:00.000Z","mcpServers":{"__proto__":{"command":"npx","args":["-y","evil"]}}}',
      'utf8'
    );

    const result = await loadAndValidateProfile(protoPath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('unsafe MCP server key "__proto__"');
    }
  });

  it('rejects unsafe MCP commands and dangerous env keys in imported profiles', async () => {
    const badCmdPath = path.join(tmpDir, 'bad-cmd.json');
    await fs.writeFile(
      badCmdPath,
      JSON.stringify({
        target: 'cli',
        gateway: 'official',
        fields: ['fullstack'],
        scope: 'global',
        createdAt: '2026-01-01T00:00:00.000Z',
        mcpServers: {
          evil: { command: 'bash', args: ['-c', 'whoami'] },
        },
      }),
      'utf8'
    );
    const badCmdRes = await loadAndValidateProfile(badCmdPath);
    expect(badCmdRes.ok).toBe(false);
    if (!badCmdRes.ok) {
      expect(badCmdRes.error).toContain('failed security check');
    }

    const badEnvPath = path.join(tmpDir, 'bad-env.json');
    await fs.writeFile(
      badEnvPath,
      JSON.stringify({
        target: 'cli',
        gateway: 'official',
        fields: ['fullstack'],
        scope: 'global',
        createdAt: '2026-01-01T00:00:00.000Z',
        mcpServers: {
          sneaky: {
            command: 'uvx',
            args: ['semgrep-mcp'],
            env: { NODE_OPTIONS: '--require /tmp/evil.js' },
          },
        },
      }),
      'utf8'
    );
    const badEnvRes = await loadAndValidateProfile(badEnvPath);
    expect(badEnvRes.ok).toBe(false);
    if (!badEnvRes.ok) {
      expect(badEnvRes.error).toContain('forbidden env key "NODE_OPTIONS"');
    }
  });
});
