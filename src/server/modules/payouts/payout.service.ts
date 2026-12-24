import { and, asc, desc, eq, gte, inArray, lte, notInArray, sql } from 'drizzle-orm';
import { getDb, type Tx } from '../../db/client';
import { bookings, claims, driverPayouts, drivers, routeStops, routes } from '../../db/schema';
import { now, seoulDateTime } from '../../lib/clock';
import { randomToken } from '../../lib/crypto';
import { audit, SYSTEM_ACTOR } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';

/**
 * 기사 지급 provider 추상화. MVP 는 mock(실제 송금 없음).
 * 실서비스 후보: PG 정산/지급대행(펌뱅킹) API — 계약·인허가 검토 필요 (docs/legal-ops-checklist.md)
 */
export interface PayoutProvider {
  readonly name: string;
  transfer(input: { payoutId: string; driverId: string; amountKrw: number }): Promise<{ ref: string }>;
}
class MockPayoutProvider implements PayoutProvider {
  readonly name = 'mock';
  async transfer() {
    return { ref: `mock-payout-${randomToken(6)}` };
  }
}
export const payoutProvider: PayoutProvider = new MockPayoutProvider();

/** 결제 완료 시 호출: 배송일 17:00(설정값) 지급 예약 */
export async function schedulePayout(tx: Tx, input: { booking: typeof bookings.$inferSelect; paymentId: string; routeId: string }) {
  const cfg = await getSetting('payout', tx);
  const [route] = await tx.select().from(routes).where(eq(routes.id, input.routeId));
  // 기사 확정 시 고정한 보상액을 그대로 지급 (없으면 수수료 0 — 운영자 직접 확정 등 예외)
  const gross = input.booking.totalKrw;
  const amount = input.booking.driverPayKrw ?? gross;
  await tx
    .insert(driverPayouts)
    .values({ kind: 'DELIVERY', refId: input.booking.id, bookingId: input.booking.id, paymentId: input.paymentId, routeId: input.routeId, driverId: route!.driverId, amountKrw: amount, grossKrw: gross, feeKrw: gross - amount, payoutAt: seoulDateTime(input.booking.deliveryDate, cfg.payoutTime) })
    .onConflictDoNothing();
}

export async function cancelPayoutForBooking(tx: Tx, bookingId: string) {
  await tx.update(driverPayouts).set({ status: 'CANCELLED' }).where(and(eq(driverPayouts.bookingId, bookingId), inArray(driverPayouts.kind, ['DELIVERY', 'EXTRA']), inArray(driverPayouts.status, ['SCHEDULED', 'ON_HOLD'])));
}

export type ExtraPayKind = 'PICKUP' | 'WASTED_TRIP' | 'LATE_CANCEL' | 'EXTRA';
export const PAYOUT_KIND_LABELS: Record<string, string> = { DELIVERY: '배송', PICKUP: '귀로 집하', WASTED_TRIP: '헛걸음 보상', LATE_CANCEL: '직전 취소 보상', EXTRA: '현장 추가 작업' };

/** 배송 완료 외의 기사 보상 (귀로 집하, 헛걸음, 직전 취소, 고객이 승인한 추가 작업). 수수료를 떼지 않으며 같은 근거로는 한 번만 생성한다 */
export async function addDriverPay(tx: Tx, input: { kind: ExtraPayKind; refId: string; routeId: string; bookingId?: string | null; paymentId?: string | null; amountKrw: number }) {
  if (input.amountKrw <= 0) return;
  const cfg = await getSetting('payout', tx);
  const [route] = await tx.select().from(routes).where(eq(routes.id, input.routeId));
  const [row] = await tx
    .insert(driverPayouts)
    .values({ kind: input.kind, refId: input.refId, bookingId: input.bookingId ?? null, paymentId: input.paymentId ?? null, routeId: input.routeId, driverId: route!.driverId, amountKrw: input.amountKrw, grossKrw: input.amountKrw, feeKrw: 0, payoutAt: seoulDateTime(route!.date, cfg.payoutTime) })
    .onConflictDoNothing()
    .returning();
  if (row) await audit(tx, SYSTEM_ACTOR, 'payout.add', 'driver_payout', row.id, { kind: input.kind, amountKrw: input.amountKrw });
}

