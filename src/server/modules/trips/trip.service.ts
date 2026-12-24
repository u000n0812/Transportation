import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Tx } from '../../db/client';
import { addresses, bookings, deliveryTeams, driverReplacements, inboundPickups, routeStops, routes, shipments } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { formatSeoul, minutesToHhmm, now, seoulDate, seoulDateTime } from '../../lib/clock';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';
import { noDriverCutoffDate } from '../guarantee/guarantee';
import { notify } from '../notifications/notification.service';
import { baselineEmptyKm, buildDelivery, buildFromStop, buildMatrix, buildPickup, loadTeams, recomputeRouteTimings, type Job, type TeamMeta } from '../dispatch/dispatch.service';
import { HeuristicRoutingEngine, staticViolations } from '../routing/routing-engine';
import { confirmBookingInTx, releaseBookingCapacity } from '../booking/booking.service';
import { listDriverPayouts } from '../payouts/payout.service';
import { listReplacements } from './replacement.service';
import { computeDriverPay, getFeePolicyAt, upcomingFeePolicies } from '../payouts/fee-policy';

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);
}

/**
 * 기사 운행 일정 (출발 전 확정 방식).
 *
 * 화물콜처럼 B 지역에 도착한 뒤 일을 찾는 대신, 기사는 출발 전에 날짜·권역별로 고객이 직접 고른 배송 요청을 보고
 * "가는 길만(편도)" 또는 "돌아오는 길 귀로 집하까지(왕복)"를 선택해 운행을 확정한다.
 * 확정되는 순간 차량·기사(인원)·거점 재고가 예약에 묶이고, 고객은 결제 기한(기본 24시간) 안에 결제한다.
 */

export const TripInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  zone: z.string().min(1).max(20),
  direction: z.enum(['ONE_WAY', 'ROUND_TRIP']),
  bookingIds: z.array(z.string().uuid()).min(1).max(30),
  /** 운영자 대리 확정 시 대상 기사 */
  driverId: z.string().uuid().optional(),
});
export type TripInput = z.infer<typeof TripInputSchema>;

export function driverIdOf(actor: Actor, override?: string): string {
  if (actor.role === 'ROLE_ADMIN' || actor.role === 'ROLE_OPS_MANAGER' || actor.role === 'ROLE_DISPATCHER') {
    if (override) return override;
    if (actor.driverId) return actor.driverId;
    throw new AppError('VALIDATION_ERROR', '대상 기사를 지정해 주세요.');
  }
  if ((actor.role === 'ROLE_DRIVER' || actor.role === 'ROLE_INSTALLER') && actor.driverId) {
    if (override && override !== actor.driverId) throw forbidden('본인 운행만 확정할 수 있습니다.');
    return actor.driverId;
  }
  throw forbidden('기사 계정만 사용할 수 있습니다.');
}

export async function teamFor(tx: Tx, driverId: string, date: string): Promise<TeamMeta | null> {
  const [row] = await tx.select({ id: deliveryTeams.id }).from(deliveryTeams).where(and(eq(deliveryTeams.date, date), eq(deliveryTeams.driverId, driverId), eq(deliveryTeams.active, true)));
  if (!row) return null;
  const { teams } = await loadTeams(tx, date);
  return teams.find((t) => t.team.key === row.id) ?? null;
}

const openRequest = (date: string) => and(eq(bookings.deliveryDate, date), eq(bookings.status, 'PENDING_PAYMENT'), isNull(bookings.driverConfirmedAt));

