import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { getDb, type Tx } from '../../db/client';
import {
  addresses,
  bookings,
  deliveryTeams,
  driverShifts,
  drivers,
  hubs,
  merchantProducts,
  products,
  returnPickups,
  routeStops,
  routes,
  shipmentItems,
  shipments,
  vehicles,
} from '../../db/schema';
import { AppError, notFound } from '../../lib/errors';
import { hhmmToMinutes, minutesToHhmm, seoulDateTime } from '../../lib/clock';
import { env } from '../../config/env';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { getSetting } from '../settings/settings.service';
import { getMapProvider, type GeoPoint } from '../maps/map-provider';
import {
  estimateServiceMinutes,
  HeuristicRoutingEngine,
  MatrixLookup,
  simulateRoute,
  type ExistingRouteInput,
  type RoutingDelivery,
  type RoutingEngine,
  type RoutingTeam,
} from '../routing/routing-engine';
import { ORToolsRoutingEngine } from '../routing/ortools-engine';
import { transitionShipment } from '../shipments/transition.service';
import { notify } from '../notifications/notification.service';

export function getRoutingEngine(): RoutingEngine {
  return env().ROUTING_PROVIDER === 'ortools' ? new ORToolsRoutingEngine() : new HeuristicRoutingEngine();
}

type TeamMeta = { team: RoutingTeam; row: typeof deliveryTeams.$inferSelect; vehicleName: string; driverName: string; hubId: string };

async function loadTeams(tx: Tx, date: string): Promise<{ teams: TeamMeta[]; warnings: string[] }> {
  const rows = await tx
    .select({ t: deliveryTeams, v: vehicles, d: drivers, shift: driverShifts })
    .from(deliveryTeams)
    .innerJoin(vehicles, eq(vehicles.id, deliveryTeams.vehicleId))
    .innerJoin(drivers, eq(drivers.id, deliveryTeams.driverId))
    .leftJoin(driverShifts, and(eq(driverShifts.driverId, deliveryTeams.driverId), eq(driverShifts.date, date)))
    .where(and(eq(deliveryTeams.date, date), eq(deliveryTeams.active, true)))
    .orderBy(asc(deliveryTeams.name));
  const [hub] = await tx.select().from(hubs).where(eq(hubs.active, true)).limit(1);
  if (!hub) throw new AppError('INTERNAL_ERROR', '활성 거점이 없습니다.');
  const warnings: string[] = [];
  const teams: TeamMeta[] = [];
  for (const r of rows) {
    if (!r.v.active) {
      warnings.push(`${r.t.name}: 차량 비활성(고장 등) — 배차 제외`);
      continue;
    }
    if (!r.d.active || !r.shift) {
      warnings.push(`${r.t.name}: 기사 근무 없음(결근 등) — 배차 제외`);
      continue;
    }
    teams.push({
      row: r.t,
      vehicleName: r.v.name,
      driverName: r.d.name,
      hubId: hub.id,
      team: {
        key: r.t.id,
        depot: { lat: hub.lat, lng: hub.lng },
        shiftStartMin: hhmmToMinutes(r.shift.startTime),
        shiftEndMin: Math.min(hhmmToMinutes(r.shift.endTime), hhmmToMinutes(r.shift.startTime) + r.d.maxWorkMinutes),
        workers: 1 + (r.t.assistantDriverId ? 1 : 0) + (r.t.installerDriverId ? 1 : 0),
        vehicle: { maxCapacityUnits: r.v.maxCapacityUnits, maxWeightKg: r.v.maxWeightKg, vehicleClass: r.v.vehicleType },
      },
    });
  }
  return { teams, warnings };
}

type StopKind = 'DELIVERY' | 'PICKUP';
/** routing 입력 + 저장에 필요한 부가 정보 (배송/회수 공용). routing id 는 shipmentId (활성 stop 은 shipment 당 1개) */
export type PlanItem = RoutingDelivery & { bookingId: string | null; kind: StopKind; returnPickupId: string | null; date: string };

async function serviceMinutesFor(tx: Tx, s: typeof shipments.$inferSelect, kind: StopKind): Promise<number> {
  const items = await tx
    .select({ qty: shipmentItems.quantity, p: products })
    .from(shipmentItems)
    .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
    .innerJoin(products, eq(products.id, merchantProducts.productId))
    .where(eq(shipmentItems.shipmentId, s.id));
  const r = await getSetting('routing', tx);
  const site = s.siteConditions;
  // 회수는 설치 작업이 없다 (해체가 필요한 경우는 현장 예외로 처리)
  const install = kind === 'DELIVERY' && Boolean(site?.installationRequested || s.requiresInstallation);
  return estimateServiceMinutes({
    baseStopMinutes: r.baseStopMinutes,
    stairsMinutesPerFloor: r.stairsMinutesPerFloor,
    handlingMinutes: items.reduce((a, i) => a + i.p.handlingMinutes * i.qty, 0),
    installMinutes: items.reduce((a, i) => a + i.p.installMinutes * i.qty, 0),
    installationRequested: install,
    floor: site?.floor ?? 1,
    noLift: site ? !site.hasElevator || !site.elevatorUsable || site.stairsWork : false,
  });
}

