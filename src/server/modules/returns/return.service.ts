import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { getDb, type Tx } from '../../db/client';
import { addresses, bookings, deliverySlots, returnPickups, routeStops, routes, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { addDays, now, seoulDate } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';
import { computeSlotStatus, remainingUnits } from '../capacity/slot-status';
import { refreshSlotStatus, releaseReserved, tryReserveDirect } from '../capacity/capacity.service';
import { loadTeamCoverage } from '../booking/booking.service';
import { transitionShipment, type ShipmentRow } from '../shipments/transition.service';
import { notify } from '../notifications/notification.service';
import { recomputeRouteTimings } from '../dispatch/dispatch.service';

/**
 * 반품/회수 (상태: RETURN_REQUESTED → RETURNING → RETURNED).
 * - 고객에게 이미 배송된 물품(delivered_at 존재)은 고객 방문 회수가 필요 → 배송과 같은 slot capacity 를 예약한다.
 * - 거점 보관 중 물품(미배송)은 방문 없이 거점에서 판매사로 반출한다.
 * - 회수 일정은 route stop(kind=PICKUP)으로 배차된다 (자동 계획/수동 배정/드래그앤드롭). 기사가 현장에서 회수 완료/실패를 처리한다.
 */
export function needsCustomerPickup(s: Pick<ShipmentRow, 'deliveredAt'>): boolean {
  return s.deliveredAt !== null;
}

async function loadOwned(tx: Tx, actor: Actor, shipmentId: string): Promise<ShipmentRow> {
  const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId)).for('update');
  if (!s) throw notFound('배송 건');
  if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw notFound('배송 건');
  return s;
}

/** 판매사/운영자 반품 요청. 활성 배송 예약이 있으면 먼저 예약을 취소해야 한다 (capacity 정합성) */
export async function requestReturn(actor: Actor, shipmentId: string, reason: string) {
  return getDb().transaction(async (tx) => {
    const s = await loadOwned(tx, actor, shipmentId);
    const [active] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.shipmentId, s.id), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED'])));
    if (active) throw new AppError('CONFLICT', '진행 중인 배송 예약이 있습니다. 예약을 취소한 뒤 반품을 요청하세요.');
    const updated = await transitionShipment(tx, s.id, 'RETURN_REQUESTED', actor, { reason: `반품 요청: ${reason}` });
    await audit(tx, actor, 'return.request', 'shipment', s.id, { reason, pickupNeeded: needsCustomerPickup(s) });
    return { shipmentId: s.id, status: updated.status, pickupNeeded: needsCustomerPickup(s) };
  });
}

/** 회수 가능 시간대: 고객 주소 권역 + 실제 잔여 capacity + 근무 팀 커버리지 */
export async function listReturnPickupSlots(actor: Actor, shipmentId: string) {
  const db = getDb();
  const [s] = await db.select().from(shipments).where(eq(shipments.id, shipmentId));
  if (!s) throw notFound('배송 건');
  if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw notFound('배송 건');
  if (s.status !== 'RETURN_REQUESTED') return { slots: [], blockers: ['반품 요청 상태에서만 회수 일정을 잡을 수 있습니다.'] };
  if (!needsCustomerPickup(s)) return { slots: [], blockers: ['거점 보관 중인 물품은 방문 회수 없이 거점에서 반출합니다.'] };
  const addr = s.addressId ? (await db.select().from(addresses).where(eq(addresses.id, s.addressId)))[0] : undefined;
  if (!addr?.zone) return { slots: [], blockers: ['고객 주소 권역 정보가 없습니다.'] };
  const booking = await getSetting('booking', db);
  const from = addDays(seoulDate(), booking.minLeadDays);
  const to = addDays(seoulDate(), booking.horizonDays);
  const rows = await db
    .select()
    .from(deliverySlots)
    .where(and(eq(deliverySlots.zone, addr.zone), gte(deliverySlots.date, from), lte(deliverySlots.date, to)))
    .orderBy(asc(deliverySlots.date), asc(deliverySlots.windowStart));
  const covers = await loadTeamCoverage(db, s, from, to);
  const slots = rows.map((r) => {
    const status = computeSlotStatus({ ...r, closed: r.status === 'CLOSED' }, booking.lowThresholdRatio);
    const labor = covers(r.date, r.windowStart, r.windowEnd);
    const remaining = remainingUnits(r);
    return { id: r.id, date: r.date, windowStart: r.windowStart, windowEnd: r.windowEnd, status: labor ? status : ('CLOSED' as const), remainingUnits: remaining, fits: labor && status !== 'CLOSED' && remaining >= s.totalCapacityUnits };
  });
  return { slots, blockers: [] as string[] };
}

