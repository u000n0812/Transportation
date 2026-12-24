import { gte, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { driverPayouts } from '@/server/db/schema';
import { driverIncomeDistribution } from '@/server/modules/payouts/payout.service';
import { getFeePolicyAt, upcomingFeePolicies } from '@/server/modules/payouts/fee-policy';
import { getSetting } from '@/server/modules/settings/settings.service';
import { formatSeoul, now } from '@/server/lib/clock';
import { ActionButton } from '@/components/ActionButton';
import { PageHeader, SampleNotice, Stat } from '@/components/ui';
import { FeePolicyForm } from '@/components/admin/FeePolicyForm';

const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
const krw = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}원`;

/** 기사 수수료 정책: 상한·사전 고지·소급 금지·최저 보상 */
export default async function FeesPage() {
  const cur = await getFeePolicyAt(now());
  const upcoming = await upcomingFeePolicies();
  const cfg = await getSetting('payout');
  const since = new Date(now().getTime() - 30 * 86_400_000);
  const [m] = await getDb()
    .select({ n: sql<number>`count(*)::int`, gross: sql<number>`coalesce(sum(${driverPayouts.grossKrw}),0)::int`, fee: sql<number>`coalesce(sum(${driverPayouts.feeKrw}),0)::int`, pay: sql<number>`coalesce(sum(${driverPayouts.amountKrw}),0)::int` })
    .from(driverPayouts)
    .where(gte(driverPayouts.createdAt, since));
  const dist = await driverIncomeDistribution();
  return (
    <>
      <PageHeader title="기사 수수료·보상 정책" subtitle="변경은 사전 고지 후 적용되고, 이미 확정된 운행에는 소급하지 않습니다." />
      <SampleNotice>수수료율·최저 보상·상한은 모두 가정값입니다. 건당 수수료 부과는 운송주선업 허가 여부에 따라 제한될 수 있습니다 (docs/legal-review.md).</SampleNotice>
      <section className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="최근 30일 정산 건수" value={m!.n} />
        <Stat label="실효 수수료율" value={m!.gross ? pct(m!.fee / m!.gross) : '-'} hint={`상한 ${pct(cfg.maxFeeRate)}`} />
        <Stat label="기사 지급 평균(건)" value={m!.n ? krw(m!.pay / m!.n) : '-'} />
        <Stat label="수수료 합계" value={krw(m!.fee)} />
      </section>
      <section className="card mb-4 text-sm" data-testid="fee-current">
        <h2 className="font-semibold">현재 정책 {cur.isDefault ? '(기본값)' : `(${formatSeoul(cur.effectiveFrom)} 적용)`}</h2>
        <p>
          방식 {cur.mode === 'SUBSCRIPTION' ? `월 정액 ${krw(cur.subscriptionMonthlyKrw)} (건당 0%)` : `건당 ${pct(cur.baseRate)}`} · 조기 확정({cur.earlyConfirmDays}일 전) -{pct(cur.earlyConfirmDiscount)}p · 왕복 -
          {pct(cur.roundTripDiscount)}p
        </p>
        <p>
          최저 보상 건당 {krw(cur.minPayPerJobKrw)} · 시간당 {krw(cur.minPayPerHourKrw)} · 상한 {pct(cfg.maxFeeRate)} · 고지 기간 {cfg.noticeDays}일
        </p>
      </section>
      <section className="card mb-4 text-sm" data-testid="income-distribution">
        <h2 className="font-semibold">최근 30일 기사별 일감·보상</h2>
        <p className="text-xs text-slate-500">일감이 일부 기사에게 몰리는지 확인하는 표입니다. 시장 전체의 쏠림은 여기서 알 수 없습니다.</p>
        <table className="table">
          <thead>
            <tr>
              <th>기사</th>
              <th className="text-right">배송·집하</th>
              <th className="text-right">비중</th>
              <th className="text-right">보상</th>
            </tr>
          </thead>
          <tbody>
            {dist.map((d) => (
              <tr key={d.driverId}>
                <td>{d.name}</td>
                <td className="text-right">{d.jobs}건</td>
                <td className="text-right">{pct(d.share)}</td>
                <td className="text-right">{krw(d.payKrw)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card mb-4 space-y-2 text-sm">
        <h2 className="font-semibold">예정된 변경</h2>
        {upcoming.length === 0 && <p className="text-slate-500">없음</p>}
        {upcoming.map((u) => (
          <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1">
            <span>
              {formatSeoul(u.effectiveFrom)} · {u.mode === 'SUBSCRIPTION' ? '정액제' : `건당 ${pct(u.baseRate)}`} · 최저 {krw(u.minPayPerJobKrw)}/건 {u.note ? `· ${u.note}` : ''}
            </span>
            <ActionButton endpoint={`/api/admin/fee-policies/${u.id}`} method="DELETE" label="예약 취소" />
          </div>
        ))}
      </section>
      <FeePolicyForm current={{ ...cur, effectiveFrom: cur.effectiveFrom.toISOString() }} noticeDays={cfg.noticeDays} maxFeeRate={cfg.maxFeeRate} />
    </>
  );
}
