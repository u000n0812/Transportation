import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { getDriverRoutes } from '@/server/modules/driver/driver.service';
import { addDays, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { LoadingChecklist } from '@/components/driver/LoadingChecklist';
import { extraChargeOptions } from '@/server/modules/extras/extra-charge.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { StopCard } from '@/components/driver/StopCard';
import type { SiteConditions } from '@/server/db/schema';

function siteText(s: SiteConditions | null): string {
  if (!s) return '현장정보 없음';
  const parts = [`${s.floor}층`, s.hasElevator ? (s.elevatorUsable ? 'EV 가능' : 'EV 적재불가') : 'EV 없음'];
  if (s.stairsWork) parts.push('계단작업');
  if (!s.parkingAvailable) parts.push('주차불가');
  if (s.ladderTruckLikely) parts.push('사다리차');
  if (s.disposeExistingFurniture) parts.push('폐기');
  if (s.notes) parts.push(s.notes);
  return parts.join(' · ');
}

const ROUTE_LABEL: Record<string, string> = { PLANNED: '배차 확정', IN_PROGRESS: '배송 중', COMPLETED: '종료', CANCELLED: '취소' };

export default async function DriverHome({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { actor } = await requirePageUser(['ROLE_DRIVER', 'ROLE_INSTALLER']);
  const sp = await searchParams;
  const today = seoulDate();
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : today;
  const routes = await getDriverRoutes(actor, date);
  const extraOptions = await extraChargeOptions();
  return (
    <>
      <PageHeader title={date === today ? '오늘 배송' : `${date} 배송`} subtitle={date} />
      <nav className="mb-3 flex gap-2 text-sm" aria-label="날짜 이동">
        <Link className="btn-secondary btn-sm" href={`/driver?date=${addDays(date, -1)}`}>
          ← 전날
        </Link>
        <Link className="btn-secondary btn-sm" href="/driver">
          오늘
        </Link>
        <Link className="btn-secondary btn-sm" href={`/driver?date=${addDays(date, 1)}`}>
          다음날 →
        </Link>
      </nav>
      {routes.length === 0 && <Empty>배정된 경로가 없습니다.</Empty>}
      {routes.map((r) => {
        const done = r.stops.filter((s) => s.status === 'COMPLETED' || s.status === 'FAILED').length;
        return (
          <section key={r.id} className="mb-4 space-y-3" data-testid="driver-route">
            <div className="card">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">
                  {r.vehicleName} · {r.stops.length}곳
                </h2>
                <Badge tone={r.status === 'IN_PROGRESS' ? 'blue' : r.status === 'COMPLETED' ? 'green' : 'gray'}>{ROUTE_LABEL[r.status] ?? r.status}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-500">
                출발 {formatSeoulTime(r.plannedStartAt)} · 종료 예상 {formatSeoulTime(r.plannedEndAt)} · {r.distanceKm.toFixed(1)}km (mock 거리) · 진행 {done}/{r.stops.length}
              </p>
              {r.status === 'PLANNED' && r.stops.length > 0 && (
                <div className="mt-2">
                  <LoadingChecklist routeId={r.id} items={r.stops.filter((x) => x.toLoad).map((x) => ({ shipmentId: x.shipmentId, code: x.shipmentCode, items: x.items }))} />
                </div>
              )}
            </div>
            <ol className="space-y-3">
              {r.stops.map((s) => (
                <StopCard
                  key={s.id}
                  extraOptions={extraOptions}
                  routeStarted={r.status === 'IN_PROGRESS'}
                  requiresInstall={s.kind === 'DELIVERY' && Boolean(s.site?.installationRequested)}
                  stop={{
                    id: s.id,
                    sequence: s.sequence,
                    status: s.status,
                    kind: s.kind,
                    shipmentId: s.shipmentId,
                    shipmentCode: s.shipmentCode,
                    shipmentStatus: s.shipmentStatus,
                    customerName: s.customerName,
                    phone: s.phone,
                    address: s.address,
                    entranceInfo: s.entranceInfo,
                    items: s.items,
                    requiredWorkers: s.requiredWorkers,
                    siteText: s.kind === 'PICKUP' ? '출고지 상차' : siteText(s.site),
                    window: s.window,
                    plannedArrival: formatSeoulTime(s.plannedArrivalAt),
                    failReason: s.failReason,
                    extraCharges: s.extraCharges,
                  }}
                />
              ))}
            </ol>
          </section>
        );
      })}
    </>
  );
}
