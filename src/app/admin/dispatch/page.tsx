import Link from 'next/link';
import { getDispatchBoard } from '@/server/modules/dispatch/dispatch.service';
import { addDays, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';
import { AssignControl, PlanButtons } from '@/components/admin/AdminWidgets';

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : addDays(seoulDate(), 1);
  const board = await getDispatchBoard(date);
  const teamOptions = board.teams.filter((t) => t.shift && t.vehicleActive && (!t.route || ['PLANNED', 'IN_PROGRESS'].includes(t.route.status))).map((t) => ({ teamId: t.teamId, label: `${t.name} (${t.vehicleName})` }));
  return (
    <>
      <PageHeader title="Dispatch Board" subtitle={`${date} · 자동 배차는 제안이며 운영자가 최종 확정합니다.`} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Link className="btn-secondary btn-sm" href={`/admin/dispatch?date=${addDays(date, -1)}`}>
          ← 전날
        </Link>
        <form className="flex gap-1">
          <input type="date" name="date" defaultValue={date} className="input py-1" aria-label="배차일" />
          <button className="btn-secondary btn-sm">이동</button>
        </form>
        <Link className="btn-secondary btn-sm" href={`/admin/dispatch?date=${addDays(date, 1)}`}>
          다음날 →
        </Link>
      </div>
      <div className="mb-4">
        <PlanButtons date={date} />
      </div>
      <div className="grid gap-4 lg:grid-cols-4">
        <section className="card lg:col-span-1" data-testid="unassigned">
          <h2 className="mb-2 font-semibold">미배차 ({board.unassigned.length})</h2>
          {board.unassigned.length === 0 && <Empty>없음</Empty>}
          <ul className="space-y-2">
            {board.unassigned.map((u) => (
              <li key={u.shipmentId} className="rounded-lg border border-slate-200 p-2 text-sm">
                <div className="flex justify-between">
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${u.shipmentId}`}>
                    {u.code}
                  </Link>
                  <span className="text-xs">{u.window}</span>
                </div>
                <div className="text-xs text-slate-500">
                  {u.district ?? u.zone} · {u.units}U · {u.weightKg}kg · {u.workers}명{u.install ? ' · 설치' : ''}
                </div>
                {u.ready ? <AssignControl shipmentId={u.shipmentId} teams={teamOptions} /> : <Badge tone="amber">입고 전 ({u.status})</Badge>}
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-3 lg:col-span-3">
          {board.teams.length === 0 && <Empty>이 날짜에 편성된 배송팀이 없습니다.</Empty>}
          {board.teams.map((t) => (
            <div key={t.teamId} className="card" data-testid={`team-${t.name}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  {t.name} · {t.driverName}
                  {t.helpers.length ? ` + ${t.helpers.join(', ')}` : ''}
                </h3>
                <div className="flex flex-wrap gap-1 text-xs">
                  <Badge tone={t.vehicleActive ? 'gray' : 'red'}>
                    {t.vehicleName}
                    {t.vehicleActive ? '' : ' 비활성'}
                  </Badge>
                  <Badge tone={t.shift ? 'gray' : 'red'}>근무 {t.shift ?? '없음'}</Badge>
                  <Badge tone={t.usedUnits / t.maxUnits > 0.9 ? 'amber' : 'blue'}>
                    적재 {t.usedUnits}/{t.maxUnits}U
                  </Badge>
                  <Badge>{t.workers}인</Badge>
                  {t.route && <Badge tone={t.route.status === 'IN_PROGRESS' ? 'blue' : t.route.status === 'COMPLETED' ? 'green' : 'violet'}>{t.route.status}</Badge>}
                </div>
              </div>
              {t.route ? (
                <>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatSeoulTime(t.route.plannedStartAt)} → {formatSeoulTime(t.route.plannedEndAt)} · {t.route.distanceKm.toFixed(1)}km (mock 거리행렬)
                  </p>
                  <ol className="mt-2 space-y-1">
                    {t.route.stops.map((s) => (
                      <li key={s.id} className={`flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-sm ${s.warning ? 'border-rose-300 bg-rose-50' : 'border-slate-200'}`}>
                        <span className="w-6 text-center font-bold">{s.sequence}</span>
                        <Link className="font-mono text-brand-700" href={`/admin/shipments/${s.shipmentId}`}>
                          {s.code}
                        </Link>
                        <span className="text-xs">{s.window}</span>
                        <span className="text-xs text-slate-500">
                          예상 {formatSeoulTime(s.plannedArrivalAt)} · {s.district ?? ''} · {s.units}U
                        </span>
                        <Badge tone={s.status === 'COMPLETED' ? 'green' : s.status === 'FAILED' ? 'red' : 'gray'}>{s.status}</Badge>
                        {s.locked && <Badge tone="violet">고정</Badge>}
                        {s.warning && <span className="text-xs text-rose-700">{s.warning}</span>}
                        {s.status === 'PENDING' && t.route!.status !== 'COMPLETED' && (
                          <span className="ml-auto flex flex-wrap gap-1">
                            <ActionButton endpoint={`/api/admin/stops/${s.id}`} body={{ action: 'move', direction: 'up' }} label="↑" />
                            <ActionButton endpoint={`/api/admin/stops/${s.id}`} body={{ action: 'move', direction: 'down' }} label="↓" />
                            <ActionButton endpoint={`/api/admin/stops/${s.id}`} body={{ action: 'lock', locked: !s.locked }} label={s.locked ? '고정 해제' : '고정'} />
                            {t.route!.status === 'PLANNED' && <ActionButton endpoint={`/api/admin/stops/${s.id}`} body={{ action: 'unassign' }} label="배차 해제" confirm="배차를 해제할까요?" />}
                          </span>
                        )}
                      </li>
                    ))}
                  </ol>
                </>
              ) : (
                <p className="mt-2 text-sm text-slate-500">배정된 route 없음</p>
              )}
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
