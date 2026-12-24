import fs from 'node:fs/promises';
import { isErrnoException, writeJsonAtomic } from '../core/fs-utils.js';
import { RegistryItemSchema, type RegistryItem } from '../core/schema.js';
import { SecurityAuditor } from '../core/security-auditor.js';

export interface SyncResult {
  addedCount: number;
  rejectedCount: number;
  totalActive: number;
}

export class ScraplingSyncEngine {
  private readonly auditor: SecurityAuditor;

  constructor(
    private readonly seedFilePath: string,
    auditor?: SecurityAuditor
  ) {
    this.auditor = auditor ?? new SecurityAuditor();
  }

  async loadExisting(): Promise<RegistryItem[]> {
    let content: string;
    try {
      content = await fs.readFile(this.seedFilePath, 'utf8');
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(content);
    if (!Array.isArray(parsed)) {
      throw new Error(`Invalid registry seed at ${this.seedFilePath}: expected a JSON array.`);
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
          `Invalid registry item (${id}) in ${this.seedFilePath}: ${result.error.errors.map((e) => e.message).join('; ')}`
        );
      }
      validated.push(result.data);
    }

    return validated;
  }

  async mergeIncoming(incomingItems: RegistryItem[]): Promise<SyncResult> {
    const existing = await this.loadExisting();
    const existingIds = new Set(existing.map((item) => item.id));

    let addedCount = 0;
    let rejectedCount = 0;

    for (const item of incomingItems) {
      const schemaCheck = RegistryItemSchema.safeParse(item);
      if (!schemaCheck.success) {
        rejectedCount++;
        continue;
      }

      const validatedItem = schemaCheck.data;
      const audit = this.auditor.auditRegistryItem(validatedItem);
      if (!audit.valid) {
        rejectedCount++;
        continue;
      }

      if (!existingIds.has(validatedItem.id)) {
        existing.push(validatedItem);
        existingIds.add(validatedItem.id);
        addedCount++;
      }
    }

    if (addedCount > 0) {
      await writeJsonAtomic(this.seedFilePath, existing);
    }

    return {
      addedCount,
      rejectedCount,
      totalActive: existing.length,
    };
  }
}
