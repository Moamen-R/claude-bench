import { describe, it, expect } from 'vitest';
import {
  FieldIdSchema,
  ItemTypeSchema,
  RegistryItemSchema,
  UserProfileSchema,
  MCPServerConfigSchema,
  GatewayModeSchema,
  CANONICAL_FIELDS,
} from '../src/core/schema.js';

import { CLI_VERSION } from '../src/cli/version.js';

describe('Core Schema Validation', () => {
  it('validates all 13 canonical Field IDs', () => {
    expect(CANONICAL_FIELDS).toHaveLength(13);
    expect(CANONICAL_FIELDS).toContain('fullstack');
    expect(CANONICAL_FIELDS).toContain('cybersecurity');
    expect(CANONICAL_FIELDS).toContain('video-editing');
    expect(CANONICAL_FIELDS).toContain('researcher');
    expect(CANONICAL_FIELDS).toContain('marketing');
    expect(CANONICAL_FIELDS).toContain('mobile-dev');
    expect(CANONICAL_FIELDS).toContain('desktop-dev');
    expect(CANONICAL_FIELDS).toContain('ios-dev');
    expect(CANONICAL_FIELDS).toContain('backend-dev');
    expect(CANONICAL_FIELDS).toContain('frontend-dev');
    expect(CANONICAL_FIELDS).toContain('software-eng');
    expect(CANONICAL_FIELDS).toContain('data-engineering');
    expect(CANONICAL_FIELDS).toContain('ai-ml');

    CANONICAL_FIELDS.forEach((field) => {
      expect(FieldIdSchema.safeParse(field).success).toBe(true);
    });

    expect(FieldIdSchema.safeParse('invalid-field').success).toBe(false);
  });

  it('validates item types', () => {
    ['skill', 'plugin', 'mcp', 'cli-anything'].forEach((type) => {
      expect(ItemTypeSchema.safeParse(type).success).toBe(true);
    });
    expect(ItemTypeSchema.safeParse('unknown').success).toBe(false);
  });

  it('validates a valid RegistryItem', () => {
    const validItem = {
      id: 'shadcn-ui',
      name: 'shadcn/ui component helper',
      type: 'skill',
      fields: ['fullstack', 'frontend-dev'],
      repoUrl: 'https://github.com/shadcn-ui/ui',
      installCommand: 'npx -y skills add shadcn/ui --skill add-component --agent claude-code',
      description: 'Add shadcn/ui components easily',
      stars: 12500,
      trustScore: 98,
    };

    const result = RegistryItemSchema.safeParse(validItem);
    expect(result.success).toBe(true);
  });

  it('validates MCP server config schema', () => {
    const mcpConfig = {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/db'],
      env: {
        DEBUG: 'true',
      },
    };
    expect(MCPServerConfigSchema.safeParse(mcpConfig).success).toBe(true);
  });

  it('validates UserProfile schema and defaults version to CLI_VERSION', () => {
    const profile = {
      target: 'both',
      gateway: 'omniroute',
      gatewayPort: 4100,
      fields: ['fullstack', 'cybersecurity'],
      scope: 'global',
      installedIds: ['superpowers', 'mcp-semgrep'],
      mcpServers: {
        'mcp-semgrep': { command: 'uvx', args: ['semgrep-mcp'] },
      },
      createdAt: new Date().toISOString(),
    };
    const parsed = UserProfileSchema.safeParse(profile);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.version).toBe(CLI_VERSION);
      expect(parsed.data.gatewayPort).toBe(4100);
      expect(parsed.data.installedIds).toEqual(['superpowers', 'mcp-semgrep']);
      expect(parsed.data.mcpServers?.['mcp-semgrep'].command).toBe('uvx');
    }
  });

  it('rejects out-of-range gatewayPort and empty installedIds entries', () => {
    const base = {
      target: 'cli',
      gateway: '9router',
      fields: ['backend-dev'],
      scope: 'project',
      createdAt: new Date().toISOString(),
    };
    expect(UserProfileSchema.safeParse({ ...base, gatewayPort: 0 }).success).toBe(false);
    expect(UserProfileSchema.safeParse({ ...base, gatewayPort: 70000 }).success).toBe(false);
    expect(UserProfileSchema.safeParse({ ...base, gatewayPort: 4000.5 }).success).toBe(false);
    expect(UserProfileSchema.safeParse({ ...base, installedIds: [''] }).success).toBe(false);
  });

  it('validates gateway modes including 9router', () => {
    expect(GatewayModeSchema.parse('official')).toBe('official');
    expect(GatewayModeSchema.parse('omniroute')).toBe('omniroute');
    expect(GatewayModeSchema.parse('9router')).toBe('9router');
    expect(GatewayModeSchema.safeParse('unknown').success).toBe(false);
  });
});