/**
 * 반품 회수 stop → routing 입력.
 * 적재: 회수 물품도 차량 적재 합계에 포함한다 (배송으로 비운 공간을 재사용한다고 가정하지 않는 보수적 계산).
 */
async function buildPickup(tx: Tx, shipmentId: string): Promise<PlanItem> {
  const [row] = await tx
    .select({ s: shipments, a: addresses, p: returnPickups })
    .from(returnPickups)
    .innerJoin(shipments, eq(shipments.id, returnPickups.shipmentId))
    .innerJoin(addresses, eq(addresses.id, shipments.addressId))
    .where(and(eq(returnPickups.shipmentId, shipmentId), eq(returnPickups.status, 'SCHEDULED')));
  if (!row) throw new AppError('CONFLICT', '예정된 회수 일정이 없는 반품 건입니다.');
  if (row.a.lat === null || row.a.lng === null) throw new AppError('CONFLICT', '회수지 좌표가 없습니다.');
  return {
    id: row.s.id,
    bookingId: null,
    kind: 'PICKUP',
    returnPickupId: row.p.id,
    date: row.p.pickupDate,
    location: { lat: row.a.lat, lng: row.a.lng },
    windowStartMin: hhmmToMinutes(row.p.windowStart),
    windowEndMin: hhmmToMinutes(row.p.windowEnd),
    serviceMin: await serviceMinutesFor(tx, row.s, 'PICKUP'),
    capacityUnits: row.p.units,
    weightKg: row.s.totalWeightKg,
    requiredWorkers: row.s.requiredWorkers,
    minVehicleClass: row.s.maxVehicleClass,
  };
}

async function buildStop(tx: Tx, shipmentId: string, kind: StopKind): Promise<PlanItem> {
  return kind === 'PICKUP' ? buildPickup(tx, shipmentId) : buildDelivery(tx, shipmentId);
}

/** shipment + 확정 예약 → routing 입력 */
async function buildDelivery(tx: Tx, shipmentId: string): Promise<PlanItem> {
  const [row] = await tx
    .select({ s: shipments, a: addresses, b: bookings })
    .from(shipments)
    .innerJoin(addresses, eq(addresses.id, shipments.addressId))
    .innerJoin(bookings, and(eq(bookings.shipmentId, shipments.id), eq(bookings.status, 'CONFIRMED')))
    .where(eq(shipments.id, shipmentId));
  if (!row) throw new AppError('CONFLICT', '확정 예약 또는 주소가 없는 배송 건입니다.');
  if (row.a.lat === null || row.a.lng === null) throw new AppError('CONFLICT', '배송지 좌표가 없습니다.');
  const service = await serviceMinutesFor(tx, row.s, 'DELIVERY');
  return {
    id: row.s.id,
    bookingId: row.b.id,
    kind: 'DELIVERY',
    returnPickupId: null,
    date: row.b.deliveryDate,
    location: { lat: row.a.lat, lng: row.a.lng },
    windowStartMin: hhmmToMinutes(row.b.windowStart),
    windowEndMin: hhmmToMinutes(row.b.windowEnd),
    serviceMin: service,
    capacityUnits: row.s.totalCapacityUnits,
    weightKg: row.s.totalWeightKg,
    requiredWorkers: row.s.requiredWorkers,
    minVehicleClass: row.s.maxVehicleClass,
  };
}

async function buildMatrix(tx: Tx, points: GeoPoint[]): Promise<MatrixLookup> {
  const uniq = new Map<string, GeoPoint>();
  for (const p of points) uniq.set(MatrixLookup.key(p), p);
  const list = [...uniq.values()];
  const r = await getSetting('routing', tx);
  const matrix = await getMapProvider().travelMatrix(list, { avgSpeedKmh: r.avgUrbanSpeedKmh, detourFactor: r.detourFactor });
  return new MatrixLookup(list, matrix);
}

const ACTIVE_STOP: Array<(typeof routeStops.$inferSelect)['status']> = ['PENDING', 'ARRIVED', 'INSTALLING'];

/**
 * 자동 배차 (mode='plan'): 기존 배정은 모두 유지하고 미배차 건만 삽입.
 * 재계획 (mode='replan'): 출발한 route 와 locked stop 은 유지, 나머지 PLANNED stop 은 재배치.
 * 결과는 "자동 추천" 이며 운영자가 수동으로 조정할 수 있다 (H6).
 */