/** 기사 운행 일정 보드: 출발 전에 날짜별·권역별 요청과 귀로 집하를 확인 (고객 개인정보 없음) */
export async function getTripBoard(actor: Actor, date: string, driverOverride?: string) {
  const driverId = driverIdOf(actor, driverOverride);
  const db = getDb();
  return db.transaction(async (tx) => {
    const area = await getSetting('service_area', tx);
    const payoutCfg = await getSetting('payout', tx);
    const policy = await getFeePolicyAt(now(), tx);
    const leadDays = daysBetween(seoulDate(), date);
    const zones = Object.entries(area.zones).map(([code, name]) => ({ code, name, districts: Object.entries(area.districts).filter(([, z]) => z === code).map(([d]) => d) }));
    const meta = await teamFor(tx, driverId, date);
    const [route] = meta ? await tx.select().from(routes).where(eq(routes.teamId, meta.team.key)) : [];
    const myStops = route
      ? await tx
          .select({ st: routeStops, code: shipments.code, district: addresses.district, pDistrict: inboundPickups.district, ws: bookings.windowStart, we: bookings.windowEnd, paid: bookings.status })
          .from(routeStops)
          .innerJoin(shipments, eq(shipments.id, routeStops.shipmentId))
          .leftJoin(addresses, eq(addresses.id, shipments.addressId))
          .leftJoin(bookings, eq(bookings.id, routeStops.bookingId))
          .leftJoin(inboundPickups, eq(inboundPickups.id, routeStops.pickupId))
          .where(and(eq(routeStops.routeId, route.id), notInArray(routeStops.status, ['REMOVED'])))
          .orderBy(asc(routeStops.sequence))
      : [];

    const reqRows = await tx
      .select({ b: bookings, s: shipments, district: addresses.district })
      .from(bookings)
      .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
      .leftJoin(addresses, eq(addresses.id, shipments.addressId))
      .where(openRequest(date))
      .orderBy(asc(bookings.windowStart));
    const requests = [];
    for (const r of reqRows) {
      const reasons: string[] = [];
      const inventoryReady = r.s.status === 'BOOKING_AVAILABLE';
      if (!inventoryReady) reasons.push('거점 입고·검수 전 (재고 미확정)');
      const d = await buildDelivery(tx, r.s.id).catch(() => null);
      if (meta && d) reasons.push(...staticViolations(meta.team, d));
      // 확정 전 예상 보상 (이동 30분 가정 추정치). 확정 시 실제 경로 기준으로 다시 계산해 고정
      const pay = computeDriverPay(policy, { grossKrw: r.b.totalKrw, leadDays, roundTrip: false, estMinutes: (d?.serviceMin ?? 30) + 30, maxFeeRate: payoutCfg.maxFeeRate });
      requests.push({
        bookingId: r.b.id,
        code: r.b.code,
        zone: r.b.zone,
        district: r.district,
        window: `${r.b.windowStart}-${r.b.windowEnd}`,
        units: r.s.totalCapacityUnits,
        weightKg: r.s.totalWeightKg,
        workers: r.s.requiredWorkers,
        install: Boolean(r.s.siteConditions?.installationRequested || r.s.requiresInstallation),
        inventoryReady,
        eligible: Boolean(meta) && reasons.length === 0,
        reasons,
        payKrw: pay.driverPayKrw,
        pay,
      });
    }
    const onRoute = await tx.select({ id: routeStops.pickupId }).from(routeStops).where(and(isNotNull(routeStops.pickupId), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED'])));
    const taken = new Set(onRoute.map((x) => x.id));
    const pickupRows = await tx
      .select({ p: inboundPickups, units: shipments.totalCapacityUnits })
      .from(inboundPickups)
      .innerJoin(shipments, eq(shipments.id, inboundPickups.shipmentId))
      .where(and(eq(inboundPickups.pickupDate, date), eq(inboundPickups.status, 'REQUESTED')))
      .orderBy(asc(inboundPickups.windowStart));
    const payouts = await listDriverPayouts(driverId, 10);
    const replacements = await listReplacements(date, driverId);
    return {
      date,
      editable: date > seoulDate(),
      zones,
      team: meta
        ? { teamId: meta.team.key, name: meta.row.name, vehicleName: meta.vehicleName, workers: meta.team.workers, maxUnits: meta.team.vehicle.maxCapacityUnits, shift: `${minutesToHhmm(meta.team.shiftStartMin)}-${minutesToHhmm(meta.team.shiftEndMin)}` }
        : null,
      myTrip: route
        ? {
            routeId: route.id,
            status: route.status,
            direction: route.tripDirection,
            zone: route.tripZone,
            confirmedAt: route.driverConfirmedAt,
            distanceKm: route.plannedDistanceKm,
            emptyKm: route.plannedEmptyKm,
            baselineEmptyKm: route.baselineEmptyKm,
            stops: myStops.map((x) => ({
              id: x.st.id,
              sequence: x.st.sequence,
              kind: x.st.kind,
              code: x.code,
              district: x.st.kind === 'PICKUP' ? x.pDistrict : x.district,
              window: x.ws ? `${x.ws}-${x.we}` : '-',
              plannedArrivalAt: x.st.plannedArrivalAt,
              status: x.st.status,
              paid: x.st.kind === 'PICKUP' ? null : x.paid === 'CONFIRMED',
              bookingId: x.st.bookingId,
              replacement: replacements.find((rp) => rp.bookingId === x.st.bookingId && rp.mine && ['OPEN', 'ESCALATED'].includes(rp.status)) ?? null,
            })),
          }
        : null,
      requests,
      pickups: pickupRows.filter((r) => !taken.has(r.p.id)).map((r) => ({ id: r.p.id, zone: r.p.zone, district: r.p.district, window: `${r.p.windowStart}-${r.p.windowEnd}`, units: r.units })),
      payouts,
      /** 다른 기사가 올린 대체 요청 (넘겨받기 가능) */
      replacements: replacements.filter((rp) => !rp.mine && ['OPEN', 'ESCALATED'].includes(rp.status)),
      payoutTime: payoutCfg.payoutTime,
      feePolicy: {
        mode: policy.mode,
        baseRate: policy.baseRate,
        maxFeeRate: payoutCfg.maxFeeRate,
        earlyConfirmDays: policy.earlyConfirmDays,
        earlyConfirmDiscount: policy.earlyConfirmDiscount,
        roundTripDiscount: policy.roundTripDiscount,
        minPayPerJobKrw: policy.minPayPerJobKrw,
        minPayPerHourKrw: policy.minPayPerHourKrw,
        subscriptionMonthlyKrw: policy.subscriptionMonthlyKrw,
        noticeDays: payoutCfg.noticeDays,
        upcoming: (await upcomingFeePolicies(tx)).map((u) => ({ effectiveFrom: u.effectiveFrom, mode: u.mode, baseRate: u.baseRate, minPayPerJobKrw: u.minPayPerJobKrw, minPayPerHourKrw: u.minPayPerHourKrw, note: u.note })),
      },
    };
  });
}

type PlanOutcome = {
  meta: TeamMeta;
  route: typeof routes.$inferSelect | undefined;
  jobs: Map<string, Job>;
  planned: { stops: Array<{ deliveryId: string; arrivalMin: number; workMin: number }>; totalKm: number; emptyKm: number; endMin: number } | null;
  baselineEmptyKm: number;
  missing: Array<{ bookingId: string; reasons: string[] }>;
  pickupsAdded: number;
  selected: Array<typeof bookings.$inferSelect>;
};

/** 선택한 요청(+왕복이면 같은 권역 귀로 집하)을 기사의 기존 운행에 넣어 본다 */
async function planTrip(tx: Tx, driverId: string, input: TripInput): Promise<PlanOutcome> {
  const meta = await teamFor(tx, driverId, input.date);
  if (!meta) throw new AppError('CONFLICT', '해당 날짜에 근무(팀·차량·근무시간)가 편성되어 있지 않습니다.');
  const [route] = await tx.select().from(routes).where(eq(routes.teamId, meta.team.key));
  if (route && route.status !== 'PLANNED') throw new AppError('CONFLICT', '이미 출발했거나 종료된 운행에는 추가할 수 없습니다.');
  const existing = route
    ? await tx
        .select()
        .from(routeStops)
        .where(and(eq(routeStops.routeId, route.id), eq(routeStops.status, 'PENDING')))
        .orderBy(asc(routeStops.sequence))
    : [];
  const jobs = new Map<string, Job>();
  const fixed: Job[] = [];
  for (const st of existing) {
    const j = await buildFromStop(tx, st);
    jobs.set(j.id, j);
    fixed.push(j);
  }
  const selected = await tx.select().from(bookings).where(inArray(bookings.id, input.bookingIds)).for('update');
  if (selected.length !== new Set(input.bookingIds).size) throw notFound('배송 요청');
  const missing: PlanOutcome['missing'] = [];
  const add: Job[] = [];
  for (const b of selected) {
    const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, b.shipmentId));
    const reasons: string[] = [];
    if (b.status !== 'PENDING_PAYMENT' || b.driverConfirmedAt) reasons.push('이미 다른 기사가 확정했거나 취소된 요청');
    if (b.deliveryDate !== input.date) reasons.push('요청 날짜가 다름');
    if (b.zone !== input.zone) reasons.push('선택한 권역의 요청이 아님');
    if (s?.status !== 'BOOKING_AVAILABLE') reasons.push('거점 입고·검수 전 (재고 미확정)');
    if (reasons.length) {
      missing.push({ bookingId: b.id, reasons });
      continue;
    }
    const d = await buildDelivery(tx, b.shipmentId);
    jobs.set(d.id, d);
    add.push(d);
  }
  let pickupsAdded = 0;
  if (input.direction === 'ROUND_TRIP') {
    const onRoute = await tx.select({ id: routeStops.pickupId }).from(routeStops).where(and(isNotNull(routeStops.pickupId), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED'])));
    const taken = new Set(onRoute.map((x) => x.id));
    const ps = await tx
      .select({ id: inboundPickups.id })
      .from(inboundPickups)
      .where(and(eq(inboundPickups.pickupDate, input.date), eq(inboundPickups.status, 'REQUESTED'), eq(inboundPickups.zone, input.zone)));
    for (const p of ps.filter((p) => !taken.has(p.id))) {
      const j = await buildPickup(tx, p.id);
      jobs.set(j.id, j);
      add.push(j);
    }
  }
  if (missing.length) return { meta, route, jobs, planned: null, baselineEmptyKm: 0, missing, pickupsAdded: 0, selected };
  const matrix = await buildMatrix(tx, [meta.team.depot, ...[...jobs.values()].map((j) => j.location)]);
  const result = new HeuristicRoutingEngine().plan(add, [{ ...meta.team, fixedStops: fixed }], matrix);
  for (const u of result.unassigned) {
    const job = jobs.get(u.deliveryId)!;
    if (job.kind !== 'PICKUP') missing.push({ bookingId: job.bookingId!, reasons: u.reasons });
  }
  const r = result.routes[0] ?? null;
  pickupsAdded = r ? r.stops.filter((st) => jobs.get(st.deliveryId)!.kind === 'PICKUP' && !fixed.some((f) => f.id === st.deliveryId)).length : 0;
  const seq = r ? r.stops.map((st) => jobs.get(st.deliveryId)!) : [];
  return {
    meta,
    route,
    jobs,
    planned: r ? { stops: r.stops.map((st) => ({ deliveryId: st.deliveryId, arrivalMin: st.arrivalMin, workMin: st.legMin + (st.departureMin - st.arrivalMin) })), totalKm: r.totalKm, emptyKm: r.emptyKm, endMin: r.endMin } : null,
    baselineEmptyKm: r ? baselineEmptyKm(meta.team, seq, matrix) : 0,
    missing,
    pickupsAdded,
    selected,
  };
}

type PayCtx = { policy: Awaited<ReturnType<typeof getFeePolicyAt>>; maxFeeRate: number; leadDays: number; roundTrip: boolean };

async function payCtx(tx: Tx, input: TripInput): Promise<PayCtx> {
  return { policy: await getFeePolicyAt(now(), tx), maxFeeRate: (await getSetting('payout', tx)).maxFeeRate, leadDays: daysBetween(seoulDate(), input.date), roundTrip: input.direction === 'ROUND_TRIP' };
}

/** 선택한 요청별 보상 (실제 계획 경로의 이동+작업 시간 기준) */
function payFor(o: PlanOutcome, c: PayCtx) {
  return o.selected.map((b) => {
    const st = o.planned?.stops.find((x) => o.jobs.get(x.deliveryId)?.bookingId === b.id);
    return { bookingId: b.id, ...computeDriverPay(c.policy, { grossKrw: b.totalKrw, leadDays: c.leadDays, roundTrip: c.roundTrip, estMinutes: st?.workMin ?? 60, maxFeeRate: c.maxFeeRate }) };
  });
}

function summarize(o: PlanOutcome, c: PayCtx) {
  const pay = payFor(o, c);
  return {
    feasible: o.missing.length === 0 && o.planned !== null,
    missing: o.missing,
    stops: (o.planned?.stops ?? []).map((st) => {
      const j = o.jobs.get(st.deliveryId)!;
      return { kind: j.kind ?? 'DELIVERY', bookingId: j.bookingId, eta: minutesToHhmm(st.arrivalMin) };
    }),
    totalKm: o.planned?.totalKm ?? 0,
    emptyKm: o.planned?.emptyKm ?? 0,
    baselineEmptyKm: +o.baselineEmptyKm.toFixed(2),
    endAt: o.planned ? minutesToHhmm(o.planned.endMin) : null,
    pickupsAdded: o.pickupsAdded,
    payKrw: pay.reduce((a, p) => a + p.driverPayKrw, 0),
    feeKrw: pay.reduce((a, p) => a + p.feeKrw, 0),
    grossKrw: pay.reduce((a, p) => a + p.grossKrw, 0),
    pay,
    feeMode: c.policy.mode,
  };
}

/** 확정 전 미리보기: 순서·예상 도착·거리·공차 km·예상 수입 */
export async function previewTrip(actor: Actor, input: TripInput) {
  const driverId = driverIdOf(actor, input.driverId);
  return getDb().transaction(async (tx) => {
    const o = await planTrip(tx, driverId, input);
    return summarize(o, await payCtx(tx, input));
  });
}

/**
 * 운행 확정 (출발 전): 차량·기사·재고를 예약에 묶고 고객 결제 기한을 연다.
 * 하나라도 넣을 수 없으면 아무것도 확정하지 않는다 (부분 확정 없음).
 */
export async function confirmTrip(actor: Actor, input: TripInput) {
  const driverId = driverIdOf(actor, input.driverId);
  return getDb().transaction(async (tx) => {
    if (input.date <= seoulDate()) throw new AppError('CONFLICT', '운행은 출발 전날까지 확정할 수 있습니다.');
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'dispatch:' + input.date}))`);
    const o = await planTrip(tx, driverId, input);
    if (o.missing.length || !o.planned) throw new AppError('CONFLICT', '일부 요청을 이 운행에 넣을 수 없습니다.', { missing: o.missing });
    let route = o.route;
    if (!route) {
      [route] = await tx
        .insert(routes)
        .values({ date: input.date, teamId: o.meta.team.key, vehicleId: o.meta.row.vehicleId, driverId: o.meta.row.driverId, hubId: o.meta.hubId, engine: 'driver' })
        .returning();
    }
    await tx.delete(routeStops).where(and(eq(routeStops.routeId, route!.id), eq(routeStops.status, 'PENDING')));
    let seq = 1;
    for (const st of o.planned.stops) {
      const j = o.jobs.get(st.deliveryId)!;
      await tx.insert(routeStops).values({ routeId: route!.id, shipmentId: j.shipmentId, bookingId: j.bookingId, kind: j.kind ?? 'DELIVERY', pickupId: j.pickupId, sequence: seq++, locked: true, serviceMinutes: j.serviceMin });
    }
    const zones = new Set([...(route!.tripZone?.split(',') ?? []), input.zone]);
    const direction = route!.tripDirection === 'ROUND_TRIP' || input.direction === 'ROUND_TRIP' ? 'ROUND_TRIP' : 'ONE_WAY';
    await tx.update(routes).set({ tripDirection: direction, tripZone: [...zones].join(','), driverConfirmedAt: route!.driverConfirmedAt ?? now() }).where(eq(routes.id, route!.id));
    await recomputeRouteTimings(tx, route!.id);

    const cfg = await getSetting('booking', tx);
    const t = now();
    // 결제 기한: 확정 후 24시간(설정값), 단 배송일 0시를 넘지 않음
    const due = new Date(Math.min(t.getTime() + cfg.paymentWindowHours * 3_600_000, seoulDateTime(input.date, '00:00').getTime()));
    const pc = await payCtx(tx, input);
    const pays = payFor(o, pc);
    for (const b of o.selected) {
      // 수수료율·보상액을 확정 시점 정책으로 고정 (이후 정책 변경·기사 대체에도 유지)
      const p = pays.find((x) => x.bookingId === b.id)!;
      await tx
        .update(bookings)
        .set({ driverConfirmedAt: t, paymentDueAt: due, feePolicyId: pc.policy.isDefault ? null : pc.policy.id, driverFeeRate: p.feeRate, driverPayKrw: p.driverPayKrw, updatedAt: t })
        .where(eq(bookings.id, b.id));
      if (b.totalKrw === 0) await confirmBookingInTx(tx, b.id, actor);
      else await notify(tx, 'DRIVER_CONFIRMED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { date: b.deliveryDate, window: `${b.windowStart}-${b.windowEnd}`, due: formatSeoul(due) } });
    }
    await audit(tx, actor, 'trip.confirm', 'route', route!.id, { date: input.date, zone: input.zone, direction: input.direction, bookings: o.selected.length, pickupsAdded: o.pickupsAdded });
    return { routeId: route!.id, paymentDueAt: due, ...summarize(o, pc) };
  });
}

/**
 * 운영자 대리 확정: 기사 확정이 없는 요청을 그날 근무 팀 중 넣을 수 있는 첫 팀에 확정한다.
 * (기사 앱을 쓰지 않는 협력 기사, 전날 마감 직전 미확정 요청 대응)
 */
export async function confirmRequestByOps(actor: Actor, bookingId: string) {
  const [b] = await getDb().select().from(bookings).where(eq(bookings.id, bookingId));
  if (!b) throw notFound('배송 요청');
  const teams = await getDb().select({ driverId: deliveryTeams.driverId }).from(deliveryTeams).where(and(eq(deliveryTeams.date, b.deliveryDate), eq(deliveryTeams.active, true))).orderBy(asc(deliveryTeams.name));
  let last: unknown = null;
  for (const t of teams) {
    try {
      return await confirmTrip(actor, { date: b.deliveryDate, zone: b.zone, direction: 'ONE_WAY', bookingIds: [b.id], driverId: t.driverId });
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof AppError ? last : new AppError('CONFLICT', '이 요청을 받을 수 있는 팀이 없습니다.');
}

/**
 * 결제 기한 경과 → 신청 취소, 용량 반환, 기사 운행에서 제거.
 * 배송 전날 정해진 시각까지 기사 확정이 없는 신청도 함께 정리한다. 당일이 되어서야 취소를 알리지 않기 위해 전날 확정한다.
 */
export async function expireUnpaidBookingsJob(): Promise<number> {
  const db = getDb();
  const cutoff = noDriverCutoffDate(await getSetting('service_guarantee', db));
  const due = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.status, 'PENDING_PAYMENT'),
        or(and(isNotNull(bookings.driverConfirmedAt), lt(bookings.paymentDueAt, now())), and(isNull(bookings.driverConfirmedAt), lte(bookings.deliveryDate, cutoff))),
      ),
    );
  let n = 0;
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      const [b] = await tx.select().from(bookings).where(eq(bookings.id, id)).for('update');
      if (!b || b.status !== 'PENDING_PAYMENT') return;
      const paymentExpired = Boolean(b.driverConfirmedAt && b.paymentDueAt && b.paymentDueAt < now());
      const noDriver = !b.driverConfirmedAt && b.deliveryDate <= cutoff;
      if (!paymentExpired && !noDriver) return;
      await releaseBookingCapacity(tx, b);
      await tx.update(bookings).set({ status: 'CANCELLED', cancelledAt: now(), cancelStage: paymentExpired ? 'PAYMENT_EXPIRED' : 'NO_DRIVER', updatedAt: now() }).where(eq(bookings.id, b.id));
      const removed = await tx.update(routeStops).set({ status: 'REMOVED' }).where(and(eq(routeStops.bookingId, b.id), eq(routeStops.status, 'PENDING'))).returning({ routeId: routeStops.routeId });
      if (removed[0]) await recomputeRouteTimings(tx, removed[0].routeId);
      await tx.update(driverReplacements).set({ status: 'CANCELLED', resolvedAt: now() }).where(and(eq(driverReplacements.bookingId, b.id), inArray(driverReplacements.status, ['OPEN', 'ESCALATED'])));
      if (paymentExpired) await notify(tx, 'PAYMENT_EXPIRED', { shipmentId: b.shipmentId, bookingId: b.id });
      else await notify(tx, 'BOOKING_CHANGED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { message: '희망하신 날짜에 확정된 기사가 없어 신청을 정리했습니다. 결제된 금액은 없습니다. 예약 링크에서 다른 날짜를 선택해 주세요.' } });
      await audit(tx, SYSTEM_ACTOR, paymentExpired ? 'booking.payment_expired' : 'booking.no_driver', 'booking', b.id);
      n++;
    });
  }
  return n;
}

/** 공개 일정용: 날짜별 기사 확정 운행 수 (권역 단위, 개인정보 없음) */
export async function confirmedTripsByZone(from: string, to: string) {
  const rows = await getDb()
    .select({ date: routes.date, zone: routes.tripZone })
    .from(routes)
    .where(and(isNotNull(routes.driverConfirmedAt), sql`${routes.date} BETWEEN ${from} AND ${to}`, notInArray(routes.status, ['CANCELLED'])));
  return rows;
}

