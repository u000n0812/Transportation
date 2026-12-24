import { and, asc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Tx } from '../../db/client';
import { addresses, bookings, deliveryTeams, driverPayouts, driverReplacements, drivers, routeStops, routes, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now, seoulDate, seoulDateTime } from '../../lib/clock';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';
import { notify } from '../notifications/notification.service';
import { buildFromStop, buildMatrix, recomputeRouteTimings, type Job } from '../dispatch/dispatch.service';
import { HeuristicRoutingEngine, staticViolations } from '../routing/routing-engine';
import { driverIdOf, teamFor } from './trip.service';

/**
 * 기사 대체.
 * 고객이 정하고 기사가 확정한 날짜·시간은 회사(기사·운영자) 사정으로 바꾸지 않는다.
 * 기사가 빠져야 하면 "대체 요청"을 올리고, 다른 기사가 같은 날짜·시간대로 넘겨받는 순간에만 담당이 바뀐다.
 * 넘겨받는 기사가 생기기 전까지는 원래 기사가 책임진다 (운행에서 빠지지 않음).
 * 기한(전날 18시 기본)까지 대체 기사가 없으면 운영자 배정 대상(ESCALATED)으로 올라간다.
 */

export const ReplacementRequestSchema = z.object({ stopId: z.string().uuid(), reason: z.string().trim().min(2).max(200) });

const OPEN = ['OPEN', 'ESCALATED'];

async function escalateAtFor(tx: Tx, date: string): Promise<Date> {
  const cfg = await getSetting('replacement', tx);
  return new Date(seoulDateTime(date, '00:00').getTime() - cfg.escalateHoursBefore * 3_600_000);
}

/** 기사(또는 운영자 대리)가 확정 운행의 배송 1건에 대해 대체를 요청 */
export async function requestReplacement(actor: Actor, input: z.infer<typeof ReplacementRequestSchema>) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, input.stopId)).for('update');
    if (!st || st.kind !== 'DELIVERY' || !st.bookingId) throw notFound('배송 stop');
    const [route] = await tx.select().from(routes).where(eq(routes.id, st.routeId));
    const isOps = ['ROLE_ADMIN', 'ROLE_OPS_MANAGER', 'ROLE_DISPATCHER'].includes(actor.role);
    if (!isOps && route!.driverId !== actor.driverId) throw forbidden('본인 운행만 대체 요청할 수 있습니다.');
    if (st.status !== 'PENDING' || route!.status !== 'PLANNED') throw new AppError('CONFLICT', '출발 전 운행의 대기 중인 배송만 대체 요청할 수 있습니다.');
    if (route!.date < seoulDate()) throw new AppError('CONFLICT', '지난 날짜의 운행입니다.');
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, st.bookingId));
    if (!b?.driverConfirmedAt || !['PENDING_PAYMENT', 'CONFIRMED'].includes(b.status)) throw new AppError('CONFLICT', '기사 확정된 활성 예약이 아닙니다.');
    const [dup] = await tx.select({ id: driverReplacements.id }).from(driverReplacements).where(and(eq(driverReplacements.bookingId, b.id), inArray(driverReplacements.status, OPEN)));
    if (dup) throw new AppError('CONFLICT', '이미 대체 요청이 진행 중입니다.');
    const escalateAt = await escalateAtFor(tx, route!.date);
    const [row] = await tx
      .insert(driverReplacements)
      .values({
        bookingId: b.id,
        date: route!.date,
        fromDriverId: route!.driverId,
        fromRouteId: route!.id,
        reason: input.reason,
        escalateAt,
        status: escalateAt <= now() ? 'ESCALATED' : 'OPEN',
        requestedBy: actor.userId,
      })
      .returning();
    await audit(tx, actor, 'replacement.request', 'driver_replacement', row!.id, { bookingId: b.id, date: route!.date });
    return row!;
  });
}

/** 요청 철회 (원래 기사가 계속 수행) */
export async function withdrawReplacement(actor: Actor, id: string) {
  return getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(driverReplacements).where(eq(driverReplacements.id, id)).for('update');
    if (!r) throw notFound('대체 요청');
    const isOps = ['ROLE_ADMIN', 'ROLE_OPS_MANAGER', 'ROLE_DISPATCHER'].includes(actor.role);
    if (!isOps && r.fromDriverId !== actor.driverId) throw forbidden();
    if (!OPEN.includes(r.status)) throw new AppError('CONFLICT', '진행 중인 대체 요청이 아닙니다.');
    await tx.update(driverReplacements).set({ status: 'CANCELLED', resolvedAt: now(), resolvedBy: actor.userId }).where(eq(driverReplacements.id, id));
    await audit(tx, actor, 'replacement.withdraw', 'driver_replacement', id);
    return { ok: true };
  });
}

