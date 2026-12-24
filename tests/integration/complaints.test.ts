import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookings, claims, deliveryTeams, driverPayouts, inventoryUnits, notifications, payments, pricingRules, refunds, routeStops, shipmentExceptions, shipments, supportTickets } from '@/server/db/schema';
import { cancelBooking, createBooking, createHold, createQuote, getBookingContext, listAvailableSlots } from '@/server/modules/booking/booking.service';
import { confirmPayment, createPayment } from '@/server/modules/payments/payment.service';
import { confirmTrip, expireUnpaidBookingsJob } from '@/server/modules/trips/trip.service';
import { arriveStop, completeStop, failStop, startRoute } from '@/server/modules/driver/driver.service';
import { flagLateStopsJob } from '@/server/modules/jobs/jobs.service';
import { runPayoutsJob } from '@/server/modules/payouts/payout.service';
import { createClaim, respondToClaim, updateClaim } from '@/server/modules/claims/claim.service';
import { completeReturn, requestReturn } from '@/server/modules/returns/return.service';
import { addTicketMessage, createTicket, listTickets } from '@/server/modules/support/support.service';
import { decideExtraCharge, proposeExtraCharge } from '@/server/modules/extras/extra-charge.service';
import { exceptionBoard } from '@/server/modules/exceptions/exception.service';
import { inspectShipment, markArrived } from '@/server/modules/inbound/inbound.service';
import { publicEstimate } from '@/server/modules/pricing/public-estimate';
import { getSetting, setSetting } from '@/server/modules/settings/settings.service';
import { addDays, seoulDateTime, setClock } from '@/server/lib/clock';
import { AppError } from '@/server/lib/errors';
import type { Actor } from '@/server/modules/audit/audit.service';
import { POST as START } from '@/app/api/driver/routes/[id]/start/route';
import { POST as ADMIN_SHIPMENT } from '@/app/api/admin/shipments/[id]/route';
import { POST as UPLOAD } from '@/app/api/files/route';
import { GET as VIEW } from '@/app/api/files/[id]/route';
import { call, loginAs, makeBookableShipment, type Session } from './helpers';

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
const linkActor = (shipmentId: string): Actor => ({ userId: null, role: 'CUSTOMER_LINK', ip: null, linkShipmentId: shipmentId });
const DONE = { receiverName: '수령인', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [] as string[], mockPhoto: true, installationCompleted: false } as const;

/** 기사 1 이 아닌 팀으로 확정·결제까지 마친 배송 (다른 테스트 파일이 쓰는 기사 1 의 일정을 건드리지 않는다) */
async function paid() {
  const o = await makeBookableShipment(merchant, admin);
  const access = { token: o.bookingToken };
  const slots = (await listAvailableSlots(access, null)).slots.filter((s) => s.fits && s.windowStart === '09:00').slice(2);
  for (const slot of slots) {
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
    const teams = await getDb().select().from(deliveryTeams).where(and(eq(deliveryTeams.date, slot.date), eq(deliveryTeams.active, true)));
    for (const t of teams.filter((x) => x.driverId !== driver.user.driverId)) {
      const r = await confirmTrip(admin.actor, { date: slot.date, zone: b.zone, direction: 'ONE_WAY', bookingIds: [b.id], driverId: t.driverId }).catch(() => null);
      if (!r) continue;
      const p = await createPayment(access, null, { bookingId: b.id, idempotencyKey: 'cp-' + b.id });
      await confirmPayment(p.id, { access });
      const [booking] = await getDb().select().from(bookings).where(eq(bookings.id, b.id));
      const [stop] = await getDb().select().from(routeStops).where(and(eq(routeStops.bookingId, b.id), eq(routeStops.status, 'PENDING')));
      return { ...o, access, booking: booking!, stop: stop!, paymentId: p.id };
    }
    await cancelBooking({ access, user: null }, b.id, '다음 날짜');
  }
  throw new Error('확정 가능한 팀 없음');
}
async function delivered() {
  const x = await paid();
  await startRoute(admin.actor, x.stop.routeId);
  await arriveStop(admin.actor, x.stop.id);
  await completeStop(admin.actor, x.stop.id, { ...DONE });
  return x;
}
const paysOf = (bookingId: string) => getDb().select().from(driverPayouts).where(eq(driverPayouts.bookingId, bookingId));
const refundedOf = async (paymentId: string) => (await getDb().select().from(payments).where(eq(payments.id, paymentId)))[0]!.refundedKrw;

