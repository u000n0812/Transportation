import { getDb, type DbOrTx } from '../../db/client';
import { auditLogs } from '../../db/schema';
import { scrubObject } from '../../lib/mask';

export type Actor = {
  userId: string | null;
  role: string; // ROLE_* 또는 SYSTEM / CUSTOMER_LINK
  ip?: string | null;
  /** 역할별 소유 범위 */
  merchantId?: string | null;
  driverId?: string | null;
  customerId?: string | null;
  /** 고객 예약 링크로 접근한 경우 해당 shipment */
  linkShipmentId?: string | null;
};

export const SYSTEM_ACTOR: Actor = { userId: null, role: 'SYSTEM' };

/** 감사 로그 기록. metadata 의 PII 는 마스킹된다. */
export async function audit(
  db: DbOrTx,
  actor: Actor,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await db.insert(auditLogs).values({
    actorUserId: actor.userId,
    actorRole: actor.role,
    action,
    resourceType,
    resourceId,
    ip: actor.ip ?? null,
    metadata: metadata ? (scrubObject(metadata) as Record<string, unknown>) : null,
  });
}

export async function auditNoTx(actor: Actor, action: string, resourceType: string, resourceId: string | null, metadata?: Record<string, unknown>) {
  return audit(getDb(), actor, action, resourceType, resourceId, metadata);
}
