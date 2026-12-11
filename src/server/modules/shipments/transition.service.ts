import { and, eq, inArray, or } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { deliveryTeams, routeStops, routes, shipments, shipmentStatusHistory, type ShipmentStatus } from '../../db/schema';
import { AppError, notFound } from '../../lib/errors';
import { now } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';
import { checkTransition, STATUS_LABELS } from './state-machine';

export type ShipmentRow = typeof shipments.$inferSelect;

/** 기사(또는 보조/설치기사)가 해당 shipment 의 활성 route stop 에 배정되어 있는지 확인 */
export async function isDriverAssigned(tx: Tx, shipmentId: string, driverId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: routeStops.id })
    .from(routeStops)
    .innerJoin(routes, eq(routes.id, routeStops.routeId))
    .innerJoin(deliveryTeams, eq(deliveryTeams.id, routes.teamId))
    .where(
      and(
        eq(routeStops.shipmentId, shipmentId),
        inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING']),
        or(eq(deliveryTeams.driverId, driverId), eq(deliveryTeams.assistantDriverId, driverId), eq(deliveryTeams.installerDriverId, driverId)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** 데이터 소유 범위 검사 (RBAC 다음 단계의 ownership check) */
export async function assertShipmentAccess(tx: Tx, s: ShipmentRow, actor: Actor): Promise<void> {
  switch (actor.role) {
    case 'SYSTEM':
    case 'ROLE_ADMIN':
    case 'ROLE_WAREHOUSE':
    case 'ROLE_SUPPORT':
    case 'ROLE_FINANCE':
      return;
    case 'ROLE_MERCHANT':
      if (actor.merchantId && actor.merchantId === s.merchantId) return;
      break;
    case 'ROLE_CUSTOMER':
      if (actor.customerId && actor.customerId === s.customerId) return;
      break;
    case 'CUSTOMER_LINK':
      if (actor.linkShipmentId === s.id) return;
      break;
    case 'ROLE_DRIVER':
    case 'ROLE_INSTALLER':
      if (actor.driverId && (await isDriverAssigned(tx, s.id, actor.driverId))) return;
      break;
  }
  throw new AppError('FORBIDDEN', '해당 배송 건에 대한 권한이 없습니다.');
}

export async function lockShipment(tx: Tx, shipmentId: string): Promise<ShipmentRow> {
  const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId)).for('update');
  if (!s) throw notFound('배송 건');
  return s;
}

/**
 * 유일한 shipment 상태 변경 경로.
 * - 전이 규칙/역할 검사 (state machine)
 * - 소유 범위 검사
 * - ShipmentStatusHistory + AuditLog 기록
 */
export async function transitionShipment(
  tx: Tx,
  shipmentId: string,
  to: ShipmentStatus,
  actor: Actor,
  opts: { reason?: string; metadata?: Record<string, unknown>; skipOwnershipCheck?: boolean } = {},
): Promise<ShipmentRow> {
  const s = await lockShipment(tx, shipmentId);
  if (!opts.skipOwnershipCheck) await assertShipmentAccess(tx, s, actor);
  const check = checkTransition(s.status, to, actor.role);
  if (!check.allowed) {
    if (check.reason === 'ROLE_NOT_ALLOWED') throw new AppError('FORBIDDEN', `${actor.role} 은(는) '${STATUS_LABELS[s.status]}' → '${STATUS_LABELS[to]}' 상태 변경 권한이 없습니다.`);
    throw new AppError('INVALID_TRANSITION', `'${STATUS_LABELS[s.status]}' 에서 '${STATUS_LABELS[to]}' 로 변경할 수 없습니다.`, { from: s.status, to });
  }
  const t = now();
  const patch: Partial<ShipmentRow> = { status: to, version: s.version + 1, updatedAt: t };
  if (to === 'ARRIVED_AT_HUB') patch.actualArrivalAt = t;
  if (to === 'STORED') patch.storedAt = t;
  if (to === 'DELIVERED') patch.deliveredAt = t;
  const [updated] = await tx.update(shipments).set(patch).where(eq(shipments.id, s.id)).returning();
  await tx.insert(shipmentStatusHistory).values({
    shipmentId: s.id,
    actorUserId: actor.userId,
    actorRole: actor.role,
    oldStatus: s.status,
    newStatus: to,
    reason: opts.reason ?? null,
    metadata: opts.metadata ?? null,
  });
  await audit(tx, actor, 'shipment.transition', 'shipment', s.id, { from: s.status, to, reason: opts.reason });
  return updated!;
}

/** 여러 단계를 순차 전이 (예: ALLOCATED → LOADING → OUT_FOR_DELIVERY) */
export async function transitionChain(tx: Tx, shipmentId: string, path: ShipmentStatus[], actor: Actor, opts: { reason?: string } = {}): Promise<ShipmentRow> {
  let last: ShipmentRow | null = null;
  for (const st of path) last = await transitionShipment(tx, shipmentId, st, actor, opts);
  if (!last) throw new Error('빈 전이 경로');
  return last;
}