describe('배송 실패·취소·지연: 고객 환불과 기사 보상', () => {
  it('현장에서 배송하지 못하면 고객은 전액 환불, 기사는 헛걸음 보상을 받는다', async () => {
    const x = await paid();
    await startRoute(admin.actor, x.stop.routeId);
    // 도착 기록 없이 현장 사유로 실패 처리 불가
    expect(await codeOf(failStop(admin.actor, x.stop.id, { reason: 'ACCESS_PROBLEM', note: null }))).toBe('CONFLICT');
    await arriveStop(admin.actor, x.stop.id);
    await failStop(admin.actor, x.stop.id, { reason: 'ACCESS_PROBLEM', note: '엘리베이터 고장' });
    expect(await refundedOf(x.paymentId)).toBe(x.booking.totalKrw);
    const g = await getSetting('service_guarantee');
    const pays = await paysOf(x.booking.id);
    expect(pays.find((p) => p.kind === 'DELIVERY')!.status).toBe('CANCELLED');
    const wasted = pays.find((p) => p.kind === 'WASTED_TRIP')!;
    expect(wasted.amountKrw).toBe(Math.round(x.booking.driverPayKrw! * g.wastedTripPayRate));
    setClock(() => seoulDateTime(x.booking.deliveryDate, '17:01'));
    try {
      await runPayoutsJob();
    } finally {
      setClock(null);
    }
    expect((await paysOf(x.booking.id)).find((p) => p.kind === 'WASTED_TRIP')!.status).toBe('PAID');
  });

  it('상품 파손 실패는 재고 파손 처리 + 클레임 자동 접수 + 전액 환불, 헛걸음 보상은 책임 확인 후', async () => {
    const x = await paid();
    await startRoute(admin.actor, x.stop.routeId);
    await arriveStop(admin.actor, x.stop.id);
    await failStop(admin.actor, x.stop.id, { reason: 'ITEM_DAMAGED', note: '모서리 파손' });
    const units = await getDb().select().from(inventoryUnits).where(eq(inventoryUnits.shipmentId, x.shipmentId));
    expect(units.every((u) => u.status === 'DAMAGED')).toBe(true);
    const [c] = await getDb().select().from(claims).where(eq(claims.shipmentId, x.shipmentId));
    expect(c!.claimType).toBe('DAMAGE');
    expect(c!.dueAt).not.toBeNull();
    expect(await refundedOf(x.paymentId)).toBe(x.booking.totalKrw);
    expect((await paysOf(x.booking.id)).some((p) => p.kind === 'WASTED_TRIP')).toBe(false);
    // 결과·책임 없이 종결 불가 → 판매처 책임(포장 불량 등)이면 기사 헛걸음 보상 생성
    expect(await codeOf(updateClaim(admin.actor, c!.id, { status: 'RESOLVED' }))).toBe('VALIDATION_ERROR');
    await updateClaim(admin.actor, c!.id, { status: 'RESOLVED', responsibility: 'MERCHANT', remedy: 'EXCHANGE', resolutionNote: '포장 불량 확인, 교환품 입고 예정' });
    expect((await paysOf(x.booking.id)).some((p) => p.kind === 'WASTED_TRIP')).toBe(true);
  });

  it('회사 사정 취소는 전액 환불, 배송일 직전 취소면 기사에게 보상한다', async () => {
    const old = await getSetting('cancellation_policy');
    const x = await paid();
    // 신청 이후 정책이 고객에게 불리하게 바뀌어도 신청 때 조건을 적용한다
    await setSetting('cancellation_policy', { ...old, stages: { ...old.stages, AFTER_ALLOCATION: { allowed: true, feeKrw: 9_999 } } }, null);
    setClock(() => new Date(seoulDateTime(x.booking.deliveryDate, '00:00').getTime() - 3_600_000));
    try {
      const terms = (await getBookingContext(x.access, null)).terms;
      expect(terms.cancelStages.AFTER_ALLOCATION!.feeKrw).toBe(old.stages.AFTER_ALLOCATION!.feeKrw);
      const r = await cancelBooking({ actor: admin.actor }, x.booking.id, '차량 고장');
      expect(r.refundKrw).toBe(x.booking.totalKrw);
    } finally {
      setClock(null);
      await setSetting('cancellation_policy', old, null);
    }
    const [b] = await getDb().select().from(bookings).where(eq(bookings.id, x.booking.id));
    expect(b!.cancelStage).toBe('COMPANY_AFTER_ALLOCATION');
    const pays = await paysOf(x.booking.id);
    expect(pays.find((p) => p.kind === 'DELIVERY')!.status).toBe('CANCELLED');
    expect(pays.find((p) => p.kind === 'LATE_CANCEL')!.status).toBe('SCHEDULED');
  });

  it('약속 시간대를 넘기면 먼저 알리고, 늦게 도착하면 배송비 일부를 자동 환불한다', async () => {
    const x = await paid();
    await startRoute(admin.actor, x.stop.routeId);
    const end = seoulDateTime(x.booking.deliveryDate, x.booking.windowEnd).getTime();
    try {
      setClock(() => new Date(end + 5 * 60_000));
      await flagLateStopsJob();
      await flagLateStopsJob();
      const ex = await getDb().select().from(shipmentExceptions).where(and(eq(shipmentExceptions.shipmentId, x.shipmentId), eq(shipmentExceptions.type, 'DELIVERY_DELAY')));
      expect(ex).toHaveLength(1);
      expect((await getBookingContext(x.access, null)).delivery!.delayed).toBe(true);
      setClock(() => new Date(end + 60 * 60_000));
      await arriveStop(admin.actor, x.stop.id);
      await completeStop(admin.actor, x.stop.id, { ...DONE });
    } finally {
      setClock(null);
    }
    const g = await getSetting('service_guarantee');
    expect(await refundedOf(x.paymentId)).toBe(Math.round(x.booking.totalKrw * g.lateCompensationRate));
    // 기사 보상은 깎지 않는다
    expect((await paysOf(x.booking.id)).find((p) => p.kind === 'DELIVERY')!.amountKrw).toBe(x.booking.driverPayKrw);
  });

  it('기사 미확정 신청은 이틀 전부터 운영 예외에 뜨고, 전날 18시에 정리된다 (당일 통보 금지)', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const access = { token: o.bookingToken };
    const slot = (await listAvailableSlots(access, null)).slots.filter((s) => s.fits).at(-1)!;
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
    const eve = addDays(slot.date, -1);
    const statusOf = async () => (await getDb().select().from(bookings).where(eq(bookings.id, b.id)))[0]!;
    try {
      setClock(() => seoulDateTime(eve, '17:59'));
      expect((await exceptionBoard()).detected.some((d) => d.type === 'NO_DRIVER' && d.shipmentId === o.shipmentId)).toBe(true);
      await expireUnpaidBookingsJob();
      expect((await statusOf()).status).toBe('PENDING_PAYMENT');
      setClock(() => seoulDateTime(eve, '18:00'));
      await expireUnpaidBookingsJob();
      expect((await statusOf()).cancelStage).toBe('NO_DRIVER');
      // 마감이 지난 날짜는 새 신청도 받지 않는다
      expect((await listAvailableSlots(access, null)).slots.some((s) => s.date === slot.date)).toBe(false);
    } finally {
      setClock(null);
    }
  });
});

