import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { getTripBoard } from '@/server/modules/trips/trip.service';
import { addDays, formatSeoul, formatSeoulTime, seoulDate } from '@/server/lib/clock';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { TripPlanner } from '@/components/driver/TripPlanner';

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;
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
              </li>
            ))}
          </ol>
          <Link href={`/driver?date=${date}`} className="text-xs text-brand-700 underline">
            당일 배송 화면에서 상세 보기
          </Link>
        </section>
      )}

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
        <p className="text-xs text-slate-500">고객 결제대금은 배송일 {board.payoutTime} 에 지급됩니다 (배송 완료 확인 시). 모의 지급 — 실제 송금 없음.</p>
        {board.payouts.length === 0 ? (
          <p className="text-sm text-slate-500">정산 내역이 없습니다.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {board.payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-1">
                <span>
                  {p.date} · {p.bookingCode}
                </span>
                <span>
                  {krw(p.amountKrw)} <Badge tone={p.status === 'PAID' ? 'green' : p.status === 'ON_HOLD' ? 'amber' : 'gray'}>{PAYOUT_LABEL[p.status] ?? p.status}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