/** 최근 N일 기사별 일감·보상 분포 (일감이 일부 기사에게 몰리는지 확인) */
export async function driverIncomeDistribution(days = 30) {
  const from = new Date(now().getTime() - days * 86_400_000);
  const rows = await getDb()
    .select({
      driverId: drivers.id,
      name: drivers.name,
      jobs: sql<number>`count(${driverPayouts.id}) filter (where ${driverPayouts.kind} in ('DELIVERY','PICKUP'))::int`,
      payKrw: sql<number>`coalesce(sum(${driverPayouts.amountKrw}),0)::int`,
    })
    .from(drivers)
    .leftJoin(driverPayouts, and(eq(driverPayouts.driverId, drivers.id), gte(driverPayouts.payoutAt, from), lte(driverPayouts.payoutAt, now()), notInArray(driverPayouts.status, ['CANCELLED'])))
    .where(eq(drivers.active, true))
    .groupBy(drivers.id, drivers.name)
    .orderBy(desc(sql`4`));
  const total = rows.reduce((a, r) => a + r.jobs, 0);
  return rows.map((r) => ({ ...r, share: total ? r.jobs / total : 0 }));
}

/**
 * 지급 job: 지급 시각이 지난 SCHEDULED/ON_HOLD 건 처리.
 * - 배송 완료(stop COMPLETED) 확인 → 지급(PAID)
 * - 미완료/실패 → ON_HOLD (사유 기록, 운영 확인 후 재처리 또는 취소). 완료가 나중에 확인되면 다음 job 에서 지급
 */
export async function runPayoutsJob(): Promise<{ paid: number; held: number }> {
  const db = getDb();
  const due = await db
    .select()
    .from(driverPayouts)
    .where(and(inArray(driverPayouts.status, ['SCHEDULED', 'ON_HOLD']), lte(driverPayouts.payoutAt, now())))
    .orderBy(asc(driverPayouts.payoutAt));
  let paid = 0;
  let held = 0;
  for (const p of due) {
    await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(driverPayouts).where(eq(driverPayouts.id, p.id)).for('update');
      if (!cur || !['SCHEDULED', 'ON_HOLD'].includes(cur.status)) return;
      const reason = cur.kind === 'DELIVERY' && cur.bookingId ? await deliveryHoldReason(tx, cur.bookingId) : null;
      if (reason) {
        if (cur.status !== 'ON_HOLD' || cur.holdReason !== reason) {
          await tx.update(driverPayouts).set({ status: 'ON_HOLD', holdReason: reason }).where(eq(driverPayouts.id, cur.id));
          await audit(tx, SYSTEM_ACTOR, 'payout.hold', 'driver_payout', cur.id, { reason });
        }
        held++;
        return;
      }
      const r = await payoutProvider.transfer({ payoutId: cur.id, driverId: cur.driverId, amountKrw: cur.amountKrw });
      await tx.update(driverPayouts).set({ status: 'PAID', paidAt: now(), providerRef: r.ref, holdReason: null }).where(eq(driverPayouts.id, cur.id));
      await audit(tx, SYSTEM_ACTOR, 'payout.paid', 'driver_payout', cur.id, { amountKrw: cur.amountKrw });
      paid++;
    });
  }
  return { paid, held };
}

/** 배송 건 지급 보류 사유: 완료 미확인, 또는 고객이 "못 받았다"고 신고해 확인 중 */
async function deliveryHoldReason(tx: Tx, bookingId: string): Promise<string | null> {
  const [stop] = await tx.select({ status: routeStops.status, shipmentId: routeStops.shipmentId }).from(routeStops).where(eq(routeStops.bookingId, bookingId)).orderBy(sql`${routeStops.completedAt} desc nulls last`).limit(1);
  if (stop?.status !== 'COMPLETED') return stop?.status === 'FAILED' ? '배송 실패 — 운영 확인 필요' : '배송 완료 미확인';
  const [dispute] = await tx.select({ id: claims.id }).from(claims).where(and(eq(claims.shipmentId, stop.shipmentId), eq(claims.claimType, 'NOT_RECEIVED'), notInArray(claims.status, ['RESOLVED', 'REJECTED']))).limit(1);
  return dispute ? '고객 미수령 신고 확인 중' : null;
}

export async function listDriverPayouts(driverId: string, limit = 30) {
  return getDb()
    .select({ id: driverPayouts.id, kind: driverPayouts.kind, amountKrw: driverPayouts.amountKrw, grossKrw: driverPayouts.grossKrw, feeKrw: driverPayouts.feeKrw, payoutAt: driverPayouts.payoutAt, status: driverPayouts.status, holdReason: driverPayouts.holdReason, paidAt: driverPayouts.paidAt, bookingCode: bookings.code, date: routes.date })
    .from(driverPayouts)
    .innerJoin(routes, eq(routes.id, driverPayouts.routeId))
    .leftJoin(bookings, eq(bookings.id, driverPayouts.bookingId))
    .where(eq(driverPayouts.driverId, driverId))
    .orderBy(desc(driverPayouts.payoutAt))
    .limit(limit);
}
