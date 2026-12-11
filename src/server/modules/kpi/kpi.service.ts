import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { addDays, seoulDate } from '../../lib/clock';
import { getSetting } from '../settings/settings.service';
import type { SettingsShape } from '../../config/defaults';

type Num = number | null;
const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const ratio = (a: number, b: number): Num => (b > 0 ? a / b : null);

/**
 * 단위경제성 계산 (순수 함수). 모든 비용 변수는 SystemSetting.unit_economics (SAMPLE).
 *   order_revenue = 고객 결제(배송+예약+설치+추가작업+보관) + 판매사 보조금 + 판매사 수수료
 *   variable_cost = 기사/보조 인건비 + 차량 + 유류 + 통행료 (route 배분) + 창고 취급 + 보관 + PG 수수료 + 알림 + 클레임 기대비용
 */
export function unitEconomics(
  args: {
    orders: number;
    customerPaidKrw: number;
    merchantSubsidyKrw: number;
    merchantFeeKrw: number;
    routes: number;
    helperRoutes: number;
    routeKm: number;
    storageUnitDays: number;
  },
  ue: SettingsShape['unit_economics'],
) {
  const revenue = args.customerPaidKrw + args.merchantSubsidyKrw + args.merchantFeeKrw;
  const routeCost =
    args.routes * (ue.driverLaborKrwPerHour * ue.routeWorkHours + ue.vehicleKrwPerDay + ue.tollKrwPerRoute) +
    args.helperRoutes * ue.helperLaborKrwPerHour * ue.routeWorkHours +
    args.routeKm * ue.fuelKrwPerKm;
  const perOrderCost =
    args.orders * (ue.warehouseHandlingKrwPerOrder + ue.notificationKrwPerOrder + ue.claimExpectedCostKrwPerOrder) + args.storageUnitDays * ue.storageKrwPerUnitDay + args.customerPaidKrw * ue.pgFeeRate;
  const variable = Math.round(routeCost + perOrderCost);
  return {
    revenueKrw: Math.round(revenue),
    variableCostKrw: variable,
    contributionMarginKrw: Math.round(revenue - variable),
    revenuePerOrderKrw: args.orders ? Math.round(revenue / args.orders) : 0,
    variableCostPerOrderKrw: args.orders ? Math.round(variable / args.orders) : 0,
    contributionMarginPerOrderKrw: args.orders ? Math.round((revenue - variable) / args.orders) : 0,
    routeCostKrw: Math.round(routeCost),
    revenuePerRouteKrw: args.routes ? Math.round(revenue / args.routes) : 0,
    costPerRouteKrw: args.routes ? Math.round(routeCost / args.routes) : 0,
    revenuePerKmKrw: args.routeKm ? Math.round(revenue / args.routeKm) : 0,
  };
}