export async function scheduleReturnPickup(actor: Actor, shipmentId: string, slotId: string, note?: string | null) {
  return getDb().transaction(async (tx) => {
    const s = await loadOwned(tx, actor, shipmentId);
    if (s.status !== 'RETURN_REQUESTED') throw new AppError('CONFLICT', '반품 요청 상태에서만 회수 일정을 잡을 수 있습니다.');
    if (!needsCustomerPickup(s)) throw new AppError('CONFLICT', '거점 보관 중인 물품은 방문 회수가 필요하지 않습니다.');
    const [existing] = await tx.select({ id: returnPickups.id }).from(returnPickups).where(and(eq(returnPickups.shipmentId, s.id), inArray(returnPickups.status, ['SCHEDULED', 'PICKED_UP'])));
    if (existing) throw new AppError('CONFLICT', '이미 회수 일정이 있습니다. 변경하려면 기존 일정을 취소하세요.');
    const [slot] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, slotId));
    if (!slot) throw notFound('시간대');
    const [addr] = s.addressId ? await tx.select().from(addresses).where(eq(addresses.id, s.addressId)) : [];
    if (!addr || addr.zone !== slot.zone) throw new AppError('CONFLICT', '고객 주소 권역과 시간대 권역이 다릅니다.');
    const booking = await getSetting('booking', tx);
    if (slot.date < addDays(seoulDate(), booking.minLeadDays)) throw new AppError('CONFLICT', '최소 리드타임 이전 날짜는 선택할 수 없습니다.');
    const covers = await loadTeamCoverage(tx, s, slot.date, slot.date);
    if (!covers(slot.date, slot.windowStart, slot.windowEnd)) throw new AppError('CAPACITY_EXCEEDED', '해당 시간대에 회수 가능한 팀(인원/차량/근무)이 없습니다.');
    if (!(await tryReserveDirect(tx, slot.id, s.totalCapacityUnits))) throw new AppError('CAPACITY_EXCEEDED', '선택한 시간대의 잔여 용량이 부족합니다.');
    await refreshSlotStatus(tx, slot.id);
    const [p] = await tx
      .insert(returnPickups)
      .values({ shipmentId: s.id, slotId: slot.id, pickupDate: slot.date, windowStart: slot.windowStart, windowEnd: slot.windowEnd, zone: slot.zone, units: s.totalCapacityUnits, teamNote: note ?? null, requestedBy: actor.userId })
      .returning();
    await notify(tx, 'RETURN_PICKUP_SCHEDULED', { shipmentId: s.id, vars: { date: slot.date, window: `${slot.windowStart}-${slot.windowEnd}` } });
    await audit(tx, actor, 'return.pickup_scheduled', 'return_pickup', p!.id, { shipmentId: s.id, slotId: slot.id });
    return p!;
  });
}

async function loadPickup(tx: Tx, id: string) {
  const [p] = await tx.select().from(returnPickups).where(eq(returnPickups.id, id)).for('update');
  if (!p) throw notFound('회수 일정');
  return p;
}

const ACTIVE_STOP = ['PENDING', 'ARRIVED', 'INSTALLING'] as const;

