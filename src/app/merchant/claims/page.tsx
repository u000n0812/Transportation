import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { merchantClaims } from '@/server/modules/merchants/merchant.service';
import { CLAIM_TYPE_LABELS } from '@/server/modules/claims/claim.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';

export default async function MerchantClaimsPage() {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const rows = await merchantClaims(user.merchantId!);
  return (
    <>
      <PageHeader title="클레임" subtitle="입고 검수 파손은 판매사 확인(MERCHANT_REVIEW) 상태로 자동 접수됩니다." />
      {rows.length === 0 ? (
        <Empty>클레임이 없습니다.</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>클레임</th>
                <th>배송번호</th>
                <th>유형</th>
                <th>발생 단계</th>
                <th>상태</th>
                <th>내용</th>
                <th>접수일</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ claim: c, shipmentCode }) => (
                <tr key={c.id}>
                  <td className="font-mono">{c.code}</td>
                  <td>
                    <Link className="text-brand-700" href={`/merchant/shipments/${c.shipmentId}`}>
                      {shipmentCode}
                    </Link>
                  </td>
                  <td>{CLAIM_TYPE_LABELS[c.claimType]}</td>
                  <td>{c.damageStage}</td>
                  <td>
                    <Badge tone={c.status === 'RESOLVED' || c.status === 'REJECTED' ? 'green' : 'red'}>{c.status}</Badge>
                  </td>
                  <td className="max-w-xs truncate">{c.description}</td>
                  <td className="whitespace-nowrap">{formatSeoul(c.createdAt, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