export async function planRoutes(actor: Actor, date: string, mode: 'plan' | 'replan') {
  const db = getDb();
  return db.transaction(async (tx) => {
    // 같은 날짜에 대한 동시 배차 실행 방지
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'dispatch:' + date}))`);
    const { teams, warnings } = await loadTeams(tx, date);
    const existingRoutes = await tx.select().from(routes).where(and(eq(routes.date, date), notInArray(routes.status, ['CANCELLED'])));
    const existingStops = existingRoutes.length
      ? await tx
          .select()
          .from(routeStops)
          .where(and(inArray(routeStops.routeId, existingRoutes.map((r) => r.id)), inArray(routeStops.status, ACTIVE_STOP)))
          .orderBy(asc(routeStops.sequence))
      : [];
    const assignedIds = new Set(existingStops.map((s) => s.shipmentId));

    // 미배차 대상: 해당 날짜 확정 예약 + 거점 보관 완료(BOOKED)
    const cands = await tx
      .select({ shipmentId: bookings.shipmentId, status: shipments.status, code: shipments.code })
      .from(bookings)
      .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
      .where(and(eq(bookings.deliveryDate, date), eq(bookings.status, 'CONFIRMED')));
    const notReady = cands.filter((c) => !['BOOKED', 'ALLOCATED'].includes(c.status) && !assignedIds.has(c.shipmentId));
    const toAdd: PlanItem[] = [];
    for (const c of cands.filter((c) => c.status === 'BOOKED' && !assignedIds.has(c.shipmentId))) toAdd.push(await buildDelivery(tx, c.shipmentId));
    // 반품 회수: 해당 날짜에 예정된 회수 일정도 같은 route 에 넣는다
    const pickupCands = await tx
      .select({ shipmentId: returnPickups.shipmentId, code: shipments.code })
      .from(returnPickups)
      .innerJoin(shipments, eq(shipments.id, returnPickups.shipmentId))
      .where(and(eq(returnPickups.pickupDate, date), eq(returnPickups.status, 'SCHEDULED'), eq(shipments.status, 'RETURN_REQUESTED')));
    for (const p of pickupCands.filter((p) => !assignedIds.has(p.shipmentId))) toAdd.push(await buildPickup(tx, p.shipmentId));

    const deliveryById = new Map<string, PlanItem>();
    for (const d of toAdd) deliveryById.set(d.id, d);
    const existingInput: ExistingRouteInput[] = [];
    const lockedFlags = new Map<string, boolean>();
    for (const t of teams) {
      const route = existingRoutes.find((r) => r.teamId === t.team.key);
      const stops = route ? existingStops.filter((s) => s.routeId === route.id) : [];
      const ds: Array<RoutingDelivery & { locked: boolean }> = [];
      for (const st of stops) {
        const d = await buildStop(tx, st.shipmentId, st.kind);
        deliveryById.set(d.id, d);
        lockedFlags.set(d.id, st.locked);
        ds.push({ ...d, locked: mode === 'plan' ? true : st.locked });
      }
      existingInput.push({ team: { ...t.team, frozen: route ? route.status !== 'PLANNED' : false }, stops: ds });
    }
    // 근무 불가 팀의 계획 route 에 있던 배송은 다른 팀에 재삽입 시도
    const orphans: PlanItem[] = [];
    for (const r of existingRoutes.filter((r) => r.status === 'PLANNED' && !teams.some((t) => t.team.key === r.teamId))) {
      for (const st of existingStops.filter((s) => s.routeId === r.id)) {
        const d = await buildStop(tx, st.shipmentId, st.kind);
        deliveryById.set(d.id, d);
        orphans.push(d);
      }
    }
    const matrix = await buildMatrix(tx, [teams[0]?.team.depot ?? { lat: 0, lng: 0 }, ...[...deliveryById.values()].map((d) => d.location)]);
    const engine = getRoutingEngine();
    const result = engine.replan(existingInput, { add: [...toAdd, ...orphans] }, matrix);
    if (result.meta?.fallbackReason) warnings.push(`OR-Tools 실패 → 휴리스틱으로 계획 (${result.meta.fallbackReason})`);
    const usedEngine = result.meta?.engine ?? engine.name;

    // ---------------- persist
    const placed = new Set<string>();
    // 근무 불가(결근/차량 고장)로 팀이 빠진 기존 route 처리
    for (const r of existingRoutes.filter((r) => !teams.some((t) => t.team.key === r.teamId))) {
      if (r.status === 'PLANNED') {
        await tx.delete(routeStops).where(and(eq(routeStops.routeId, r.id), eq(routeStops.status, 'PENDING')));
        await tx.delete(routes).where(eq(routes.id, r.id));
        warnings.push(`근무 불가 팀의 계획 route 해체 → 재배치 대상`);
      } else existingStops.filter((s) => s.routeId === r.id).forEach((s) => placed.add(s.shipmentId));
    }
    for (const t of teams) {
      const planned = result.routes.find((r) => r.teamKey === t.team.key);
      let route = existingRoutes.find((r) => r.teamId === t.team.key);
      if (route && route.status !== 'PLANNED') {
        planned?.stops.forEach((s) => placed.add(s.deliveryId));
        continue; // 출발한 route 는 건드리지 않음
      }
      if (route) await tx.delete(routeStops).where(and(eq(routeStops.routeId, route.id), eq(routeStops.status, 'PENDING')));
      if (!planned || planned.stops.length === 0) {
        if (route) await tx.delete(routes).where(eq(routes.id, route.id));
        continue;
      }
      if (!route) {
        [route] = await tx
          .insert(routes)
          .values({ date, teamId: t.team.key, vehicleId: t.row.vehicleId, driverId: t.row.driverId, hubId: t.hubId, engine: usedEngine })
          .returning();
      }
      await tx
        .update(routes)
        .set({
          plannedStartAt: seoulDateTime(date, minutesToHhmm(planned.startMin)),
          plannedEndAt: seoulDateTime(date, minutesToHhmm(planned.endMin)),
          plannedDistanceKm: planned.totalKm,
          plannedDurationMin: planned.endMin - planned.startMin,
          engine: usedEngine,
        })
        .where(eq(routes.id, route!.id));
      let seq = 1;
      for (const st of planned.stops) {
        const d = deliveryById.get(st.deliveryId)!;
        await tx.insert(routeStops).values({
          routeId: route!.id,
          shipmentId: d.id,
          bookingId: d.bookingId,
          kind: d.kind,
          returnPickupId: d.returnPickupId,
          sequence: seq++,
          locked: lockedFlags.get(d.id) ?? false,
          plannedArrivalAt: seoulDateTime(date, minutesToHhmm(st.arrivalMin)),
          plannedDepartureAt: seoulDateTime(date, minutesToHhmm(st.departureMin)),
          serviceMinutes: d.serviceMin,
          legDistanceKm: st.legKm,
          legDurationMin: st.legMin,
        });
        placed.add(d.id);
      }
    }
    const newlyAllocated: string[] = [];
    let pickupsPlaced = 0;
    for (const d of toAdd) {
      if (d.kind === 'PICKUP') {
        if (placed.has(d.id)) pickupsPlaced++;
        continue; // 회수 건은 배송 상태(ALLOCATED)로 바꾸지 않는다
      }
      if (placed.has(d.id)) {
        await transitionShipment(tx, d.id, 'ALLOCATED', SYSTEM_ACTOR, { reason: `자동 배차(${mode})` });
        newlyAllocated.push(d.id);
      }
    }
    // replan 에서 빠진 기존 배정 → 미배차로 되돌림
    for (const id of assignedIds) {
      if (!placed.has(id)) {
        const [s] = await tx.select({ status: shipments.status }).from(shipments).where(eq(shipments.id, id));
        if (s?.status === 'ALLOCATED') await transitionShipment(tx, id, 'BOOKED', SYSTEM_ACTOR, { reason: '재계획으로 배차 해제' });
      }
    }
    for (const id of newlyAllocated) {
      const [st] = await tx.select().from(routeStops).where(and(eq(routeStops.shipmentId, id), eq(routeStops.status, 'PENDING')));
      await notify(tx, 'DRIVER_ASSIGNED', { shipmentId: id, vars: { eta: st?.plannedArrivalAt ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(st.plannedArrivalAt) : null } });
    }
    const unassigned = result.unassigned.map((u) => {
      const pickup = pickupCands.find((p) => p.shipmentId === u.deliveryId);
      return { ...u, kind: (pickup ? 'PICKUP' : 'DELIVERY') as StopKind, code: cands.find((c) => c.shipmentId === u.deliveryId)?.code ?? pickup?.code ?? u.deliveryId };
    });
    await audit(tx, actor, `dispatch.${mode}`, 'dispatch', date, { allocated: newlyAllocated.length, pickups: pickupsPlaced, unassigned: unassigned.length, warnings });
    return {
      date,
      mode,
      engine: usedEngine,
      allocated: newlyAllocated.length,
      pickups: pickupsPlaced,
      routes: result.routes.length,
      unassigned,
      notReady: notReady.map((n) => ({ shipmentId: n.shipmentId, code: n.code, status: n.status, reason: '거점 미입고/미검수 (입고 전 예약)' })),
      warnings,
    };
  });
}

/** route 의 계획 시간 재계산 (수동 배정/해제/순서 변경 후) */
export async function recomputeRouteTimings(tx: Tx, routeId: string): Promise<{ violations: string[] }> {
  const [route] = await tx.select().from(routes).where(eq(routes.id, routeId));
  if (!route) throw notFound('route');
  const stops = await tx
    .select()
    .from(routeStops)
    .where(and(eq(routeStops.routeId, routeId), inArray(routeStops.status, ACTIVE_STOP)))
    .orderBy(asc(routeStops.sequence));
  if (!stops.length) {
    if (route.status === 'PLANNED') await tx.delete(routes).where(eq(routes.id, routeId));
    return { violations: [] };
  }
  const { teams } = await loadTeams(tx, route.date);
  const team = teams.find((t) => t.team.key === route.teamId);
  if (!team) return { violations: ['팀 근무 정보 없음'] };
  const ds = [];
  for (const st of stops) ds.push(await buildStop(tx, st.shipmentId, st.kind));
  const matrix = await buildMatrix(tx, [team.team.depot, ...ds.map((d) => d.location)]);
  const sim = simulateRoute(team.team, ds, matrix);
  for (let i = 0; i < stops.length; i++) {
    const p = sim.stops[i]!;
    await tx
      .update(routeStops)
      .set({
        sequence: i + 1,
        plannedArrivalAt: seoulDateTime(route.date, minutesToHhmm(p.arrivalMin)),
        plannedDepartureAt: seoulDateTime(route.date, minutesToHhmm(p.departureMin)),
        legDistanceKm: p.legKm,
        legDurationMin: p.legMin,
        serviceMinutes: ds[i]!.serviceMin,
      })
      .where(eq(routeStops.id, stops[i]!.id));
  }
  const startMin = sim.stops[0]!.arrivalMin - sim.stops[0]!.legMin - sim.stops[0]!.waitMin;
  await tx
    .update(routes)
    .set({
      plannedDistanceKm: sim.totalKm,
      plannedStartAt: seoulDateTime(route.date, minutesToHhmm(startMin)),
      plannedEndAt: seoulDateTime(route.date, minutesToHhmm(sim.endMin)),
      plannedDurationMin: sim.endMin - startMin,
    })
    .where(eq(routes.id, routeId));
  return { violations: sim.violations };
}

/**
 * 수동 배차: 지정 팀 route 의 가장 저렴한 가능 위치에 삽입.
 * 가능한 위치가 없으면 위반 사항을 반환하고, force=true 일 때만 경고와 함께 맨 끝에 추가한다.
 */
export async function assignShipmentToTeam(actor: Actor, shipmentId: string, teamId: string, force = false) {
  return getDb().transaction((tx) => assignInTx(tx, actor, shipmentId, teamId, force));
}

/** 수동 배정 본체 (트랜잭션 내부). transferStop 에서도 재사용해 해제+재배정을 원자적으로 처리한다 */
async function assignInTx(tx: Tx, actor: Actor, shipmentId: string, teamId: string, force: boolean) {
  {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId)).for('update');
    if (!s) throw notFound('배송 건');
    // 반품 요청 상태 + 예정된 회수 일정 → 회수 stop 으로 배정
    const isPickup = s.status === 'RETURN_REQUESTED';
    if (!isPickup && s.status !== 'BOOKED') throw new AppError('CONFLICT', `배차 가능한 상태가 아닙니다 (${s.status}). 거점 보관 + 예약 확정 건만 배차할 수 있습니다.`);
    const [active] = await tx
      .select({ id: routeStops.id })
      .from(routeStops)
      .where(and(eq(routeStops.shipmentId, shipmentId), inArray(routeStops.status, ACTIVE_STOP)));
    if (active) throw new AppError('CONFLICT', '이미 배차된 건입니다.');
    const [team] = await tx.select().from(deliveryTeams).where(eq(deliveryTeams.id, teamId));
    if (!team) throw notFound('배송팀');
    const d = isPickup ? await buildPickup(tx, shipmentId) : await buildDelivery(tx, shipmentId);
    if (d.date !== team.date) throw new AppError('CONFLICT', `${isPickup ? '회수일' : '예약일'}(${d.date})과 팀 근무일(${team.date})이 다릅니다.`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'dispatch:' + team.date}))`);
    const { teams } = await loadTeams(tx, team.date);
    const meta = teams.find((t) => t.team.key === teamId);
    if (!meta) throw new AppError('CONFLICT', '해당 팀은 오늘 근무/차량 정보가 없어 배차할 수 없습니다.');
    let [route] = await tx.select().from(routes).where(eq(routes.teamId, teamId));
    if (route && ['COMPLETED', 'CANCELLED'].includes(route.status)) throw new AppError('CONFLICT', '종료된 route 에는 배정할 수 없습니다.');
    const stops = route
      ? await tx
          .select()
          .from(routeStops)
          .where(and(eq(routeStops.routeId, route.id), inArray(routeStops.status, ACTIVE_STOP)))
          .orderBy(asc(routeStops.sequence))
      : [];
    const ds = [];
    for (const st of stops) ds.push(await buildStop(tx, st.shipmentId, st.kind));
    const matrix = await buildMatrix(tx, [meta.team.depot, d.location, ...ds.map((x) => x.location)]);
    const baseline = simulateRoute(meta.team, ds, matrix);
    // 출발한 route 는 이미 진행 중인 stop 앞에는 삽입하지 않음
    const minPos = route && route.status === 'IN_PROGRESS' ? stops.filter((x) => x.status !== 'PENDING').length : 0;
    let best: { pos: number; cost: number } | null = null;
    let lastViolations: string[] = [];
    for (let pos = minPos; pos <= ds.length; pos++) {
      const sim = simulateRoute(meta.team, [...ds.slice(0, pos), d, ...ds.slice(pos)], matrix);
      if (!sim.feasible) {
        lastViolations = sim.violations;
        continue;
      }
      const cost = sim.totalDriveMin - baseline.totalDriveMin;
      if (!best || cost < best.cost) best = { pos, cost };
    }
    if (!best && !force) throw new AppError('CONFLICT', '제약조건 때문에 이 팀에 배정할 수 없습니다.', { violations: lastViolations });
    const pos = best?.pos ?? ds.length;
    if (!route) {
      [route] = await tx.insert(routes).values({ date: team.date, teamId, vehicleId: team.vehicleId, driverId: team.driverId, hubId: meta.hubId, engine: 'manual' }).returning();
    }
    // 삽입 위치 이후 sequence 밀기
    for (const st of stops.slice(pos)) await tx.update(routeStops).set({ sequence: st.sequence + 1 }).where(eq(routeStops.id, st.id));
    const seq = pos < stops.length ? stops[pos]!.sequence : (stops.at(-1)?.sequence ?? 0) + 1;
    await tx.insert(routeStops).values({
      routeId: route!.id,
      shipmentId,
      bookingId: d.bookingId,
      kind: d.kind,
      returnPickupId: d.returnPickupId,
      sequence: seq,
      locked: true, // 수동 배정은 replan 시 고정
      feasibilityWarning: best ? null : `강제 배정: ${lastViolations.join(', ')}`,
    });
    if (!isPickup) await transitionShipment(tx, shipmentId, 'ALLOCATED', actor, { reason: `수동 배차 → ${team.name}`, metadata: { forced: !best } });
    const { violations } = await recomputeRouteTimings(tx, route!.id);
    await audit(tx, actor, 'dispatch.assign', 'route', route!.id, { shipmentId, teamId, kind: d.kind, forced: !best });
    if (!isPickup) await notify(tx, 'DRIVER_ASSIGNED', { shipmentId });
    return { routeId: route!.id, forced: !best, violations };
  }
}

