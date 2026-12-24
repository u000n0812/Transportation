import { and, asc, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx, type Tx } from '../../db/client';
import {
  addresses,
  bookings,
  claims,
  driverReplacements,
  extraCharges,
  customers,
  deliveryTeams,
  driverLocations,
  drivers,
  inboundPickups,
  merchants,
  inventoryUnits,
  locationConsents,
  merchantProducts,
  proofsOfDelivery,
  routeStops,
  routes,
  shipmentExceptions,
  shipmentItems,
  shipments,
  vehicles,
  type ExceptionType,
  type FailReason,
} from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { decryptPII } from '../../lib/crypto';
import { formatSeoulTime, now, seoulDate, seoulDateTime } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { env } from '../../config/env';
import { getSetting } from '../settings/settings.service';
import { audit, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { notify } from '../notifications/notification.service';
import { transitionShipment } from '../shipments/transition.service';
import { claimDueAt, guaranteeOf, refundBookingInTx } from '../guarantee/guarantee';
import { addDriverPay, cancelPayoutForBooking } from '../payouts/payout.service';
import { assertShipmentPhotos, createMockPhoto } from '../storage/storage.service';

function requireDriver(actor: Actor): string {
  if ((actor.role === 'ROLE_DRIVER' || actor.role === 'ROLE_INSTALLER') && actor.driverId) return actor.driverId;
  if (actor.role === 'ROLE_ADMIN') return '';
  throw forbidden('기사 계정만 사용할 수 있습니다.');
}

async function assertRouteMember(tx: DbOrTx, routeId: string, actor: Actor) {
  const driverId = requireDriver(actor);
  const [r] = await tx.select({ route: routes, team: deliveryTeams }).from(routes).innerJoin(deliveryTeams, eq(deliveryTeams.id, routes.teamId)).where(eq(routes.id, routeId));
  if (!r) throw notFound('route');
  if (actor.role !== 'ROLE_ADMIN' && ![r.team.driverId, r.team.assistantDriverId, r.team.installerDriverId].includes(driverId)) throw forbidden('배정되지 않은 route 입니다.');
  return r.route;
}

async function loadStopForActor(tx: Tx, stopId: string, actor: Actor) {
  const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, stopId)).for('update');
  if (!st) throw notFound('배송지(stop)');
  const route = await assertRouteMember(tx, st.routeId, actor);
  return { st, route };
}

