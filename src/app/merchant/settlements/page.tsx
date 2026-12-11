import { requirePageUser } from '@/server/auth/page';
import { listSettlements } from '@/server/modules/settlements/settlement.service';
import { Badge, Empty, PageHeader, SampleNotice } from '@/components/ui';

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

export default async function MerchantSettlements() {
  const { actor } = await requirePageUser(['ROLE_MERCHANT']);
  const rows = await listSettlements(actor);
  return (
    <>
      <PageHeader title="월별 정산서" subtitle="운영팀이 확정한 정산서만 표시됩니다. CSV 에 고객 개인정보는 포함되지 않습니다." />
      <SampleNotice>금액은 SAMPLE 요금·계약 조건 기준입니다.</SampleNotice>
      {rows.length === 0 ? (
        <Empty>확정된 정산서가 없습니다.</Empty>
      ) : (
        <ul className="mt-3 space-y-2" data-testid="merchant-settlements">
          {rows.map(({ s }) => (
            <li key={s.id} className="card flex flex-wrap items-center gap-2">
              <span className="font-semibold">{s.period}</span>
              <Badge tone={s.status === 'INVOICED' ? 'green' : 'blue'}>{s.status === 'INVOICED' ? '청구 완료' : '확정'}</Badge>
              <span className="text-sm text-slate-600">
                완료 {s.deliveredCount}건 · 청구액 <b>{krw(s.merchantBillKrw)}</b> (보조금 {krw(s.merchantSubsidyKrw)} + 수수료 {krw(s.merchantFeeKrw)})
              </span>
              <a className="btn-secondary btn-sm ml-auto" href={`/api/merchant/settlements/${s.id}/csv`}>
                CSV
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