describe('오배송·상태 오류 방지', () => {
  it('검수: 사진 없이는 통과할 수 없고, 다른 상품이면 고객에게 나가지 않고 클레임이 열린다', async () => {
    const { createOrder } = await import('@/server/modules/merchants/merchant.service');
    const o = await createOrder(merchant.actor, { merchantOrderNo: `MM-${Date.now()}`, customerName: '테스트고객', customerPhone: '01090000009', items: [{ merchantSku: 'TABLE-4P', quantity: 1 }], destination: null, inboundEta: null, inboundEtaConfidence: null, requestedDate: null, specialNotes: null } as Parameters<typeof createOrder>[1]);
    await markArrived(admin.actor, o.shipmentId);
    expect(await codeOf(inspectShipment(admin.actor, o.shipmentId, { result: 'OK', notes: null, photoFileIds: [], mockPhoto: false, locationCode: null }))).toBe('VALIDATION_ERROR');
    await inspectShipment(admin.actor, o.shipmentId, { result: 'MISMATCH', notes: '색상 다름', photoFileIds: [], mockPhoto: true, locationCode: null });
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(s!.status).toBe('INSPECTED_DAMAGED');
    const [c] = await getDb().select().from(claims).where(eq(claims.shipmentId, o.shipmentId));
    expect(c!.claimType).toBe('WRONG_ITEM');
    await respondToClaim(merchant.actor, c!.id, '교환품을 보내겠습니다.');
    expect((await getDb().select().from(claims).where(eq(claims.id, c!.id)))[0]!.merchantResponse).toContain('교환품');
  });

  it('상차 확인 목록이 결제 완료 건과 다르면 출발할 수 없다', async () => {
    const x = await paid();
    const other = await makeBookableShipment(merchant, admin);
    expect(await codeOf(startRoute(admin.actor, x.stop.routeId, []))).toBe('CONFLICT');
    expect(await codeOf(startRoute(admin.actor, x.stop.routeId, [x.shipmentId, other.shipmentId]))).toBe('CONFLICT');
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, x.shipmentId));
    expect(s!.status).toBe('ALLOCATED');
    // API 는 목록 없이 호출할 수 없다
    const r = await call(START, { method: 'POST', body: {}, cookie: admin.cookie, params: { id: x.stop.routeId } });
    expect(r.status).toBe(422);
  });

  it('운영자도 증빙·환불을 건너뛰고 배송 완료/실패/회수 완료를 손으로 만들 수 없다', async () => {
    const set = (id: string, to: string) => call(ADMIN_SHIPMENT, { body: { action: 'transition', to, reason: '수동 변경' }, cookie: admin.cookie, params: { id } });
    const x = await paid();
    await startRoute(admin.actor, x.stop.routeId);
    await arriveStop(admin.actor, x.stop.id);
    for (const to of ['DELIVERED', 'DELIVERY_FAILED']) expect((await set(x.shipmentId, to)).status).toBe(409);
    await completeStop(admin.actor, x.stop.id, { ...DONE });
    await requestReturn(x.access, null, { reason: 'DEFECT', expectedFeeKrw: 0 });
    expect((await set(x.shipmentId, 'RETURNING')).status).toBe(200);
    expect((await set(x.shipmentId, 'RETURNED')).status).toBe(409);
  });

  it('"완료로 떴는데 못 받음" 신고는 기사 지급을 보류하고, 배송사 책임이면 환불·지급 취소한다', async () => {
    const x = await delivered();
    const c = await createClaim(linkActor(x.shipmentId), { shipmentId: x.shipmentId, claimType: 'NOT_RECEIVED', description: '아무것도 오지 않았습니다', damageStage: 'UNKNOWN', photoFileIds: [], mockPhoto: false });
    setClock(() => seoulDateTime(x.booking.deliveryDate, '17:01'));
    try {
      await runPayoutsJob();
      const [p] = await paysOf(x.booking.id);
      expect(p!.status).toBe('ON_HOLD');
      expect(p!.holdReason).toContain('미수령');
    } finally {
      setClock(null);
    }
    await updateClaim(admin.actor, c.id, { status: 'RESOLVED', responsibility: 'CARRIER', remedy: 'DELIVERY_FEE_REFUND', resolutionNote: '다른 동에 배송된 것을 확인' });
    expect(await refundedOf(x.paymentId)).toBe(x.booking.totalKrw);
    expect((await paysOf(x.booking.id))[0]!.status).toBe('CANCELLED');
    const ctx = await getBookingContext(x.access, null);
    expect(ctx.claims[0]!.resolutionNote).toContain('다른 동');
  });
});