/** 기사의 route 목록 (날짜별). 고객 연락처/상세주소는 배정 기사에게만 복호화해 제공 */
export async function getDriverRoutes(actor: Actor, date: string) {
  const driverId = requireDriver(actor);
  const db = getDb();
  const teamRows = await db
    .select()
    .from(deliveryTeams)
    .where(and(eq(deliveryTeams.date, date), or(eq(deliveryTeams.driverId, driverId), eq(deliveryTeams.assistantDriverId, driverId), eq(deliveryTeams.installerDriverId, driverId))));
  if (!teamRows.length) return [];
  const routeRows = await db
    .select({ r: routes, v: vehicles })
    .from(routes)
    .innerJoin(vehicles, eq(vehicles.id, routes.vehicleId))
    .where(inArray(routes.teamId, teamRows.map((t) => t.id)));
  const out = [];
  for (const { r, v } of routeRows) {
    const stops = await db
      .select({ st: routeStops, s: shipments, a: addresses, c: customers, b: bookings, p: inboundPickups, m: merchants })
      .from(routeStops)
      .innerJoin(shipments, eq(shipments.id, routeStops.shipmentId))
      .innerJoin(customers, eq(customers.id, shipments.customerId))
      .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
      .leftJoin(addresses, eq(addresses.id, shipments.addressId))
      .leftJoin(bookings, eq(bookings.id, routeStops.bookingId))
      .leftJoin(inboundPickups, eq(inboundPickups.id, routeStops.pickupId))
      .where(and(eq(routeStops.routeId, r.id), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED', 'FAILED'])))
      .orderBy(asc(routeStops.sequence));
    const itemRows = stops.length
      ? await db
          .select({ shipmentId: shipmentItems.shipmentId, qty: shipmentItems.quantity, name: merchantProducts.productName })
          .from(shipmentItems)
          .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
          .where(inArray(shipmentItems.shipmentId, stops.map((x) => x.s.id)))
      : [];
    const charges = stops.length ? await db.select().from(extraCharges).where(inArray(extraCharges.routeStopId, stops.map((x) => x.st.id))) : [];
    out.push({
      id: r.id,
      date: r.date,
      status: r.status,
      vehicleName: v.name,
      plannedStartAt: r.plannedStartAt,
      plannedEndAt: r.plannedEndAt,
      distanceKm: r.plannedDistanceKm,
      stops: stops.map(({ st, s, a, c, b, p, m }) => ({
        id: st.id,
        sequence: st.sequence,
        status: st.status,
        kind: st.kind,
        shipmentId: s.id,
        shipmentCode: s.code,
        shipmentStatus: s.status,
        // 귀로 집하 stop 은 고객이 아닌 판매사 출고지를 안내한다 (고객 연락처 비노출)
        customerName: p ? `${m.name} 출고지 (집하)` : (a?.recipientName ?? c.name),
        phone: p ? null : (decryptPII(a?.recipientPhoneEnc) ?? decryptPII(c.phoneEnc)),
        address: p ? `${p.roadAddress} ${decryptPII(p.detailEnc) ?? ''}`.trim() : a ? `${a.roadAddress} ${decryptPII(a.detailEnc) ?? ''}`.trim() : '-',
        entranceInfo: p ? null : decryptPII(a?.entranceInfoEnc),
        items: itemRows.filter((i) => i.shipmentId === s.id).map((i) => `${i.name} x${i.qty}`),
        requiredWorkers: s.requiredWorkers,
        site: s.siteConditions,
        window: p ? `${p.windowStart}-${p.windowEnd}` : b ? `${b.windowStart}-${b.windowEnd}` : '-',
        plannedArrivalAt: st.etaAt ?? st.plannedArrivalAt,
        actualArrivalAt: st.actualArrivalAt,
        completedAt: st.completedAt,
        failReason: st.failReason,
        /** 상차 대상: 결제가 끝난 배송 물품 */
        toLoad: st.kind === 'DELIVERY' && b?.status === 'CONFIRMED',
        extraCharges: charges.filter((x) => x.routeStopId === st.id).map((x) => ({ id: x.id, label: x.label, quantity: x.quantity, amountKrw: x.amountKrw, status: x.status })),
      })),
    });
  }
  return out;
}

async function guardRouteDate(routeDate: string) {
  if (env().DRIVER_ALLOW_NON_TODAY_ROUTE) return;
  if (routeDate !== seoulDate()) throw new AppError('CONFLICT', '오늘 날짜의 route 만 시작할 수 있습니다.');
}

export const StartRouteSchema = z.object({ loadedShipmentIds: z.array(z.string().uuid()).max(100) });

/**
 * 배송 시작: 상차 → 배송 출발. route 는 IN_PROGRESS 가 되어 자동 재배치 대상에서 제외된다.
 * loadedShipmentIds 는 기사가 라벨(배송번호)과 상품명을 대조해 체크한 목록. 결제 완료 건과 정확히 같아야 출발할 수 있다 (오배송·누락 방지).
 * 화면(API)에서는 필수이며, 생략은 seed·내부 호출에만 허용한다.
 */
export async function startRoute(actor: Actor, routeId: string, loadedShipmentIds?: string[]) {
  return getDb().transaction(async (tx) => {
    const route = await assertRouteMember(tx, routeId, actor);
    await guardRouteDate(route.date);
    if (route.status !== 'PLANNED') throw new AppError('CONFLICT', '이미 시작되었거나 종료된 route 입니다.');
    await tx.update(routes).set({ status: 'IN_PROGRESS', actualStartedAt: now() }).where(eq(routes.id, routeId));
    // 출발했으면 이 운행의 미처리 대체 요청은 자동 철회 (원래 기사가 수행)
    await tx.update(driverReplacements).set({ status: 'CANCELLED', resolvedAt: now() }).where(and(eq(driverReplacements.fromRouteId, routeId), inArray(driverReplacements.status, ['OPEN', 'ESCALATED'])));
    const all = await tx.select().from(routeStops).where(and(eq(routeStops.routeId, routeId), eq(routeStops.status, 'PENDING'))).orderBy(asc(routeStops.sequence));
    for (const st of all.filter((x) => x.kind === 'PICKUP')) await tx.update(routeStops).set({ locked: true }).where(eq(routeStops.id, st.id));
    // 상차는 결제 완료된 배송 물품만. 결제 기한이 지나지 않은 미결제 건은 싣지 않고 운행에서 뺀다
    const deliveryStops = all.filter((x) => x.kind === 'DELIVERY');
    const paid = deliveryStops.length
      ? new Set(
          (await tx.select({ id: bookings.id }).from(bookings).where(and(inArray(bookings.id, deliveryStops.map((x) => x.bookingId!).filter(Boolean)), eq(bookings.status, 'CONFIRMED')))).map((x) => x.id),
        )
      : new Set<string>();
    for (const st of deliveryStops.filter((x) => !x.bookingId || !paid.has(x.bookingId))) await tx.update(routeStops).set({ status: 'REMOVED' }).where(eq(routeStops.id, st.id));
    const stops = deliveryStops.filter((x) => x.bookingId && paid.has(x.bookingId));
    if (loadedShipmentIds) {
      const expected = new Set(stops.map((x) => x.shipmentId));
      const missing = stops.filter((x) => !loadedShipmentIds.includes(x.shipmentId));
      const wrong = loadedShipmentIds.filter((x) => !expected.has(x));
      if (missing.length || wrong.length) throw new AppError('CONFLICT', `상차 확인이 맞지 않습니다. 미확인 ${missing.length}건, 이 운행이 아닌 상품 ${wrong.length}건. 라벨을 다시 대조하고, 상품이 없으면 문의로 알려 주세요.`);
    }
    for (const st of stops) {
      await transitionShipment(tx, st.shipmentId, 'LOADING', actor, { reason: '상차' });
      await tx.update(inventoryUnits).set({ status: 'LOADED', releasedAt: now() }).where(eq(inventoryUnits.shipmentId, st.shipmentId));
      await transitionShipment(tx, st.shipmentId, 'OUT_FOR_DELIVERY', actor, { reason: '배송 출발' });
      await tx.update(routeStops).set({ locked: true }).where(eq(routeStops.id, st.id));
      const eta = st.plannedArrivalAt ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(st.plannedArrivalAt) : null;
      await notify(tx, 'OUT_FOR_DELIVERY', { shipmentId: st.shipmentId, vars: { eta } });
      await analytics.track('delivery_started', { shipmentId: st.shipmentId, userId: actor.userId }, tx);
    }
    await audit(tx, actor, 'route.start', 'route', routeId, { stops: stops.length });
    return { ok: true, stops: stops.length };
  });
}

export async function arriveStop(actor: Actor, stopId: string) {
  return getDb().transaction(async (tx) => {
    const { st } = await loadStopForActor(tx, stopId, actor);
    if (st.status !== 'PENDING') throw new AppError('CONFLICT', '대기 중인 배송지가 아닙니다.');
    if (st.kind === 'PICKUP') {
      await tx.update(routeStops).set({ status: 'ARRIVED', actualArrivalAt: now() }).where(eq(routeStops.id, st.id));
      return { ok: true };
    }
    await transitionShipment(tx, st.shipmentId, 'ARRIVED', actor, { reason: '현장 도착' });
    await tx.update(routeStops).set({ status: 'ARRIVED', actualArrivalAt: now() }).where(eq(routeStops.id, st.id));
    return { ok: true };
  });
}

export async function startInstall(actor: Actor, stopId: string) {
  return getDb().transaction(async (tx) => {
    const { st } = await loadStopForActor(tx, stopId, actor);
    if (st.status !== 'ARRIVED') throw new AppError('CONFLICT', '도착 후 설치를 시작할 수 있습니다.');
    if (st.kind === 'PICKUP') throw new AppError('CONFLICT', '집하 stop 에는 설치 단계가 없습니다.');
    await transitionShipment(tx, st.shipmentId, 'INSTALLING', actor, { reason: '설치 시작' });
    await tx.update(routeStops).set({ status: 'INSTALLING' }).where(eq(routeStops.id, st.id));
    return { ok: true };
  });
}

/** 한 곳이 끝날 때마다 뒤 배송지의 도착 예정을 다시 계산하고, 많이 밀리면 고객에게 먼저 알린다 (고객이 전화로 묻지 않게) */
async function refreshEtas(tx: Tx, done: typeof routeStops.$inferSelect) {
  if (!done.plannedDepartureAt) return;
  const delayMs = Math.max(0, now().getTime() - done.plannedDepartureAt.getTime());
  const threshold = (await getSetting('service_guarantee', tx)).etaRenotifyMinutes * 60_000;
  const rest = await tx.select().from(routeStops).where(and(eq(routeStops.routeId, done.routeId), eq(routeStops.status, 'PENDING')));
  for (const st of rest) {
    if (!st.plannedArrivalAt) continue;
    const eta = new Date(st.plannedArrivalAt.getTime() + delayMs);
    const told = st.etaNotifiedAt ?? st.plannedArrivalAt;
    const tell = st.kind === 'DELIVERY' && Math.abs(eta.getTime() - told.getTime()) >= threshold;
    await tx.update(routeStops).set({ etaAt: eta, ...(tell ? { etaNotifiedAt: eta } : {}) }).where(eq(routeStops.id, st.id));
    if (tell) await notify(tx, 'ETA_UPDATED', { shipmentId: st.shipmentId, bookingId: st.bookingId, vars: { message: `오늘 도착 예정이 ${formatSeoulTime(eta)}경으로 바뀌었습니다.` } });
  }
}

async function maybeCompleteRoute(tx: Tx, routeId: string) {
  const open = await tx.select({ id: routeStops.id }).from(routeStops).where(and(eq(routeStops.routeId, routeId), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING'])));
  if (!open.length) await tx.update(routes).set({ status: 'COMPLETED', completedAt: now() }).where(eq(routes.id, routeId));
}

export const CompleteStopSchema = z.object({
  receiverName: z.string().trim().min(1).max(50),
  receiverConfirmed: z.literal(true, { message: '수령 확인이 필요합니다.' }),
  photoFileIds: z.array(z.string().uuid()).max(10).default([]),
  mockPhoto: z.boolean().default(false),
  installationCompleted: z.boolean().default(false),
  /** 주문한 상품·수량이 맞는지 받는 사람과 함께 확인 (오배송 방지) */
  itemsConfirmed: z.literal(true, { message: '상품명과 수량이 맞는지 확인해 주세요.' }),
  notes: z.string().trim().max(500).optional().nullable(),
});

/** 배송 완료: 사진 1장 이상(또는 mock 사진) + 수령 확인 + 완료 시각 기록 */
export async function completeStop(actor: Actor, stopId: string, input: z.infer<typeof CompleteStopSchema>) {
  return getDb().transaction(async (tx) => {
    const { st, route } = await loadStopForActor(tx, stopId, actor);
    if (!['ARRIVED', 'INSTALLING'].includes(st.status)) throw new AppError('CONFLICT', '현장 도착 후 완료 처리할 수 있습니다.');
    if (st.kind === 'PICKUP') return completePickupStop(tx, actor, st, route.id, input);
    const photos = [...input.photoFileIds];
    await assertShipmentPhotos(tx, photos, st.shipmentId);
    if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'DELIVERY', shipmentId: st.shipmentId, uploadedBy: actor.userId })).id);
    // 완료 증빙: 사진 1장 이상(실사진 또는 mock 사진) 필수
    if (photos.length === 0) throw new AppError('VALIDATION_ERROR', '배송 완료 사진을 1장 이상 첨부해 주세요.');
    const t = now();
    await transitionShipment(tx, st.shipmentId, 'DELIVERED', actor, { reason: '배송 완료' });
    await tx.update(routeStops).set({ status: 'COMPLETED', completedAt: t }).where(eq(routeStops.id, st.id));
    await tx.insert(proofsOfDelivery).values({
      shipmentId: st.shipmentId,
      routeStopId: st.id,
      receiverName: input.receiverName,
      receiverConfirmed: true,
      itemsConfirmed: input.itemsConfirmed,
      photoFileIds: photos,
      installationCompleted: input.installationCompleted,
      deliveredAt: t,
      notes: input.notes ?? null,
      createdBy: actor.userId,
    });
    await tx.update(inventoryUnits).set({ status: 'DELIVERED' }).where(eq(inventoryUnits.shipmentId, st.shipmentId));
    if (st.bookingId) {
      const [b] = await tx.update(bookings).set({ status: 'COMPLETED', updatedAt: t }).where(eq(bookings.id, st.bookingId)).returning();
      // 고객이 답하지 않은 현장 추가비는 청구하지 않는다
      await tx.update(extraCharges).set({ status: 'REJECTED', decidedAt: t }).where(and(eq(extraCharges.routeStopId, st.id), eq(extraCharges.status, 'PROPOSED')));
      await compensateLateArrival(tx, actor, b!, st.actualArrivalAt);
    }
    await notify(tx, 'DELIVERED', { shipmentId: st.shipmentId });
    const onTime = st.plannedArrivalAt && st.actualArrivalAt ? (st.actualArrivalAt.getTime() - st.plannedArrivalAt.getTime()) / 60000 : null;
    await analytics.track('delivery_completed', { shipmentId: st.shipmentId, userId: actor.userId, properties: { etaErrorMin: onTime } }, tx);
    await audit(tx, actor, 'delivery.complete', 'route_stop', st.id, { photos: photos.length });
    await refreshEtas(tx, st);
    await maybeCompleteRoute(tx, route.id);
    return { ok: true };
  });
}

