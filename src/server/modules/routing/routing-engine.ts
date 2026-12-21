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
export type PlannedRoute = { teamKey: string; stops: PlannedStop[]; totalKm: number; totalDriveMin: number; startMin: number; endMin: number; usedUnits: number; usedWeightKg: number };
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

export type Simulation = { feasible: boolean; violations: string[]; stops: PlannedStop[]; totalKm: number; totalDriveMin: number; endMin: number };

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
 * - capacity/중량: MVP 는 1일 1회 상차(재상차 없음) 가정.
 * - 기사 근무시간: 거점 복귀 시각 ≤ shift 종료.
 */
export function simulateRoute(team: RoutingTeam, seq: RoutingDelivery[], m: MatrixLookup): Simulation {
  const violations: string[] = [];
  const units = seq.reduce((s, d) => s + d.capacityUnits, 0);
  const weight = seq.reduce((s, d) => s + d.weightKg, 0);
  if (units > team.vehicle.maxCapacityUnits) violations.push(`적재 capacity 초과 (${units}/${team.vehicle.maxCapacityUnits})`);
  if (weight > team.vehicle.maxWeightKg) violations.push(`중량 초과 (${Math.round(weight)}/${team.vehicle.maxWeightKg}kg)`);
  for (const d of seq) violations.push(...staticViolations(team, d).filter((x) => !x.startsWith('상품')));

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
  if (seq.length && t > team.shiftEndMin) violations.push(`기사 근무시간 초과 (복귀 ${fmt(t)} > ${fmt(team.shiftEndMin)})`);
  return { feasible: violations.length === 0, violations, stops, totalKm: +totalKm.toFixed(2), totalDriveMin: totalDrive, endMin: t };
}

function fmt(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;
}

export class HeuristicRoutingEngine implements RoutingEngine {
  readonly name = 'heuristic';

  plan(deliveries: RoutingDelivery[], teams: RoutingTeam[], m: MatrixLookup): PlanResult {
    const working = teams.map((team) => ({ team, seq: [...(team.fixedStops ?? [])], fixedIds: new Set((team.fixedStops ?? []).map((s) => s.id)) }));
    const unassigned: Unassigned[] = [];

    // 시간창 시작 → 큰 물품 우선 정렬 (결정적 결과를 위해 id 로 tie-break)
    const sorted = [...deliveries].sort((a, b) => a.windowStartMin - b.windowStartMin || b.capacityUnits - a.capacityUnits || a.id.localeCompare(b.id));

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
          totalDriveMin: sim.totalDriveMin,
          startMin: sim.stops.length ? sim.stops[0]!.arrivalMin - sim.stops[0]!.legMin - sim.stops[0]!.waitMin : w.team.shiftStartMin,
          endMin: sim.endMin,
          usedUnits: w.seq.reduce((s, x) => s + x.capacityUnits, 0),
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
          totalDriveMin: sim.totalDriveMin,
          startMin: r.team.shiftStartMin,
          endMin: sim.endMin,
          usedUnits: keep.reduce((s, x) => s + x.capacityUnits, 0),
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

/**
 * OR-Tools adapter 자리표시자 (ADR-003).
 * 물량 증가 시 별도 Python optimization worker(OR-Tools VRPTW)로 분리하고,
 * 이 adapter 가 job queue 를 통해 요청/결과를 주고받는 구조를 상정한다.
 */
export class ORToolsRoutingEngine implements RoutingEngine {
  readonly name = 'ortools';
  plan(): PlanResult {
    throw new Error('ORToolsRoutingEngine 은 MVP 에서 미구현입니다 (ROUTING_PROVIDER=heuristic 사용). docs/architecture.md 참고');
  }
  replan(): PlanResult {
    throw new Error('ORToolsRoutingEngine 은 MVP 에서 미구현입니다.');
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
