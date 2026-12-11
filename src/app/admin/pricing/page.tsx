import { listPricingRules } from '@/server/modules/pricing/pricing.service';
import { Badge, PageHeader, SampleNotice } from '@/components/ui';
import { InlineNumber } from '@/components/admin/AdminWidgets';
import { ActionButton } from '@/components/ActionButton';

export default async function PricingPage() {
  const rules = await listPricingRules();
  return (
    <>
      <PageHeader title="Pricing Rules" subtitle="변경 즉시 신규 견적에 적용되며, 기존 예약은 예약 시점 견적 스냅샷을 유지합니다." />
      <SampleNotice>모든 금액은 SAMPLE(가정값)이며 실제 시장 가격이 아닙니다. 실증 데이터로 재설정해야 합니다.</SampleNotice>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>코드</th>
              <th>항목</th>
              <th>금액(원)</th>
              <th>기준값</th>
              <th>단위</th>
              <th>속성</th>
              <th>활성</th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td className="font-mono text-xs">{r.code}</td>
                <td>
                  {r.label}
                  {r.description && <div className="text-xs text-slate-400">{r.description}</div>}
                </td>
                <td>
                  <InlineNumber endpoint={`/api/admin/pricing/${r.id}`} field="amountKrw" value={r.amountKrw} label={`${r.label} 금액`} />
                </td>
                <td>
                  <InlineNumber endpoint={`/api/admin/pricing/${r.id}`} field="threshold" value={r.threshold} label={`${r.label} 기준값`} />
                </td>
                <td>{r.unitLabel}</td>
                <td className="space-x-1">
                  {r.fieldVariable && <Badge tone="amber">현장 변동</Badge>}
                  {r.isSample && <Badge>SAMPLE</Badge>}
                </td>
                <td>
                  <ActionButton endpoint={`/api/admin/pricing/${r.id}`} method="PATCH" body={{ active: !r.active }} label={r.active ? '비활성화' : '활성화'} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