/** 약속 시간대가 끝나고 유예시간을 넘겨 도착하면 배송비 일부를 자동 환불 (비율은 신청 시점 조건, 가정값). 기사 보상은 줄이지 않는다 */
async function compensateLateArrival(tx: Tx, actor: Actor, b: typeof bookings.$inferSelect, arrivedAt: Date | null) {
  if (!arrivedAt) return;
  const g = await guaranteeOf(tx, b);
  const limit = seoulDateTime(b.deliveryDate, b.windowEnd).getTime() + g.lateGraceMinutes * 60_000;
  if (arrivedAt.getTime() <= limit) return;
  const krw = await refundBookingInTx(tx, actor, b.id, Math.round(b.totalKrw * g.lateCompensationRate), '약속 시간대 초과 도착 보상', `late-${b.id}`);
  if (krw > 0) await notify(tx, 'BOOKING_CHANGED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { message: `약속 시간대를 지나 도착해 배송비 ${krw.toLocaleString('ko-KR')}원을 환불했습니다.` } });
}

/** 귀로 집하 완료: 출고 담당자 인계 확인 + 사진. 상품은 차량에 실려 거점으로 이동하며, 거점 도착/검수는 기존 입고 흐름으로 처리 */
async function completePickupStop(tx: Tx, actor: Actor, st: typeof routeStops.$inferSelect, routeId: string, input: z.infer<typeof CompleteStopSchema>) {
  const photos = [...input.photoFileIds];
    await assertShipmentPhotos(tx, photos, st.shipmentId);
  if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'DELIVERY', shipmentId: st.shipmentId, uploadedBy: actor.userId })).id);
  if (photos.length === 0) throw new AppError('VALIDATION_ERROR', '집하 사진을 1장 이상 첨부해 주세요.');
  const t = now();
  await tx.update(routeStops).set({ status: 'COMPLETED', completedAt: t }).where(eq(routeStops.id, st.id));
  await tx.update(inboundPickups).set({ status: 'PICKED_UP', pickedUpAt: t, updatedAt: t }).where(eq(inboundPickups.id, st.pickupId!));
  await addDriverPay(tx, { kind: 'PICKUP', refId: st.pickupId!, routeId, amountKrw: (await getSetting('service_guarantee', tx)).pickupPayKrw });
  await audit(tx, actor, 'pickup.complete', 'route_stop', st.id, { photos: photos.length, handedOverBy: input.receiverName });
  await maybeCompleteRoute(tx, routeId);
  return { ok: true };
}