export async function getKpis(from: string = addDays(seoulDate(), -30), to: string = addDays(seoulDate(), 14)) {
  const db = getDb();
  const ue = await getSetting('unit_economics', db);
  const q = async <T extends Record<string, unknown>>(s: ReturnType<typeof sql>) => (await db.execute<T>(s)).rows;

  const [bk] = await q<Record<string, unknown>>(sql`
    SELECT count(*) FILTER (WHERE confirmed_at IS NOT NULL)::int AS confirmed,
           count(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
           count(*) FILTER (WHERE status = 'CANCELLED' AND confirmed_at IS NOT NULL)::int AS cancelled,
           count(*) FILTER (WHERE reschedule_count > 0)::int AS rescheduled,
           count(*) FILTER (WHERE confirmed_at IS NOT NULL AND provisional)::int AS provisional,
           count(*) FILTER (WHERE confirmed_at IS NOT NULL AND provisional AND (reschedule_count > 0 OR status='CANCELLED'))::int AS provisional_changed,
           count(*) FILTER (WHERE confirmed_at IS NOT NULL AND NOT provisional AND (reschedule_count > 0 OR status='CANCELLED'))::int AS firm_changed,
           count(*) FILTER (WHERE confirmed_at IS NOT NULL AND window_start >= '18:00')::int AS evening,
           COALESCE(avg(total_krw) FILTER (WHERE confirmed_at IS NOT NULL), 0)::int AS avg_total
    FROM bookings WHERE delivery_date BETWEEN ${from}::date AND ${to}::date`);

  const byWindow = await q<{ window: string; capacity: number; reserved: number }>(sql`
    SELECT window_start AS window, sum(capacity_units)::int AS capacity, sum(reserved_units)::int AS reserved
    FROM delivery_slots WHERE date BETWEEN ${from}::date AND ${to}::date AND status <> 'CLOSED' GROUP BY 1 ORDER BY 1`);

  const [rev] = await q<Record<string, unknown>>(sql`
    SELECT count(*)::int AS orders,
           COALESCE(sum(b.total_krw),0)::bigint AS customer_paid,
           COALESCE(sum((b.quote_snapshot->>'discountKrw')::int),0)::bigint AS subsidy,
           COALESCE(sum((m.contract->>'merchantFeeKrwPerOrder')::int),0)::bigint AS merchant_fee,
           COALESCE(sum(s.total_capacity_units * GREATEST(EXTRACT(EPOCH FROM (s.delivered_at - s.actual_arrival_at))/86400, 0)),0)::float AS unit_days
    FROM bookings b JOIN shipments s ON s.id = b.shipment_id JOIN merchants m ON m.id = s.merchant_id
    WHERE b.status = 'COMPLETED' AND b.delivery_date BETWEEN ${from}::date AND ${to}::date`);

  const routeRows = await q<{ id: string; driver: string; vehicle: string; km: number; used: number; max_units: number; stops: number; completed: number; failed: number; merchants: number; helpers: number }>(sql`
    SELECT r.id, d.name AS driver, v.name AS vehicle, r.planned_distance_km::float AS km,
           COALESCE(sum(s.total_capacity_units) FILTER (WHERE rs.status <> 'REMOVED'),0)::int AS used, v.max_capacity_units AS max_units,
           count(rs.id) FILTER (WHERE rs.status <> 'REMOVED')::int AS stops,
           count(rs.id) FILTER (WHERE rs.status = 'COMPLETED')::int AS completed,
           count(rs.id) FILTER (WHERE rs.status = 'FAILED')::int AS failed,
           count(DISTINCT s.merchant_id)::int AS merchants,
           ((t.assistant_driver_id IS NOT NULL)::int + (t.installer_driver_id IS NOT NULL)::int) AS helpers
    FROM routes r JOIN drivers d ON d.id = r.driver_id JOIN vehicles v ON v.id = r.vehicle_id JOIN delivery_teams t ON t.id = r.team_id
    LEFT JOIN route_stops rs ON rs.route_id = r.id LEFT JOIN shipments s ON s.id = rs.shipment_id
    WHERE r.date BETWEEN ${from}::date AND ${to}::date
    GROUP BY r.id, d.name, v.name, v.max_capacity_units, t.assistant_driver_id, t.installer_driver_id`);
  const doneRoutes = routeRows.filter((r) => r.completed + r.failed > 0);
  const routeKm = doneRoutes.reduce((s, r) => s + n(r.km), 0);
  const totalStops = routeRows.reduce((s, r) => s + n(r.stops), 0);

  const [stopStats] = await q<Record<string, unknown>>(sql`
    SELECT count(*) FILTER (WHERE rs.actual_arrival_at IS NOT NULL)::int AS arrived,
           count(*) FILTER (WHERE rs.actual_arrival_at IS NOT NULL AND (rs.actual_arrival_at AT TIME ZONE 'Asia/Seoul')::time <= b.window_end::time)::int AS on_time,
           COALESCE(avg(abs(EXTRACT(EPOCH FROM (rs.actual_arrival_at - rs.planned_arrival_at))/60)) FILTER (WHERE rs.actual_arrival_at IS NOT NULL AND rs.planned_arrival_at IS NOT NULL), 0)::float AS eta_err,
           count(*) FILTER (WHERE rs.status='FAILED' AND rs.fail_reason IN ('ACCESS_PROBLEM','VEHICLE_ACCESS','INSTALLATION_IMPOSSIBLE'))::int AS access_fail,
           count(*) FILTER (WHERE rs.status IN ('COMPLETED','FAILED'))::int AS attempted
    FROM route_stops rs JOIN routes r ON r.id = rs.route_id LEFT JOIN bookings b ON b.id = rs.booking_id
    WHERE r.date BETWEEN ${from}::date AND ${to}::date AND rs.kind = 'DELIVERY'`);

  const [attempts] = await q<Record<string, unknown>>(sql`
    WITH per AS (
      SELECT rs.shipment_id, count(*) FILTER (WHERE rs.status IN ('COMPLETED','FAILED')) AS tries,
             bool_or(rs.status='COMPLETED') AS ok, min(rs.status::text) FILTER (WHERE rs.status IN ('COMPLETED','FAILED')) AS first
      FROM route_stops rs JOIN routes r ON r.id = rs.route_id WHERE r.date BETWEEN ${from}::date AND ${to}::date AND rs.kind = 'DELIVERY' GROUP BY rs.shipment_id)
    SELECT count(*) FILTER (WHERE tries > 0)::int AS shipments,
           count(*) FILTER (WHERE tries = 1 AND ok)::int AS first_ok,
           count(*) FILTER (WHERE tries > 1)::int AS redelivered FROM per`);

  const [claimsRow] = await q<Record<string, unknown>>(sql`
    SELECT count(*) FILTER (WHERE claim_type IN ('DAMAGE','INSTALLATION_DAMAGE','PROPERTY_DAMAGE'))::int AS damage,
           count(*) FILTER (WHERE status IN ('OPEN','INVESTIGATING','MERCHANT_REVIEW','CARRIER_REVIEW'))::int AS open
    FROM claims WHERE created_at >= ${from}::date`);
  const [delivered] = await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM shipments WHERE delivered_at IS NOT NULL AND (delivered_at AT TIME ZONE 'Asia/Seoul')::date BETWEEN ${from}::date AND ${to}::date`);

  const [storage] = await q<Record<string, unknown>>(sql`
    SELECT COALESCE(avg(EXTRACT(EPOCH FROM (COALESCE(released_at, now()) - received_at))/86400) FILTER (WHERE received_at IS NOT NULL),0)::float AS avg_days,
           COALESCE(sum(capacity_units) FILTER (WHERE status='IN_STOCK'),0)::int AS occupied,
           (SELECT COALESCE(sum(storage_capacity_units),0)::int FROM hubs WHERE active) AS capacity
    FROM inventory_units`);

  const merchantMonthly = await q<{ merchant: string; month: string; orders: number }>(sql`
    SELECT m.name AS merchant, to_char(o.created_at AT TIME ZONE 'Asia/Seoul','YYYY-MM') AS month, count(*)::int AS orders
    FROM orders o JOIN merchants m ON m.id = o.merchant_id GROUP BY 1,2 ORDER BY 2 DESC, 1 LIMIT 24`);

  const [nps] = await q<Record<string, unknown>>(sql`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE nps_score >= 9)::int AS promoters, count(*) FILTER (WHERE nps_score <= 6)::int AS detractors, COALESCE(avg(nps_score),0)::float AS avg FROM customer_feedback`);

  const funnelRows = await q<{ name: string; shipments: number }>(sql`
    SELECT name, count(DISTINCT shipment_id)::int AS shipments FROM analytics_events
    WHERE occurred_at >= ${from}::date AND name IN ('merchant_order_created','booking_link_opened','slot_list_viewed','booking_completed','delivery_started','delivery_completed')
    GROUP BY name`);
  const funnelOrder = ['merchant_order_created', 'booking_link_opened', 'slot_list_viewed', 'booking_completed', 'delivery_started', 'delivery_completed'];
  const funnelLabels: Record<string, string> = {
    merchant_order_created: '판매사 주문',
    booking_link_opened: '예약 링크 열람',
    slot_list_viewed: '시간대 조회',
    booking_completed: '예약 완료',
    delivery_started: '배송 출발',
    delivery_completed: '배송 성공',
  };
  const funnel = funnelOrder.map((k) => ({ step: k, label: funnelLabels[k]!, shipments: n(funnelRows.find((r) => r.name === k)?.shipments) }));

  const [dispatchMix] = await q<Record<string, unknown>>(sql`
    SELECT count(*) FILTER (WHERE action = 'dispatch.assign')::int AS manual,
           COALESCE(sum((metadata->>'allocated')::int) FILTER (WHERE action IN ('dispatch.plan','dispatch.replan')),0)::int AS auto,
           count(*) FILTER (WHERE action IN ('dispatch.move_stop','dispatch.unassign','dispatch.lock_stop'))::int AS overrides
    FROM audit_logs WHERE created_at >= ${from}::date`);

  const econ = unitEconomics(
    {
      orders: n(rev?.orders),
      customerPaidKrw: n(rev?.customer_paid),
      merchantSubsidyKrw: n(rev?.subsidy),
      merchantFeeKrw: n(rev?.merchant_fee),
      routes: doneRoutes.length,
      helperRoutes: doneRoutes.reduce((s, r) => s + n(r.helpers), 0),
      routeKm,
      storageUnitDays: n(rev?.unit_days),
    },
    ue,
  );

  const byDriver = new Map<string, { driver: string; deliveries: number; failed: number; routes: number }>();
  for (const r of routeRows) {
    const d = byDriver.get(r.driver) ?? { driver: r.driver, deliveries: 0, failed: 0, routes: 0 };
    d.deliveries += n(r.completed);
    d.failed += n(r.failed);
    d.routes += 1;
    byDriver.set(r.driver, d);
  }
  const byVehicle = new Map<string, { vehicle: string; loads: number[] }>();
  for (const r of routeRows) {
    const v = byVehicle.get(r.vehicle) ?? { vehicle: r.vehicle, loads: [] };
    if (n(r.max_units) > 0 && n(r.stops) > 0) v.loads.push(n(r.used) / n(r.max_units));
    byVehicle.set(r.vehicle, v);
  }

  const confirmed = n(bk?.confirmed);
  return {
    range: { from, to },
    isSampleData: true,
    bookings: {
      confirmed,
      completed: n(bk?.completed),
      cancelRate: ratio(n(bk?.cancelled), confirmed),
      rescheduleRate: ratio(n(bk?.rescheduled), confirmed),
      avgTotalKrw: n(bk?.avg_total),
    },
    delivered: n(delivered?.n),
    slotByWindow: byWindow.map((w) => ({ window: w.window, capacity: n(w.capacity), reserved: n(w.reserved), utilization: ratio(n(w.reserved), n(w.capacity)) })),
    capacityUtilization: ratio(
      byWindow.reduce((s, w) => s + n(w.reserved), 0),
      byWindow.reduce((s, w) => s + n(w.capacity), 0),
    ),
    vehicles: [...byVehicle.values()].map((v) => ({ vehicle: v.vehicle, avgLoadFactor: v.loads.length ? v.loads.reduce((a, b) => a + b, 0) / v.loads.length : null, routes: v.loads.length })),
    drivers: [...byDriver.values()],
    routes: {
      count: routeRows.length,
      avgStopsPerRoute: ratio(totalStops, routeRows.length),
      avgMerchantsPerRoute: ratio(
        routeRows.reduce((s, r) => s + n(r.merchants), 0),
        routeRows.length,
      ),
      avgKmPerDelivery: ratio(routeKm, doneRoutes.reduce((s, r) => s + n(r.completed) + n(r.failed), 0)),
    },
    economics: econ,
    service: {
      onTimeRate: ratio(n(stopStats?.on_time), n(stopStats?.arrived)),
      firstAttemptSuccessRate: ratio(n(attempts?.first_ok), n(attempts?.shipments)),
      redeliveryRate: ratio(n(attempts?.redelivered), n(attempts?.shipments)),
      accessFailureRate: ratio(n(stopStats?.access_fail), n(stopStats?.attempted)),
      avgEtaErrorMin: n(stopStats?.eta_err),
      damageClaimRate: ratio(n(claimsRow?.damage), n(delivered?.n)),
      openClaims: n(claimsRow?.open),
    },
    warehouse: { avgStorageDays: n(storage?.avg_days), occupiedUnits: n(storage?.occupied), capacityUnits: n(storage?.capacity), occupancy: ratio(n(storage?.occupied), n(storage?.capacity)) },
    merchantMonthly,
    nps: { responses: n(nps?.n), score: n(nps?.n) ? Math.round(((n(nps?.promoters) - n(nps?.detractors)) / n(nps?.n)) * 100) : null, avg: n(nps?.avg) },
    funnel,
    hypotheses: {
      H1_timeWindowPremium: { eveningShare: ratio(n(bk?.evening), confirmed), avgBookingTotalKrw: n(bk?.avg_total), note: '시간대 지정비/저녁 할증 포함 예약 비중 (지불의향은 실증에서 A/B 가격 실험 필요)' },
      H2_consolidation: { avgStopsPerRoute: ratio(totalStops, routeRows.length), avgMerchantsPerRoute: ratio(routeRows.reduce((s, r) => s + n(r.merchants), 0), routeRows.length) },
      H3_siteConditions: { accessFailureRate: ratio(n(stopStats?.access_fail), n(stopStats?.attempted)) },
      H4_merchantAdoption: { merchantsWithOrders: new Set(merchantMonthly.map((m) => m.merchant)).size },
      H5_inboundLinkedBooking: {
        provisionalChangeRate: ratio(n(bk?.provisional_changed), n(bk?.provisional)),
        firmChangeRate: ratio(n(bk?.firm_changed), confirmed - n(bk?.provisional)),
      },
      H6_dispatchMix: { autoAllocated: n(dispatchMix?.auto), manualAssigned: n(dispatchMix?.manual), manualOverrides: n(dispatchMix?.overrides) },
    },
  };
}

/** 관리자 Dashboard 카드 (오늘 기준) */
export async function getTodayCards() {
  const db = getDb();
  const today = seoulDate();
  const tomorrow = addDays(today, 1);
  const rows = (
    await db.execute<Record<string, unknown>>(sql`
    SELECT
      (SELECT count(*) FROM bookings WHERE delivery_date = ${today}::date AND status IN ('CONFIRMED','COMPLETED'))::int AS today_deliveries,
      (SELECT count(*) FROM bookings b JOIN shipments s ON s.id=b.shipment_id WHERE b.delivery_date IN (${today}::date, ${tomorrow}::date) AND b.status='CONFIRMED' AND s.status NOT IN ('ALLOCATED','LOADING','OUT_FOR_DELIVERY','ARRIVED','INSTALLING','DELIVERED'))::int AS unassigned,
      (SELECT count(*) FROM route_stops rs JOIN routes r ON r.id=rs.route_id JOIN bookings b ON b.id = rs.booking_id
         WHERE r.date = ${today}::date AND rs.status='PENDING' AND (rs.planned_arrival_at AT TIME ZONE 'Asia/Seoul')::time > b.window_end::time)::int AS at_risk_plan,
      (SELECT count(*) FROM route_stops rs JOIN routes r ON r.id=rs.route_id WHERE r.date = ${today}::date AND r.status='IN_PROGRESS' AND rs.status='PENDING' AND rs.planned_arrival_at < now() - interval '30 minutes')::int AS at_risk_live,
      (SELECT count(*) FROM routes WHERE date = ${today}::date)::int AS routes_today,
      (SELECT COALESCE(sum(reserved_units),0) FROM delivery_slots WHERE date = ${today}::date AND status <> 'CLOSED')::int AS reserved_today,
      (SELECT COALESCE(sum(capacity_units),0) FROM delivery_slots WHERE date = ${today}::date AND status <> 'CLOSED')::int AS capacity_today,
      (SELECT count(*) FROM claims WHERE status IN ('OPEN','INVESTIGATING','MERCHANT_REVIEW','CARRIER_REVIEW') AND claim_type IN ('DAMAGE','INSTALLATION_DAMAGE','PROPERTY_DAMAGE'))::int AS damage_open,
      (SELECT count(*) FROM route_stops rs JOIN routes r ON r.id=rs.route_id WHERE rs.status='FAILED' AND r.date >= ${addDays(today, -7)}::date)::int AS failed_7d,
      (SELECT count(*) FROM shipment_exceptions WHERE status='OPEN')::int AS open_exceptions`)
  ).rows[0]!;
  return {
    todayDeliveries: n(rows.today_deliveries),
    unassigned: n(rows.unassigned),
    atRisk: n(rows.at_risk_plan) + n(rows.at_risk_live),
    routesToday: n(rows.routes_today),
    capacityUtilizationToday: ratio(n(rows.reserved_today), n(rows.capacity_today)),
    damageOpen: n(rows.damage_open),
    failed7d: n(rows.failed_7d),
    openExceptions: n(rows.open_exceptions),
  };
}
