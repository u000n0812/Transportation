import { requirePageUser } from '@/server/auth/page';
import { getSettlement } from '@/server/modules/settlements/settlement.service';
import { formatSeoul } from '@/server/lib/clock';
import { ActionButton } from '@/components/ActionButton';
import { Badge, PageHeader, SampleNotice, Stat } from '@/components/ui';

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

export default async function SettlementDetail({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePageUser(['ROLE_ADMIN']);
  const { id } = await params;
  const d = await getSettlement(actor, id);
  const s = d.s;
  return (
    <>
      <PageHeader
        title={`${d.merchantName} · ${s.period} 정산`}
        subtitle={s.confirmedAt ? `확정 ${formatSeoul(s.confirmedAt)}` : '초안 — 확인 후 확정하세요'}
        actions={<Badge tone={s.status === 'DRAFT' ? 'amber' : s.status === 'CONFIRMED' ? 'blue' : 'green'}>{s.status}</Badge>}
      />
      <SampleNotice>계약 조건 스냅샷: 건당 판매사 수수료 {krw(Number((s.contractSnapshot as { merchantFeeKrwPerOrder?: number }).merchantFeeKrwPerOrder ?? 0))} (SAMPLE)</SampleNotice>
      <div className="my-3 grid grid-cols-2 gap-2 md:grid-cols-5">
        <Stat label="완료 건수" value={s.deliveredCount} />
        <Stat label="고객 결제" value={krw(s.customerPaidKrw)} />
        <Stat label="환불" value={krw(s.refundedKrw)} />
        <Stat label="판매사 보조금" value={krw(s.merchantSubsidyKrw)} />
        <Stat label="판매사 청구액" value={krw(s.merchantBillKrw)} hint="보조금 + 수수료" />
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        {s.status === 'DRAFT' && (
          <>
            <ActionButton endpoint="/api/admin/settlements" body={{ period: s.period, merchantId: s.merchantId }} label="재계산" />
            <ActionButton endpoint={`/api/admin/settlements/${s.id}`} body={{ action: 'confirm' }} label="정산 확정" className="btn-primary btn-sm" confirm="확정 후에는 금액과 대상 건이 고정됩니다. 확정할까요?" />
          </>
        )}
        {s.status === 'CONFIRMED' && <ActionButton endpoint={`/api/admin/settlements/${s.id}`} body={{ action: 'invoiced' }} label="청구 완료로 표시" />}
        <a className="btn-secondary btn-sm" href={`/api/admin/settlements/${s.id}/csv`}>
          CSV 다운로드
        </a>
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="p-2">배송번호</th>
              <th className="p-2">주문번호</th>
              <th className="p-2">완료</th>
              <th className="p-2 text-right">고객 결제</th>
              <th className="p-2 text-right">환불</th>
              <th className="p-2 text-right">보조금</th>
              <th className="p-2 text-right">수수료</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id} className="border-t border-slate-100">
                <td className="p-2 font-mono">{l.shipmentCode}</td>
                <td className="p-2">{l.merchantOrderNo}</td>
                <td className="p-2">{formatSeoul(l.deliveredAt)}</td>
                <td className="p-2 text-right">{krw(l.customerPaidKrw)}</td>
                <td className="p-2 text-right">{krw(l.refundedKrw)}</td>
                <td className="p-2 text-right">{krw(l.merchantSubsidyKrw)}</td>
                <td className="p-2 text-right">{krw(l.merchantFeeKrw)}</td>
              </tr>
            ))}
            {d.lines.length === 0 && (
              <tr>
                <td className="p-3 text-center text-slate-500" colSpan={7}>
                  해당 월 배송 완료 건이 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
