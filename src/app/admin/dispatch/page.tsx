import Link from 'next/link';
import { getDispatchBoard } from '@/server/modules/dispatch/dispatch.service';
import { addDays, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';
import { AssignControl, PlanButtons } from '@/components/admin/AdminWidgets';
import { DispatchDndProvider, DraggableItem, StopDropTarget, TeamDropZone } from '@/components/admin/DispatchDnd';
import { getSetting } from '@/server/modules/settings/settings.service';
import { returnPickupsForDate } from '@/server/modules/returns/return.service';

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : addDays(seoulDate(), 1);
  const board = await getDispatchBoard(date);
  const dnd = (await getSetting('feature_flags')).dragDropDispatch;
  const pickups = await returnPickupsForDate(date);
  const ACTIVE = ['PENDING', 'ARRIVED', 'INSTALLING'];
  const teamOptions = board.teams
    .filter((t) => t.shift && t.vehicleActive && (!t.route || ['PLANNED', 'IN_PROGRESS'].includes(t.route.status)))
    .map((t) => ({ teamId: t.teamId, label: `${t.name} (${t.vehicleName})` }));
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
      <DispatchDndProvider enabled={dnd}>
        <div className="grid gap-4 lg:grid-cols-4">
          <div className="lg:col-span-1">
            <section className="card" data-testid="unassigned">
              <h2 className="mb-2 font-semibold">미배차 ({board.unassigned.length})</h2>
              {board.unassigned.length === 0 && <Empty>없음</Empty>}
              <ul className="space-y-2">
                {board.unassigned.map((u) => (
                  <li key={u.shipmentId} className="rounded-lg border border-slate-200 text-sm">
                    <DraggableItem data={{ kind: 'shipment', shipmentId: u.shipmentId, code: u.code }} className="p-2">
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
                    </DraggableItem>
                  </li>
                ))}
              </ul>
            </section>
            {pickups.length > 0 && (
              <section className="card mt-3" data-testid="return-pickups">
                <h2 className="mb-2 font-semibold">반품 회수 예정 ({pickups.length})</h2>
                <p className="mb-2 text-xs text-slate-500">회수 건도 slot capacity 를 사용하며, 자동 계획/수동 배정/드래그앤드롭으로 팀 route 에 들어갑니다.</p>
                <ul className="space-y-1 text-sm">
                  {pickups.map((p) => {
                    const assignedTeam = board.teams.find((t) => t.route?.stops.some((x) => x.kind === 'PICKUP' && x.shipmentId === p.p.shipmentId && ACTIVE.includes(x.status)));
                    const canAssign = p.p.status === 'SCHEDULED' && !assignedTeam;
                    const body = (
                      <>
                        <div className="flex flex-wrap gap-2">
                          <Link className="font-mono text-brand-700" href={`/admin/shipments/${p.p.shipmentId}`}>
                            {p.code}
                          </Link>
                          <span className="text-xs">
                            {p.p.windowStart}~{p.p.windowEnd} · {p.district ?? p.p.zone} · {p.p.units}U · {p.p.status}
                          </span>
                          {assignedTeam && <Badge tone="violet">{assignedTeam.name} 배정</Badge>}
                        </div>
                        {canAssign && <AssignControl shipmentId={p.p.shipmentId} teams={teamOptions} />}
                      </>
                    );
                    return (
                      <li key={p.p.id} className="rounded border border-violet-200 px-2 py-1" data-testid={`pickup-${p.code}`}>
                        {canAssign ? <DraggableItem data={{ kind: 'shipment', shipmentId: p.p.shipmentId, code: p.code }}>{body}</DraggableItem> : body}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
          <section className="space-y-3 lg:col-span-3">
            {board.teams.length === 0 && <Empty>이 날짜에 편성된 배송팀이 없습니다.</Empty>}
            {board.teams.map((t) => (
              <TeamDropZone key={t.teamId} teamId={t.teamId} teamName={t.name} canDrop={teamOptions.some((o) => o.teamId === t.teamId)} className="card">
                <div data-testid={`team-${t.name}`}>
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
                        {t.route.stops.map((s) => {
                          const activeIndex = t.route!.stops.filter((x) => ACTIVE.includes(x.status)).findIndex((x) => x.id === s.id);
                          const liClass = `rounded border text-sm ${s.warning ? 'border-rose-300 bg-rose-50' : 'border-slate-200'}`;
                          const body = (
                            <div className="flex flex-wrap items-center gap-2 px-2 py-1">
                              <span className="w-6 text-center font-bold">{s.sequence}</span>
                              {s.kind === 'PICKUP' && <Badge tone="violet">회수</Badge>}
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
                            </div>
                          );
                          if (activeIndex < 0 || t.route!.status === 'COMPLETED')
                            return (
                              <li key={s.id} className={liClass}>
                                {body}
                              </li>
                            );
                          return (
                            <StopDropTarget key={s.id} teamId={t.teamId} index={activeIndex} className={liClass}>
                              {s.status === 'PENDING' ? <DraggableItem data={{ kind: 'stop', stopId: s.id, teamId: t.teamId, code: s.code }}>{body}</DraggableItem> : body}
                            </StopDropTarget>
                          );
                        })}
                      </ol>
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-slate-500">배정된 route 없음{dnd ? ' · 미배차 카드를 끌어 놓아 배정' : ''}</p>
                  )}
                </div>
              </TeamDropZone>
            ))}
          </section>
        </div>
      </DispatchDndProvider>
    </>
  );
}
