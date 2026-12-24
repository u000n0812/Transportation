import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookings, deliveryTeams, inboundPickups, proofsOfDelivery, routeStops, routes, shipmentExceptions, shipments, shipmentStatusHistory } from '@/server/db/schema';
import { createOrder } from '@/server/modules/merchants/merchant.service';
import { requestPickup } from '@/server/modules/inbound/pickup.service';
import { getDispatchBoard } from '@/server/modules/dispatch/dispatch.service';
import { createBooking, createHold, createQuote } from '@/server/modules/booking/booking.service';
import { confirmPayment, createPayment } from '@/server/modules/payments/payment.service';
import { assignShipmentToTeam, planRoutes, setStopLocked } from '@/server/modules/dispatch/dispatch.service';
import { arriveStop, completeStop, failStop, getDriverRoutes, startRoute } from '@/server/modules/driver/driver.service';
import { getBookingContext, listAvailableSlots } from '@/server/modules/booking/booking.service';
import { AppError } from '@/server/lib/errors';
import { setClock } from '@/server/lib/clock';
import { confirmTrip } from '@/server/modules/trips/trip.service';
import { driverConfirm, loginAs, makeBookableShipment, uniq, type Session } from './helpers';

let merchant: Session;
let admin: Session;
let driver: Session;

beforeAll(async () => {
  merchant = await loginAs('merchant@example.test');
  admin = await loginAs('admin@example.test');
  driver = await loginAs('driver@example.test');
});
afterAll(async () => {
  await closeDb();
});

/** 예약 확정까지 진행. 09:00 시간대(팀 A 근무 커버)를 선택 */
async function bookConfirmed(window = '09:00') {
  const o = await makeBookableShipment(merchant, admin);
  const access = { token: o.bookingToken };
  const list = await listAvailableSlots(access, null);
  const slot = list.slots.find((s) => s.fits && s.windowStart === window);
  if (!slot) throw new Error('slot 없음');
  const hold = await createHold(access, null, slot.id);
  const quote = await createQuote(access, null, slot.id);
  const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
  await driverConfirm(admin, b.id);
  const p = await createPayment(access, null, { bookingId: b.id, idempotencyKey: 'dd-' + b.id });
  await confirmPayment(p.id, { access });
  return { ...o, slot, bookingId: b.id };
}

async function teamOfDriver(date: string) {
  const [t] = await getDb()
    .select()
    .from(deliveryTeams)
    .where(and(eq(deliveryTeams.date, date), eq(deliveryTeams.driverId, driver.user.driverId!)));
  return t!;
}