export const FailStopSchema = z.object({
  reason: z.enum(['CUSTOMER_ABSENT', 'ACCESS_PROBLEM', 'ITEM_DAMAGED', 'VEHICLE_ACCESS', 'INSTALLATION_IMPOSSIBLE', 'CUSTOMER_REFUSED', 'OTHER']),
  note: z.string().trim().max(500).optional().nullable(),
});

const FAIL_TO_EXCEPTION: Record<FailReason, ExceptionType> = {
  CUSTOMER_ABSENT: 'CUSTOMER_ABSENT',
  ACCESS_PROBLEM: 'ELEVATOR_OUT_OF_ORDER',
  ITEM_DAMAGED: 'PARTIAL_DAMAGE',
  VEHICLE_ACCESS: 'VEHICLE_ACCESS_BLOCKED',
  INSTALLATION_IMPOSSIBLE: 'OTHER',
  CUSTOMER_REFUSED: 'OTHER',
  OTHER: 'OTHER',
};

export const FAIL_REASON_LABELS: Record<FailReason, string> = {
  CUSTOMER_ABSENT: '고객 부재',
  ACCESS_PROBLEM: '출입/엘리베이터 문제',
  ITEM_DAMAGED: '상품 파손',
  VEHICLE_ACCESS: '차량 진입 불가',
  INSTALLATION_IMPOSSIBLE: '설치 불가',
  CUSTOMER_REFUSED: '고객 수령 거부',
  OTHER: '기타',
};

