import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Tx } from '../../db/client';
import { bookings, inbounds, inspections, inventoryUnits, merchants, orders, shipmentExceptions, shipments, claims, type EtaConfidence } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now, seoulDate } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';
import { getEarliestBookableDate, isBookingImpacted, type Bookability } from '../booking/bookable-date';
import { advanceAfterStored, getActiveBooking } from '../booking/booking.service';
import { lockShipment, transitionShipment } from '../shipments/transition.service';
import { notify } from '../notifications/notification.service';
import { claimDueAt } from '../guarantee/guarantee';
import { assertShipmentPhotos, createMockPhoto } from '../storage/storage.service';

export const EtaUpdateSchema = z.object({
  eta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  note: z.string().trim().max(200).optional().nullable(),
});

async function bookabilityWith(tx: Tx, s: typeof shipments.$inferSelect, eta: string | null, conf: EtaConfidence | null, statusOverride?: typeof s.status): Promise<Bookability> {
  return getEarliestBookableDate({
    status: statusOverride ?? s.status,
    actualArrivalAt: s.actualArrivalAt,
    inboundEta: eta,
    inboundEtaConfidence: conf,
    today: seoulDate(),
    booking: await getSetting('booking', tx),
    provisionalBookingEnabled: (await getSetting('feature_flags', tx)).provisionalBooking,
  });
}

/** ETA 변경 영향 미리보기 (저장하지 않음) */
export async function previewEtaImpact(actor: Actor, shipmentId: string, eta: string, confidence: EtaConfidence) {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s) throw notFound('배송 건');
    if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw forbidden();
    const pre = ['INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(s.status);
    const nextStatus = pre ? (confidence === 'LOW' ? 'INBOUND_PENDING' : 'INBOUND_CONFIRMED') : s.status;
    const b = await bookabilityWith(tx, s, eta, confidence, nextStatus);
    const active = await getActiveBooking(tx, s.id);
    const impact = active ? isBookingImpacted(active.deliveryDate, b) : { impacted: false, reason: '활성 예약 없음' };
    return { bookability: b, booking: active ? { code: active.code, date: active.deliveryDate, window: active.windowStart } : null, impact };
  });
}

/**
 * 판매업체/운영자의 입고예정일(ETA) 갱신.
 * ETA 변경 → 예약 영향 분석: 기존 예약일이 새 예약가능일보다 이르면 needs_reschedule 표시 + 예외 기록 + 고객 안내.
 */
export async function updateInboundEta(actor: Actor, shipmentId: string, input: z.infer<typeof EtaUpdateSchema>) {
  return getDb().transaction(async (tx) => {
    const s = await lockShipment(tx, shipmentId);
    if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw forbidden('다른 판매업체의 배송 건입니다.');
    if (!['INBOUND_PENDING', 'INBOUND_CONFIRMED', 'CREATED'].includes(s.status)) throw new AppError('CONFLICT', '이미 입고된 배송 건은 ETA 를 변경할 수 없습니다.');
    const [inb] = await tx.select().from(inbounds).where(eq(inbounds.shipmentId, s.id)).for('update');
    if (!inb) throw notFound('입고 정보');
    const history = [...inb.etaHistory, { eta: input.eta, confidence: input.confidence, changedAt: now().toISOString(), by: actor.role }];
    await tx
      .update(inbounds)
      .set({ eta: input.eta, etaConfidence: input.confidence, etaHistory: history, status: input.confidence === 'LOW' ? 'PENDING' : 'CONFIRMED', carrierNote: input.note ?? inb.carrierNote, updatedAt: now() })
      .where(eq(inbounds.id, inb.id));

    if (s.status === 'CREATED') await transitionShipment(tx, s.id, 'INBOUND_PENDING', SYSTEM_ACTOR, { reason: 'ETA 등록' });
    const cur = (await tx.select().from(shipments).where(eq(shipments.id, s.id)))[0]!;
    if (input.confidence !== 'LOW' && cur.status === 'INBOUND_PENDING') await transitionShipment(tx, s.id, 'INBOUND_CONFIRMED', actor, { reason: `ETA ${input.eta} (${input.confidence})` });
    if (input.confidence === 'LOW' && cur.status === 'INBOUND_CONFIRMED') await transitionShipment(tx, s.id, 'INBOUND_PENDING', actor, { reason: `ETA 신뢰도 하향 (${input.eta})` });
    const after = (await tx.select().from(shipments).where(eq(shipments.id, s.id)))[0]!;

    const b = await bookabilityWith(tx, after, input.eta, input.confidence);
    const active = await getActiveBooking(tx, s.id);
    let impact: { impacted: boolean; reason: string } = { impacted: false, reason: '활성 예약 없음' };
    if (active) {
      impact = isBookingImpacted(active.deliveryDate, b);
      if (impact.impacted) {
        await tx.update(bookings).set({ needsReschedule: true, updatedAt: now() }).where(eq(bookings.id, active.id));
        await tx.insert(shipmentExceptions).values({ shipmentId: s.id, type: 'ETA_CHANGED_AFTER_BOOKING', severity: 'HIGH', note: `예약 ${active.deliveryDate} / ${impact.reason}`, createdBy: actor.userId });
        await notify(tx, 'ETA_UPDATED', { shipmentId: s.id, bookingId: active.id, vars: { message: '상품 입고 일정 변경으로 배송일 조정이 필요할 수 있습니다. 운영팀이 연락드립니다.' } });
      }
    } else if (b.bookable) {
      await notify(tx, 'BOOKING_AVAILABLE', { shipmentId: s.id });
    }
    await audit(tx, actor, 'inbound.eta_update', 'shipment', s.id, { eta: input.eta, confidence: input.confidence, impacted: impact.impacted });
    return { bookability: b, impact };
  });
}