describe('추가비·반품비 사전 고지', () => {
  it('현장 추가비는 가격표 금액으로만 제안되고, 고객이 승인해야 결제되며 기사에게 전액 간다', async () => {
    const x = await paid();
    await startRoute(admin.actor, x.stop.routeId);
    const [rule] = await getDb().select().from(pricingRules).where(eq(pricingRules.code, 'NO_ELEVATOR_STAIRS'));
    const ask = { ruleCode: 'NO_ELEVATOR_STAIRS', quantity: 2, reason: '엘리베이터 점검 중' };
    expect(await codeOf(proposeExtraCharge(admin.actor, x.stop.id, ask))).toBe('CONFLICT'); // 도착 전
    await arriveStop(admin.actor, x.stop.id);
    expect(await codeOf(proposeExtraCharge(admin.actor, x.stop.id, { ...ask, ruleCode: 'BASE_DELIVERY' }))).toBe('VALIDATION_ERROR');
    const e = await proposeExtraCharge(admin.actor, x.stop.id, ask);
    expect(e.amountKrw).toBe(rule!.amountKrw * 2);
    expect(await getDb().select().from(payments).where(and(eq(payments.bookingId, x.booking.id), eq(payments.purpose, 'EXTRA')))).toHaveLength(0);
    // 다른 고객 링크로는 승인 불가
    const other = await makeBookableShipment(merchant, admin);
    expect(await codeOf(decideExtraCharge({ token: other.bookingToken }, null, e.id, true))).toBe('NOT_FOUND');
    await decideExtraCharge(x.access, null, e.id, true);
    expect(await codeOf(decideExtraCharge(x.access, null, e.id, true))).toBe('CONFLICT');
    expect((await paysOf(x.booking.id)).find((p) => p.kind === 'EXTRA')!.amountKrw).toBe(e.amountKrw);
    // 답하지 않은 제안은 완료 시 청구 없이 닫힌다
    const [ladder] = await getDb().select().from(pricingRules).where(eq(pricingRules.code, 'LADDER_TRUCK'));
    const e2 = await proposeExtraCharge(admin.actor, x.stop.id, { ruleCode: ladder!.code, quantity: 1, reason: '계단 폭 부족' });
    await completeStop(admin.actor, x.stop.id, { ...DONE });
    const ctx = await getBookingContext(x.access, null);
    expect(ctx.extraCharges.find((q) => q.id === e2.id)!.status).toBe('REJECTED');
    expect(ctx.payment!.amountKrw).toBe(x.booking.totalKrw);
  });

  it('반품: 단순 변심은 안내한 정액, 하자는 0원 + 배송비 환불. 안내와 다른 금액으로는 접수되지 않는다', async () => {
    const x = await delivered();
    const opts = (await getBookingContext(x.access, null)).returns.options;
    const cfg = await getSetting('return_policy');
    expect(opts.find((o) => o.reason === 'CHANGE_OF_MIND')!.customerFeeKrw).toBe(cfg.changeOfMindFeeKrw);
    expect(opts.find((o) => o.reason === 'DEFECT')!.customerFeeKrw).toBe(0);
    expect(await codeOf(requestReturn(x.access, null, { reason: 'CHANGE_OF_MIND', expectedFeeKrw: 1 }))).toBe('CONFLICT');
    const r = await requestReturn(x.access, null, { reason: 'DEFECT', expectedFeeKrw: 0, description: '다리 흔들림' });
    expect(r.customerFeeKrw).toBe(0);
    const done = await completeReturn(admin.actor, r.id);
    expect(done.refundedDeliveryKrw).toBe(x.booking.totalKrw);
    expect(await refundedOf(x.paymentId)).toBe(x.booking.totalKrw);
    expect(await codeOf(completeReturn(admin.actor, r.id))).toBe('CONFLICT');
    expect(await getDb().select().from(refunds).where(eq(refunds.paymentId, x.paymentId))).toHaveLength(1);
    // 기간이 지나면 단순 변심은 고를 수 없다
    const y = await delivered();
    setClock(() => new Date(Date.now() + (cfg.changeOfMindDays + 1) * 86_400_000));
    try {
      const later = (await getBookingContext(y.access, null)).returns.options.map((o) => o.reason);
      expect(later).not.toContain('CHANGE_OF_MIND');
      expect(later).toContain('DEFECT');
    } finally {
      setClock(null);
    }
  });

  it('주문 전에도 구·품목으로 배송비와 반품비를 볼 수 있다', async () => {
    const e = (await publicEstimate({ district: '해운대구', itemKey: 'sofa', floor: 3, hasElevator: false, date: null }))!;
    expect(e.fromKrw).toBeGreaterThan(0);
    expect(e.toKrw).toBeGreaterThan(e.fromKrw);
    expect(e.returnFeeKrw).toBe((await getSetting('return_policy')).changeOfMindFeeKrw);
    expect(await publicEstimate({ district: '강남구', itemKey: 'sofa', floor: 1, hasElevator: true, date: null })).toBeNull();
  });
});