/** 회수 일정 취소 시 배차된 대기 stop 을 route 에서 뺀다. 기사가 이미 도착했으면 취소 불가 */
async function detachPickupStop(tx: Tx, pickupId: string) {
  const [st] = await tx
    .select()
    .from(routeStops)
    .where(and(eq(routeStops.returnPickupId, pickupId), inArray(routeStops.status, [...ACTIVE_STOP])))
    .for('update');
  if (!st) return;
  if (st.status !== 'PENDING') throw new AppError('CONFLICT', '기사가 이미 현장에 도착한 회수입니다. 기사 화면에서 실패 처리하세요.');
  await tx.delete(routeStops).where(eq(routeStops.id, st.id));
  await recomputeRouteTimings(tx, st.routeId);
}

async function closePickupStop(tx: Tx, pickupId: string, status: 'COMPLETED' | 'FAILED') {
  const [st] = await tx
    .update(routeStops)
    .set({ status, completedAt: now() })
    .where(and(eq(routeStops.returnPickupId, pickupId), inArray(routeStops.status, [...ACTIVE_STOP])))
    .returning();
  if (!st) return;
  const open = await tx
    .select({ id: routeStops.id })
    .from(routeStops)
    .where(and(eq(routeStops.routeId, st.routeId), inArray(routeStops.status, [...ACTIVE_STOP])));
  if (!open.length) await tx.update(routes).set({ status: 'COMPLETED', completedAt: now() }).where(and(eq(routes.id, st.routeId), eq(routes.status, 'IN_PROGRESS')));
}

/** 회수 완료 (트랜잭션 내부): 운영자 수동 처리와 기사 stop 완료가 공용으로 쓴다 */
export async function markPickedUpInTx(tx: Tx, actor: Actor, pickupId: string, meta: Record<string, unknown> = {}) {
  const p = await loadPickup(tx, pickupId);
  if (p.status !== 'SCHEDULED') throw new AppError('CONFLICT', '예정 상태의 회수만 회수 완료 처리할 수 있습니다.');
  await tx.update(returnPickups).set({ status: 'PICKED_UP', pickedUpAt: now(), updatedAt: now() }).where(eq(returnPickups.id, p.id));
  await transitionShipment(tx, p.shipmentId, 'RETURNING', actor, { reason: '고객 현장 회수 완료' });
  await closePickupStop(tx, p.id, 'COMPLETED');
  await audit(tx, actor, 'return.picked_up', 'return_pickup', p.id, meta);
  return p;
}

/** 회수 실패 (기사 현장): 일정 취소 + capacity 반환. 반품 요청 상태는 유지되어 운영자가 새 일정을 잡는다 */
export async function failPickupInTx(tx: Tx, actor: Actor, pickupId: string, reasonLabel: string) {
  const p = await loadPickup(tx, pickupId);
  if (p.status !== 'SCHEDULED') throw new AppError('CONFLICT', '예정 상태의 회수만 실패 처리할 수 있습니다.');
  await tx
    .update(returnPickups)
    .set({ status: 'CANCELLED', cancelledAt: now(), teamNote: `회수 실패: ${reasonLabel}`, updatedAt: now() })
    .where(eq(returnPickups.id, p.id));
  await releaseReserved(tx, p.slotId, p.units);
  await refreshSlotStatus(tx, p.slotId);
  await closePickupStop(tx, p.id, 'FAILED');
  await notify(tx, 'RETURN_PICKUP_CANCELLED', { shipmentId: p.shipmentId });
  await audit(tx, actor, 'return.pickup_failed', 'return_pickup', p.id, { reason: reasonLabel });
  return p;
}

export async function cancelReturnPickup(actor: Actor, pickupId: string) {
  return getDb().transaction(async (tx) => {
    const p = await loadPickup(tx, pickupId);
    await loadOwned(tx, actor, p.shipmentId);
    if (p.status !== 'SCHEDULED') throw new AppError('CONFLICT', '예정 상태의 회수 일정만 취소할 수 있습니다.');
    await detachPickupStop(tx, p.id);
    await tx.update(returnPickups).set({ status: 'CANCELLED', cancelledAt: now(), updatedAt: now() }).where(eq(returnPickups.id, p.id));
    await releaseReserved(tx, p.slotId, p.units);
    await refreshSlotStatus(tx, p.slotId);
    await notify(tx, 'RETURN_PICKUP_CANCELLED', { shipmentId: p.shipmentId });
    await audit(tx, actor, 'return.pickup_cancelled', 'return_pickup', p.id, {});
    return { ok: true };
  });
}