/**
 * 대체 수락 (다른 기사 본인, 또는 운영자가 driverId 지정).
 * 같은 날짜·같은 고객 시간대 그대로 새 기사 운행에 넣을 수 있을 때만 담당을 옮긴다. 날짜·시간·보상액은 바뀌지 않는다.
 */
export async function acceptReplacement(actor: Actor, id: string, driverOverride?: string) {
  const toDriverId = driverIdOf(actor, driverOverride);
  return getDb().transaction(async (tx) => {
    const [r] = await tx.select().from(driverReplacements).where(eq(driverReplacements.id, id)).for('update');
    if (!r) throw notFound('대체 요청');
    if (!OPEN.includes(r.status)) throw new AppError('CONFLICT', '이미 처리된 대체 요청입니다.');
    if (r.fromDriverId === toDriverId) throw new AppError('CONFLICT', '요청한 기사 본인은 수락할 수 없습니다.');
    if (r.date < seoulDate()) throw new AppError('CONFLICT', '지난 날짜입니다.');
    await tx.execute(sqlLock(r.date));
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, r.bookingId));
    if (!b || !['PENDING_PAYMENT', 'CONFIRMED'].includes(b.status)) throw new AppError('CONFLICT', '예약이 취소되었습니다.');
    const [fromRoute] = await tx.select().from(routes).where(eq(routes.id, r.fromRouteId));
    if (fromRoute!.status !== 'PLANNED') throw new AppError('CONFLICT', '원래 운행이 이미 출발했습니다.');
    const [oldStop] = await tx.select().from(routeStops).where(and(eq(routeStops.routeId, r.fromRouteId), eq(routeStops.bookingId, b.id), eq(routeStops.status, 'PENDING')));
    if (!oldStop) throw new AppError('CONFLICT', '원래 운행에서 배송을 찾을 수 없습니다.');

    const meta = await teamFor(tx, toDriverId, r.date);
    if (!meta) throw new AppError('CONFLICT', '해당 날짜에 근무(팀·차량)가 편성되어 있지 않습니다.');
    const [toRouteExisting] = await tx.select().from(routes).where(eq(routes.teamId, meta.team.key));
    if (toRouteExisting && toRouteExisting.status !== 'PLANNED') throw new AppError('CONFLICT', '이미 출발한 운행에는 넣을 수 없습니다.');
    const existing = toRouteExisting
      ? await tx
          .select()
          .from(routeStops)
          .where(and(eq(routeStops.routeId, toRouteExisting.id), eq(routeStops.status, 'PENDING')))
          .orderBy(asc(routeStops.sequence))
      : [];
    const jobs = new Map<string, Job>();
    const fixed: Job[] = [];
    for (const st of existing) {
      const j = await buildFromStop(tx, st);
      jobs.set(j.id, j);
      fixed.push(j);
    }
    // 고객이 고른 시간대(window)를 그대로 가진 job — 시간대를 바꿔서 넣지 않는다
    const job = await buildFromStop(tx, oldStop);
    jobs.set(job.id, job);
    const violations = staticViolations(meta.team, job);
    if (violations.length) throw new AppError('CONFLICT', '이 배송을 받을 수 없는 팀입니다.', { violations });
    const matrix = await buildMatrix(tx, [meta.team.depot, ...[...jobs.values()].map((j) => j.location)]);
    const plan = new HeuristicRoutingEngine().plan([job], [{ ...meta.team, fixedStops: fixed }], matrix);
    const pr = plan.routes[0];
    if (plan.unassigned.length || !pr) throw new AppError('CONFLICT', '고객 시간대 안에 넣을 수 없습니다.', { violations: plan.unassigned.flatMap((u) => u.reasons) });

    let toRoute = toRouteExisting;
    if (!toRoute) {
      [toRoute] = await tx
        .insert(routes)
        .values({ date: r.date, teamId: meta.team.key, vehicleId: meta.row.vehicleId, driverId: meta.row.driverId, hubId: meta.hubId, engine: 'driver', tripDirection: 'ONE_WAY', tripZone: b.zone, driverConfirmedAt: now() })
        .returning();
    } else if (!toRoute.driverConfirmedAt) {
      await tx.update(routes).set({ driverConfirmedAt: now(), tripDirection: toRoute.tripDirection ?? 'ONE_WAY', tripZone: toRoute.tripZone ?? b.zone }).where(eq(routes.id, toRoute.id));
    }
    await tx.update(routeStops).set({ status: 'REMOVED' }).where(eq(routeStops.id, oldStop.id));
    await tx.delete(routeStops).where(and(eq(routeStops.routeId, toRoute!.id), eq(routeStops.status, 'PENDING')));
    let seq = 1;
    for (const st of pr.stops) {
      const j = jobs.get(st.deliveryId)!;
      await tx.insert(routeStops).values({ routeId: toRoute!.id, shipmentId: j.shipmentId, bookingId: j.bookingId, kind: j.kind ?? 'DELIVERY', pickupId: j.pickupId, sequence: seq++, locked: true, serviceMinutes: j.serviceMin });
    }
    await recomputeRouteTimings(tx, toRoute!.id);
    await recomputeRouteTimings(tx, fromRoute!.id);
    // 보상액은 확정 당시 금액 그대로, 지급 대상만 새 기사로
    await tx
      .update(driverPayouts)
      .set({ driverId: toDriverId, routeId: toRoute!.id })
      .where(and(eq(driverPayouts.bookingId, b.id), inArray(driverPayouts.status, ['SCHEDULED', 'ON_HOLD'])));
    await tx.update(driverReplacements).set({ status: 'ACCEPTED', toDriverId, toRouteId: toRoute!.id, resolvedAt: now(), resolvedBy: actor.userId }).where(eq(driverReplacements.id, r.id));
    await notify(tx, 'DRIVER_CHANGED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { date: b.deliveryDate, window: `${b.windowStart}-${b.windowEnd}` } });
    await audit(tx, actor, 'replacement.accept', 'driver_replacement', r.id, { bookingId: b.id, from: r.fromDriverId, to: toDriverId });
    return { ok: true, toRouteId: toRoute!.id };
  });
}