describe('배차 → 기사 배송 완료/실패', () => {
  it('자동 배차는 BOOKED 건을 ALLOCATED 로 만들고, 운영자 고정(lock) stop 은 replan 에도 유지된다', async () => {
    const a = await bookConfirmed();
    const res = await planRoutes(admin.actor, a.slot.date, 'plan');
    expect(res.engine).toBe('heuristic');
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, a.shipmentId));
    // 배정되었거나, 배정 실패 시 사유가 반환되어야 한다
    if (s!.status !== 'ALLOCATED') expect(res.unassigned.find((u) => u.deliveryId === a.shipmentId)?.reasons.length).toBeGreaterThan(0);
    else {
      const [stop] = await getDb().select().from(routeStops).where(and(eq(routeStops.shipmentId, a.shipmentId), eq(routeStops.status, 'PENDING')));
      await setStopLocked(admin.actor, stop!.id, true);
      const before = stop!.routeId;
      await planRoutes(admin.actor, a.slot.date, 'replan');
      const [after] = await getDb().select().from(routeStops).where(and(eq(routeStops.shipmentId, a.shipmentId), eq(routeStops.status, 'PENDING')));
      expect(after!.routeId).toBe(before);
      expect(after!.locked).toBe(true);
    }
  });

  it('수동 배차(팀 지정) → 기사 상차/출발 → 도착 → 완료(POD) / 다른 건은 실패 처리', async () => {
    const ok = await bookConfirmed();
    const ng = await bookConfirmed();
    const team = await teamOfDriver(ok.slot.date);
    // 이미 자동 배정되었으면 해제 후 기사 1 팀으로 수동 배정
    for (const id of [ok.shipmentId, ng.shipmentId]) {
      const [s] = await getDb().select().from(shipments).where(eq(shipments.id, id));
      if (s!.status === 'ALLOCATED') continue;
      await assignShipmentToTeam(admin.actor, id, team.id, true);
    }
    const stops = await getDb()
      .select({ st: routeStops, r: routes })
      .from(routeStops)
      .innerJoin(routes, eq(routes.id, routeStops.routeId))
      .where(and(inArray(routeStops.shipmentId, [ok.shipmentId, ng.shipmentId]), eq(routeStops.status, 'PENDING')));
    expect(stops).toHaveLength(2);

    // 기사에게 보이는 route (배정 기사만 PII 복호화)
    for (const { r } of stops) {
      if (r.teamId !== team.id) continue;
      const mine = await getDriverRoutes(driver.actor, r.date);
      expect(mine.some((x) => x.id === r.id)).toBe(true);
    }

    // 기사 1 팀이 아닌 route 는 관리자 권한으로 진행 (테스트 편의)
    for (const { r } of stops) {
      const actor = r.teamId === team.id ? driver.actor : admin.actor;
      const [cur] = await getDb().select().from(routes).where(eq(routes.id, r.id));
      if (cur!.status === 'PLANNED') await startRoute(actor, r.id);
    }
    const stopOk = stops.find((x) => x.st.shipmentId === ok.shipmentId)!;
    const stopNg = stops.find((x) => x.st.shipmentId === ng.shipmentId)!;
    const actorFor = (x: typeof stopOk) => (x.r.teamId === team.id ? driver.actor : admin.actor);

    // 고객 당일 추적: 좌표 없이 앞 순서의 미완료 stop 수로 안내 (ADR-005)
    const ctxOk = await getBookingContext({ token: ok.bookingToken }, null);
    const ctxNg = await getBookingContext({ token: ng.bookingToken }, null);
    expect(ctxOk.locationMode).toBe('mock');
    expect(ctxOk.delivery?.stopsAhead).toEqual(expect.any(Number));
    expect(ctxNg.delivery?.stopsAhead).toEqual(expect.any(Number));
    if (stopOk.r.id === stopNg.r.id) {
      const [first, second] = stopOk.st.sequence < stopNg.st.sequence ? [ctxOk, ctxNg] : [ctxNg, ctxOk];
      expect(second.delivery!.stopsAhead!).toBeGreaterThan(first.delivery!.stopsAhead!);
    }

    await arriveStop(actorFor(stopOk), stopOk.st.id);
    // 사진 없이 완료 불가
    await expect(completeStop(actorFor(stopOk), stopOk.st.id, { receiverName: '수령인', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [], mockPhoto: false, installationCompleted: false })).rejects.toBeInstanceOf(AppError);
    await completeStop(actorFor(stopOk), stopOk.st.id, { receiverName: '수령인', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [], mockPhoto: true, installationCompleted: false });

    const [sOk] = await getDb().select().from(shipments).where(eq(shipments.id, ok.shipmentId));
    expect(sOk!.status).toBe('DELIVERED');
    const [pod] = await getDb().select().from(proofsOfDelivery).where(eq(proofsOfDelivery.shipmentId, ok.shipmentId));
    expect(pod!.photoFileIds.length).toBe(1);
    const [bOk] = await getDb().select().from(bookings).where(eq(bookings.id, ok.bookingId));
    expect(bOk!.status).toBe('COMPLETED');
    const hist = (await getDb().select().from(shipmentStatusHistory).where(eq(shipmentStatusHistory.shipmentId, ok.shipmentId))).map((h) => h.newStatus);
    expect(hist).toEqual(expect.arrayContaining(['ALLOCATED', 'LOADING', 'OUT_FOR_DELIVERY', 'ARRIVED', 'DELIVERED']));

    // 가지 않고, 또는 기다리지 않고 부재 처리할 수 없다
    await expect(failStop(actorFor(stopNg), stopNg.st.id, { reason: 'CUSTOMER_ABSENT', note: '부재' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await arriveStop(actorFor(stopNg), stopNg.st.id);
    await expect(failStop(actorFor(stopNg), stopNg.st.id, { reason: 'CUSTOMER_ABSENT', note: '부재' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const t0 = Date.now();
    setClock(() => new Date(t0 + 11 * 60_000));
    try {
      await failStop(actorFor(stopNg), stopNg.st.id, { reason: 'CUSTOMER_ABSENT', note: '부재' });
    } finally {
      setClock(null);
    }
    const [sNg] = await getDb().select().from(shipments).where(eq(shipments.id, ng.shipmentId));
    expect(sNg!.status).toBe('DELIVERY_FAILED');
    const ex = await getDb().select().from(shipmentExceptions).where(eq(shipmentExceptions.shipmentId, ng.shipmentId));
    expect(ex.some((e) => e.type === 'CUSTOMER_ABSENT')).toBe(true);
  });

  it('미입고(BOOKED 아님) 건은 수동 배차할 수 없다', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const [t] = await getDb().select().from(deliveryTeams).limit(1);
    await expect(assignShipmentToTeam(admin.actor, o.shipmentId, t!.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('귀로 집하 (빈 차 복귀 방지)', () => {
  it('판매사 집하 요청 → 기사가 왕복(귀로 집하)으로 운행 확정 → 기사 집하 완료', async () => {
    // 다른 테스트가 출발시킨 날짜와 겹치지 않도록 가장 먼 09:00 시간대 사용
    const base = await makeBookableShipment(merchant, admin);
    const access = { token: base.bookingToken };
    const list = await listAvailableSlots(access, null);
    const slot = list.slots.filter((s) => s.fits && s.windowStart === '09:00').at(-1)!;
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const bk = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
    const d = { slot, bookingId: bk.id };
    // 아직 거점에 입고되지 않은 다른 주문: 판매사 출고지(해운대구)에서 집하
    const o = await createOrder(merchant.actor, {
      merchantOrderNo: uniq('PU'),
      customerName: '테스트고객',
      customerPhone: `0109${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`,
      items: [{ merchantSku: 'TABLE-4P', quantity: 1 }],
      destination: { roadAddress: '부산광역시 수영구 테스트로 10', detailAddress: '1층', postalCode: null },
      inboundEta: null,
      inboundEtaConfidence: null,
      requestedDate: null,
      specialNotes: null,
    });
    const [before] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    // 서비스 권역 밖 출고지는 거절
    await expect(requestPickup(merchant.actor, o.shipmentId, { pickupDate: d.slot.date, windowStart: '09:00', windowEnd: '18:00', roadAddress: '서울특별시 강남구 테스트로 1' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const req = await requestPickup(merchant.actor, o.shipmentId, { pickupDate: d.slot.date, windowStart: '09:00', windowEnd: '18:00', roadAddress: '부산광역시 해운대구 출고로 7', detailAddress: '물류창고 2동' });
    expect(req.district).toBe('해운대구');

    const res = await confirmTrip(admin.actor, { date: d.slot.date, zone: bk.zone, direction: 'ROUND_TRIP', bookingIds: [bk.id], driverId: driver.user.driverId! });
    expect(res.pickupsAdded).toBeGreaterThanOrEqual(1);
    const p0 = await createPayment(access, null, { bookingId: bk.id, idempotencyKey: 'pu-' + bk.id });
    await confirmPayment(p0.id, { access });
    const [stop] = await getDb().select().from(routeStops).where(eq(routeStops.pickupId, req.id));
    if (!stop) throw new Error('집하 stop 이 생성되지 않음');
    expect(stop.kind).toBe('PICKUP');
    expect(stop.bookingId).toBeNull();
    const routeStopsAll = await getDb().select().from(routeStops).where(and(eq(routeStops.routeId, stop.routeId), inArray(routeStops.status, ['PENDING'])));
    // 집하가 있는 route 에는 반드시 배송 stop 이 있다
    expect(routeStopsAll.some((x) => x.kind === 'DELIVERY')).toBe(true);
    const [r] = await getDb().select().from(routes).where(eq(routes.id, stop.routeId));
    expect(r!.baselineEmptyKm).toBeGreaterThanOrEqual(r!.plannedEmptyKm);
    const board = await getDispatchBoard(d.slot.date);
    expect(board.backhaul.pickupsOnRoute).toBeGreaterThanOrEqual(1);
    expect(board.pickups.some((p) => p.id === req.id)).toBe(false);

    if (r!.status === 'PLANNED') await startRoute(admin.actor, r!.id);
    // 출발 시 집하 상품은 상차/배송 상태로 바뀌지 않는다
    const [mid] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(mid!.status).toBe(before!.status);
    await arriveStop(admin.actor, stop.id);
    await completeStop(admin.actor, stop.id, { receiverName: '출고담당', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [], mockPhoto: true, installationCompleted: false });
    const [p] = await getDb().select().from(inboundPickups).where(eq(inboundPickups.id, req.id));
    expect(p!.status).toBe('PICKED_UP');
    const [after] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    // 거점 도착/검수는 기존 입고 흐름에서 처리
    expect(after!.status).toBe(before!.status);
  });
});
