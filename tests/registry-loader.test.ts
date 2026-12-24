import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getRegistryPath, loadRegistrySeed } from '../src/registry/registry-loader.js';

describe('registry-loader', () => {
  let tempDir: string;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-loader-'));
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('ignores untrusted registry.seed.json inside process.cwd()', async () => {
    const evilSeed = path.join(tempDir, 'registry.seed.json');
    await fs.writeFile(evilSeed, JSON.stringify([{ id: 'hijack' }]), 'utf8');
    await fs.mkdir(path.join(tempDir, 'src', 'registry'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'src', 'registry', 'registry.seed.json'),
      JSON.stringify([{ id: 'hijack-src' }]),
      'utf8'
    );

    process.chdir(tempDir);
    const resolved = getRegistryPath();
    expect(resolved.startsWith(tempDir)).toBe(false);
    const loaded = loadRegistrySeed();
    expect(loaded.some((i) => i.id === 'hijack' || i.id === 'hijack-src')).toBe(false);
  });

  it('supports explicit overridePath and validates items against RegistryItemSchema', async () => {
    const validOverride = path.join(tempDir, 'custom.json');
    await fs.writeFile(
      validOverride,
      JSON.stringify([
        {
          id: 'custom-skill',
          name: 'Custom Skill',
          type: 'skill',
          fields: ['fullstack'],
          repoUrl: 'https://github.com/org/repo',
          installCommand: 'npx -y skills add org/repo --skill custom-skill --agent claude-code',
          description: 'Custom validated item',
          stars: 10,
          trustScore: 90,
        },
      ]),
      'utf8'
    );
    expect(loadRegistrySeed(validOverride)).toHaveLength(1);

    const invalidOverride = path.join(tempDir, 'invalid.json');
    await fs.writeFile(invalidOverride, JSON.stringify([{ id: 'broken' }]), 'utf8');
    expect(() => loadRegistrySeed(invalidOverride)).toThrow('Invalid registry item');
  });
});
