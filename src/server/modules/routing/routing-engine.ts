import type { GeoPoint, TravelMatrix } from '../maps/map-provider';

/**
 * 지역 공동배송 경로 계획 (ADR-003).
 * MVP: Greedy insertion heuristic. 과도한 최적화를 피하고, 운영자가 결과를 이해·수정할 수 있게 한다.
 * 시간 단위: 당일 00:00(서울) 기준 분(minute).
 */
export type VehicleClass = 'VAN' | 'TRUCK_1T' | 'TRUCK_2_5T';
const CLASS_RANK: Record<VehicleClass, number> = { VAN: 1, TRUCK_1T: 2, TRUCK_2_5T: 3 };

export type RoutingDelivery = {
  id: string; // shipmentId
  location: GeoPoint;
  windowStartMin: number;
  windowEndMin: number;
  serviceMin: number;
  capacityUnits: number;
  weightKg: number;
  requiredWorkers: number;
  minVehicleClass: VehicleClass;
  /** DELIVERY(기본): 거점에서 싣고 나가 내림 / PICKUP: 현장에서 싣고 거점으로 가져옴 (귀로 집하) */
  kind?: 'DELIVERY' | 'PICKUP';
};

export type RoutingTeam = {
  key: string; // teamId
  depot: GeoPoint;
  shiftStartMin: number;
  shiftEndMin: number;
  workers: number;
  vehicle: { maxCapacityUnits: number; maxWeightKg: number; vehicleClass: VehicleClass };
  /** 이미 출발(IN_PROGRESS)한 route — 자동 재배치 대상에서 제외 */
  frozen?: boolean;
  /** 운영자가 고정한 stop (순서 유지). replan 시 이동하지 않음 */
  fixedStops?: RoutingDelivery[];
};

export type PlannedStop = { deliveryId: string; arrivalMin: number; departureMin: number; waitMin: number; legKm: number; legMin: number; fixed: boolean };
export type PlannedRoute = { teamKey: string; stops: PlannedStop[]; totalKm: number; emptyKm: number; totalDriveMin: number; startMin: number; endMin: number; usedUnits: number; usedWeightKg: number };
export type Unassigned = { deliveryId: string; reasons: string[] };
export type PlanResult = { routes: PlannedRoute[]; unassigned: Unassigned[] };

export type ExistingRouteInput = { team: RoutingTeam; stops: Array<RoutingDelivery & { locked: boolean }> };
export type ReplanChanges = { add?: RoutingDelivery[]; remove?: string[] };

export interface RoutingEngine {
  readonly name: string;
  plan(deliveries: RoutingDelivery[], teams: RoutingTeam[], matrix: MatrixLookup): PlanResult;
  replan(existing: ExistingRouteInput[], changes: ReplanChanges, matrix: MatrixLookup): PlanResult;
}