describe('문의: 답변 기한과 권한', () => {
  it('고객 링크 문의 → 답변 → 고객 화면, 기한 초과는 운영 예외에 표시', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const me = linkActor(o.shipmentId);
    const t = await createTicket(me, { category: 'SCHEDULE', body: '언제 받을 수 있나요', shipmentId: o.shipmentId });
    const other = await makeBookableShipment(merchant, admin);
    expect(await codeOf(createTicket(linkActor(other.shipmentId), { category: 'OTHER', body: '남의 배송', shipmentId: o.shipmentId }))).toBe('FORBIDDEN');
    expect(await codeOf(addTicketMessage(linkActor(other.shipmentId), t.id, { body: '엿보기', close: false }))).toBe('FORBIDDEN');
    expect(await codeOf(addTicketMessage(driver.actor, t.id, { body: '엿보기', close: false }))).toBe('FORBIDDEN');
    try {
      setClock(() => new Date(t.dueAt.getTime() + 60_000));
      expect((await exceptionBoard()).detected.some((d) => d.type === 'TICKET_OVERDUE' && d.note.includes(t.code))).toBe(true);
    } finally {
      setClock(null);
    }
    await addTicketMessage(admin.actor, t.id, { body: '내일부터 예약할 수 있습니다.', close: false });
    const ctx = await getBookingContext({ token: o.bookingToken }, null);
    expect(ctx.tickets[0]!.messages.map((m) => m.author)).toEqual(['CUSTOMER', 'STAFF']);
    expect((await getDb().select().from(notifications).where(and(eq(notifications.shipmentId, o.shipmentId), eq(notifications.event, 'SUPPORT_REPLIED'))))).toHaveLength(1);
    // 다시 물으면 답변 대기로 돌아간다
    await addTicketMessage(me, t.id, { body: '감사합니다. 저녁도 되나요?', close: false });
    expect((await getDb().select().from(supportTickets).where(eq(supportTickets.id, t.id)))[0]!.status).toBe('OPEN');
  });

  it('기사 현장 문의는 분 단위 기한, 본인 문의만 보인다', async () => {
    const t = await createTicket(driver.actor, { category: 'FIELD_HELP', body: '진입로가 막혔습니다', shipmentId: null });
    const sla = await getSetting('support_sla');
    expect(t.dueAt.getTime() - Date.now()).toBeLessThanOrEqual(sla.urgentMinutes * 60_000);
    expect((await listTickets(driver.actor)).every((x) => x.driverId === driver.user.driverId)).toBe(true);
    expect((await listTickets(merchant.actor)).some((x) => x.id === t.id)).toBe(false);
  });
});