/** 거점 도착 처리 → INSPECTION_PENDING */
export async function markArrived(actor: Actor, shipmentId: string) {
  return getDb().transaction(async (tx) => {
    await transitionShipment(tx, shipmentId, 'ARRIVED_AT_HUB', actor, { reason: '거점 도착' });
    await tx.update(inbounds).set({ status: 'ARRIVED', arrivedAt: now(), updatedAt: now() }).where(eq(inbounds.shipmentId, shipmentId));
    await tx.update(inventoryUnits).set({ status: 'IN_STOCK', receivedAt: now() }).where(and(eq(inventoryUnits.shipmentId, shipmentId), eq(inventoryUnits.status, 'EXPECTED')));
    return transitionShipment(tx, shipmentId, 'INSPECTION_PENDING', SYSTEM_ACTOR, { reason: '검수 대기열 등록' });
  });
}

export const InspectSchema = z.object({
  /** OK = 파손 없음 + 주문한 모델·수량과 일치, MISMATCH = 다른 상품·수량이 입고됨 */
  result: z.enum(['OK', 'DAMAGED', 'MISMATCH']),
  notes: z.string().trim().max(500).optional().nullable(),
  photoFileIds: z.array(z.string().uuid()).max(10).default([]),
  mockPhoto: z.boolean().default(false),
  locationCode: z.string().trim().max(20).optional().nullable(),
});

/** 입고 검수: OK → STORED → 예약 가능 / DAMAGED·MISMATCH → 클레임 자동 생성 + 판매사 통보 (고객에게 출고되지 않음). 사진 1장 이상 필수 */
export async function inspectShipment(actor: Actor, shipmentId: string, input: z.infer<typeof InspectSchema>) {
  return getDb().transaction(async (tx) => {
    const photos = [...input.photoFileIds];
    await assertShipmentPhotos(tx, photos, shipmentId);
    if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'INBOUND_INSPECTION', shipmentId, uploadedBy: actor.userId })).id);
    if (!photos.length) throw new AppError('VALIDATION_ERROR', '검수 사진을 1장 이상 첨부해 주세요. 파손 발생 시점을 가리는 근거가 됩니다.');
    await tx.insert(inspections).values({ shipmentId, result: input.result, notes: input.notes ?? null, photoFileIds: photos, inspectorUserId: actor.userId });
    if (input.result === 'OK') {
      await transitionShipment(tx, shipmentId, 'INSPECTED_OK', actor, { reason: '입고 검수 정상' });
      await transitionShipment(tx, shipmentId, 'STORED', actor, { reason: '보관 위치 지정', metadata: { locationCode: input.locationCode ?? null } });
      await tx.update(inventoryUnits).set({ locationCode: input.locationCode ?? 'A-01' }).where(eq(inventoryUnits.shipmentId, shipmentId));
      await advanceAfterStored(tx, shipmentId);
    } else {
      const mismatch = input.result === 'MISMATCH';
      const problem = mismatch ? '주문과 다른 상품·수량' : '파손';
      await transitionShipment(tx, shipmentId, 'INSPECTED_DAMAGED', actor, { reason: input.notes ?? `입고 검수: ${problem}` });
      await tx.update(inventoryUnits).set({ status: 'DAMAGED' }).where(eq(inventoryUnits.shipmentId, shipmentId));
      await tx.insert(claims).values({ code: shortCode('CL'), shipmentId, claimType: mismatch ? 'WRONG_ITEM' : 'DAMAGE', damageStage: 'INBOUND', description: `입고 검수 ${problem}: ${input.notes ?? ''}`, status: 'MERCHANT_REVIEW', dueAt: await claimDueAt(tx), createdByUserId: actor.userId, createdByRole: actor.role });
      await tx.insert(shipmentExceptions).values({ shipmentId, type: 'DAMAGED_AFTER_INBOUND', severity: 'HIGH', note: input.notes ?? null, createdBy: actor.userId });
      const active = await getActiveBooking(tx, shipmentId);
      if (active) await tx.update(bookings).set({ needsReschedule: true }).where(eq(bookings.id, active.id));
      await notify(tx, 'INBOUND_DAMAGED', { shipmentId, recipient: 'MERCHANT', vars: { problem } });
      await notify(tx, 'ETA_UPDATED', { shipmentId, vars: { message: `입고 검수에서 ${problem}이(가) 확인되어 판매처에 교환을 요청했습니다. 처리되면 다시 안내드립니다.` } });
    }
    return { ok: true };
  });
}

