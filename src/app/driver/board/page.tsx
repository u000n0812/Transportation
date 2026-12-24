import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { PAYOUT_KIND_LABELS } from '@/server/modules/payouts/payout.service';
import { getTripBoard } from '@/server/modules/trips/trip.service';
import { addDays, formatSeoul, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { TripPlanner } from '@/components/driver/TripPlanner';
import { ReplacementRequest } from '@/components/driver/ReplacementRequest';
import { ActionButton } from '@/components/ActionButton';

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;
const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const PAYOUT_LABEL: Record<string, string> = { SCHEDULED: '지급 예정', PAID: '지급 완료', ON_HOLD: '보류(확인 중)', CANCELLED: '취소' };

/**
 * 기사 운행 일정 보드: 출발 전에 날짜별 배송 요청(고객이 직접 고른 날짜)과 귀로 집하를 보고
 * 편도/왕복을 선택해 운행을 확정한다. 현지에서 콜을 기다리는 방식이 아님.
 */
export default async function DriverBoard({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { actor } = await requirePageUser(['ROLE_DRIVER', 'ROLE_INSTALLER']);
  const sp = await searchParams;
  const tomorrow = addDays(seoulDate(), 1);
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : tomorrow;
  const board = await getTripBoard(actor, date);
  const days = Array.from({ length: 7 }, (_, i) => addDays(tomorrow, i));
  return (
    <>
      <PageHeader title="운행 일정 보드" subtitle="출발 전에 날짜·권역별 요청을 확인하고 운행을 확정합니다" />
      <nav className="mb-3 flex gap-1 overflow-x-auto pb-1 text-sm" aria-label="날짜 선택">
        {days.map((d) => (
          <Link key={d} href={`/driver/board?date=${d}`} className={`btn-sm shrink-0 ${d === date ? 'btn-primary' : 'btn-secondary'}`} aria-current={d === date ? 'date' : undefined}>
            {d.slice(5)}
          </Link>
        ))}
      </nav>

      {!board.team ? (
        <Empty>{date} 에는 근무(팀·차량)가 편성되어 있지 않습니다.</Empty>
      ) : (
        <section className="card mb-3 text-sm" data-testid="trip-team">
          <p className="font-semibold">
            {board.team.name} · {board.team.vehicleName}
          </p>
          <p className="text-slate-600">
            근무 {board.team.shift} · 인원 {board.team.workers}명 · 적재 {board.team.maxUnits} units
          </p>
        </section>
      )}

      {board.myTrip && board.myTrip.stops.length > 0 && (
        <section className="card mb-3 space-y-2" data-testid="my-trip">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">내 확정 운행</h2>
            {board.myTrip.direction && <Badge tone="blue">{board.myTrip.direction === 'ROUND_TRIP' ? '왕복 (귀로 집하)' : '편도 (배송만)'}</Badge>}
          </div>
          <p className="text-xs text-slate-500">
            {board.myTrip.confirmedAt ? `확정 ${formatSeoul(board.myTrip.confirmedAt)} · ` : ''}총 {board.myTrip.distanceKm.toFixed(1)}km · 공차 {board.myTrip.emptyKm.toFixed(1)}km (mock 거리)
          </p>
          <ol className="space-y-1 text-sm">
            {board.myTrip.stops.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-1 border-t border-slate-100 pt-1">
                <span>
                  {s.sequence}. {s.kind === 'PICKUP' ? '귀로 집하' : '배송'} · {s.district ?? '-'} · {s.window}
                </span>
                <span className="text-xs">
                  {formatSeoulTime(s.plannedArrivalAt)}{' '}
                  {s.paid === null ? null : s.paid ? <Badge tone="green">결제 완료</Badge> : <Badge tone="amber">고객 결제 대기</Badge>}
                </span>
                {s.kind === 'DELIVERY' && s.status === 'PENDING' && board.myTrip?.status === 'PLANNED' && (
                  <span className="w-full text-right">
                    {s.replacement ? (
                      <span className="inline-flex items-center gap-1" data-testid={`replace-pending-${s.code}`}>
                        <Badge tone={s.replacement.status === 'ESCALATED' ? 'red' : 'amber'}>{s.replacement.status === 'ESCALATED' ? '운영자 배정 대기' : '대체 기사 찾는 중'}</Badge>
                        <ActionButton endpoint={`/api/driver/replacements/${s.replacement.id}/withdraw`} label="철회" />
                      </span>
                    ) : (
                      <ReplacementRequest stopId={s.id} code={s.code} />
                    )}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <Link href={`/driver?date=${date}`} className="text-xs text-brand-700 underline">
            당일 배송 화면에서 상세 보기
          </Link>
        </section>
      )}

      {board.replacements.length > 0 && (
        <section className="card mb-3 space-y-2" data-testid="replacement-board">
          <h2 className="font-semibold">대체 요청 {board.replacements.length}건 — 같은 날짜·시간 그대로 넘겨받기</h2>
          <p className="text-xs text-slate-500">다른 기사가 빠져야 하는 확정 배송입니다. 넘겨받으면 고객 날짜·시간과 보상액은 그대로이고 담당만 바뀝니다.</p>
          <ul className="space-y-2 text-sm">
            {board.replacements.map((r) => (
              <li key={r.id} className={`rounded-lg border p-2 ${r.eligible ? 'border-slate-200' : 'border-slate-100 bg-slate-50 text-slate-400'}`}>
                <div className="flex flex-wrap justify-between gap-1">
                  <b>
                    {r.district ?? r.zone} · {r.window}
                  </b>
                  <span>{r.payKrw.toLocaleString('ko-KR')}원</span>
                </div>
                <p className="text-xs">
                  {r.units} units · {r.workers}인 작업 · 사유: {r.reason} {r.paid ? '· 결제 완료' : '· 고객 결제 대기'}
                </p>
                {!r.eligible && <p className="text-xs text-rose-600">{r.reasons.join(', ')}</p>}
                {r.eligible && board.editable !== undefined && (
                  <div className="mt-1">
                    <ActionButton endpoint={`/api/driver/replacements/${r.id}/accept`} label="넘겨받기" className="btn-primary btn-sm" confirm="이 배송을 같은 날짜·시간대로 넘겨받을까요?" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card mb-3 space-y-1 text-sm" data-testid="fee-policy">
        <h2 className="font-semibold">수수료·보상 기준</h2>
        {board.feePolicy.mode === 'SUBSCRIPTION' ? (
          <p>
            건당 수수료 <b>0%</b> · 월 정액 {board.feePolicy.subscriptionMonthlyKrw.toLocaleString('ko-KR')}원
          </p>
        ) : (
          <p>
            기본 수수료 <b>{pct(board.feePolicy.baseRate)}</b> (상한 {pct(board.feePolicy.maxFeeRate)}) · {board.feePolicy.earlyConfirmDays}일 전 조기 확정 -{pct(board.feePolicy.earlyConfirmDiscount)}p · 왕복(귀로 집하) -{pct(board.feePolicy.roundTripDiscount)}p
          </p>
        )}
        <p className="text-xs text-slate-600">
          최저 보상: 건당 {board.feePolicy.minPayPerJobKrw.toLocaleString('ko-KR')}원 · 시간당 {board.feePolicy.minPayPerHourKrw.toLocaleString('ko-KR')}원 — 못 미치면 수수료를 먼저 줄입니다. 확정한 운행의 보상액은 이후 정책이 바뀌어도 그대로입니다.
        </p>
        {board.feePolicy.upcoming.length > 0 ? (
          <ul className="text-xs text-amber-800" data-testid="fee-upcoming">
            {board.feePolicy.upcoming.map((u, i) => (
              <li key={i}>
                예정 변경 {formatSeoul(u.effectiveFrom, false)}: {u.mode === 'SUBSCRIPTION' ? '정액제' : `기본 ${pct(u.baseRate)}`} {u.note ? `(${u.note})` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">예정된 정책 변경 없음 · 변경 시 {board.feePolicy.noticeDays}일 전에 이곳에 공지</p>
        )}
        <p className="text-xs text-slate-400">수수료율·최저 보상은 가정값입니다.</p>
      </section>

      {board.team && (
        <TripPlanner
          date={date}
          editable={board.editable}
          zones={board.zones}
          requests={board.requests}
          pickups={board.pickups}
          workers={board.team.workers}
        />
      )}

      <section className="card mt-3 space-y-2" data-testid="payouts">
        <h2 className="font-semibold">정산</h2>
        <p className="text-xs text-slate-500">고객 결제대금은 배송일 {board.payoutTime} 에 지급됩니다 (배송 완료 확인 시). 도착했는데 배송하지 못한 헛걸음, 배송일 직전 취소, 귀로 집하도 정해진 금액을 지급합니다 (금액은 가정값). 모의 지급 — 실제 송금 없음.</p>
        {board.payouts.length === 0 ? (
          <p className="text-sm text-slate-500">정산 내역이 없습니다.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {board.payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-1">
                <span>
                  {p.date} · {PAYOUT_KIND_LABELS[p.kind] ?? p.kind} {p.bookingCode}
                </span>
                <span>
                  {krw(p.amountKrw)}
                  {p.feeKrw > 0 && <span className="text-xs text-slate-500"> (결제 {krw(p.grossKrw)} − 수수료 {krw(p.feeKrw)})</span>} <Badge tone={p.status === 'PAID' ? 'green' : p.status === 'ON_HOLD' ? 'amber' : 'gray'}>{PAYOUT_LABEL[p.status] ?? p.status}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