/**
 * 드래그앤드롭: 배정된 대기 stop 을 다른 팀으로 옮긴다.
 * 기존 stop 해제 + 새 팀 배정을 한 트랜잭션에서 처리하므로, 새 팀에 넣을 수 없으면 원래 배정이 그대로 유지된다.
 */
export async function transferStop(actor: Actor, stopId: string, teamId: string, force = false) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, stopId)).for('update');
    if (!st) throw notFound('stop');
    if (st.status !== 'PENDING') throw new AppError('CONFLICT', '대기 중인 stop 만 다른 팀으로 옮길 수 있습니다.');
    const [route] = await tx.select().from(routes).where(eq(routes.id, st.routeId));
    if (route!.teamId === teamId) return { routeId: route!.id, forced: false, violations: [] as string[], unchanged: true };
    if (st.kind === 'DELIVERY') {
      const [s] = await tx.select().from(shipments).where(eq(shipments.id, st.shipmentId));
      if (s?.status !== 'ALLOCATED') throw new AppError('CONFLICT', '이미 출발한 배송은 옮길 수 없습니다.');
    }
    await tx.delete(routeStops).where(eq(routeStops.id, st.id));
    if (st.kind === 'DELIVERY') await transitionShipment(tx, st.shipmentId, 'BOOKED', actor, { reason: '드래그앤드롭 팀 변경 (해제)' });
    await recomputeRouteTimings(tx, route!.id);
    const r = await assignInTx(tx, actor, st.shipmentId, teamId, force);
    await audit(tx, actor, 'dispatch.transfer', 'route_stop', st.id, { shipmentId: st.shipmentId, fromRouteId: route!.id, toTeamId: teamId, forced: r.forced });
    return { ...r, unchanged: false };
  });
}

