import Link from 'next/link';
import { claimEvidence, claimRateByMerchant, CLAIM_STATUS_LABELS, CLAIM_TYPE_LABELS, listClaims, REMEDY_LABELS } from '@/server/modules/claims/claim.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ClaimStatusForm } from '@/components/admin/AdminWidgets';
import { ActionButton } from '@/components/ActionButton';
import { listReturns } from '@/server/modules/returns/return.service';
import { formatSeoul, now } from '@/server/lib/clock';

const STAGE_LABEL: Record<string, string> = { INBOUND_INSPECTION: '입고검수', WAREHOUSE: '창고', LOADING: '상차', DELIVERY: '배송완료', INSTALLATION: '설치', CLAIM: '클레임' };

export default async function ClaimsPage() {
  const rows = await listClaims();
  const evidence = await Promise.all(rows.slice(0, 50).map((r) => claimEvidence(r.claim.id)));
  const returns = await listReturns();
  const rates = (await claimRateByMerchant()).filter((x) => x.delivered || x.claims);
  const at = now();
  return (
    <>
      <PageHeader title="Claims" subtitle="사진 체인(입고검수→창고→상차→배송→클레임)으로 파손 발생 지점을 추적합니다." />
      <section className="card mb-4 space-y-2 text-sm" data-testid="returns">
        <h2 className="font-semibold">반품 요청</h2>
        {returns.length === 0 && <p className="text-slate-500">없음</p>}
        {returns.map((x) => (
          <div key={x.r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
            <span>
              <b className="font-mono">{x.r.code}</b> ·{' '}
              <Link className="font-mono text-brand-700" href={`/admin/shipments/${x.r.shipmentId}`}>
                {x.shipmentCode}
              </Link>{' '}
              · {x.merchantName} · {x.reasonLabel} · 고객 부담 {x.r.customerFeeKrw.toLocaleString('ko-KR')}원{x.r.desiredPickupDate ? ` · 회수 희망 ${x.r.desiredPickupDate}` : ''}
              {x.r.description ? ` · ${x.r.description}` : ''}
            </span>
            {x.r.status === 'REQUESTED' ? (
              <ActionButton endpoint={`/api/admin/returns/${x.r.id}/complete`} label="회수 완료" confirm={x.r.costBearer === 'SELLER_OR_CARRIER' ? '회수 완료 처리하고 배송비를 환불할까요?' : '회수 완료 처리할까요?'} />
            ) : (
              <Badge tone="green">완료{x.r.refundedDeliveryKrw ? ` · 배송비 ${x.r.refundedDeliveryKrw.toLocaleString('ko-KR')}원 환불` : ''}</Badge>
            )}
          </div>
        ))}
      </section>
      {rates.length > 0 && (
        <section className="card mb-4 text-sm">
          <h2 className="font-semibold">최근 90일 판매사별 품질·오배송 클레임</h2>
          <ul>
            {rates.map((x) => (
              <li key={x.name}>
                {x.name}: 클레임 {x.claims}건 / 배송 완료 {x.delivered}건
              </li>
            ))}
          </ul>
        </section>
      )}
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
              <Badge tone={['RESOLVED', 'REJECTED'].includes(c.status) ? 'green' : 'red'}>{CLAIM_STATUS_LABELS[c.status]}</Badge>
            </div>
            <p className="mt-1 text-sm">{c.description}</p>
            {c.dueAt && !['RESOLVED', 'REJECTED'].includes(c.status) && <p className={`text-xs ${c.dueAt < at ? 'font-semibold text-rose-600' : 'text-slate-500'}`}>처리 기한 {formatSeoul(c.dueAt)}{c.dueAt < at ? ' (초과)' : ''}</p>}
            {c.merchantResponse && <p className="text-sm text-slate-700">판매사 답변: {c.merchantResponse}</p>}
            {c.remedy && <p className="text-xs text-slate-500">조치: {REMEDY_LABELS[c.remedy]}{c.compensationKrw ? ` ${c.compensationKrw.toLocaleString('ko-KR')}원 (지급은 수기)` : ''}</p>}
            {c.resolutionNote && <p className="text-xs text-slate-500">처리: {c.resolutionNote}</p>}
            {evidence[i] && (
              <ol className="mt-2 flex flex-wrap gap-2 text-xs">
                {evidence[i].chain.map((st) => (
                  <li key={st.purpose} className={`rounded border px-2 py-1 ${st.files.length ? 'border-brand-500' : 'border-dashed border-slate-300 text-slate-400'}`}>
                    {STAGE_LABEL[st.purpose]} {st.files.length}장{st.files.some((f) => f.isMock) ? ' (mock)' : ''}
                    {st.files.filter((f) => !f.isMock).map((f, k) => (
                      <a key={f.id} className="ml-1 text-brand-700 underline" href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">
                        보기{k + 1}
                      </a>
                    ))}
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-2">
              <ClaimStatusForm key={c.status} claimId={c.id} status={c.status} responsibility={c.responsibility} remedy={c.remedy} />
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
