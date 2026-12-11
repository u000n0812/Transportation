import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { listReturns } from '@/server/modules/returns/return.service';
import { Badge, Empty, PageHeader, StatusBadge } from '@/components/ui';

export default async function ReturnsPage() {
  const { actor } = await requirePageUser(['ROLE_ADMIN']);
  const rows = await listReturns(actor);
  return (
    <>
      <PageHeader title="Returns" subtitle="반품 요청 → 방문 회수(실제 capacity 예약) 또는 거점 반출 → 판매사 인계. 처리는 배송 상세의 반품 패널에서 합니다." />
      {rows.length === 0 ? (
        <Empty>진행 중인 반품이 없습니다.</Empty>
      ) : (
        <ul className="space-y-2" data-testid="returns-list">
          {rows.map((r) => (
            <li key={r.shipmentId} className="card flex flex-wrap items-center gap-2 text-sm">
              <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.shipmentId}`}>
                {r.code}
              </Link>
              <StatusBadge status={r.status} />
              <Badge tone={r.pickupNeeded ? 'violet' : 'gray'}>{r.pickupNeeded ? '방문 회수' : '거점 반출'}</Badge>
              <span className="text-slate-500">
                {r.district ?? ''} · {r.units}U
              </span>
              {r.pickup ? (
                <span className="ml-auto text-xs">
                  회수 {r.pickup.pickupDate} {r.pickup.windowStart}~{r.pickup.windowEnd} · {r.pickup.status}
                </span>
              ) : (
                r.pickupNeeded && r.status === 'RETURN_REQUESTED' && <span className="ml-auto text-xs text-amber-700">회수 일정 미정</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