/** 드래그앤드롭: 같은 route 안에서 대기 stop 을 원하는 위치(0-based)로 이동. 진행/완료 stop 앞으로는 이동 불가 */
export async function reorderStop(actor: Actor, stopId: string, toIndex: number) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, stopId)).for('update');
    if (!st || st.status !== 'PENDING') throw new AppError('CONFLICT', '대기 중인 stop 만 순서를 바꿀 수 있습니다.');
    const stops = await tx
      .select()
      .from(routeStops)
      .where(and(eq(routeStops.routeId, st.routeId), inArray(routeStops.status, ACTIVE_STOP)))
      .orderBy(asc(routeStops.sequence));
    const minIndex = stops.filter((x) => x.status !== 'PENDING').length;
    const target = Math.max(minIndex, Math.min(toIndex, stops.length - 1));
    const order = stops.filter((x) => x.id !== st.id);
    order.splice(target, 0, st);
    const base = stops[0]?.sequence ?? 1;
    for (let i = 0; i < order.length; i++) {
      if (order[i]!.sequence !== base + i) await tx.update(routeStops).set({ sequence: base + i }).where(eq(routeStops.id, order[i]!.id));
    }
    const r = await recomputeRouteTimings(tx, st.routeId);
    await audit(tx, actor, 'dispatch.reorder_stop', 'route_stop', stopId, { toIndex: target });
    return r;
  });
}

