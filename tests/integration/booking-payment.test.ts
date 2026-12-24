import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookingHolds, bookings, driverPayouts, payments, pricingRules, refunds, routeStops, shipments, shipmentStatusHistory } from '@/server/db/schema';
import { cancelBooking, createBooking, createHold, createQuote, getBookingContext } from '@/server/modules/booking/booking.service';
import { confirmPayment, createPayment, handlePaymentWebhook } from '@/server/modules/payments/payment.service';
import { MockPaymentProvider } from '@/server/modules/payments/payment-provider';
import { releaseExpiredHolds } from '@/server/modules/capacity/capacity.service';
import { seoulDateTime, setClock } from '@/server/lib/clock';
import { AppError } from '@/server/lib/errors';
import { driverConfirm, firstFittingSlot, loginAs, makeBookableShipment, slotRow, type Session } from './helpers';

let merchant: Session;
let admin: Session;

beforeAll(async () => {
  merchant = await loginAs('merchant@example.test');
  admin = await loginAs('admin@example.test');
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

describe('예약 신청 → 기사 확정 → 결제 → 확정 → 취소 (capacity 정합성)', () => {
  it('hold 는 soft_hold 를 올리고, 예약 신청 시 reserved 로 전환, 기사 확정 후에만 결제, 취소 시 복구된다', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const access = { token: o.bookingToken };
    const [s0] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(s0!.status).toBe('BOOKING_AVAILABLE');

    const slot = await firstFittingSlot(o.bookingToken);
    const before = await slotRow(slot.id);
    const hold = await createHold(access, null, slot.id);
    const afterHold = await slotRow(slot.id);
    expect(afterHold.softHoldUnits).toBe(before.softHoldUnits + s0!.totalCapacityUnits);

    const quote = await createQuote(access, null, slot.id);
    expect(quote.totalKrw).toBeGreaterThan(0);
    expect(Number.isInteger(quote.totalKrw)).toBe(true);

    // 견적 위변조(클라이언트 기대 금액 불일치) 거절
    expect(await codeOf(createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId, expectedTotalKrw: quote.totalKrw - 1000 }))).toBe('CONFLICT');

    const booking = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId, expectedTotalKrw: quote.totalKrw });
    expect(booking.status).toBe('PENDING_PAYMENT');
    expect(booking.driverConfirmedAt).toBeNull();
    expect(booking.totalKrw).toBe(quote.totalKrw);
    // 신청 즉시 용량 확보 (다른 고객이 같은 용량을 가져가지 못함)
    const afterRequest = await slotRow(slot.id);
    expect(afterRequest.softHoldUnits).toBe(before.softHoldUnits);
    expect(afterRequest.reservedUnits).toBe(before.reservedUnits + s0!.totalCapacityUnits);

    // 기사 확정 전에는 결제할 수 없다
    expect(await codeOf(createPayment(access, null, { bookingId: booking.id, idempotencyKey: 'idem-early-' + booking.id }))).toBe('CONFLICT');
    const trip = await driverConfirm(admin, booking.id);
    const [bDriver] = await getDb().select().from(bookings).where(eq(bookings.id, booking.id));
    expect(bDriver!.driverConfirmedAt).not.toBeNull();
    // 결제 기한: 확정 후 24시간, 단 배송일 0시를 넘지 않음
    const dueMs = bDriver!.paymentDueAt!.getTime() - bDriver!.driverConfirmedAt!.getTime();
    expect(dueMs).toBeGreaterThan(0);
    expect(dueMs).toBeLessThanOrEqual(24 * 3_600_000);
    expect(bDriver!.paymentDueAt!.getTime()).toBeLessThanOrEqual(seoulDateTime(booking.deliveryDate, '00:00').getTime());
    expect(trip.routeId).toBeTruthy();
    // 결제 전 확정 정보 (차량·기사·인원·재고)
    const ctxPre = await getBookingContext(access, null);
    expect(ctxPre.assurance).toMatchObject({ vehicleName: expect.any(String), driverName: expect.any(String) });
    expect(ctxPre.assurance!.crew).toBeGreaterThanOrEqual(1);

    // 금액 위변조 거절
    expect(await codeOf(createPayment(access, null, { bookingId: booking.id, idempotencyKey: 'idem-mismatch-' + booking.id, clientAmountKrw: 1 }))).toBe('PAYMENT_FAILED');

    // idempotency: 같은 키 → 같은 결제
    const key = 'idem-' + booking.id;
    const p1 = await createPayment(access, null, { bookingId: booking.id, idempotencyKey: key, clientAmountKrw: booking.totalKrw });
    const p2 = await createPayment(access, null, { bookingId: booking.id, idempotencyKey: key, clientAmountKrw: booking.totalKrw });
    expect(p2.id).toBe(p1.id);
    expect(p1.amountKrw).toBe(booking.totalKrw);

    // 결제 실패 시뮬레이션 → 예약은 결제 대기 유지
    expect(await codeOf(confirmPayment(p1.id, { access, simulateFailure: true }))).toBe('PAYMENT_FAILED');
    const [bAfterFail] = await getDb().select().from(bookings).where(eq(bookings.id, booking.id));
    expect(bAfterFail!.status).toBe('PENDING_PAYMENT');

    // 재시도 성공 → 확정
    const ok = await confirmPayment(p1.id, { access });
    expect(ok.booking!.status).toBe('CONFIRMED');
    const afterConfirm = await slotRow(slot.id);
    expect(afterConfirm.softHoldUnits).toBe(before.softHoldUnits);
    // 신청 시 확보한 용량을 결제 때 다시 잡지 않는다
    expect(afterConfirm.reservedUnits).toBe(before.reservedUnits + s0!.totalCapacityUnits);
    const [s1] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    // 기사 운행에 이미 묶여 있으므로 결제와 동시에 배차 완료
    expect(s1!.status).toBe('ALLOCATED');
    // 기사 정산: 배송일 17:00 지급 예약
    const [po] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, booking.id));
    expect(po!.status).toBe('SCHEDULED');
    // 기사 확정 시 고정한 보상액 = 결제액 − 수수료
    const [bPay] = await getDb().select().from(bookings).where(eq(bookings.id, booking.id));
    expect(po!.amountKrw).toBe(bPay!.driverPayKrw);
    expect(po!.grossKrw).toBe(booking.totalKrw);
    expect(po!.feeKrw + po!.amountKrw).toBe(booking.totalKrw);
    expect(po!.payoutAt.getTime()).toBe(seoulDateTime(booking.deliveryDate, '17:00').getTime());

    // 재승인 요청은 멱등 (reserved 이중 증가 없음)
    await confirmPayment(p1.id, { access });
    expect((await slotRow(slot.id)).reservedUnits).toBe(afterConfirm.reservedUnits);

    // 가격 규칙 변경 후에도 예약 스냅샷은 유지
    const [base] = await getDb().select().from(pricingRules).where(eq(pricingRules.code, 'BASE_DELIVERY'));
    await getDb().update(pricingRules).set({ amountKrw: base!.amountKrw + 7000 }).where(eq(pricingRules.id, base!.id));
    const [bSnap] = await getDb().select().from(bookings).where(eq(bookings.id, booking.id));
    expect((bSnap!.quoteSnapshot as { totalKrw: number }).totalKrw).toBe(booking.totalKrw);
    await getDb().update(pricingRules).set({ amountKrw: base!.amountKrw }).where(eq(pricingRules.id, base!.id));

    // 고객 취소 → capacity 복구 + 환불 + 상태 복귀
    const c = await cancelBooking({ access, user: null }, booking.id, '테스트 취소');
    expect(c.refundKrw).toBe(booking.totalKrw);
    expect((await slotRow(slot.id)).reservedUnits).toBe(before.reservedUnits);
    const [s2] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(s2!.status).toBe('BOOKING_AVAILABLE');
    const rf = await getDb().select().from(refunds).where(eq(refunds.paymentId, p1.id));
    expect(rf).toHaveLength(1);
    const [poAfter] = await getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, booking.id));
    expect(poAfter!.status).toBe('CANCELLED');
    const stops = await getDb().select().from(routeStops).where(eq(routeStops.bookingId, booking.id));
    expect(stops.every((x) => x.status === 'REMOVED')).toBe(true);

    // 모든 상태 변경은 history 에 기록
    const hist = await getDb().select().from(shipmentStatusHistory).where(eq(shipmentStatusHistory.shipmentId, o.shipmentId));
    expect(hist.map((h) => h.newStatus)).toEqual(expect.arrayContaining(['INBOUND_PENDING', 'ARRIVED_AT_HUB', 'INSPECTION_PENDING', 'INSPECTED_OK', 'STORED', 'BOOKING_AVAILABLE', 'BOOKED']));
  });

  it('soft hold 는 10분 후 만료되고 만료된 hold 로는 예약할 수 없다', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const access = { token: o.bookingToken };
    const slot = await firstFittingSlot(o.bookingToken);
    const before = await slotRow(slot.id);
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const realNow = Date.now();
    setClock(() => new Date(realNow + 11 * 60_000));
    try {
      expect(await codeOf(createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId }))).toBe('HOLD_EXPIRED');
      await getDb().transaction((tx) => releaseExpiredHolds(tx, slot.id));
      const [h] = await getDb().select().from(bookingHolds).where(eq(bookingHolds.id, hold.holdId));
      expect(h!.status).toBe('EXPIRED');
      // 불변식: 슬롯 soft_hold_units == ACTIVE hold 합계 (다른 테스트가 남긴 hold 포함)
      const active = await getDb().select().from(bookingHolds).where(and(eq(bookingHolds.slotId, slot.id), eq(bookingHolds.status, 'ACTIVE')));
      expect((await slotRow(slot.id)).softHoldUnits).toBe(active.reduce((a, x) => a + x.units, 0));
      expect((await slotRow(slot.id)).softHoldUnits).toBeLessThanOrEqual(before.softHoldUnits);
    } finally {
      setClock(null);
    }
  });

  it('같은 shipment 의 새 hold 는 이전 hold 를 해제한다 (중복 점유 방지)', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const access = { token: o.bookingToken };
    const slot = await firstFittingSlot(o.bookingToken);
    const before = await slotRow(slot.id);
    await createHold(access, null, slot.id);
    await createHold(access, null, slot.id);
    const units = (await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId)))[0]!.totalCapacityUnits;
    expect((await slotRow(slot.id)).softHoldUnits).toBe(before.softHoldUnits + units);
  });

  it('결제 webhook: 서명 검증 + 이벤트 중복 제거 + 금액 검증', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const access = { token: o.bookingToken };
    const slot = await firstFittingSlot(o.bookingToken);
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
    await driverConfirm(admin, b.id);
    const p = await createPayment(access, null, { bookingId: b.id, idempotencyKey: 'wh-' + b.id });
    const body = (amount: number, eventId: string) => JSON.stringify({ eventId, type: 'PAYMENT_CONFIRMED', providerPaymentId: p.providerPaymentId, amountKrw: amount });

    const bad = body(p.amountKrw, 'evt-bad-' + b.id);
    expect(await codeOf(handlePaymentWebhook(bad, new Headers({ 'x-mock-signature': 'deadbeef' })))).toBe('FORBIDDEN');

    const wrongAmt = body(p.amountKrw + 1, 'evt-amt-' + b.id);
    expect(await codeOf(handlePaymentWebhook(wrongAmt, new Headers({ 'x-mock-signature': MockPaymentProvider.sign(wrongAmt) })))).toBe('PAYMENT_FAILED');

    const good = body(p.amountKrw, 'evt-ok-' + b.id);
    const h = new Headers({ 'x-mock-signature': MockPaymentProvider.sign(good) });
    expect(await handlePaymentWebhook(good, h)).toEqual({ duplicate: false });
    expect(await handlePaymentWebhook(good, h)).toEqual({ duplicate: true });
    const [pp] = await getDb().select().from(payments).where(eq(payments.id, p.id));
    expect(pp!.status).toBe('CONFIRMED');
  });

  it('예약 링크 컨텍스트는 상세주소/연락처를 본인에게만 복호화해 제공하고, 잘못된 토큰은 거절한다', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const ctx = await getBookingContext({ token: o.bookingToken }, null);
    expect(ctx.address!.detailAddress).toBe('101동 1001호');
    expect(await codeOf(getBookingContext({ token: 'not-a-valid-token-xxxx' }, null))).not.toBe('OK');
  });
});
