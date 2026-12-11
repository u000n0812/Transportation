import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { listSettlements, previousPeriod } from '@/server/modules/settlements/settlement.service';
import { getDb } from '@/server/db/client';
import { merchants } from '@/server/db/schema';
import { Badge, Empty, PageHeader, SampleNotice } from '@/components/ui';
import { SettlementGenerateForm } from '@/components/admin/SettlementForm';

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;
const TONE = { DRAFT: 'amber', CONFIRMED: 'blue', INVOICED: 'green' } as const;
const LABEL = { DRAFT: '초안', CONFIRMED: '확정', INVOICED: '청구 완료' } as const;

export default async function SettlementsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const { actor } = await requirePageUser(['ROLE_ADMIN']);
  const sp = await searchParams;
  const period = sp.period && /^\d{4}-\d{2}$/.test(sp.period) ? sp.period : undefined;
  const rows = await listSettlements(actor, { period });
  const ms = await getDb().select({ id: merchants.id, name: merchants.name }).from(merchants);
  return (
    <>
      <PageHeader title="Settlements" subtitle="판매사 월별 정산: 자동 집계(초안) → 확인 후 확정 → 청구 완료 표시. 확정 후에는 변경되지 않습니다." />
      <SampleNotice>금액은 SAMPLE 요금·계약 조건 기준입니다. 정산 규칙과 세금계산서 발행 주체는 사업/세무 검토가 필요합니다.</SampleNotice>
      <div className="my-3">
        <SettlementGenerateForm defaultPeriod={period ?? previousPeriod()} merchants={ms} />
      </div>
      <form className="mb-3 flex gap-1">
        <input type="month" name="period" defaultValue={period} className="input py-1" aria-label="정산월 필터" />
        <button className="btn-secondary btn-sm">필터</button>
      </form>
      {rows.length === 0 ? (
        <Empty>정산서가 없습니다. 정산월을 선택해 초안을 생성하세요.</Empty>
      ) : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm" data-testid="settlement-table">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="p-2">정산월</th>
                <th className="p-2">판매사</th>
                <th className="p-2">상태</th>
                <th className="p-2 text-right">완료 건수</th>
                <th className="p-2 text-right">고객 결제</th>
                <th className="p-2 text-right">환불</th>
                <th className="p-2 text-right">판매사 청구액</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, merchantName }) => (
                <tr key={s.id} className="border-t border-slate-100">
                  <td className="p-2">
                    <Link className="text-brand-700 underline" href={`/admin/settlements/${s.id}`}>
                      {s.period}
                    </Link>
                  </td>
                  <td className="p-2">{merchantName}</td>
                  <td className="p-2">
                    <Badge tone={TONE[s.status]}>{LABEL[s.status]}</Badge>
                  </td>
                  <td className="p-2 text-right">{s.deliveredCount}</td>
                  <td className="p-2 text-right">{krw(s.customerPaidKrw)}</td>
                  <td className="p-2 text-right">{krw(s.refundedKrw)}</td>
                  <td className="p-2 text-right font-semibold">{krw(s.merchantBillKrw)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