export async function unassignStop(actor: Actor, stopId: string) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, stopId)).for('update');
    if (!st) throw notFound('stop');
    if (st.status !== 'PENDING') throw new AppError('CONFLICT', '진행 중이거나 완료된 stop 은 해제할 수 없습니다.');
    const [route] = await tx.select().from(routes).where(eq(routes.id, st.routeId));
    if (st.kind === 'DELIVERY') {
      const [s] = await tx.select().from(shipments).where(eq(shipments.id, st.shipmentId));
      if (s?.status !== 'ALLOCATED') throw new AppError('CONFLICT', '이미 출발한 배송은 해제할 수 없습니다.');
    }
    await tx.delete(routeStops).where(eq(routeStops.id, st.id));
    if (st.kind === 'DELIVERY') await transitionShipment(tx, st.shipmentId, 'BOOKED', actor, { reason: '수동 배차 해제' });
    await recomputeRouteTimings(tx, route!.id);
    await audit(tx, actor, 'dispatch.unassign', 'route_stop', st.id, { shipmentId: st.shipmentId });
    return { ok: true };
  });
}

export async function setStopLocked(actor: Actor, stopId: string, locked: boolean) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.update(routeStops).set({ locked }).where(eq(routeStops.id, stopId)).returning();
    if (!st) throw notFound('stop');
    await audit(tx, actor, locked ? 'dispatch.lock_stop' : 'dispatch.unlock_stop', 'route_stop', stopId);
    return st;
  });
}

