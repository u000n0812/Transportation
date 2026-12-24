import { and, asc, desc, eq, inArray, isNull, lt, lte, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../../db/client';
import { bookings, claims, supportTickets, inbounds, shipmentExceptions, shipments, vehicles, deliveryTeams, driverShifts } from '../../db/schema';
import { addDays, now, seoulDate } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';
import { notFound } from '../../lib/errors';
import { getSetting } from '../settings/settings.service';

export const EXCEPTION_LABELS: Record<string, string> = {
  INBOUND_DELAY: '입고 지연',
  DAMAGED_AFTER_INBOUND: '입고 후 파손 발견',
  ETA_CHANGED_AFTER_BOOKING: '예약 후 ETA 변경',
  CUSTOMER_ABSENT: '고객 부재',
  ELEVATOR_OUT_OF_ORDER: '엘리베이터 고장/출입 문제',
  EXTRA_STAIRS_WORK: '계단 작업 추가',
  PARKING_UNAVAILABLE: '주차 불가',
  VEHICLE_ACCESS_BLOCKED: '차량 진입 불가',
  ITEM_LARGER_THAN_VEHICLE: '상품이 차량보다 큼',
  INSTALLER_SHORTAGE: '설치기사 부족',
  DRIVER_ABSENT: '기사 결근',
  VEHICLE_BREAKDOWN: '차량 고장',
  OVERBOOKING: '예약 과다',
  DELIVERY_DELAY: '배송 지연',
  CUSTOMER_RESCHEDULE: '고객 예약 변경',
  MERCHANT_CANCEL: '판매사 취소',
  PARTIAL_DELIVERY: '부분 배송',
  PARTIAL_DAMAGE: '부분 파손',
  REDELIVERY: '재배송',
  OTHER: '기타',
};

/** 기록되지 않고 데이터에서 감지만 하는 항목 */
export const DETECTED_LABELS: Record<string, string> = { ...EXCEPTION_LABELS, NO_DRIVER: '기사 미확정', CLAIM_OVERDUE: '클레임 기한 초과', TICKET_OVERDUE: '문의 답변 기한 초과' };

export const CreateExceptionSchema = z.object({
  shipmentId: z.string().uuid().optional().nullable(),
  type: z.enum(Object.keys(EXCEPTION_LABELS) as [string, ...string[]]),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  note: z.string().trim().max(500).optional().nullable(),
});

export async function createException(actor: Actor, input: z.infer<typeof CreateExceptionSchema>) {
  const db = getDb();
  const [e] = await db
    .insert(shipmentExceptions)
    .values({ shipmentId: input.shipmentId ?? null, type: input.type as (typeof shipmentExceptions.$inferInsert)['type'], severity: input.severity, note: input.note ?? null, createdBy: actor.userId })
    .returning();
  await audit(db, actor, 'exception.create', 'exception', e!.id, { type: input.type });
  return e!;
}

export async function resolveException(actor: Actor, id: string) {
  const db = getDb();
  const [e] = await db.update(shipmentExceptions).set({ status: 'RESOLVED', resolvedAt: now() }).where(eq(shipmentExceptions.id, id)).returning();
  if (!e) throw notFound('예외');
  await audit(db, actor, 'exception.resolve', 'exception', id);
  return e;
}

/**
 * 운영 예외 보드: 기록된 예외 + 데이터에서 자동 감지한 예외.
 *  - 입고 지연 (ETA 경과, 미입고)
 *  - 예약 후 ETA 변경 / 재일정 필요
 *  - 내일 예약인데 미입고(입고 전 예약)
 *  - 근무 없는 팀, 비활성 차량
 *  - 시간대 capacity 초과(이론상 불가능하지만 점검)
 */
export async function exceptionBoard() {
  const db = getDb();
  const today = seoulDate();
  const tomorrow = addDays(today, 1);
  const recorded = await db
    .select({ e: shipmentExceptions, code: shipments.code })
    .from(shipmentExceptions)
    .leftJoin(shipments, eq(shipments.id, shipmentExceptions.shipmentId))
    .where(eq(shipmentExceptions.status, 'OPEN'))
    .orderBy(desc(shipmentExceptions.createdAt))
    .limit(200);
  const delayed = await db
    .select({ id: shipments.id, code: shipments.code, eta: inbounds.eta, status: shipments.status })
    .from(shipments)
    .innerJoin(inbounds, eq(inbounds.shipmentId, shipments.id))
    .where(and(inArray(shipments.status, ['INBOUND_PENDING', 'INBOUND_CONFIRMED']), lt(inbounds.eta, today)))
    .orderBy(asc(inbounds.eta));
  const needsResched = await db
    .select({ id: shipments.id, code: shipments.code, date: bookings.deliveryDate })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .where(and(eq(bookings.needsReschedule, true), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED'])));
  const notArrivedSoon = await db
    .select({ id: shipments.id, code: shipments.code, date: bookings.deliveryDate, status: shipments.status })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .where(and(eq(bookings.status, 'CONFIRMED'), inArray(bookings.deliveryDate, [today, tomorrow]), inArray(shipments.status, ['INBOUND_PENDING', 'INBOUND_CONFIRMED', 'ARRIVED_AT_HUB', 'INSPECTION_PENDING'])));
  const teamIssues = await db
    .select({ name: deliveryTeams.name, date: deliveryTeams.date, vehicleActive: vehicles.active, shift: driverShifts.id })
    .from(deliveryTeams)
    .innerJoin(vehicles, eq(vehicles.id, deliveryTeams.vehicleId))
    .leftJoin(driverShifts, and(eq(driverShifts.driverId, deliveryTeams.driverId), eq(driverShifts.date, deliveryTeams.date)))
    .where(and(inArray(deliveryTeams.date, [today, tomorrow]), eq(deliveryTeams.active, true)));
  const overbooked = await db.execute<{ id: string; date: string; zone: string }>(sql`SELECT id, to_char(date,'YYYY-MM-DD') AS date, zone FROM delivery_slots WHERE reserved_units + soft_hold_units > capacity_units`);
  const unassignedTomorrow = await db
    .select({ id: shipments.id, code: shipments.code })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .where(and(eq(bookings.status, 'CONFIRMED'), eq(bookings.deliveryDate, tomorrow), eq(shipments.status, 'BOOKED')));
  const { noDriverAlertDays } = await getSetting('service_guarantee', db);
  const noDriver = await db
    .select({ id: shipments.id, code: shipments.code, date: bookings.deliveryDate, w: bookings.windowStart })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .where(and(eq(bookings.status, 'PENDING_PAYMENT'), isNull(bookings.driverConfirmedAt), lte(bookings.deliveryDate, addDays(today, noDriverAlertDays))))
    .orderBy(asc(bookings.deliveryDate));
  const overdueClaims = await db
    .select({ id: shipments.id, code: shipments.code, claim: claims.code })
    .from(claims)
    .innerJoin(shipments, eq(shipments.id, claims.shipmentId))
    .where(and(notInArray(claims.status, ['RESOLVED', 'REJECTED']), lt(claims.dueAt, now())));
  const overdueTickets = await db
    .select({ id: shipments.id, code: shipments.code, ticket: supportTickets.code, requester: supportTickets.requester })
    .from(supportTickets)
    .leftJoin(shipments, eq(shipments.id, supportTickets.shipmentId))
    .where(and(eq(supportTickets.status, 'OPEN'), lt(supportTickets.dueAt, now())));
  const detected = [
    ...overdueTickets.map((d) => ({ type: 'TICKET_OVERDUE', shipmentId: d.id, code: d.code, note: `${d.requester} 문의 ${d.ticket} 답변 기한 초과` })),
    ...noDriver.map((d) => ({ type: 'NO_DRIVER', shipmentId: d.id, code: d.code, note: `${d.date} ${d.w} 신청, 확정한 기사 없음 (전날 정리 예정)` })),
    ...overdueClaims.map((d) => ({ type: 'CLAIM_OVERDUE', shipmentId: d.id, code: d.code, note: `클레임 ${d.claim} 처리 기한 초과` })),
    ...delayed.map((d) => ({ type: 'INBOUND_DELAY', shipmentId: d.id, code: d.code, note: `ETA ${d.eta} 경과, 미입고` })),
    ...needsResched.map((d) => ({ type: 'ETA_CHANGED_AFTER_BOOKING', shipmentId: d.id, code: d.code, note: `예약일 ${d.date} 재조정 필요` })),
    ...notArrivedSoon.map((d) => ({ type: 'INBOUND_DELAY', shipmentId: d.id, code: d.code, note: `${d.date} 배송 예약, 현재 ${d.status}` })),
    ...teamIssues.filter((t) => !t.vehicleActive).map((t) => ({ type: 'VEHICLE_BREAKDOWN', shipmentId: null, code: null, note: `${t.date} ${t.name}: 차량 비활성` })),
    ...teamIssues.filter((t) => !t.shift).map((t) => ({ type: 'DRIVER_ABSENT', shipmentId: null, code: null, note: `${t.date} ${t.name}: 기사 근무 없음` })),
    ...overbooked.rows.map((o) => ({ type: 'OVERBOOKING', shipmentId: null, code: null, note: `${o.date} ${o.zone} 슬롯 초과` })),
    ...unassignedTomorrow.map((d) => ({ type: 'DELIVERY_DELAY', shipmentId: d.id, code: d.code, note: '내일 배송 예약 미배차' })),
  ];
  return { recorded: recorded.map((r) => ({ ...r.e, code: r.code })), detected };
}
