import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookings, deliveryTeams, driverPayouts, inboundPickups, routeStops, routes } from '@/server/db/schema';
import { createBooking, createHold, createQuote, listAvailableSlots } from '@/server/modules/booking/booking.service';
import { confirmPayment, createPayment } from '@/server/modules/payments/payment.service';
import { confirmTrip, expireUnpaidBookingsJob, getTripBoard, previewTrip } from '@/server/modules/trips/trip.service';
import { runPayoutsJob } from '@/server/modules/payouts/payout.service';
import { createOrder } from '@/server/modules/merchants/merchant.service';
import { requestPickup } from '@/server/modules/inbound/pickup.service';
import { arriveStop, completeStop, startRoute } from '@/server/modules/driver/driver.service';
import { seoulDateTime, setClock } from '@/server/lib/clock';
import { AppError } from '@/server/lib/errors';
import { loginAs, makeBookableShipment, slotRow, uniq, type Session } from './helpers';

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
  await closeDb();
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'OK';
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};

/** 기사 1 팀이 근무하는 날짜의 09:00 시간대로 예약 신청 (결제 전) */
async function requestBooking(district = '해운대구', date?: string) {
  const o = await makeBookableShipment(merchant, admin, { district });
  const access = { token: o.bookingToken };
  const list = await listAvailableSlots(access, null);
  const slot = list.slots.find((s) => s.fits && s.windowStart === '09:00' && (!date || s.date === date));
  if (!slot) throw new Error('slot 없음');
  const hold = await createHold(access, null, slot.id);
  const quote = await createQuote(access, null, slot.id);
  const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
  return { ...o, access, slot, booking: b };
}

async function driverTeam(date: string) {
  const [t] = await getDb()
    .select()
    .from(deliveryTeams)
    .where(and(eq(deliveryTeams.date, date), eq(deliveryTeams.driverId, driver.user.driverId!)));
  return t;
}

/** 기사 1 이 근무하고 아직 출발 전인 날짜 (다른 테스트가 운행을 시작한 날은 제외) */
async function freshDate(offsetFrom = 2) {
  const slots = await listAvailableSlots({ token: (await makeBookableShipment(merchant, admin)).bookingToken }, null);
  const dates = [...new Set(slots.slots.filter((s) => s.fits && s.windowStart === '09:00').map((s) => s.date))].slice(offsetFrom);
  for (const d of dates) {
    const t = await driverTeam(d);
    if (!t) continue;
    const [r] = await getDb().select().from(routes).where(eq(routes.teamId, t.id));
    if (!r || r.status === 'PLANNED') return d;
  }
  throw new Error('가용 날짜 없음');
}

