import { asc, desc, eq, gte, sql } from 'drizzle-orm';
import Link from 'next/link';
import { getDb } from '@/server/db/client';
import { drivers, routes, vehicles } from '@/server/db/schema';
import { addDays, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, PageHeader } from '@/components/ui';

export default async function RoutesPage() {
  const from = addDays(seoulDate(), -14);
  const rows = await getDb()
    .select({
      r: routes,
      driver: drivers.name,
      vehicle: vehicles.name,
      stops: sql<number>`(SELECT count(*)::int FROM route_stops rs WHERE rs.route_id = ${routes.id} AND rs.status <> 'REMOVED')`,
      done: sql<number>`(SELECT count(*)::int FROM route_stops rs WHERE rs.route_id = ${routes.id} AND rs.status = 'COMPLETED')`,
      failed: sql<number>`(SELECT count(*)::int FROM route_stops rs WHERE rs.route_id = ${routes.id} AND rs.status = 'FAILED')`,
    })
    .from(routes)
    .innerJoin(drivers, eq(drivers.id, routes.driverId))
    .innerJoin(vehicles, eq(vehicles.id, routes.vehicleId))
    .where(gte(routes.date, from))
    .orderBy(desc(routes.date), asc(drivers.name));
  return (
    <>
      <PageHeader title="Routes" subtitle="최근 14일 이후" />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>일자</th>
              <th>기사</th>
              <th>차량</th>
              <th>상태</th>
              <th>엔진</th>
              <th>계획</th>
              <th>거리</th>
              <th>stop (완료/실패)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ r, driver, vehicle, stops, done, failed }) => (
              <tr key={r.id}>
                <td>
                  <Link className="text-brand-700" href={`/admin/dispatch?date=${r.date}`}>
                    {r.date}
                  </Link>
                </td>
                <td>{driver}</td>
                <td>{vehicle}</td>
                <td>
                  <Badge tone={r.status === 'COMPLETED' ? 'green' : r.status === 'IN_PROGRESS' ? 'blue' : 'violet'}>{r.status}</Badge>
                </td>
                <td>{r.engine}</td>
                <td className="whitespace-nowrap">
                  {formatSeoulTime(r.plannedStartAt)}-{formatSeoulTime(r.plannedEndAt)}
                </td>
                <td>{r.plannedDistanceKm.toFixed(1)}km</td>
                <td>
                  {stops} ({done}/{failed})
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
