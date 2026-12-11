#!/usr/bin/env python3
"""
BigSlot OR-Tools VRPTW worker (ADR-003).

stdin  : JSON problem (see src/server/modules/routing/ortools-engine.ts `OrToolsProblem`)
stdout : JSON {"ok": true, "routes": [{"vehicle": i, "nodes": [delivery_index, ...]}], "dropped": [delivery_index, ...]}
         or {"ok": false, "error": "..."}

- 노드 0..V-1 은 차량별 depot, V.. 는 배송.
- 제약: 시간창, 서비스시간, 근무시간(shift), 적재 단위, 중량, 차량 허용 목록, 고정 stop 의 팀/순서.
- 목적함수: 총 주행시간(분). 배치 불가 배송은 penalty 를 주고 drop.
외부 네트워크/DB 에 접근하지 않는 순수 계산 프로세스다.
"""
import json
import sys


def main() -> None:
    try:
        from ortools.constraint_solver import pywrapcp, routing_enums_pb2
    except Exception as e:  # pragma: no cover - 설치 안 된 환경
        print(json.dumps({"ok": False, "error": f"ortools import failed: {e}"}))
        return

    p = json.load(sys.stdin)
    vehicles = p["vehicles"]
    deliveries = p["deliveries"]
    travel = p["travelMin"]  # (V+D) x (V+D) 분, 정수
    V, D = len(vehicles), len(deliveries)
    if V == 0 or D == 0:
        print(json.dumps({"ok": True, "routes": [], "dropped": list(range(D))}))
        return
    n = V + D
    starts = list(range(V))
    manager = pywrapcp.RoutingIndexManager(n, V, starts, starts)
    routing = pywrapcp.RoutingModel(manager)

    service = [0] * V + [int(d["serviceMin"]) for d in deliveries]

    def time_cb(i, j):
        a, b = manager.IndexToNode(i), manager.IndexToNode(j)
        return int(travel[a][b]) + service[a]

    time_idx = routing.RegisterTransitCallback(time_cb)

    def travel_cb(i, j):
        return int(travel[manager.IndexToNode(i)][manager.IndexToNode(j)])

    travel_idx = routing.RegisterTransitCallback(travel_cb)
    routing.SetArcCostEvaluatorOfAllVehicles(travel_idx)

    horizon = 24 * 60 * 2
    routing.AddDimension(time_idx, horizon, horizon, False, "Time")
    tdim = routing.GetDimensionOrDie("Time")

    units = [0] * V + [int(d["capacityUnits"]) for d in deliveries]
    weight = [0] * V + [int(round(d["weightKg"])) for d in deliveries]
    u_idx = routing.RegisterUnaryTransitCallback(lambda i: units[manager.IndexToNode(i)])
    w_idx = routing.RegisterUnaryTransitCallback(lambda i: weight[manager.IndexToNode(i)])
    routing.AddDimensionWithVehicleCapacity(u_idx, 0, [int(v["maxCapacityUnits"]) for v in vehicles], True, "Units")
    routing.AddDimensionWithVehicleCapacity(w_idx, 0, [int(v["maxWeightKg"]) for v in vehicles], True, "Weight")

    for vi, v in enumerate(vehicles):
        s, e = routing.Start(vi), routing.End(vi)
        tdim.CumulVar(s).SetRange(int(v["shiftStartMin"]), int(v["shiftEndMin"]))
        tdim.CumulVar(e).SetRange(int(v["shiftStartMin"]), int(v["shiftEndMin"]))
        routing.AddVariableMinimizedByFinalizer(tdim.CumulVar(s))
        routing.AddVariableMaximizedByFinalizer(tdim.CumulVar(s))

    penalty = int(p.get("dropPenalty", 100000))
    for di, d in enumerate(deliveries):
        idx = manager.NodeToIndex(V + di)
        tdim.CumulVar(idx).SetRange(int(d["windowStartMin"]), int(d["windowEndMin"]))
        allowed = [int(x) for x in d["allowedVehicles"]]
        if d.get("fixedVehicle") is not None:
            allowed = [int(d["fixedVehicle"])]
            routing.VehicleVar(idx).SetValues([-1] + allowed)
        else:
            routing.VehicleVar(idx).SetValues([-1] + allowed)
        # 고정 stop 은 drop 불가에 가깝게 큰 penalty
        routing.AddDisjunction([idx], penalty * (100 if d.get("fixedVehicle") is not None else 1))

    # 고정 stop 순서 유지: 같은 차량의 연속 고정 stop 간 시간 순서 제약
    solver = routing.solver()
    for chain in p.get("fixedChains", []):
        for a, b in zip(chain, chain[1:]):
            ia, ib = manager.NodeToIndex(V + a), manager.NodeToIndex(V + b)
            solver.Add(tdim.CumulVar(ia) + service[V + a] <= tdim.CumulVar(ib))

    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    params.time_limit.FromMilliseconds(int(p.get("timeLimitMs", 2000)))

    sol = routing.SolveWithParameters(params)
    if sol is None:
        print(json.dumps({"ok": False, "error": "no solution"}))
        return

    routes, visited = [], set()
    for vi in range(V):
        idx = routing.Start(vi)
        nodes = []
        while not routing.IsEnd(idx):
            node = manager.IndexToNode(idx)
            if node >= V:
                nodes.append(node - V)
                visited.add(node - V)
            idx = sol.Value(routing.NextVar(idx))
        routes.append({"vehicle": vi, "nodes": nodes})
    dropped = [i for i in range(D) if i not in visited]
    print(json.dumps({"ok": True, "routes": routes, "dropped": dropped, "objective": sol.ObjectiveValue()}))


if __name__ == "__main__":
    main()