function sqlLock(date: string) {
  // dispatch 와 같은 날짜 단위 직렬화
  return sql`SELECT pg_advisory_xact_lock(hashtext(${'dispatch:' + date}))`;
}

/** 날짜별 대체 요청 목록 (개인정보 없음). forDriver 지정 시 그 기사가 받을 수 있는지 정적 검사 */
export async function listReplacements(date: string, forDriverId?: string) {
  const db = getDb();
  const rows = await db
    .select({ r: driverReplacements, b: bookings, district: addresses.district, units: shipments.totalCapacityUnits, workers: shipments.requiredWorkers, fromName: drivers.name })
    .from(driverReplacements)
    .innerJoin(bookings, eq(bookings.id, driverReplacements.bookingId))
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .innerJoin(drivers, eq(drivers.id, driverReplacements.fromDriverId))
    .where(eq(driverReplacements.date, date))
    .orderBy(asc(driverReplacements.createdAt));
  const meta = forDriverId ? await db.transaction((tx) => teamFor(tx, forDriverId, date)) : null;
  const out = [];
  for (const x of rows) {
    let reasons: string[] = [];
    if (forDriverId && meta && OPEN.includes(x.r.status) && x.r.fromDriverId !== forDriverId) {
      const [st] = await db.select().from(routeStops).where(and(eq(routeStops.routeId, x.r.fromRouteId), eq(routeStops.bookingId, x.b.id), eq(routeStops.status, 'PENDING')));
      if (st) reasons = staticViolations(meta.team, await db.transaction((tx) => buildFromStop(tx, st)));
    }
    out.push({
      id: x.r.id,
      status: x.r.status,
      reason: x.r.reason,
      escalateAt: x.r.escalateAt,
      bookingId: x.b.id,
      code: x.b.code,
      zone: x.b.zone,
      district: x.district,
      window: `${x.b.windowStart}-${x.b.windowEnd}`,
      units: x.units,
      workers: x.workers,
      payKrw: x.b.driverPayKrw ?? x.b.totalKrw,
      paid: x.b.status === 'CONFIRMED',
      fromDriverId: x.r.fromDriverId,
      fromDriverName: x.fromName,
      toDriverId: x.r.toDriverId,
      mine: forDriverId ? x.r.fromDriverId === forDriverId : false,
      eligible: Boolean(meta) && reasons.length === 0,
      reasons: forDriverId && !meta ? ['이 날짜 근무 편성 없음'] : reasons,
    });
  }
  return out;
}

/** 운영자 배정 후보: 그날 근무하는 다른 기사 */
export async function replacementCandidates(date: string, excludeDriverId: string) {
  return getDb()
    .select({ driverId: deliveryTeams.driverId, team: deliveryTeams.name, driverName: drivers.name })
    .from(deliveryTeams)
    .innerJoin(drivers, eq(drivers.id, deliveryTeams.driverId))
    .where(and(eq(deliveryTeams.date, date), eq(deliveryTeams.active, true), ne(deliveryTeams.driverId, excludeDriverId)))
    .orderBy(asc(deliveryTeams.name));
}

/** 기한이 지난 OPEN 요청 → ESCALATED (운영자 배정 필요) */
export async function escalateReplacementsJob(): Promise<number> {
  const rows = await getDb()
    .update(driverReplacements)
    .set({ status: 'ESCALATED' })
    .where(and(eq(driverReplacements.status, 'OPEN'), lte(driverReplacements.escalateAt, now())))
    .returning({ id: driverReplacements.id });
  for (const r of rows) await audit(getDb(), SYSTEM_ACTOR, 'replacement.escalate', 'driver_replacement', r.id);
  return rows.length;
}