/** 고객 쪽 사정으로 보는 실패 사유. 그 외는 회사 책임으로 보고 전액 환불한다 */
const CUSTOMER_FAULT: FailReason[] = ['CUSTOMER_ABSENT', 'CUSTOMER_REFUSED'];
/** 현장에 도착해야만 판단할 수 있는 사유. 도착 기록 없이 실패 처리할 수 없다 (가지 않고 부재 처리하는 것을 막음) */
const NEEDS_ARRIVAL: FailReason[] = ['CUSTOMER_ABSENT', 'CUSTOMER_REFUSED', 'ACCESS_PROBLEM', 'INSTALLATION_IMPOSSIBLE'];

/**
 * 배송 실패.
 * - 고객: 배송비 환불 (고객 사정이면 신청 시점 정책의 공제액만 제외, 기본 0원)
 * - 기사: 도착까지 했으면 확정 보상액의 일부를 헛걸음 보상으로 지급 (비율 가정값). 상품 파손은 책임 확인 후 클레임에서 결정
 * - 상품 파손이면 재고를 파손으로 바꾸고 클레임을 자동 접수
 */
export async function failStop(actor: Actor, stopId: string, input: z.infer<typeof FailStopSchema>) {
  return getDb().transaction(async (tx) => {
    const { st, route } = await loadStopForActor(tx, stopId, actor);
    if (!['PENDING', 'ARRIVED', 'INSTALLING'].includes(st.status)) throw new AppError('CONFLICT', '이미 처리된 배송지입니다.');
    if (st.kind === 'PICKUP') {
      // 집하 실패: 상품 상태는 입고 전 그대로. 집하 요청만 실패로 남겨 판매사/운영이 재요청한다
      if (route.status !== 'IN_PROGRESS') throw new AppError('CONFLICT', '배송 출발 후 실패 처리할 수 있습니다.');
      const note = `${FAIL_REASON_LABELS[input.reason]} ${input.note ?? ''}`.trim();
      await tx.update(routeStops).set({ status: 'FAILED', failReason: input.reason, failNote: input.note ?? null, completedAt: now() }).where(eq(routeStops.id, st.id));
      await tx.update(inboundPickups).set({ status: 'FAILED', failNote: note, updatedAt: now() }).where(eq(inboundPickups.id, st.pickupId!));
      if (st.status === 'ARRIVED') await addDriverPay(tx, { kind: 'WASTED_TRIP', refId: st.pickupId!, routeId: route.id, amountKrw: (await getSetting('service_guarantee', tx)).pickupWastedPayKrw });
      await audit(tx, actor, 'pickup.fail', 'route_stop', st.id, { reason: input.reason });
      await maybeCompleteRoute(tx, route.id);
      return { ok: true };
    }
    const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, st.shipmentId));
    if (s?.status === 'ALLOCATED') throw new AppError('CONFLICT', '배송 출발 후 실패 처리할 수 있습니다.');
    const arrived = st.status !== 'PENDING';
    if (!arrived && NEEDS_ARRIVAL.includes(input.reason)) throw new AppError('CONFLICT', '현장 도착을 먼저 기록한 뒤 이 사유로 실패 처리할 수 있습니다.');
    const [b] = st.bookingId ? await tx.select().from(bookings).where(eq(bookings.id, st.bookingId)) : [];
    const cfg = await getSetting('service_guarantee', tx);
    if (input.reason === 'CUSTOMER_ABSENT' && b) {
      // 약속 시간대가 시작된 뒤 최소 대기 시간을 채워야 부재로 처리한다
      const from = b.deliveryDate === seoulDate() ? Math.max(st.actualArrivalAt!.getTime(), seoulDateTime(b.deliveryDate, b.windowStart).getTime()) : st.actualArrivalAt!.getTime();
      const until = new Date(from + cfg.absentWaitMinutes * 60_000);
      if (now() < until) throw new AppError('CONFLICT', `고객 부재는 ${formatSeoulTime(until)} 이후에 처리할 수 있습니다. 그 전에 전화로 확인해 주세요.`);
    }
    const damaged = input.reason === 'ITEM_DAMAGED';
    await transitionShipment(tx, st.shipmentId, 'DELIVERY_FAILED', actor, { reason: FAIL_REASON_LABELS[input.reason], metadata: { failReason: input.reason } });
    await tx.update(routeStops).set({ status: 'FAILED', failReason: input.reason, failNote: input.note ?? null, completedAt: now() }).where(eq(routeStops.id, st.id));
    let refund = 0;
    if (b) {
      await tx.update(bookings).set({ status: 'FAILED', updatedAt: now() }).where(eq(bookings.id, b.id));
      await tx.update(extraCharges).set({ status: 'REJECTED', decidedAt: now() }).where(and(eq(extraCharges.routeStopId, st.id), eq(extraCharges.status, 'PROPOSED')));
      const g = await guaranteeOf(tx, b);
      const fee = CUSTOMER_FAULT.includes(input.reason) ? Math.min(g.failedDeliveryFeeKrw, b.totalKrw) : 0;
      refund = await refundBookingInTx(tx, actor, b.id, b.totalKrw - fee, `배송 실패: ${FAIL_REASON_LABELS[input.reason]}`, `fail-${b.id}`, { includeExtras: true });
      await cancelPayoutForBooking(tx, b.id);
      if (arrived && !damaged) await addDriverPay(tx, { kind: 'WASTED_TRIP', refId: b.id, bookingId: b.id, routeId: route.id, amountKrw: Math.round((b.driverPayKrw ?? 0) * cfg.wastedTripPayRate) });
    }
    if (damaged) {
      await tx.insert(claims).values({ code: shortCode('CL'), shipmentId: st.shipmentId, claimType: 'DAMAGE', damageStage: 'DELIVERY', description: `배송 중 파손 (기사 보고): ${input.note ?? ''}`, status: 'CARRIER_REVIEW', dueAt: await claimDueAt(tx), createdByUserId: actor.userId, createdByRole: actor.role });
      await notify(tx, 'CLAIM_UPDATED', { shipmentId: st.shipmentId, recipient: 'MERCHANT', vars: { status: '배송 중 파손 접수' } });
    }
    await tx.update(inventoryUnits).set({ status: damaged ? 'DAMAGED' : 'IN_STOCK', releasedAt: null }).where(eq(inventoryUnits.shipmentId, st.shipmentId));
    await tx.insert(shipmentExceptions).values({ shipmentId: st.shipmentId, type: FAIL_TO_EXCEPTION[input.reason], severity: 'HIGH', note: `배송 실패: ${FAIL_REASON_LABELS[input.reason]} ${input.note ?? ''}`, createdBy: actor.userId });
    await notify(tx, 'DELIVERY_FAILED', { shipmentId: st.shipmentId, vars: { reason: FAIL_REASON_LABELS[input.reason], refund: refund > 0 ? `배송비 ${refund.toLocaleString('ko-KR')}원을 환불했습니다.` : '' } });
    await analytics.track('delivery_failed', { shipmentId: st.shipmentId, userId: actor.userId, properties: { reason: input.reason } }, tx);
    await audit(tx, actor, 'delivery.fail', 'route_stop', st.id, { reason: input.reason, arrived, refundKrw: refund });
    await refreshEtas(tx, st);
    await maybeCompleteRoute(tx, route.id);
    return { ok: true };
  });
}

