import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookings, deliveryTeams, driverPayouts, driverReplacements, feePolicies, notifications, routeStops, routes } from '@/server/db/schema';
import { createBooking, createHold, createQuote, listAvailableSlots, rescheduleBooking } from '@/server/modules/booking/booking.service';
import { confirmPayment, createPayment } from '@/server/modules/payments/payment.service';
import { confirmTrip } from '@/server/modules/trips/trip.service';
import { acceptReplacement, escalateReplacementsJob, listReplacements, requestReplacement, withdrawReplacement } from '@/server/modules/trips/replacement.service';
import { unassignStop } from '@/server/modules/dispatch/dispatch.service';
import { scheduleFeePolicy } from '@/server/modules/payouts/fee-policy';
import { now, setClock } from '@/server/lib/clock';
import { AppError } from '@/server/lib/errors';
import { loginAs, makeBookableShipment, type Session } from './helpers';

let merchant: Session;
let admin: Session;
let driver: Session;

beforeAll(async () => {
  merchant = await loginAs('merchant@example.test');
  admin = await loginAs('admin@example.test');
  driver = await loginAs('driver@example.test');
});
afterAll(async () => {
  setClock(null);
  await getDb().delete(feePolicies);
  await closeDb();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    return e instanceof AppError ? e.code : String((e as Error).message ?? e);
  }
};

/** 기사 1 이 확정·고객 결제까지 마친 배송 (끝에서 2~4번째 날짜: 다른 테스트 파일이 출발시키는 날짜와 겹치지 않게) */
async function paidOnDriver1(offsetFromEnd: number) {
  const o = await makeBookableShipment(merchant, admin);
  const access = { token: o.bookingToken };
  const list = await listAvailableSlots(access, null);
  const dates = [...new Set(list.slots.filter((s) => s.fits && s.windowStart === '09:00').map((s) => s.date))];
  const date = dates.at(-offsetFromEnd)!;
  const slot = list.slots.find((s) => s.date === date && s.windowStart === '09:00')!;
  const hold = await createHold(access, null, slot.id);
  const quote = await createQuote(access, null, slot.id);
  const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
  await confirmTrip(driver.actor, { date, zone: b.zone, direction: 'ONE_WAY', bookingIds: [b.id] });
  const p = await createPayment(access, null, { bookingId: b.id, idempotencyKey: 'rp-' + b.id });
  await confirmPayment(p.id, { access });
  const [stop] = await getDb().select().from(routeStops).where(and(eq(routeStops.bookingId, b.id), eq(routeStops.status, 'PENDING')));
  return { ...o, access, booking: b, stop: stop!, date };
}