export async function moveStop(actor: Actor, stopId: string, direction: 'up' | 'down') {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(routeStops).where(eq(routeStops.id, stopId)).for('update');
    if (!st || st.status !== 'PENDING') throw new AppError('CONFLICT', '대기 중인 stop 만 순서를 바꿀 수 있습니다.');
    const stops = await tx
      .select()
      .from(routeStops)
      .where(and(eq(routeStops.routeId, st.routeId), inArray(routeStops.status, ACTIVE_STOP)))
      .orderBy(asc(routeStops.sequence));
    const i = stops.findIndex((x) => x.id === st.id);
    const j = direction === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= stops.length || stops[j]!.status !== 'PENDING') return { violations: [] };
    await tx.update(routeStops).set({ sequence: stops[j]!.sequence }).where(eq(routeStops.id, stops[i]!.id));
    await tx.update(routeStops).set({ sequence: stops[i]!.sequence }).where(eq(routeStops.id, stops[j]!.id));
    const r = await recomputeRouteTimings(tx, st.routeId);
    await audit(tx, actor, 'dispatch.move_stop', 'route_stop', stopId, { direction });
    return r;
  });
}

/** 배차 보드 데이터 */
export async function getDispatchBoard(date: string) {
  const db = getDb();
  const unassignedRows = await db
    .select({ b: bookings, s: shipments, district: addresses.district })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .where(and(eq(bookings.deliveryDate, date), eq(bookings.status, 'CONFIRMED'), inArray(shipments.status, ['BOOKED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED', 'ARRIVED_AT_HUB', 'INSPECTION_PENDING', 'INSPECTED_OK', 'STORED', 'BOOKING_AVAILABLE'])))
    .orderBy(asc(bookings.windowStart));
  const teamRows = await db
    .select({ t: deliveryTeams, v: vehicles, d: drivers, shift: driverShifts })
    .from(deliveryTeams)
    .innerJoin(vehicles, eq(vehicles.id, deliveryTeams.vehicleId))
    .innerJoin(drivers, eq(drivers.id, deliveryTeams.driverId))
    .leftJoin(driverShifts, and(eq(driverShifts.driverId, deliveryTeams.driverId), eq(driverShifts.date, date)))
    .where(eq(deliveryTeams.date, date))
    .orderBy(asc(deliveryTeams.name));
  const routeRows = await db.select().from(routes).where(eq(routes.date, date));
  const stopRows = routeRows.length
    ? await db
        .select({
          st: routeStops,
          code: shipments.code,
          sStatus: shipments.status,
          units: shipments.totalCapacityUnits,
          workers: shipments.requiredWorkers,
          district: addresses.district,
          ws: bookings.windowStart,
          we: bookings.windowEnd,
          pws: returnPickups.windowStart,
          pwe: returnPickups.windowEnd,
          pUnits: returnPickups.units,
        })
        .from(routeStops)
        .innerJoin(shipments, eq(shipments.id, routeStops.shipmentId))
        .leftJoin(addresses, eq(addresses.id, shipments.addressId))
        .leftJoin(bookings, eq(bookings.id, routeStops.bookingId))
        .leftJoin(returnPickups, eq(returnPickups.id, routeStops.returnPickupId))
        .where(and(inArray(routeStops.routeId, routeRows.map((r) => r.id)), notInArray(routeStops.status, ['REMOVED'])))
        .orderBy(asc(routeStops.sequence))
    : [];
  const helperIds = teamRows.flatMap((t) => [t.t.assistantDriverId, t.t.installerDriverId]).filter((x): x is string => Boolean(x));
  const helpers = helperIds.length ? await db.select({ id: drivers.id, name: drivers.name }).from(drivers).where(inArray(drivers.id, helperIds)) : [];
  return {
    date,
    unassigned: unassignedRows.map((r) => ({
      shipmentId: r.s.id,
      code: r.s.code,
      status: r.s.status,
      ready: r.s.status === 'BOOKED',
      district: r.district,
      zone: r.b.zone,
      window: `${r.b.windowStart}-${r.b.windowEnd}`,
      units: r.s.totalCapacityUnits,
      weightKg: r.s.totalWeightKg,
      workers: r.s.requiredWorkers,
      install: r.s.requiresInstallation,
      provisional: r.b.provisional,
    })),
    teams: teamRows.map((t) => {
      const route = routeRows.find((r) => r.teamId === t.t.id) ?? null;
      const stops = route ? stopRows.filter((s) => s.st.routeId === route.id) : [];
      return {
        teamId: t.t.id,
        name: t.t.name,
        driverName: t.d.name,
        helpers: [t.t.assistantDriverId, t.t.installerDriverId].filter(Boolean).map((id) => helpers.find((h) => h.id === id)?.name ?? '-'),
        workers: 1 + (t.t.assistantDriverId ? 1 : 0) + (t.t.installerDriverId ? 1 : 0),
        vehicleName: t.v.name,
        vehicleActive: t.v.active,
        maxUnits: t.v.maxCapacityUnits,
        maxWeightKg: t.v.maxWeightKg,
        shift: t.shift ? `${t.shift.startTime}-${t.shift.endTime}` : null,
        usedUnits: stops.filter((s) => s.st.status !== 'FAILED').reduce((a, s) => a + (s.pUnits ?? s.units), 0),
        route: route
          ? {
              id: route.id,
              status: route.status,
              distanceKm: route.plannedDistanceKm,
              plannedStartAt: route.plannedStartAt,
              plannedEndAt: route.plannedEndAt,
              stops: stops.map((s) => ({
                id: s.st.id,
                sequence: s.st.sequence,
                shipmentId: s.st.shipmentId,
                code: s.code,
                kind: s.st.kind,
                status: s.st.status,
                shipmentStatus: s.sStatus,
                locked: s.st.locked,
                plannedArrivalAt: s.st.plannedArrivalAt,
                actualArrivalAt: s.st.actualArrivalAt,
                window: s.ws ? `${s.ws}-${s.we}` : s.pws ? `${s.pws}-${s.pwe}` : '-',
                district: s.district,
                units: s.pUnits ?? s.units,
                workers: s.workers,
                warning: s.st.feasibilityWarning,
              })),
            }
          : null,
      };
    }),
  };
}
