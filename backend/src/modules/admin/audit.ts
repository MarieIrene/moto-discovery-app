/**
 * AUDIT LOG helper. Always called INSIDE the same database transaction as the
 * action it describes: if the action fails, no log is written; if the log
 * can't be written, the action is rolled back. Nothing happens unrecorded.
 */
import type { Prisma } from '@prisma/client';

export interface AuditEntry {
  actorId: string;
  action: string;
  targetType: 'User' | 'Driver' | 'Report' | 'KycDocument' | 'KycSubmission';
  targetId: string;
  reason?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export function audit(tx: Prisma.TransactionClient, entry: AuditEntry) {
  return tx.auditLog.create({ data: entry });
}