/** 관리자 입고 화면: 입고 대기/도착/검수 대기 목록 + 입고 지연 표시 */
export async function inboundBoard() {
  const db = getDb();
  const today = seoulDate();
  const rows = await db
    .select({ s: shipments, inb: inbounds, merchantName: merchants.name, orderNo: orders.merchantOrderNo })
    .from(shipments)
    .innerJoin(inbounds, eq(inbounds.shipmentId, shipments.id))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .where(inArray(shipments.status, ['CREATED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED', 'ARRIVED_AT_HUB', 'INSPECTION_PENDING', 'INSPECTED_DAMAGED']))
    .orderBy(asc(inbounds.eta));
  const ids = rows.map((r) => r.s.id);
  const activeBookings = ids.length ? await db.select().from(bookings).where(and(inArray(bookings.shipmentId, ids), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED']))) : [];
  return rows.map((r) => ({
    id: r.s.id,
    code: r.s.code,
    status: r.s.status,
    merchantName: r.merchantName,
    orderNo: r.orderNo,
    eta: r.inb.eta,
    confidence: r.inb.etaConfidence,
    etaChanges: Math.max(0, r.inb.etaHistory.length - 1),
    delayed: Boolean(r.inb.eta && r.inb.eta < today && ['INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(r.s.status)),
    booking: activeBookings.find((b) => b.shipmentId === r.s.id) ?? null,
  }));
}

/** ETA 변경으로 영향받은 예약 목록 */
export async function impactedBookings() {
  return getDb()
    .select({ b: bookings, code: shipments.code, status: shipments.status, eta: inbounds.eta, confidence: inbounds.etaConfidence })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .leftJoin(inbounds, eq(inbounds.shipmentId, shipments.id))
    .where(and(eq(bookings.needsReschedule, true), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED'])))
    .orderBy(asc(bookings.deliveryDate));
}

/** 창고 점유 / 평균 보관일수 */
export async function inventorySummary() {
  const db = getDb();
  const res = await db.execute<{ in_stock_units: number; in_stock_packages: number; avg_storage_days: number | null; capacity: number }>(sql`
    SELECT COALESCE(sum(iu.capacity_units) FILTER (WHERE iu.status = 'IN_STOCK'), 0)::int AS in_stock_units,
           count(*) FILTER (WHERE iu.status = 'IN_STOCK')::int AS in_stock_packages,
           avg(EXTRACT(EPOCH FROM (COALESCE(iu.released_at, now()) - iu.received_at)) / 86400) FILTER (WHERE iu.received_at IS NOT NULL) AS avg_storage_days,
           (SELECT COALESCE(sum(storage_capacity_units),0)::int FROM hubs WHERE active) AS capacity
    FROM inventory_units iu`);
  const list = await db
    .select({ label: inventoryUnits.label, status: inventoryUnits.status, location: inventoryUnits.locationCode, receivedAt: inventoryUnits.receivedAt, code: shipments.code })
    .from(inventoryUnits)
    .innerJoin(shipments, eq(shipments.id, inventoryUnits.shipmentId))
    .where(inArray(inventoryUnits.status, ['IN_STOCK', 'DAMAGED']))
    .orderBy(desc(inventoryUnits.receivedAt))
    .limit(200);
  return { summary: res.rows[0]!, units: list };
}

