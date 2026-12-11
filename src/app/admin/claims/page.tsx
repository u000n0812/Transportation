import Link from 'next/link';
import { claimEvidence, CLAIM_TYPE_LABELS, listClaims } from '@/server/modules/claims/claim.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ClaimStatusForm } from '@/components/admin/AdminWidgets';
import { formatSeoul } from '@/server/lib/clock';

const STAGE_LABEL: Record<string, string> = { INBOUND_INSPECTION: '입고검수', WAREHOUSE: '창고', LOADING: '상차', DELIVERY: '배송완료', INSTALLATION: '설치', CLAIM: '클레임' };

export default async function ClaimsPage() {
  const rows = await listClaims();
  const evidence = await Promise.all(rows.slice(0, 50).map((r) => claimEvidence(r.claim.id)));
  return (
    <>
      <PageHeader title="Claims" subtitle="사진 체인(입고검수→창고→상차→배송→클레임)으로 파손 발생 지점을 추적합니다." />
      {rows.length === 0 && <Empty>클레임 없음</Empty>}
      <div className="space-y-3">
        {rows.map(({ claim: c, shipmentCode, merchantName }, i) => (
          <section key={c.id} className="card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm">
                <b className="font-mono">{c.code}</b> ·{' '}
                <Link className="font-mono text-brand-700" href={`/admin/shipments/${c.shipmentId}`}>
                  {shipmentCode}
                </Link>{' '}
                · {merchantName} · {CLAIM_TYPE_LABELS[c.claimType]} · 단계 {c.damageStage} · 접수 {c.createdByRole} {formatSeoul(c.createdAt)}
              </div>
              <Badge tone={['RESOLVED', 'REJECTED'].includes(c.status) ? 'green' : 'red'}>{c.status}</Badge>
            </div>
            <p className="mt-1 text-sm">{c.description}</p>
            {c.resolutionNote && <p className="text-xs text-slate-500">처리: {c.resolutionNote}</p>}
            {evidence[i] && (
              <ol className="mt-2 flex flex-wrap gap-2 text-xs">
                {evidence[i].chain.map((st) => (
                  <li key={st.purpose} className={`rounded border px-2 py-1 ${st.files.length ? 'border-brand-500' : 'border-dashed border-slate-300 text-slate-400'}`}>
                    {STAGE_LABEL[st.purpose]} {st.files.length}장{st.files.some((f) => f.isMock) ? ' (mock)' : ''}
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-2">
              <ClaimStatusForm claimId={c.id} status={c.status} />
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
