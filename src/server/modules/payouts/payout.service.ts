import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import { getDb, type Tx } from '../../db/client';
import { bookings, driverPayouts, routeStops, routes } from '../../db/schema';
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
    .values({ bookingId: input.booking.id, paymentId: input.paymentId, routeId: input.routeId, driverId: route!.driverId, amountKrw: amount, grossKrw: gross, feeKrw: gross - amount, payoutAt: seoulDateTime(input.booking.deliveryDate, cfg.payoutTime) })
    .onConflictDoNothing();
}

export async function cancelPayoutForBooking(tx: Tx, bookingId: string) {
  await tx.update(driverPayouts).set({ status: 'CANCELLED' }).where(and(eq(driverPayouts.bookingId, bookingId), inArray(driverPayouts.status, ['SCHEDULED', 'ON_HOLD'])));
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
      const [stop] = await tx.select({ status: routeStops.status }).from(routeStops).where(eq(routeStops.bookingId, cur.bookingId)).orderBy(desc(routeStops.completedAt)).limit(1);
      if (stop?.status !== 'COMPLETED') {
        if (cur.status !== 'ON_HOLD') {
          await tx.update(driverPayouts).set({ status: 'ON_HOLD', holdReason: stop?.status === 'FAILED' ? '배송 실패 — 운영 확인 필요' : '배송 완료 미확인' }).where(eq(driverPayouts.id, cur.id));
          await audit(tx, SYSTEM_ACTOR, 'payout.hold', 'driver_payout', cur.id, { stop: stop?.status ?? null });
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

export async function listDriverPayouts(driverId: string, limit = 30) {
  return getDb()
    .select({ id: driverPayouts.id, amountKrw: driverPayouts.amountKrw, grossKrw: driverPayouts.grossKrw, feeKrw: driverPayouts.feeKrw, payoutAt: driverPayouts.payoutAt, status: driverPayouts.status, holdReason: driverPayouts.holdReason, paidAt: driverPayouts.paidAt, bookingCode: bookings.code, date: bookings.deliveryDate })
    .from(driverPayouts)
    .innerJoin(bookings, eq(bookings.id, driverPayouts.bookingId))
    .where(eq(driverPayouts.driverId, driverId))
    .orderBy(desc(driverPayouts.payoutAt))
    .limit(limit);
}
