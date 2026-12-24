import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { addresses, customers, privacyRequests, retentionPolicies, shipments, supportMessages, supportTickets, users } from '../../db/schema';
import { AppError, notFound } from '../../lib/errors';
import { now } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';

/**
 * 개인정보 삭제/열람 요청 처리 구조.
 * 회계·분쟁·법정 보관의무와 충돌할 수 있으므로 즉시 물리 삭제하지 않는다.
 * 기본 처리 = 익명화(anonymize): 이름/연락처/상세주소를 지우고, 거래 기록(금액·일자)은 보존.
 * 보관기간과 처리 방식은 retention_policies 에서 관리하며 법률 검토가 필요하다.
 */
export async function requestDeletion(actor: Actor, customerId: string) {
  const db = getDb();
  const [r] = await db.insert(privacyRequests).values({ customerId, requestType: 'DELETE' }).returning();
  await audit(db, actor, 'privacy.request_delete', 'customer', customerId);
  return r!;
}

export async function listPrivacyRequests() {
  return getDb().select().from(privacyRequests).orderBy(privacyRequests.requestedAt);
}

export async function listRetentionPolicies() {
  return getDb().select().from(retentionPolicies).orderBy(retentionPolicies.dataCategory);
}

/** 진행 중 배송/분쟁이 있으면 보류, 없으면 익명화 */
export async function processDeletionRequest(actor: Actor, requestId: string) {
  return getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(privacyRequests).where(eq(privacyRequests.id, requestId)).for('update');
    if (!r) throw notFound('요청');
    if (r.status === 'COMPLETED') return r;
    const active = await tx
      .select({ id: shipments.id, status: shipments.status })
      .from(shipments)
      .where(eq(shipments.customerId, r.customerId));
    const blocking = active.filter((s) => !['DELIVERED', 'CANCELLED', 'RETURNED', 'CLAIM_RESOLVED'].includes(s.status));
    if (blocking.length) {
      const [u] = await tx
        .update(privacyRequests)
        .set({ status: 'ON_HOLD', holdReason: `진행 중 배송/클레임 ${blocking.length}건 — 종료 후 처리`, processedBy: actor.userId })
        .where(eq(privacyRequests.id, r.id))
        .returning();
      await audit(tx, actor, 'privacy.hold', 'customer', r.customerId, { blocking: blocking.length });
      return u!;
    }
    await anonymizeCustomer(tx, r.customerId);
    const [u] = await tx.update(privacyRequests).set({ status: 'COMPLETED', processedAt: now(), processedBy: actor.userId }).where(eq(privacyRequests.id, r.id)).returning();
    await audit(tx, actor, 'privacy.anonymize', 'customer', r.customerId);
    return u!;
  });
}

type TxLike = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

export async function anonymizeCustomer(tx: TxLike, customerId: string) {
  const [c] = await tx.select().from(customers).where(eq(customers.id, customerId));
  if (!c) throw new AppError('NOT_FOUND', '고객을 찾을 수 없습니다.');
  await tx.update(customers).set({ name: '익명', phoneEnc: null, phoneHash: null, phoneLast4: null, anonymizedAt: now() }).where(eq(customers.id, customerId));
  await tx
    .update(addresses)
    .set({ detailEnc: null, entranceInfoEnc: null, recipientName: null, recipientPhoneEnc: null, postalCode: null })
    .where(eq(addresses.customerId, customerId));
  // 문의 본문에는 고객이 직접 쓴 연락처·주소가 들어 있을 수 있다
  const own = tx.select({ id: supportTickets.id }).from(supportTickets).innerJoin(shipments, eq(shipments.id, supportTickets.shipmentId)).where(eq(shipments.customerId, customerId));
  await tx.update(supportMessages).set({ body: '(개인정보 삭제 요청으로 지움)' }).where(inArray(supportMessages.ticketId, own));
  await tx.update(users).set({ active: false }).where(and(eq(users.customerId, customerId)));
}
