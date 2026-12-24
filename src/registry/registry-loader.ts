import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RegistryItemSchema, type RegistryItem } from '../core/schema.js';

export function getRegistryPath(overridePath?: string): string {
  if (overridePath) {
    return path.resolve(overridePath);
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, 'registry/registry.seed.json'),
    path.resolve(currentDir, 'registry.seed.json'),
    path.resolve(currentDir, '../registry/registry.seed.json'),
    path.resolve(currentDir, '../src/registry/registry.seed.json'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

export function loadRegistrySeed(overridePath?: string): RegistryItem[] {
  const filePath = getRegistryPath(overridePath);
  const raw = readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid registry seed at ${filePath}: expected a JSON array.`);
  }

  const validated: RegistryItem[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const result = RegistryItemSchema.safeParse(parsed[i]);
    if (!result.success) {
      const id =
        typeof parsed[i] === 'object' && parsed[i] !== null && 'id' in parsed[i]
          ? String((parsed[i] as { id: unknown }).id)
          : `index ${i}`;
      throw new Error(
        `Invalid registry item (${id}) in ${filePath}: ${result.error.errors.map((e) => e.message).join('; ')}`
      );
    }
    validated.push(result.data);
  }

  return validated;
}