/** 운영: 고객 현장에서 회수 완료 → RETURNING */
export async function markPickedUp(actor: Actor, pickupId: string) {
  return getDb().transaction(async (tx) => {
    await markPickedUpInTx(tx, actor, pickupId, { manual: true });
    return { ok: true };
  });
}

/** 운영: 거점 보관 물품을 판매사로 반출 시작 (방문 회수 불필요한 건) */
export async function startHubReturn(actor: Actor, shipmentId: string) {
  return getDb().transaction(async (tx) => {
    const s = await loadOwned(tx, actor, shipmentId);
    if (s.status !== 'RETURN_REQUESTED') throw new AppError('CONFLICT', '반품 요청 상태가 아닙니다.');
    if (needsCustomerPickup(s)) throw new AppError('CONFLICT', '고객에게 배송된 물품입니다. 회수 일정을 먼저 잡아 주세요.');
    await transitionShipment(tx, s.id, 'RETURNING', actor, { reason: '거점 → 판매사 반출' });
    await audit(tx, actor, 'return.hub_dispatch', 'shipment', s.id, {});
    return { ok: true };
  });
}

/** 운영: 판매사 인계 완료 → RETURNED */
export async function completeReturn(actor: Actor, shipmentId: string) {
  return getDb().transaction(async (tx) => {
    const s = await loadOwned(tx, actor, shipmentId);
    if (s.status !== 'RETURNING') throw new AppError('CONFLICT', '반품 이동 중(RETURNING) 상태만 완료 처리할 수 있습니다.');
    await transitionShipment(tx, s.id, 'RETURNED', actor, { reason: '판매사 인계 완료' });
    await tx.update(returnPickups).set({ status: 'COMPLETED', completedAt: now(), updatedAt: now() }).where(and(eq(returnPickups.shipmentId, s.id), eq(returnPickups.status, 'PICKED_UP')));
    await notify(tx, 'RETURN_COMPLETED', { shipmentId: s.id, recipient: 'MERCHANT' });
    await audit(tx, actor, 'return.completed', 'shipment', s.id, {});
    return { ok: true };
  });
}

/** 반품 목록 (관리자 전체 / 판매사 본인) */
export async function listReturns(actor: Actor) {
  const db = getDb();
  const conds = [inArray(shipments.status, ['RETURN_REQUESTED', 'RETURNING', 'RETURNED'])];
  if (actor.role === 'ROLE_MERCHANT') {
    if (!actor.merchantId) throw forbidden();
    conds.push(eq(shipments.merchantId, actor.merchantId));
  }
  const rows = await db
    .select({ s: shipments, district: addresses.district })
    .from(shipments)
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .where(and(...conds))
    .orderBy(desc(shipments.updatedAt))
    .limit(200);
  const pickups = rows.length
    ? await db.select().from(returnPickups).where(inArray(returnPickups.shipmentId, rows.map((r) => r.s.id))).orderBy(desc(returnPickups.createdAt))
    : [];
  return rows.map((r) => ({
    shipmentId: r.s.id,
    code: r.s.code,
    status: r.s.status,
    district: r.district,
    units: r.s.totalCapacityUnits,
    pickupNeeded: needsCustomerPickup(r.s),
    pickup: pickups.find((p) => p.shipmentId === r.s.id && p.status !== 'CANCELLED') ?? null,
  }));
}

/** 배차 보드용: 날짜별 회수 예정 */
export async function returnPickupsForDate(date: string) {
  return getDb()
    .select({ p: returnPickups, code: shipments.code, district: addresses.district })
    .from(returnPickups)
    .innerJoin(shipments, eq(shipments.id, returnPickups.shipmentId))
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .where(and(eq(returnPickups.pickupDate, date), inArray(returnPickups.status, ['SCHEDULED', 'PICKED_UP'])))
    .orderBy(asc(returnPickups.windowStart));
}