/** 기사 현장 예외 보고 (엘리베이터 고장, 주차 불가 등) */
export async function reportFieldException(actor: Actor, stopId: string, type: ExceptionType, note: string | null) {
  return getDb().transaction(async (tx) => {
    const { st } = await loadStopForActor(tx, stopId, actor);
    const [e] = await tx.insert(shipmentExceptions).values({ shipmentId: st.shipmentId, type, severity: 'MEDIUM', note, createdBy: actor.userId }).returning();
    await audit(tx, actor, 'exception.report', 'shipment', st.shipmentId, { type });
    return e!;
  });
}

// ------------------------------------------------------------------ location (ADR-005)
export const LOCATION_CONSENT_VERSION = 'driver-location-v0-draft';

export async function getLocationConsent(actor: Actor) {
  const driverId = requireDriver(actor);
  const [c] = await getDb().select().from(locationConsents).where(eq(locationConsents.driverId, driverId)).orderBy(desc(locationConsents.consentedAt)).limit(1);
  return { mode: env().LOCATION_TRACKING_MODE, active: Boolean(c && !c.revokedAt), consentedAt: c?.consentedAt ?? null, revokedAt: c?.revokedAt ?? null, retentionDays: env().LOCATION_RETENTION_DAYS };
}

export async function setLocationConsent(actor: Actor, consent: boolean) {
  const driverId = requireDriver(actor);
  if (env().LOCATION_TRACKING_MODE === 'off') throw new AppError('CONFLICT', '위치 공유 기능이 비활성화되어 있습니다.');
  return getDb().transaction(async (tx) => {
    if (consent) {
      await tx.insert(locationConsents).values({ driverId, consentVersion: LOCATION_CONSENT_VERSION, mode: env().LOCATION_TRACKING_MODE, consentedAt: now() });
    } else {
      await tx.update(locationConsents).set({ revokedAt: now() }).where(and(eq(locationConsents.driverId, driverId), isNull(locationConsents.revokedAt)));
    }
    await audit(tx, actor, consent ? 'location.consent' : 'location.revoke', 'driver', driverId, { mode: env().LOCATION_TRACKING_MODE });
    return { ok: true };
  });
}