describe('기사 운행 일정 보드 → 운행 확정 → 결제(24시간) → 17시 정산', () => {
  it('기사는 출발 전에 날짜·권역별 요청을 보고(개인정보 없음), 왕복을 고르면 같은 권역 귀로 집하를 함께 확정한다', async () => {
    const date = await freshDate(2);
    const req = await requestBooking('해운대구', date);
    // 같은 날 같은 권역(EAST) 판매사 출고지 집하 요청
    const pu = await createOrder(merchant.actor, {
      merchantOrderNo: uniq('PU'),
      customerName: '테스트고객',
      customerPhone: '01090000001',
      items: [{ merchantSku: 'TABLE-4P', quantity: 1 }],
      destination: { roadAddress: '부산광역시 수영구 테스트로 77', detailAddress: '1층', postalCode: null },
      inboundEta: date,
      inboundEtaConfidence: 'HIGH',
      requestedDate: null,
      specialNotes: null,
    });
    await requestPickup(merchant.actor, pu.shipmentId, { pickupDate: date, windowStart: '09:00', windowEnd: '18:00', roadAddress: '부산광역시 수영구 광안해변로 10 (테스트 출고지)', detailAddress: null });

    const board = await getTripBoard(driver.actor, date);
    expect(board.team).not.toBeNull();
    const item = board.requests.find((r) => r.bookingId === req.booking.id)!;
    expect(item).toBeTruthy();
    expect(item.zone).toBe('EAST');
    expect(item.inventoryReady).toBe(true);
    // 고객 이름/전화/상세주소가 보드에 노출되지 않는다
    const json = JSON.stringify(board);
    expect(json).not.toContain('101동 1001호');
    expect(json).not.toContain('테스트고객');
    expect(board.pickups.some((p) => p.zone === 'EAST')).toBe(true);

    const oneWay = await previewTrip(driver.actor, { date, zone: 'EAST', direction: 'ONE_WAY', bookingIds: [req.booking.id] });
    expect(oneWay.feasible).toBe(true);
    expect(oneWay.pickupsAdded).toBe(0);
    const round = await previewTrip(driver.actor, { date, zone: 'EAST', direction: 'ROUND_TRIP', bookingIds: [req.booking.id] });
    expect(round.feasible).toBe(true);
    expect(round.pickupsAdded).toBeGreaterThanOrEqual(1);
    expect(round.emptyKm).toBeLessThan(round.baselineEmptyKm);

    // 다른 권역으로 확정 시도 → 거절 (부분 확정 없음)
    expect(await codeOf(confirmTrip(driver.actor, { date, zone: 'WEST', direction: 'ONE_WAY', bookingIds: [req.booking.id] }))).toBe('CONFLICT');

    const res = await confirmTrip(driver.actor, { date, zone: 'EAST', direction: 'ROUND_TRIP', bookingIds: [req.booking.id] });
    const [r] = await getDb().select().from(routes).where(eq(routes.id, res.routeId));
    expect(r!.tripDirection).toBe('ROUND_TRIP');
    expect(r!.driverConfirmedAt).not.toBeNull();
    const stops = await getDb().select().from(routeStops).where(and(eq(routeStops.routeId, r!.id), eq(routeStops.status, 'PENDING')));
    expect(stops.some((s) => s.bookingId === req.booking.id)).toBe(true);
    expect(stops.some((s) => s.kind === 'PICKUP')).toBe(true);
    const [pickup] = await getDb().select().from(inboundPickups).where(eq(inboundPickups.shipmentId, pu.shipmentId));
    expect(stops.some((s) => s.pickupId === pickup!.id)).toBe(true);

    // 같은 요청을 다시 확정할 수 없다 (다른 기사 포함)
    expect(await codeOf(confirmTrip(driver.actor, { date, zone: 'EAST', direction: 'ONE_WAY', bookingIds: [req.booking.id] }))).toBe('CONFLICT');
    // 기사 확정 후 고객은 날짜를 바꿀 수 없다 (결제 또는 취소만)
    expect(await codeOf(createHold(req.access, null, req.slot.id))).toBe('CONFLICT');
  });

  it('결제 기한(24시간)이 지나면 신청이 취소되고 용량과 운행 자리가 반환된다', async () => {
    const date = await freshDate(3);
    const req = await requestBooking('해운대구', date);
    const before = await slotRow(req.slot.id);
    await confirmTrip(driver.actor, { date, zone: 'EAST', direction: 'ONE_WAY', bookingIds: [req.booking.id] });
    const [b] = await getDb().select().from(bookings).where(eq(bookings.id, req.booking.id));
    setClock(() => new Date(b!.paymentDueAt!.getTime() + 60_000));
    try {
      expect(await codeOf(createPayment(req.access, null, { bookingId: b!.id, idempotencyKey: 'late-' + b!.id }))).toBe('CONFLICT');
      expect(await expireUnpaidBookingsJob()).toBeGreaterThanOrEqual(1);
    } finally {
      setClock(null);
    }
    const [after] = await getDb().select().from(bookings).where(eq(bookings.id, b!.id));
    expect(after!.status).toBe('CANCELLED');
    expect(after!.cancelStage).toBe('PAYMENT_EXPIRED');
    expect((await slotRow(req.slot.id)).reservedUnits).toBe(before.reservedUnits - b!.units);
    const st = await getDb().select().from(routeStops).where(eq(routeStops.bookingId, b!.id));
    expect(st.every((x) => x.status === 'REMOVED')).toBe(true);
  });

  it('결제대금은 배송일 17시에 기사에게 지급되고, 배송 완료가 확인되지 않으면 보류된다', async () => {
    const date = await freshDate(4);
    const a = await requestBooking('해운대구', date);
    const c = await requestBooking('해운대구', date);
    const res = await confirmTrip(driver.actor, { date, zone: 'EAST', direction: 'ONE_WAY', bookingIds: [a.booking.id, c.booking.id] });
    for (const x of [a, c]) {
      const p = await createPayment(x.access, null, { bookingId: x.booking.id, idempotencyKey: 'po-' + x.booking.id });
      await confirmPayment(p.id, { access: x.access });
    }
    // 17시 이전에는 지급하지 않는다
    setClock(() => seoulDateTime(date, '16:59'));
    try {
      const early = await runPayoutsJob();
      const [pa] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, a.booking.id));
      expect(pa!.status).toBe('SCHEDULED');
      void early;
    } finally {
      setClock(null);
    }
    // 배송일: a 는 완료, c 는 미완료
    await startRoute(driver.actor, res.routeId);
    const [stopA] = await getDb().select().from(routeStops).where(and(eq(routeStops.bookingId, a.booking.id), eq(routeStops.status, 'PENDING')));
    await arriveStop(driver.actor, stopA!.id);
    await completeStop(driver.actor, stopA!.id, { receiverName: '수령인', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [], mockPhoto: true, installationCompleted: false });

    setClock(() => seoulDateTime(date, '17:00'));
    try {
      await runPayoutsJob();
    } finally {
      setClock(null);
    }
    const [pa] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, a.booking.id));
    const [pc] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, c.booking.id));
    expect(pa!.status).toBe('PAID');
    expect(pa!.driverId).toBe(driver.user.driverId);
    expect(pa!.providerRef).toMatch(/^mock-payout-/);
    expect(pc!.status).toBe('ON_HOLD');
    expect(pc!.holdReason).toBeTruthy();
    // 기사 보드에서 정산 내역 확인
    const board = await getTripBoard(driver.actor, date);
    expect(board.payouts.some((p) => p.status === 'PAID')).toBe(true);
  });

  it('기사는 다른 기사의 운행을 대신 확정할 수 없다', async () => {
    const date = await freshDate(2);
    const req = await requestBooking('해운대구', date);
    const other = await getDb().select().from(deliveryTeams).where(eq(deliveryTeams.date, date));
    const someoneElse = other.find((t) => t.driverId !== driver.user.driverId)!;
    expect(await codeOf(confirmTrip(driver.actor, { date, zone: 'EAST', direction: 'ONE_WAY', bookingIds: [req.booking.id], driverId: someoneElse.driverId }))).toBe('FORBIDDEN');
  });
});
