import { and, asc, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx, type Tx } from '../../db/client';
import {
  addresses,
  bookings,
  customers,
  deliveryTeams,
  driverLocations,
  drivers,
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
  returnPickups,
} from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { decryptPII } from '../../lib/crypto';
import { now, seoulDate } from '../../lib/clock';
import { env } from '../../config/env';
import { audit, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { notify } from '../notifications/notification.service';
import { transitionShipment } from '../shipments/transition.service';
import { failPickupInTx, markPickedUpInTx } from '../returns/return.service';
import { createMockPhoto } from '../storage/storage.service';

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
      .select({ st: routeStops, s: shipments, a: addresses, c: customers, b: bookings, p: returnPickups })
      .from(routeStops)
      .innerJoin(shipments, eq(shipments.id, routeStops.shipmentId))
      .innerJoin(customers, eq(customers.id, shipments.customerId))
      .leftJoin(addresses, eq(addresses.id, shipments.addressId))
      .leftJoin(bookings, eq(bookings.id, routeStops.bookingId))
      .leftJoin(returnPickups, eq(returnPickups.id, routeStops.returnPickupId))
      .where(and(eq(routeStops.routeId, r.id), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED', 'FAILED'])))
      .orderBy(asc(routeStops.sequence));
    const itemRows = stops.length
      ? await db
          .select({ shipmentId: shipmentItems.shipmentId, qty: shipmentItems.quantity, name: merchantProducts.productName })
          .from(shipmentItems)
          .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
          .where(inArray(shipmentItems.shipmentId, stops.map((x) => x.s.id)))
      : [];
    out.push({
      id: r.id,
      date: r.date,
      status: r.status,
      vehicleName: v.name,
      plannedStartAt: r.plannedStartAt,
      plannedEndAt: r.plannedEndAt,
      distanceKm: r.plannedDistanceKm,
      stops: stops.map(({ st, s, a, c, b, p }) => ({
        id: st.id,
        kind: st.kind,
        sequence: st.sequence,
        status: st.status,
        shipmentId: s.id,
        shipmentCode: s.code,
        shipmentStatus: s.status,
        customerName: a?.recipientName ?? c.name,
        phone: decryptPII(a?.recipientPhoneEnc) ?? decryptPII(c.phoneEnc),
        address: a ? `${a.roadAddress} ${decryptPII(a.detailEnc) ?? ''}`.trim() : '-',
        entranceInfo: decryptPII(a?.entranceInfoEnc),
        items: itemRows.filter((i) => i.shipmentId === s.id).map((i) => `${i.name} x${i.qty}`),
        requiredWorkers: s.requiredWorkers,
        site: s.siteConditions,
        window: b ? `${b.windowStart}-${b.windowEnd}` : p ? `${p.windowStart}-${p.windowEnd}` : '-',
        returnReason: p?.reason ?? null,
        plannedArrivalAt: st.plannedArrivalAt,
        actualArrivalAt: st.actualArrivalAt,
        completedAt: st.completedAt,
        failReason: st.failReason,
      })),
    });
  }
  return out;
}

async function guardRouteDate(routeDate: string) {
  if (env().DRIVER_ALLOW_NON_TODAY_ROUTE) return;
  if (routeDate !== seoulDate()) throw new AppError('CONFLICT', '오늘 날짜의 route 만 시작할 수 있습니다.');
}

/** 배송 시작: 상차 → 배송 출발. route 는 IN_PROGRESS 가 되어 자동 재배치 대상에서 제외된다 */
export async function startRoute(actor: Actor, routeId: string) {
  return getDb().transaction(async (tx) => {
    const route = await assertRouteMember(tx, routeId, actor);
    await guardRouteDate(route.date);
    if (route.status !== 'PLANNED') throw new AppError('CONFLICT', '이미 시작되었거나 종료된 route 입니다.');
    await tx.update(routes).set({ status: 'IN_PROGRESS', actualStartedAt: now() }).where(eq(routes.id, routeId));
    const stops = await tx.select().from(routeStops).where(and(eq(routeStops.routeId, routeId), eq(routeStops.status, 'PENDING'))).orderBy(asc(routeStops.sequence));
    for (const st of stops) {
      if (st.kind === 'PICKUP') {
        // 회수 stop 은 상차할 물품이 없다. 순서만 고정
        await tx.update(routeStops).set({ locked: true }).where(eq(routeStops.id, st.id));
        continue;
      }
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
    const [route] = await tx.select({ status: routes.status }).from(routes).where(eq(routes.id, st.routeId));
    if (route?.status !== 'IN_PROGRESS') throw new AppError('CONFLICT', '배송 시작 후 도착 처리할 수 있습니다.');
    if (st.kind === 'DELIVERY') await transitionShipment(tx, st.shipmentId, 'ARRIVED', actor, { reason: '현장 도착' });
    await tx.update(routeStops).set({ status: 'ARRIVED', actualArrivalAt: now() }).where(eq(routeStops.id, st.id));
    return { ok: true };
  });
}

export async function startInstall(actor: Actor, stopId: string) {
  return getDb().transaction(async (tx) => {
    const { st } = await loadStopForActor(tx, stopId, actor);
    if (st.status !== 'ARRIVED') throw new AppError('CONFLICT', '도착 후 설치를 시작할 수 있습니다.');
    if (st.kind === 'PICKUP') throw new AppError('CONFLICT', '회수 stop 에는 설치 단계가 없습니다.');
    await transitionShipment(tx, st.shipmentId, 'INSTALLING', actor, { reason: '설치 시작' });
    await tx.update(routeStops).set({ status: 'INSTALLING' }).where(eq(routeStops.id, st.id));
    return { ok: true };
  });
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
  notes: z.string().trim().max(500).optional().nullable(),
});

/** 배송 완료: 사진 1장 이상(또는 mock 사진) + 수령 확인 + 완료 시각 기록 */
export async function completeStop(actor: Actor, stopId: string, input: z.infer<typeof CompleteStopSchema>) {
  return getDb().transaction(async (tx) => {
    const { st, route } = await loadStopForActor(tx, stopId, actor);
    if (!['ARRIVED', 'INSTALLING'].includes(st.status)) throw new AppError('CONFLICT', '현장 도착 후 완료 처리할 수 있습니다.');
    const photos = [...input.photoFileIds];
    if (input.mockPhoto) photos.push((await createMockPhoto(tx, { purpose: 'DELIVERY', shipmentId: st.shipmentId, uploadedBy: actor.userId })).id);
    // 완료 증빙: 사진 1장 이상(실사진 또는 mock 사진) 필수
    if (photos.length === 0) throw new AppError('VALIDATION_ERROR', '배송 완료 사진을 1장 이상 첨부해 주세요.');
    if (st.kind === 'PICKUP') {
      // 회수 완료: 물품 상태 사진 + 인계자 확인. 배송 POD 와 섞지 않고 감사로그에 증빙 파일을 남긴다
      await markPickedUpInTx(tx, actor, st.returnPickupId!, { stopId: st.id, photoFileIds: photos, receiverConfirmed: true, notes: input.notes ?? null });
      await analytics.track('return_picked_up', { shipmentId: st.shipmentId, userId: actor.userId }, tx);
      return { ok: true };
    }
    const t = now();
    await transitionShipment(tx, st.shipmentId, 'DELIVERED', actor, { reason: '배송 완료' });
    await tx.update(routeStops).set({ status: 'COMPLETED', completedAt: t }).where(eq(routeStops.id, st.id));
    await tx.insert(proofsOfDelivery).values({
      shipmentId: st.shipmentId,
      routeStopId: st.id,
      receiverName: input.receiverName,
      receiverConfirmed: true,
      photoFileIds: photos,
      installationCompleted: input.installationCompleted,
      deliveredAt: t,
      notes: input.notes ?? null,
      createdBy: actor.userId,
    });
    await tx.update(inventoryUnits).set({ status: 'DELIVERED' }).where(eq(inventoryUnits.shipmentId, st.shipmentId));
    if (st.bookingId) await tx.update(bookings).set({ status: 'COMPLETED', updatedAt: t }).where(eq(bookings.id, st.bookingId));
    await notify(tx, 'DELIVERED', { shipmentId: st.shipmentId });
    const onTime = st.plannedArrivalAt && st.actualArrivalAt ? (st.actualArrivalAt.getTime() - st.plannedArrivalAt.getTime()) / 60000 : null;
    await analytics.track('delivery_completed', { shipmentId: st.shipmentId, userId: actor.userId, properties: { etaErrorMin: onTime } }, tx);
    await audit(tx, actor, 'delivery.complete', 'route_stop', st.id, { photos: photos.length });
    await maybeCompleteRoute(tx, route.id);
    return { ok: true };
  });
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

export async function failStop(actor: Actor, stopId: string, input: z.infer<typeof FailStopSchema>) {
  return getDb().transaction(async (tx) => {
    const { st, route } = await loadStopForActor(tx, stopId, actor);
    if (!['PENDING', 'ARRIVED', 'INSTALLING'].includes(st.status)) throw new AppError('CONFLICT', '이미 처리된 배송지입니다.');
    if (st.kind === 'PICKUP') {
      if (route.status !== 'IN_PROGRESS') throw new AppError('CONFLICT', '배송 시작 후 실패 처리할 수 있습니다.');
      await failPickupInTx(tx, actor, st.returnPickupId!, FAIL_REASON_LABELS[input.reason]);
      await tx.update(routeStops).set({ failReason: input.reason, failNote: input.note ?? null }).where(eq(routeStops.id, st.id));
      await tx.insert(shipmentExceptions).values({ shipmentId: st.shipmentId, type: FAIL_TO_EXCEPTION[input.reason], severity: 'MEDIUM', note: `반품 회수 실패: ${FAIL_REASON_LABELS[input.reason]} ${input.note ?? ''}`, createdBy: actor.userId });
      return { ok: true };
    }
    const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, st.shipmentId));
    if (s?.status === 'ALLOCATED') throw new AppError('CONFLICT', '배송 출발 후 실패 처리할 수 있습니다.');
    await transitionShipment(tx, st.shipmentId, 'DELIVERY_FAILED', actor, { reason: FAIL_REASON_LABELS[input.reason], metadata: { failReason: input.reason } });
    await tx.update(routeStops).set({ status: 'FAILED', failReason: input.reason, failNote: input.note ?? null, completedAt: now() }).where(eq(routeStops.id, st.id));
    if (st.bookingId) await tx.update(bookings).set({ status: 'FAILED', updatedAt: now() }).where(eq(bookings.id, st.bookingId));
    await tx.update(inventoryUnits).set({ status: 'IN_STOCK', releasedAt: null }).where(eq(inventoryUnits.shipmentId, st.shipmentId));
    await tx.insert(shipmentExceptions).values({ shipmentId: st.shipmentId, type: FAIL_TO_EXCEPTION[input.reason], severity: 'HIGH', note: `배송 실패: ${FAIL_REASON_LABELS[input.reason]} ${input.note ?? ''}`, createdBy: actor.userId });
    await notify(tx, 'DELIVERY_FAILED', { shipmentId: st.shipmentId, vars: { reason: FAIL_REASON_LABELS[input.reason] } });
    await analytics.track('delivery_failed', { shipmentId: st.shipmentId, userId: actor.userId, properties: { reason: input.reason } }, tx);
    await audit(tx, actor, 'delivery.fail', 'route_stop', st.id, { reason: input.reason });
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
