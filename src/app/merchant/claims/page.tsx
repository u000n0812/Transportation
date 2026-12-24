import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { merchantClaims } from '@/server/modules/merchants/merchant.service';
import { ClaimResponseForm } from '@/components/merchant/ClaimResponseForm';
import { CLAIM_STATUS_LABELS, CLAIM_TYPE_LABELS } from '@/server/modules/claims/claim.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';

export default async function MerchantClaimsPage() {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const rows = await merchantClaims(user.merchantId!);
  return (
    <>
      <PageHeader title="클레임" subtitle="입고 검수에서 파손·다른 상품이 나오면 자동 접수됩니다. 답변은 고객에게 그대로 보입니다." />
      {rows.length === 0 ? (
        <Empty>클레임이 없습니다.</Empty>
      ) : (
        <div className="space-y-2">
          {rows.map(({ claim: c, shipmentCode }) => (
            <section key={c.id} className="card space-y-1 text-sm">
              <div className="flex items-start justify-between gap-2">
                <p>
                  <b>{CLAIM_TYPE_LABELS[c.claimType]}</b> · <span className="font-mono">{c.code}</span> ·{' '}
                  <Link className="font-mono text-brand-700" href={`/merchant/shipments/${c.shipmentId}`}>
                    {shipmentCode}
                  </Link>
                </p>
                <Badge tone={c.status === 'RESOLVED' || c.status === 'REJECTED' ? 'green' : 'red'}>{CLAIM_STATUS_LABELS[c.status]}</Badge>
              </div>
              <p>{c.description}</p>
              <p className="text-xs text-slate-500">
                접수 {formatSeoul(c.createdAt, false)}
                {c.dueAt && !['RESOLVED', 'REJECTED'].includes(c.status) && ` · 처리 기한 ${formatSeoul(c.dueAt)}`}
              </p>
              {c.resolutionNote && <p>처리 결과: {c.resolutionNote}</p>}
              {c.merchantResponse ? <p className="text-slate-700">답변: {c.merchantResponse}</p> : !['RESOLVED', 'REJECTED'].includes(c.status) && <ClaimResponseForm claimId={c.id} />}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
