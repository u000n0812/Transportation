import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { listMerchantShipments } from '@/server/modules/merchants/merchant.service';
import { PageHeader } from '@/components/ui';
import { MerchantShipmentTable } from '@/components/merchant/MerchantShipmentTable';
import { STATUS_LABELS } from '@/server/modules/shipments/state-machine';

export default async function MerchantOrders({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const { status } = await searchParams;
  const valid = status && status in STATUS_LABELS ? status : undefined;
  const rows = await listMerchantShipments(user.merchantId!, { status: valid });
  return (
    <>
      <PageHeader title="주문 / 배송 목록" subtitle={`${rows.length}건`} actions={<Link className="btn-primary btn-sm" href="/merchant/orders/new">주문 등록</Link>} />
      <form className="mb-3 flex gap-2">
        <select name="status" defaultValue={valid ?? ''} className="input max-w-xs" aria-label="상태 필터">
          <option value="">전체 상태</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn-secondary">필터</button>
      </form>
      <div className="card">
        <MerchantShipmentTable rows={rows} />
      </div>
    </>
  );
}
