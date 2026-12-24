import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  ClaudeMdGenerator,
  CLAUDE_MD_START_MARKER,
  CLAUDE_MD_END_MARKER,
} from '../src/generators/claude-md-generator.js';
import { BackupManager } from '../src/core/backup-manager.js';

describe('ClaudeMdGenerator', () => {
  const generator = new ClaudeMdGenerator();
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-bench-md-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('generates tailored CLAUDE.md wrapped in managed markers for single field', () => {
    const md = generator.generate(['fullstack']);
    expect(md).toContain(CLAUDE_MD_START_MARKER);
    expect(md).toContain(CLAUDE_MD_END_MARKER);
    expect(md).toContain('# CLAUDE.md');
    expect(md).toContain('Full Stack Web Developer');
    expect(md).toContain('Next.js');
    expect(md).toContain('shadcn/ui');
  });

  it('merges guidelines cleanly for multi-field selection', () => {
    const md = generator.generate(['fullstack', 'cybersecurity']);
    expect(md).toContain('Full Stack Web Developer');
    expect(md).toContain('Cyber Security');
    expect(md).toContain('OWASP');
    expect(md).toContain('Next.js');
  });

  it('covers all 13 canonical fields with dedicated sections', () => {
    const allFields = [
      'fullstack',
      'cybersecurity',
      'video-editing',
      'researcher',
      'marketing',
      'mobile-dev',
      'desktop-dev',
      'ios-dev',
      'backend-dev',
      'frontend-dev',
      'software-eng',
      'data-engineering',
      'ai-ml',
    ] as const;

    const md = generator.generate([...allFields]);
    expect(md).toContain('Full Stack Web Developer');
    expect(md).toContain('Cyber Security');
    expect(md).toContain('Video Editing');
    expect(md).toContain('Researcher');
    expect(md).toContain('Marketing');
    expect(md).toContain('Mobile Developer');
    expect(md).toContain('Desktop Developer');
    expect(md).toContain('iOS Developer');
    expect(md).toContain('Backend Developer');
    expect(md).toContain('Front-End Developer');
    expect(md).toContain('Software Engineer');
    expect(md).toContain('Data Analyst & Engineering');
    expect(md).toContain('Machine Learning & AI');
  });

  it('deduplicates repeated fields in generated output', () => {
    const md = generator.generate(['fullstack', 'fullstack', 'ai-ml', 'ai-ml']);
    expect(md.match(/### Full Stack Web Developer Guidelines/g)).toHaveLength(1);
    expect(md.match(/### Machine Learning & AI Engineering Guidelines/g)).toHaveLength(1);
  });

  it('omits Active Domain Blueprints header when fields array is empty', () => {
    const md = generator.generate([]);
    expect(md).toContain('## 1. Operating Doctrine');
    expect(md).not.toContain('## 2. Active Domain Blueprints');
  });

  it('appends marked block without destroying existing user instructions when no markers exist', () => {
    const existing = '# My Team Rules\n\nAlways use tabs.\n';
    const merged = generator.mergeContent(existing, ['backend-dev']);
    expect(merged.startsWith(existing)).toBe(true);
    expect(merged).toContain(CLAUDE_MD_START_MARKER);
    expect(merged).toContain('Backend Developer Guidelines');
    expect(merged).toContain(CLAUDE_MD_END_MARKER);
  });

  it('replaces only content between markers and preserves surrounding user text', () => {
    const before = '# Header\n\nCustom intro.\n\n';
    const after = '\n\n## Custom Footer\nDo not delete me.\n';
    const initial = `${before}${CLAUDE_MD_START_MARKER}\nold content\n${CLAUDE_MD_END_MARKER}${after}`;
    const merged = generator.mergeContent(initial, ['cybersecurity']);
    expect(merged.startsWith(before)).toBe(true);
    expect(merged.endsWith(after)).toBe(true);
    expect(merged).not.toContain('old content');
    expect(merged).toContain('Cyber Security & AppSec Guidelines');
  });

  it('preserves CRLF line endings when merging existing CRLF file', () => {
    const existing = '# Team\r\n\r\nKeep CRLF.\r\n';
    const merged = generator.mergeContent(existing, ['frontend-dev']);
    expect(merged).toContain('\r\n');
    expect(merged.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('supports dry-run preview and skips backup/write when content is unchanged', async () => {
    const backupManager = new BackupManager(path.join(tempDir, 'backups'));
    const gen = new ClaudeMdGenerator(backupManager);
    const mdPath = path.join(tempDir, 'CLAUDE.md');
    await fs.writeFile(mdPath, '# Custom Repo Guide\n', 'utf8');

    const preview = await gen.writeToFile(mdPath, ['fullstack'], true);
    expect(preview.dryRun).toBe(true);
    expect(preview.changed).toBe(true);
    expect(preview.content).toContain('# Custom Repo Guide');
    expect(preview.content).toContain(CLAUDE_MD_START_MARKER);
    expect(await fs.readFile(mdPath, 'utf8')).toBe('# Custom Repo Guide\n');

    const write1 = await gen.writeToFile(mdPath, ['fullstack'], false);
    expect(write1.changed).toBe(true);
    expect(await backupManager.listSnapshots()).toHaveLength(1);

    const write2 = await gen.writeToFile(mdPath, ['fullstack'], false);
    expect(write2.changed).toBe(false);
    expect(await backupManager.listSnapshots()).toHaveLength(1);
  });
});
