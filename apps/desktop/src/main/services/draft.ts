// Venta en curso persistida. Una sola por terminal: id 'actual'.

import { eq } from 'drizzle-orm';
import type { Draft } from '@pos/contracts';
import type { Db } from '../db';
import { drafts } from '../db/schema';

const DRAFT_ID = 'actual';

export class DraftService {
  constructor(private readonly db: Db) {}

  get(): Draft | null {
    return this.db.select({ data: drafts.data }).from(drafts).where(eq(drafts.id, DRAFT_ID)).get()?.data ?? null;
  }

  save(draft: Draft, operatorId: string): void {
    const updatedAt = new Date().toISOString();
    this.db.insert(drafts).values({ id: DRAFT_ID, operatorId, data: draft, updatedAt })
      .onConflictDoUpdate({ target: drafts.id, set: { operatorId, data: draft, updatedAt } })
      .run();
  }

  clear(): void {
    this.db.delete(drafts).where(eq(drafts.id, DRAFT_ID)).run();
  }

  hasItems(): boolean {
    return (this.get()?.lines.length ?? 0) > 0;
  }
}
