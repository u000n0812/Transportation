import { describe, expect, it } from 'vitest';
import { HeuristicRoutingEngine, MatrixLookup, simulateRoute, staticViolations, type RoutingDelivery, type RoutingTeam } from '@/server/modules/routing/routing-engine';
import { mockTravelMatrix, type GeoPoint } from '@/server/modules/maps/map-provider';

const depot: GeoPoint = { lat: 35.1525, lng: 128.9915 };
const pts: GeoPoint[] = [depot, { lat: 35.163, lng: 129.163 }, { lat: 35.145, lng: 129.113 }, { lat: 35.205, lng: 129.083 }, { lat: 35.104, lng: 128.974 }];
const matrix = new MatrixLookup(pts, mockTravelMatrix(pts, { avgSpeedKmh: 22, detourFactor: 1.35 }));
const H = (h: number) => h * 60;

const delivery = (id: string, p: number, ws: number, we: number, extra: Partial<RoutingDelivery> = {}): RoutingDelivery => ({
  id,
  location: pts[p]!,
  windowStartMin: H(ws),
  windowEndMin: H(we),
  serviceMin: 20,
  capacityUnits: 2,
  weightKg: 40,
  requiredWorkers: 1,
  minVehicleClass: 'TRUCK_1T',
  ...extra,
});
const team = (key: string, extra: Partial<RoutingTeam> = {}): RoutingTeam => ({
  key,
  depot,
  shiftStartMin: H(8),
  shiftEndMin: H(18),
  workers: 2,
  vehicle: { maxCapacityUnits: 16, maxWeightKg: 1000, vehicleClass: 'TRUCK_1T' },
  ...extra,
});

describe('routing feasibility', () => {
  it('정적 제약: 인원/차량 등급/적재/중량', () => {
    const t = team('A', { workers: 1, vehicle: { maxCapacityUnits: 4, maxWeightKg: 50, vehicleClass: 'VAN' } });
    const v = staticViolations(t, delivery('x', 1, 9, 12, { requiredWorkers: 2, capacityUnits: 6, weightKg: 80 }));
    expect(v.length).toBe(4);
  });
  it('시간창을 넘기면 infeasible', () => {
    const sim = simulateRoute(team('A'), [delivery('late', 1, 8, 8.1)], matrix);
    expect(sim.feasible).toBe(false);
    expect(sim.violations.join()).toContain('시간창');
  });
  it('근무시간 초과 시 infeasible', () => {
    const sim = simulateRoute(team('A', { shiftEndMin: H(10) }), [delivery('d', 1, 9, 12, { serviceMin: 120 })], matrix);
    expect(sim.feasible).toBe(false);
  });
  it('적재 capacity 누적 초과 감지', () => {
    const sim = simulateRoute(team('A', { vehicle: { maxCapacityUnits: 3, maxWeightKg: 1000, vehicleClass: 'TRUCK_1T' } }), [delivery('a', 1, 9, 12), delivery('b', 2, 9, 12)], matrix);
    expect(sim.violations.join()).toContain('capacity');
  });
});

describe('HeuristicRoutingEngine', () => {
  const engine = new HeuristicRoutingEngine();
  it('모든 배송을 feasible 하게 배정하고 시간창을 지킨다', () => {
    const ds = [delivery('a', 1, 9, 12), delivery('b', 2, 9, 12), delivery('c', 3, 12, 15), delivery('d', 4, 15, 18)];
    const r = engine.plan(ds, [team('A'), team('B')], matrix);
    expect(r.unassigned).toEqual([]);
    const assigned = r.routes.flatMap((x) => x.stops.map((s) => s.deliveryId)).sort();
    expect(assigned).toEqual(['a', 'b', 'c', 'd']);
    for (const route of r.routes)
      for (const s of route.stops) {
        const d = ds.find((x) => x.id === s.deliveryId)!;
        expect(s.arrivalMin).toBeLessThanOrEqual(d.windowEndMin);
        expect(s.arrivalMin).toBeGreaterThanOrEqual(d.windowStartMin);
      }
  });
  it('배정 불가 건은 사유와 함께 unassigned', () => {
    const r = engine.plan([delivery('big', 1, 9, 12, { requiredWorkers: 3 })], [team('A')], matrix);
    expect(r.unassigned[0]!.deliveryId).toBe('big');
    expect(r.unassigned[0]!.reasons.join()).toContain('인원');
  });
  it('결정적 결과 (같은 입력 → 같은 출력)', () => {
    const ds = [delivery('a', 1, 9, 12), delivery('b', 2, 9, 12), delivery('c', 3, 12, 15)];
    expect(JSON.stringify(engine.plan(ds, [team('A'), team('B')], matrix))).toBe(JSON.stringify(engine.plan(ds, [team('A'), team('B')], matrix)));
  });
  it('replan: 출발한 route 와 고정 stop 은 유지된다', () => {
    const a = delivery('a', 1, 9, 12);
    const b = delivery('b', 2, 9, 12);
    const c = delivery('c', 3, 12, 15);
    const r = engine.replan(
      [
        { team: team('A', { frozen: true }), stops: [{ ...a, locked: true }] },
        { team: team('B'), stops: [{ ...b, locked: true }, { ...c, locked: false }] },
      ],
      { add: [delivery('n', 4, 15, 18)] },
      matrix,
    );
    const routeA = r.routes.find((x) => x.teamKey === 'A')!;
    expect(routeA.stops.map((s) => s.deliveryId)).toEqual(['a']);
    const routeB = r.routes.find((x) => x.teamKey === 'B')!;
    expect(routeB.stops.find((s) => s.deliveryId === 'b')!.fixed).toBe(true);
    expect(r.routes.flatMap((x) => x.stops.map((s) => s.deliveryId)).sort()).toEqual(['a', 'b', 'c', 'n']);
  });
});
