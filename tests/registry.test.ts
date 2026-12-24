import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { RegistryItemSchema, type RegistryItem } from '../src/core/schema.js';
import { SecurityAuditor } from '../src/core/security-auditor.js';

const FORBIDDEN_PLACEHOLDER_ORGS = new Set([
  'fullstack-hub',
  'security-hub',
  'academic-skills',
  'marketing-hub',
  'mobile-hub',
  'desktop-hub',
  'apple-dev',
  'api-hub',
  'ui-hub',
  'se-hub',
  'data-hub',
  'ai-hub',
  'arch-skills',
  'devops-skills',
  'api-skills',
  'db-skills',
  'a11y-skills',
  'ui-skills',
  'design-skills',
  'perf-skills',
  'clean-code',
  'test-skills',
  'media-skills',
]);

describe('Registry Seed Catalog Validation', () => {
  const seedPath = path.resolve('src/registry/registry.seed.json');
  const auditor = new SecurityAuditor();

  it('verifies registry.seed.json exists and is a non-empty JSON array', () => {
    expect(existsSync(seedPath)).toBe(true);
    const items = JSON.parse(readFileSync(seedPath, 'utf8'));
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThanOrEqual(80);
  });

  it('validates every item conforms to RegistryItemSchema and passes SecurityAuditor', () => {
    const items: unknown[] = JSON.parse(readFileSync(seedPath, 'utf8'));
    items.forEach((item, idx) => {
      const parsed = RegistryItemSchema.safeParse(item);
      if (!parsed.success) {
        throw new Error(`Item at index ${idx} failed schema: ${JSON.stringify(parsed.error.errors)}`);
      }
      expect(parsed.success).toBe(true);

      const audit = auditor.auditRegistryItem(parsed.data);
      if (!audit.valid) {
        throw new Error(`Item ${parsed.data.id} failed security audit: ${audit.issues.join('; ')}`);
      }
      expect(audit.valid).toBe(true);
    });
  });

  it('enforces unique IDs and unique installCommands', () => {
    const items: RegistryItem[] = JSON.parse(readFileSync(seedPath, 'utf8'));
    const ids = new Set(items.map((i) => i.id));
    const cmds = new Set(items.map((i) => i.installCommand));
    expect(ids.size).toBe(items.length);
    expect(cmds.size).toBe(items.length);
  });

  it('enforces Zero Fabrication Policy (no synthetic placeholder orgs or boilerplate descriptions)', () => {
    const items: RegistryItem[] = JSON.parse(readFileSync(seedPath, 'utf8'));
    const boilerplate = /^Comprehensive .+ workflows, automated patterns, and engineering playbooks\.$/;

    for (const item of items) {
      expect(boilerplate.test(item.description)).toBe(false);
      expect(item.repoUrl).not.toContain('heygen-com/skills');

      const hostMatch = item.repoUrl.match(/github\.com\/([^/]+)\//);
      if (hostMatch) {
        expect(FORBIDDEN_PLACEHOLDER_ORGS.has(hostMatch[1])).toBe(false);
      }
    }

    const raw = readFileSync(seedPath, 'utf8');
    expect(raw).not.toContain('TODO');
    expect(raw).not.toContain('example.com');
    expect(raw).not.toContain('fake/skill');
  });

  it('contains verified MCP configs without known broken or deprecated packages', () => {
    const items: RegistryItem[] = JSON.parse(readFileSync(seedPath, 'utf8'));
    const mcpItems = items.filter((i) => i.type === 'mcp');
    expect(mcpItems.length).toBeGreaterThanOrEqual(6);

    for (const mcp of mcpItems) {
      expect(mcp.mcpConfig).toBeDefined();
      const joined = `${mcp.mcpConfig?.command} ${(mcp.mcpConfig?.args ?? []).join(' ')}`;
      expect(joined).not.toContain('@modelcontextprotocol/server-playwright');
      expect(joined).not.toContain('@modelcontextprotocol/server-postgres');
      expect(joined).not.toContain('@modelcontextprotocol/server-redis');
      expect(joined).not.toContain('@alibaba/open-code-review');
      expect(joined).not.toContain('whisper-mcp');
      expect(joined).not.toMatch(/@supabase\/mcp-server(\s|$)/);
      expect(joined).not.toMatch(/\barxiv-mcp(\s|$)/);
    }
  });

  it('ensures all programming fields include superpowers and open-code-review skills', () => {
    const items: RegistryItem[] = JSON.parse(readFileSync(seedPath, 'utf8'));
    const programmingFields = [
      'fullstack',
      'cybersecurity',
      'mobile-dev',
      'desktop-dev',
      'ios-dev',
      'backend-dev',
      'frontend-dev',
      'software-eng',
    ];

    for (const field of programmingFields) {
      const fieldItems = items.filter((item) => item.fields.includes(field as RegistryItem['fields'][number]));
      expect(fieldItems.some((item) => item.id.includes('superpowers'))).toBe(true);
      expect(fieldItems.some((item) => item.id.includes('open-code-review'))).toBe(true);
    }
  });
});