/**
 * 위치 수신: live 모드 + 활성 동의 + 본인이 배정된 진행 중(IN_PROGRESS) route 가 있을 때만 저장 (ADR-005).
 * mock/off 모드에서는 저장하지 않는다.
 */
export async function recordLocation(actor: Actor, input: { lat: number; lng: number; routeId?: string | null }) {
  const driverId = requireDriver(actor);
  const c = await getLocationConsent(actor);
  if (!c.active) throw new AppError('FORBIDDEN', '위치 공유 동의가 필요합니다.');
  if (env().LOCATION_TRACKING_MODE !== 'live') return { stored: false, mode: env().LOCATION_TRACKING_MODE };
  if (!input.routeId) throw new AppError('FORBIDDEN', '진행 중인 배송 route 에서만 위치를 수집합니다.');
  const db = getDb();
  const route = await assertRouteMember(db, input.routeId, actor);
  if (route.status !== 'IN_PROGRESS') throw new AppError('FORBIDDEN', '진행 중인 배송 route 에서만 위치를 수집합니다.');
  await db.insert(driverLocations).values({ driverId, routeId: input.routeId, lat: input.lat, lng: input.lng, recordedAt: now() });
  return { stored: true, mode: 'live' };
}

export async function purgeOldLocations(): Promise<number> {
  const cutoff = new Date(now().getTime() - env().LOCATION_RETENTION_DAYS * 86_400_000);
  const res = await getDb().delete(driverLocations).where(lt(driverLocations.recordedAt, cutoff)).returning({ id: driverLocations.id });
  return res.length;
}

export async function listDrivers() {
  return getDb().select({ id: drivers.id, name: drivers.name, active: drivers.active, skills: drivers.skills, maxWorkMinutes: drivers.maxWorkMinutes, phoneLast4: drivers.phoneLast4 }).from(drivers).orderBy(asc(drivers.name));
}

export async function driverStats(from: string) {
  const db = getDb();
  return db
    .select({ driverId: routes.driverId, routeDate: routes.date, status: routeStops.status })
    .from(routeStops)
    .innerJoin(routes, eq(routes.id, routeStops.routeId))
    .where(gte(routes.date, from));
}
