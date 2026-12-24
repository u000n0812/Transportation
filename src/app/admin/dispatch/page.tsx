import Link from 'next/link';
import { getDispatchBoard } from '@/server/modules/dispatch/dispatch.service';
import { addDays, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';
import { AssignControl, PlanButtons } from '@/components/admin/AdminWidgets';
import { ReplacementAssign } from '@/components/admin/ReplacementAssign';
import { listReplacements, replacementCandidates } from '@/server/modules/trips/replacement.service';

export default async function DispatchPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : addDays(seoulDate(), 1);
  const board = await getDispatchBoard(date);
  const replacements = await listReplacements(date);
  const candidates = new Map<string, Array<{ driverId: string; label: string }>>();
  for (const r of replacements.filter((x) => ['OPEN', 'ESCALATED'].includes(x.status)))
    candidates.set(r.id, (await replacementCandidates(date, r.fromDriverId)).map((c) => ({ driverId: c.driverId, label: `${c.team} · ${c.driverName}` })));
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
      {replacements.length > 0 && (
        <section className="card mb-4 space-y-2" data-testid="replacements">
          <h2 className="font-semibold">기사 대체 요청 {replacements.filter((r) => ['OPEN', 'ESCALATED'].includes(r.status)).length}건 진행 중</h2>
          <p className="text-xs text-slate-500">기사 확정 예약은 날짜·시간을 바꾸지 않습니다. 담당 변경은 대체 기사 배정으로만 가능하며, 배정 전까지 원래 기사가 책임집니다.</p>
          <ul className="space-y-2 text-sm">
            {replacements.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1">
                <span>
                  {r.code} · {r.district ?? r.zone} · {r.window} · {r.fromDriverName} ({r.reason})
                </span>
                {r.status === 'ACCEPTED' ? (
                  <Badge tone="green">대체 완료</Badge>
                ) : r.status === 'CANCELLED' ? (
                  <Badge tone="gray">철회</Badge>
                ) : (
                  <span className="flex flex-wrap items-center gap-1">
                    <Badge tone={r.status === 'ESCALATED' ? 'red' : 'amber'}>{r.status === 'ESCALATED' ? '기한 경과 · 운영 배정 필요' : `기사 모집 중 (~${formatSeoulTime(r.escalateAt)})`}</Badge>
                    <ReplacementAssign id={r.id} candidates={candidates.get(r.id) ?? []} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {board.requests.length > 0 && (
        <section className="card mb-4 space-y-2" data-testid="booking-requests">
          <h2 className="font-semibold">결제 전 예약 신청 {board.requests.length}건</h2>
          <p className="text-xs text-slate-500">기사가 운행 일정 보드에서 확정하면 고객 결제(24시간)가 열립니다. 기사 앱을 쓰지 않는 협력 기사 건은 대리 확정할 수 있습니다.</p>
          <ul className="space-y-1 text-sm">
            {board.requests.map((r) => (
              <li key={r.bookingId} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1">
                <span>
                  {r.code} · {r.district ?? r.zone} · {r.window}
                </span>
                {r.driverConfirmedAt ? (
                  <Badge tone="amber">기사 확정 · 결제 기한 {formatSeoulTime(r.paymentDueAt)}</Badge>
                ) : (
                  <span className="flex items-center gap-1">
                    <Badge tone="gray">기사 확정 대기</Badge>
                    <ActionButton endpoint={`/api/admin/bookings/${r.bookingId}/confirm-driver`} label="대리 확정" />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="card mb-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" data-testid="backhaul-summary">
        <div>
          <div className="text-xs text-slate-500">공차 km (집하 결합 후)</div>
          <div className="text-lg font-bold">{board.backhaul.emptyKm}km</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">집하 없이 복귀했다면</div>
          <div className="text-lg font-bold text-slate-500">{board.backhaul.baselineEmptyKm}km</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">빈 차 운행 절감</div>
          <div className="text-lg font-bold text-emerald-700" data-testid="backhaul-saved">
            {board.backhaul.savedKm}km
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">결합된 귀로 집하</div>
          <div className="text-lg font-bold">{board.backhaul.pickupsOnRoute}건</div>
        </div>
        <p className="col-span-full text-xs text-slate-400">공차 km = 적재량 0 상태로 달린 거리 (mock 거리행렬 기준 계획값). 집하는 그 지역에 배송하러 나간 차량에만 결합합니다.</p>
      </section>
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
          <h2 className="mb-2 mt-4 font-semibold">미결합 귀로 집하 ({board.pickups.length})</h2>
          {board.pickups.length === 0 && <Empty>없음</Empty>}
          <ul className="space-y-2" data-testid="pending-pickups">
            {board.pickups.map((p) => (
              <li key={p.id} className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm">
                <div className="flex justify-between">
                  <span className="font-mono">{p.code}</span>
                  <span className="text-xs">{p.window}</span>
                </div>
                <div className="text-xs text-slate-500">
                  {p.district} 출고지 · {p.units}U · 자동 배차 시 그 지역 배송 차량에 결합
                </div>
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
                    {formatSeoulTime(t.route.plannedStartAt)} → {formatSeoulTime(t.route.plannedEndAt)} · {t.route.distanceKm.toFixed(1)}km (mock 거리행렬) · 공차 {t.route.emptyKm.toFixed(1)}km
                    {t.route.baselineEmptyKm > t.route.emptyKm ? ` (집하 없이 ${t.route.baselineEmptyKm.toFixed(1)}km)` : ''}
                  </p>
                  <ol className="mt-2 space-y-1">
                    {t.route.stops.map((s) => (
                      <li key={s.id} className={`flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-sm ${s.warning ? 'border-rose-300 bg-rose-50' : 'border-slate-200'}`}>
                        <span className="w-6 text-center font-bold">{s.sequence}</span>
                        {s.kind === 'PICKUP' && <Badge tone="amber">귀로 집하</Badge>}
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
