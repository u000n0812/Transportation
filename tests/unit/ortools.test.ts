import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MatrixLookup, simulateRoute, type RoutingDelivery, type RoutingTeam } from '@/server/modules/routing/routing-engine';
import { ORToolsRoutingEngine } from '@/server/modules/routing/ortools-engine';
import { mockTravelMatrix, type GeoPoint } from '@/server/modules/maps/map-provider';

const depot: GeoPoint = { lat: 35.1525, lng: 128.9915 };
const pts: GeoPoint[] = [depot, { lat: 35.163, lng: 129.163 }, { lat: 35.145, lng: 129.113 }, { lat: 35.205, lng: 129.083 }, { lat: 35.104, lng: 128.974 }, { lat: 35.18, lng: 129.07 }];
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

const hasOrTools = spawnSync('python3', ['-c', 'import ortools']).status === 0;

describe('ORToolsRoutingEngine — fallback (python 불필요)', () => {
  it('worker 실패 시 heuristic 으로 계획하고 사유를 남긴다', () => {
    const engine = new ORToolsRoutingEngine(() => ({ ok: false, error: 'boom' }));
    const r = engine.plan([delivery('a', 1, 9, 12)], [team('A')], matrix);
    expect(r.meta).toMatchObject({ engine: 'heuristic', fallbackReason: 'boom' });
    expect(r.routes[0]!.stops.map((s) => s.deliveryId)).toEqual(['a']);
  });
  it('worker 결과가 시간창을 어기면 검증 단계에서 거부하고 fallback 한다', () => {
    // 일부러 역순(늦은 창 → 이른 창) 결과를 돌려주는 가짜 worker
    const engine = new ORToolsRoutingEngine(() => ({ ok: true, routes: [{ vehicle: 0, nodes: [1, 0] }], dropped: [] }));
    const r = engine.plan([delivery('early', 1, 9, 10), delivery('late', 2, 16, 18)], [team('A')], matrix);
    expect(r.meta?.fallbackReason).toContain('검증 실패');
    expect(r.routes[0]!.stops.map((s) => s.deliveryId)).toEqual(['early', 'late']);
  });
});

describe.skipIf(!hasOrTools)('ORToolsRoutingEngine — 실제 OR-Tools worker', () => {
  const engine = new ORToolsRoutingEngine();
  it('모든 배송을 시간창/적재/근무시간을 지키며 배정한다', () => {
    const ds = [delivery('a', 1, 9, 12), delivery('b', 2, 9, 12), delivery('c', 3, 12, 15), delivery('d', 4, 15, 18), delivery('e', 5, 12, 15)];
    const teams = [team('A'), team('B')];
    const r = engine.plan(ds, teams, matrix);
    expect(r.meta?.engine).toBe('ortools');
    expect(r.unassigned).toEqual([]);
    expect(r.routes.flatMap((x) => x.stops.map((s) => s.deliveryId)).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    for (const route of r.routes) {
      const t = teams.find((x) => x.key === route.teamKey)!;
      const seq = route.stops.map((s) => ds.find((d) => d.id === s.deliveryId)!);
      expect(simulateRoute(t, seq, matrix).feasible).toBe(true);
    }
  });
  it('차량 등급/인원이 맞지 않는 팀에는 배정하지 않고, 아무 팀도 안 되면 사유와 함께 미배정', () => {
    const van = team('VAN', { workers: 1, vehicle: { maxCapacityUnits: 6, maxWeightKg: 300, vehicleClass: 'VAN' } });
    const big = delivery('sofa', 1, 9, 12, { minVehicleClass: 'TRUCK_1T', requiredWorkers: 2 });
    const r1 = engine.plan([big], [van, team('T')], matrix);
    expect(r1.routes.map((x) => x.teamKey)).toEqual(['T']);
    const r2 = engine.plan([big], [van], matrix);
    expect(r2.unassigned[0]!.deliveryId).toBe('sofa');
    expect(r2.unassigned[0]!.reasons.join()).toContain('차량 등급');
  });
  it('고정 stop 은 원래 팀에서 순서를 유지한다 (replan)', () => {
    const f1 = delivery('f1', 3, 9, 18);
    const f2 = delivery('f2', 4, 9, 18);
    const r = engine.replan(
      [
        { team: team('A'), stops: [{ ...f1, locked: true }, { ...f2, locked: true }] },
        { team: team('B'), stops: [] },
      ],
      { add: [delivery('n1', 1, 9, 12), delivery('n2', 2, 12, 15)] },
      matrix,
    );
    const a = r.routes.find((x) => x.teamKey === 'A')!;
    const ids = a.stops.map((s) => s.deliveryId);
    expect(ids.indexOf('f1')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('f1')).toBeLessThan(ids.indexOf('f2'));
    expect(a.stops.filter((s) => s.fixed).map((s) => s.deliveryId)).toEqual(['f1', 'f2']);
  });
  it('출발한(frozen) route 는 건드리지 않는다', () => {
    const r = engine.replan([{ team: team('A', { frozen: true }), stops: [{ ...delivery('x', 1, 9, 12), locked: false }] }, { team: team('B'), stops: [] }], { add: [delivery('y', 2, 9, 12)] }, matrix);
    expect(r.routes.find((x) => x.teamKey === 'A')!.stops.map((s) => s.deliveryId)).toEqual(['x']);
    expect(r.routes.find((x) => x.teamKey === 'B')!.stops.map((s) => s.deliveryId)).toEqual(['y']);
  });
});
