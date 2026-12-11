import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import {
  HeuristicRoutingEngine,
  simulateRoute,
  staticViolations,
  type MatrixLookup,
  type PlannedRoute,
  type PlanResult,
  type RoutingDelivery,
  type RoutingTeam,
  type Unassigned,
} from './routing-engine';

/** workers/ortools/solve.py 입력 */
export type OrToolsProblem = {
  vehicles: Array<{ shiftStartMin: number; shiftEndMin: number; maxCapacityUnits: number; maxWeightKg: number }>;
  deliveries: Array<{
    serviceMin: number;
    capacityUnits: number;
    weightKg: number;
    windowStartMin: number;
    windowEndMin: number;
    allowedVehicles: number[];
    fixedVehicle: number | null;
  }>;
  /** (V+D)x(V+D) 이동시간(분, 올림 정수). 0..V-1 = 차량별 depot */
  travelMin: number[][];
  fixedChains: number[][];
  timeLimitMs: number;
};
type OrToolsSolution = { ok: true; routes: Array<{ vehicle: number; nodes: number[] }>; dropped: number[] } | { ok: false; error: string };

export type OrToolsRunner = (problem: OrToolsProblem) => OrToolsSolution;

/** 기본 runner: python 프로세스를 동기 실행 (시간 제한 + 여유 3초) */
export const pythonRunner: OrToolsRunner = (problem) => {
  const script = path.join(process.cwd(), 'workers', 'ortools', 'solve.py');
  const r = spawnSync(env().ORTOOLS_PYTHON, [script], {
    input: JSON.stringify(problem),
    encoding: 'utf8',
    timeout: problem.timeLimitMs + 3000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) return { ok: false, error: `spawn: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, error: `exit ${r.status}: ${(r.stderr ?? '').slice(0, 300)}` };
  try {
    return JSON.parse(r.stdout) as OrToolsSolution;
  } catch {
    return { ok: false, error: 'invalid worker output' };
  }
};

/**
 * OR-Tools VRPTW 기반 경로 엔진 (ADR-003).
 * - Python worker(workers/ortools/solve.py)에 문제를 넘기고 팀별 방문 순서만 받는다.
 * - 받은 순서는 TS 의 simulateRoute 로 다시 검증한다 (엔진 간 계산 기준을 하나로 유지).
 * - worker 실패/타임아웃/검증 실패 시 HeuristicRoutingEngine 결과로 fallback 하고 사유를 meta 에 남긴다.
 * replan(고정 stop / 출발 route 유지)은 상위 클래스 로직을 그대로 쓰고 plan 만 교체한다.
 */
export class ORToolsRoutingEngine extends HeuristicRoutingEngine {
  override readonly name: string = 'ortools';
  constructor(private readonly runner: OrToolsRunner = pythonRunner) {
    super();
  }

  override plan(deliveries: RoutingDelivery[], teams: RoutingTeam[], m: MatrixLookup): PlanResult {
    const started = Date.now();
    const fallback = (reason: string): PlanResult => {
      logger.warn('ortools fallback to heuristic', { reason });
      const r = super.plan(deliveries, teams, m);
      return { ...r, meta: { engine: 'heuristic', fallbackReason: reason, solveMs: Date.now() - started } };
    };

    const active = teams.filter((t) => !t.frozen);
    const fixedOwner = new Map<string, number>();
    const all: RoutingDelivery[] = [];
    const chains: number[][] = [];
    active.forEach((t, vi) => {
      const chain: number[] = [];
      for (const f of t.fixedStops ?? []) {
        fixedOwner.set(f.id, vi);
        chain.push(all.length);
        all.push(f);
      }
      if (chain.length > 1) chains.push(chain);
    });
    for (const d of deliveries) if (!fixedOwner.has(d.id)) all.push(d);
    if (all.length === 0) return { routes: [], unassigned: [], meta: { engine: this.name, solveMs: 0 } };
    if (active.length === 0) return fallback('가용 팀 없음');

    const points = [...active.map((t) => t.depot), ...all.map((d) => d.location)];
    let travel: number[][];
    try {
      travel = points.map((a) => points.map((b) => Math.ceil(m.minutes(a, b))));
    } catch (e) {
      return fallback(`matrix: ${String(e)}`);
    }
    const problem: OrToolsProblem = {
      vehicles: active.map((t) => ({ shiftStartMin: t.shiftStartMin, shiftEndMin: t.shiftEndMin, maxCapacityUnits: t.vehicle.maxCapacityUnits, maxWeightKg: Math.floor(t.vehicle.maxWeightKg) })),
      deliveries: all.map((d) => ({
        serviceMin: Math.ceil(d.serviceMin),
        capacityUnits: d.capacityUnits,
        weightKg: Math.ceil(d.weightKg),
        windowStartMin: d.windowStartMin,
        windowEndMin: d.windowEndMin,
        allowedVehicles: active.map((t, i) => (staticViolations(t, d).length === 0 ? i : -1)).filter((i) => i >= 0),
        fixedVehicle: fixedOwner.get(d.id) ?? null,
      })),
      travelMin: travel,
      fixedChains: chains,
      timeLimitMs: env().ORTOOLS_TIME_LIMIT_MS,
    };

    const sol = this.runner(problem);
    if (!sol.ok) return fallback(sol.error);

    const routes: PlannedRoute[] = [];
    for (const r of sol.routes) {
      const team = active[r.vehicle];
      if (!team || r.nodes.length === 0) continue;
      const seq = r.nodes.map((i) => all[i]!);
      const sim = simulateRoute(team, seq, m);
      if (!sim.feasible) return fallback(`검증 실패(${team.key}): ${sim.violations[0]}`);
      routes.push({
        teamKey: team.key,
        stops: sim.stops.map((s) => ({ ...s, fixed: fixedOwner.has(s.deliveryId) })),
        totalKm: sim.totalKm,
        totalDriveMin: sim.totalDriveMin,
        startMin: sim.stops[0]!.arrivalMin - sim.stops[0]!.legMin - sim.stops[0]!.waitMin,
        endMin: sim.endMin,
        usedUnits: seq.reduce((s, x) => s + x.capacityUnits, 0),
        usedWeightKg: seq.reduce((s, x) => s + x.weightKg, 0),
      });
    }
    const unassigned: Unassigned[] = sol.dropped.map((i) => {
      const d = all[i]!;
      const reasons = new Set<string>();
      if (problem.deliveries[i]!.allowedVehicles.length === 0) active.forEach((t) => staticViolations(t, d).forEach((x) => reasons.add(x)));
      if (fixedOwner.has(d.id)) reasons.add('고정 stop 을 기존 팀에서 유지할 수 없음');
      if (reasons.size === 0) reasons.add('시간창/적재/근무시간 제약으로 배치 불가');
      return { deliveryId: d.id, reasons: [...reasons] };
    });
    return { routes, unassigned, meta: { engine: this.name, solveMs: Date.now() - started } };
  }
}
