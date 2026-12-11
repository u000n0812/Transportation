import { desc, eq } from 'drizzle-orm';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { shipments, shipmentStatusHistory } from '@/server/db/schema';
import { assertShipmentAccess } from '@/server/modules/shipments/transition.service';
import { notFound } from '@/server/lib/errors';

/** 역할별 소유 범위 검사를 거친 shipment 조회 (PII 제외 요약) */
export const GET = apiRoute<undefined, undefined, { id: string }>({}, async ({ actor, params }) => {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, params.id));
    if (!s) throw notFound('배송 건');
    await assertShipmentAccess(tx, s, actor);
    const history = await tx.select().from(shipmentStatusHistory).where(eq(shipmentStatusHistory.shipmentId, s.id)).orderBy(desc(shipmentStatusHistory.createdAt));
    return { id: s.id, code: s.code, status: s.status, totalCapacityUnits: s.totalCapacityUnits, requiredWorkers: s.requiredWorkers, history };
  });
});