/** 좌표 → matrix index 조회기 */
export class MatrixLookup {
  private index = new Map<string, number>();
  constructor(
    points: GeoPoint[],
    private readonly matrix: TravelMatrix,
  ) {
    points.forEach((p, i) => this.index.set(MatrixLookup.key(p), i));
  }
  static key(p: GeoPoint): string {
    return `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  }
  private idx(p: GeoPoint): number {
    const i = this.index.get(MatrixLookup.key(p));
    if (i === undefined) throw new Error('matrix 에 없는 좌표입니다: ' + MatrixLookup.key(p));
    return i;
  }
  minutes(a: GeoPoint, b: GeoPoint): number {
    return this.matrix.min[this.idx(a)]![this.idx(b)]!;
  }
  km(a: GeoPoint, b: GeoPoint): number {
    return this.matrix.km[this.idx(a)]![this.idx(b)]!;
  }
}

export type Simulation = {
  feasible: boolean;
  violations: string[];
  stops: PlannedStop[];
  totalKm: number;
  /** 적재량 0 상태로 달린 거리 (공차 km) */
  emptyKm: number;
  /** 운행 중 최대 적재 단위 */
  peakUnits: number;
  totalDriveMin: number;
  endMin: number;
};

const isPickup = (d: RoutingDelivery) => d.kind === 'PICKUP';

/** 정적 제약: 인원, 차량 등급, 적재 capacity, 중량 */
export function staticViolations(team: RoutingTeam, d: RoutingDelivery): string[] {
  const v: string[] = [];
  if (team.workers < d.requiredWorkers) v.push(`필요 인원 ${d.requiredWorkers}명 > 팀 인원 ${team.workers}명`);
  if (CLASS_RANK[team.vehicle.vehicleClass] < CLASS_RANK[d.minVehicleClass]) v.push(`차량 등급 부족 (${d.minVehicleClass} 필요)`);
  if (d.capacityUnits > team.vehicle.maxCapacityUnits) v.push(`상품 capacity ${d.capacityUnits} > 차량 최대 ${team.vehicle.maxCapacityUnits}`);
  if (d.weightKg > team.vehicle.maxWeightKg) v.push(`상품 중량 ${d.weightKg}kg > 차량 최대 ${team.vehicle.maxWeightKg}kg`);
  return v;
}

/**
 * route 시뮬레이션: 거점 출발 → 순서대로 방문 → 거점 복귀.
 * - 시간창: 도착 시각이 window_end 이하여야 함. 일찍 도착하면 window_start 까지 대기.
 * - 적재: 거점에서 배송 물품을 모두 싣고 출발(재상차 없음). 배송 stop 에서 내리고, 귀로 집하 stop 에서 싣는다.
 *   모든 구간에서 적재 단위/중량이 차량 한도 이하여야 한다 → 배송으로 비운 공간에 집하 물품을 싣는 순서가 자연스럽게 선택된다.
 * - 공차 km: 적재 0 상태로 달린 구간 거리 (배송을 마친 뒤 빈 차로 복귀하는 거리 등).
 * - 기사 근무시간: 거점 복귀 시각 ≤ shift 종료.
 */
export function simulateRoute(team: RoutingTeam, seq: RoutingDelivery[], m: MatrixLookup): Simulation {
  const violations: string[] = [];
  let loadUnits = seq.filter((d) => !isPickup(d)).reduce((s, d) => s + d.capacityUnits, 0);
  let loadKg = seq.filter((d) => !isPickup(d)).reduce((s, d) => s + d.weightKg, 0);
  let peakUnits = loadUnits;
  let peakKg = loadKg;
  for (const d of seq) {
    if (isPickup(d)) {
      loadUnits += d.capacityUnits;
      loadKg += d.weightKg;
    } else {
      loadUnits -= d.capacityUnits;
      loadKg -= d.weightKg;
    }
    peakUnits = Math.max(peakUnits, loadUnits);
    peakKg = Math.max(peakKg, loadKg);
  }
  if (peakUnits > team.vehicle.maxCapacityUnits) violations.push(`적재 capacity 초과 (${peakUnits}/${team.vehicle.maxCapacityUnits})`);
  if (peakKg > team.vehicle.maxWeightKg) violations.push(`중량 초과 (${Math.round(peakKg)}/${team.vehicle.maxWeightKg}kg)`);
  for (const d of seq) violations.push(...staticViolations(team, d).filter((x) => !x.startsWith('상품')));
  // 구간별 적재량 (공차 km 계산용): 출발 시 배송 물품 전량
  let legLoad = seq.filter((d) => !isPickup(d)).reduce((s, d) => s + d.capacityUnits, 0);
  let emptyKm = 0;

  // 첫 stop 의 시간창 시작에 맞춰 출발 (불필요한 대기 최소화)
  let t = team.shiftStartMin;
  if (seq.length > 0) {
    const firstTravel = m.minutes(team.depot, seq[0]!.location);
    t = Math.max(team.shiftStartMin, seq[0]!.windowStartMin - firstTravel);
  }
  let prev = team.depot;
  let totalKm = 0;
  let totalDrive = 0;
  const stops: PlannedStop[] = [];
  for (const d of seq) {
    const legMin = m.minutes(prev, d.location);
    const legKm = m.km(prev, d.location);
    t += legMin;
    totalKm += legKm;
    totalDrive += legMin;
    if (legLoad === 0) emptyKm += legKm;
    legLoad += isPickup(d) ? d.capacityUnits : -d.capacityUnits;
    if (t > d.windowEndMin) violations.push(`시간창 위반: ${d.id} 도착 ${fmt(t)} > ${fmt(d.windowEndMin)}`);
    const wait = Math.max(0, d.windowStartMin - t);
    const arrival = t + wait;
    t = arrival + d.serviceMin;
    stops.push({ deliveryId: d.id, arrivalMin: arrival, departureMin: t, waitMin: wait, legKm, legMin, fixed: false });
    prev = d.location;
  }
  const backMin = seq.length ? m.minutes(prev, team.depot) : 0;
  const backKm = seq.length ? m.km(prev, team.depot) : 0;
  t += backMin;
  totalKm += backKm;
  totalDrive += backMin;
  if (seq.length && legLoad === 0) emptyKm += backKm;
  if (seq.length && t > team.shiftEndMin) violations.push(`기사 근무시간 초과 (복귀 ${fmt(t)} > ${fmt(team.shiftEndMin)})`);
  return { feasible: violations.length === 0, violations, stops, totalKm: +totalKm.toFixed(2), emptyKm: +emptyKm.toFixed(2), peakUnits, totalDriveMin: totalDrive, endMin: t };
}

function fmt(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;
}

export class HeuristicRoutingEngine implements RoutingEngine {
  readonly name = 'heuristic';

  plan(deliveries: RoutingDelivery[], teams: RoutingTeam[], m: MatrixLookup): PlanResult {
    const working = teams.map((team) => ({ team, seq: [...(team.fixedStops ?? [])], fixedIds: new Set((team.fixedStops ?? []).map((s) => s.id)) }));
    const unassigned: Unassigned[] = [];

    // 배송 먼저 → 귀로 집하. 각각 시간창 시작 → 큰 물품 우선 (결정적 결과를 위해 id 로 tie-break)
    const sorted = [...deliveries].sort(
      (a, b) => Number(isPickup(a)) - Number(isPickup(b)) || a.windowStartMin - b.windowStartMin || b.capacityUnits - a.capacityUnits || a.id.localeCompare(b.id),
    );

    for (const d of sorted) {
      let best: { w: (typeof working)[number]; pos: number; cost: number } | null = null;
      const reasons = new Set<string>();
      for (const w of working) {
        if (w.team.frozen) {
          reasons.add('출발한 route 는 자동 재배치 대상이 아님');
          continue;
        }
        const sv = staticViolations(w.team, d);
        if (sv.length) {
          sv.forEach((r) => reasons.add(r));
          continue;
        }
        // 귀로 집하는 이미 배송하러 나가는 차량에만 결합한다 (집하만을 위한 빈 차 왕복은 만들지 않음)
        if (isPickup(d) && !w.seq.some((x) => !isPickup(x))) {
          reasons.add('귀로 집하를 결합할 배송 차량 없음');
          continue;
        }
        const baseSim = simulateRoute(w.team, w.seq, m);
        for (let pos = 0; pos <= w.seq.length; pos++) {
          const candidate = [...w.seq.slice(0, pos), d, ...w.seq.slice(pos)];
          const sim = simulateRoute(w.team, candidate, m);
          if (!sim.feasible) {
            sim.violations.forEach((r) => reasons.add(r.replace(/: .*/, '').replace(/\s*\(.*\)$/, '')));
            continue;
          }
          const cost = sim.totalDriveMin - baseSim.totalDriveMin;
          if (!best || cost < best.cost) best = { w, pos, cost };
        }
      }
      if (best) best.w.seq.splice(best.pos, 0, d);
      else unassigned.push({ deliveryId: d.id, reasons: reasons.size ? [...reasons] : ['가용 팀 없음'] });
    }

    const routes: PlannedRoute[] = working
      .filter((w) => w.seq.length > 0)
      .map((w) => {
        const sim = simulateRoute(w.team, w.seq, m);
        return {
          teamKey: w.team.key,
          stops: sim.stops.map((s) => ({ ...s, fixed: w.fixedIds.has(s.deliveryId) })),
          totalKm: sim.totalKm,
          emptyKm: sim.emptyKm,
          totalDriveMin: sim.totalDriveMin,
          startMin: sim.stops.length ? sim.stops[0]!.arrivalMin - sim.stops[0]!.legMin - sim.stops[0]!.waitMin : w.team.shiftStartMin,
          endMin: sim.endMin,
          usedUnits: sim.peakUnits,
          usedWeightKg: w.seq.reduce((s, x) => s + x.weightKg, 0),
        };
      });
    return { routes, unassigned };
  }

  /**
   * 재계획: 출발한 route(frozen)와 운영자가 고정한(locked) stop 은 유지하고,
   * 나머지 stop + 신규 배송만 다시 삽입한다.
   */
  replan(existing: ExistingRouteInput[], changes: ReplanChanges, m: MatrixLookup): PlanResult {
    const removed = new Set(changes.remove ?? []);
    const teams: RoutingTeam[] = [];
    const pool: RoutingDelivery[] = [];
    const frozenRoutes: PlannedRoute[] = [];
    for (const r of existing) {
      const keep = r.stops.filter((s) => !removed.has(s.id));
      if (r.team.frozen) {
        const sim = simulateRoute(r.team, keep, m);
        frozenRoutes.push({
          teamKey: r.team.key,
          stops: sim.stops.map((s) => ({ ...s, fixed: true })),
          totalKm: sim.totalKm,
          emptyKm: sim.emptyKm,
          totalDriveMin: sim.totalDriveMin,
          startMin: r.team.shiftStartMin,
          endMin: sim.endMin,
          usedUnits: sim.peakUnits,
          usedWeightKg: keep.reduce((s, x) => s + x.weightKg, 0),
        });
        teams.push({ ...r.team, fixedStops: [] });
        continue;
      }
      teams.push({ ...r.team, fixedStops: keep.filter((s) => s.locked) });
      pool.push(...keep.filter((s) => !s.locked));
    }
    pool.push(...(changes.add ?? []).filter((d) => !removed.has(d.id)));
    const result = this.plan(pool, teams, m);
    return { routes: [...frozenRoutes, ...result.routes.filter((r) => !frozenRoutes.some((f) => f.teamKey === r.teamKey))], unassigned: result.unassigned };
  }
}

/** 배송 1건의 현장 작업시간(분) 추정 — 모든 계수는 가정값(SettingsShape.routing) */
export function estimateServiceMinutes(args: {
  baseStopMinutes: number;
  stairsMinutesPerFloor: number;
  handlingMinutes: number;
  installMinutes: number;
  installationRequested: boolean;
  floor: number;
  noLift: boolean;
}): number {
  let m = args.baseStopMinutes + args.handlingMinutes;
  if (args.noLift) m += Math.max(0, args.floor - 1) * args.stairsMinutesPerFloor;
  if (args.installationRequested) m += args.installMinutes;
  return Math.round(m);
}