describe('사진 증빙', () => {
  const up = async (fields: Record<string, string>, cookie?: string) => {
    const fd = new FormData();
    fd.set('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'a.jpg', { type: 'image/jpeg' }));
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    const res = await UPLOAD(new Request('http://localhost:3000/api/files', { method: 'POST', body: fd, headers: { host: 'localhost:3000', ...(cookie ? { cookie } : {}) } }));
    return { status: res.status, json: (await res.json()) as { data?: { id: string } } };
  };
  it('고객은 링크로 자기 배송의 클레임 사진만 올리고 볼 수 있다. 다른 배송의 사진은 증빙이 되지 않는다', async () => {
    const a = await makeBookableShipment(merchant, admin);
    const b = await makeBookableShipment(merchant, admin);
    const ok = await up({ purpose: 'CLAIM', shipmentId: a.shipmentId, token: a.bookingToken });
    expect(ok.status).toBe(200);
    expect((await up({ purpose: 'DELIVERY', shipmentId: a.shipmentId, token: a.bookingToken })).status).toBe(403);
    expect((await up({ purpose: 'CLAIM', shipmentId: b.shipmentId, token: a.bookingToken })).status).toBe(403);
    expect((await up({ purpose: 'CLAIM', shipmentId: a.shipmentId })).status).toBe(401);
    const id = ok.json.data!.id;
    const view = (token: string) => VIEW(new Request(`http://localhost:3000/api/files/${id}?token=${token}`), { params: Promise.resolve({ id }) });
    expect((await view(a.bookingToken)).headers.get('content-type')).toBe('image/jpeg');
    expect((await view(b.bookingToken)).status).toBe(403);
    expect(await codeOf(createClaim(linkActor(b.shipmentId), { shipmentId: b.shipmentId, claimType: 'OTHER', description: '다른 건 사진', damageStage: 'UNKNOWN', photoFileIds: [id], mockPhoto: false }))).toBe('VALIDATION_ERROR');
  });
});