describe('수령일 고정 + 기사 대체', () => {
  it('기사 확정 예약은 날짜를 바꿀 수 없고, 운영자도 배차에서 뺄 수 없다 (DB 트리거 포함)', async () => {
    const x = await paidOnDriver1(2);
    const [b] = await getDb().select().from(bookings).where(eq(bookings.id, x.booking.id));
    expect(b!.driverPayKrw).toBeGreaterThan(0);
    // 고객 일정 변경 거절
    const other = (await listAvailableSlots(x.access, null)).slots.find((s) => s.fits && s.date !== x.date);
    expect(await codeOf(rescheduleBooking(x.access, null, { bookingId: b!.id, holdId: other ? (await createHold(x.access, null, other.id).catch(() => ({ holdId: '00000000-0000-0000-0000-000000000000' }))).holdId : '00000000-0000-0000-0000-000000000000' }))).not.toBe('OK');
    // 운영자 임의 배차 해제 거절
    expect(await codeOf(unassignStop(admin.actor, x.stop.id))).toBe('CONFLICT');
    // 애플리케이션을 우회한 직접 UPDATE 도 DB 가 거절
    const direct = await codeOf(getDb().execute(sql`UPDATE bookings SET delivery_date = delivery_date + 1 WHERE id = ${b!.id}`));
    expect(direct).toMatch(/BOOKING_DATE_LOCKED|Failed query/);
    const payChange = await codeOf(getDb().update(bookings).set({ driverPayKrw: 1 }).where(eq(bookings.id, b!.id)));
    expect(payChange).not.toBe('OK');
    const [after] = await getDb().select().from(bookings).where(eq(bookings.id, b!.id));
    expect(after!.deliveryDate).toBe(x.date);
    expect(after!.driverPayKrw).toBe(b!.driverPayKrw);
  });

  it('기사가 빠지려면 대체 요청 → 다른 기사 수락으로만 담당이 바뀌고, 날짜·시간·보상액은 그대로다', async () => {
    const x = await paidOnDriver1(3);
    const req = await requestReplacement(driver.actor, { stopId: x.stop.id, reason: '차량 고장' });
    expect(['OPEN', 'ESCALATED']).toContain(req.status);
    // 요청만으로는 운행에서 빠지지 않는다 (원래 기사 책임 유지)
    const [still] = await getDb().select().from(routeStops).where(eq(routeStops.id, x.stop.id));
    expect(still!.status).toBe('PENDING');
    expect(await codeOf(requestReplacement(driver.actor, { stopId: x.stop.id, reason: '중복' }))).toBe('CONFLICT');
    // 본인 수락 불가
    expect(await codeOf(acceptReplacement(driver.actor, req.id))).toBe('CONFLICT');

    // 그날 근무하는 다른 기사 중 받을 수 있는 팀에 운영자가 배정
    const teams = await getDb().select().from(deliveryTeams).where(and(eq(deliveryTeams.date, x.date), eq(deliveryTeams.active, true)));
    let accepted: string | null = null;
    for (const t of teams.filter((t) => t.driverId !== driver.user.driverId)) {
      if ((await codeOf(acceptReplacement(admin.actor, req.id, t.driverId))) === 'OK') {
        accepted = t.driverId;
        break;
      }
    }
    expect(accepted).not.toBeNull();
    const [r] = await getDb().select().from(driverReplacements).where(eq(driverReplacements.id, req.id));
    expect(r!.status).toBe('ACCEPTED');
    const [old] = await getDb().select().from(routeStops).where(eq(routeStops.id, x.stop.id));
    expect(old!.status).toBe('REMOVED');
    const [moved] = await getDb()
      .select({ st: routeStops, r: routes })
      .from(routeStops)
      .innerJoin(routes, eq(routes.id, routeStops.routeId))
      .where(and(eq(routeStops.bookingId, x.booking.id), eq(routeStops.status, 'PENDING')));
    expect(moved!.r.driverId).toBe(accepted);
    expect(moved!.r.date).toBe(x.date);
    const [b] = await getDb().select().from(bookings).where(eq(bookings.id, x.booking.id));
    expect(b!.deliveryDate).toBe(x.date);
    expect(b!.windowStart).toBe(x.booking.windowStart);
    const [po] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, x.booking.id));
    expect(po!.driverId).toBe(accepted);
    expect(po!.amountKrw).toBe(b!.driverPayKrw);
    const n = await getDb().select().from(notifications).where(and(eq(notifications.bookingId, x.booking.id), eq(notifications.event, 'DRIVER_CHANGED')));
    expect(n.length).toBe(1);
  });

  it('기한까지 대체 기사가 없으면 운영자 배정 대상으로 올라가고, 철회하면 원래 기사가 수행한다', async () => {
    const x = await paidOnDriver1(4);
    const req = await requestReplacement(driver.actor, { stopId: x.stop.id, reason: '가족 사정' });
    setClock(() => new Date(req.escalateAt.getTime() + 60_000));
    try {
      expect(await escalateReplacementsJob()).toBeGreaterThanOrEqual(1);
    } finally {
      setClock(null);
    }
    const list = await listReplacements(x.date);
    expect(list.find((l) => l.id === req.id)!.status).toBe('ESCALATED');
    await withdrawReplacement(driver.actor, req.id);
    const [r] = await getDb().select().from(driverReplacements).where(eq(driverReplacements.id, req.id));
    expect(r!.status).toBe('CANCELLED');
  });
});

describe('수수료 정책: 상한·사전 고지·최저 보상 유지', () => {
  it('고지 기간 전 적용, 상한 초과, 최저 보상 인하는 거절된다', async () => {
    const soon = new Date(now().getTime() + 86_400_000);
    const later = new Date(now().getTime() + 30 * 86_400_000);
    const base = { mode: 'RATE' as const, baseRate: 0.08, earlyConfirmDays: 2, earlyConfirmDiscount: 0.02, roundTripDiscount: 0.01, minPayPerJobKrw: 40000, minPayPerHourKrw: 25000, subscriptionMonthlyKrw: 0, note: null };
    expect(await codeOf(scheduleFeePolicy(admin.actor, { ...base, effectiveFrom: soon }))).toBe('VALIDATION_ERROR');
    expect(await codeOf(scheduleFeePolicy(admin.actor, { ...base, effectiveFrom: later, baseRate: 0.3 }))).toBe('VALIDATION_ERROR');
    expect(await codeOf(scheduleFeePolicy(admin.actor, { ...base, effectiveFrom: later, minPayPerJobKrw: 10000 }))).toBe('VALIDATION_ERROR');
    expect(await codeOf(scheduleFeePolicy(driver.actor, { ...base, effectiveFrom: later }))).toBe('FORBIDDEN');
    const ok = await scheduleFeePolicy(admin.actor, { ...base, effectiveFrom: later });
    expect(ok.baseRate).toBe(0.08);
  });
});
