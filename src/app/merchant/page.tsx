import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { listMerchantShipments, merchantDashboard } from '@/server/modules/merchants/merchant.service';
import { PageHeader, Stat, StatusBadge } from '@/components/ui';
import { MerchantShipmentTable } from '@/components/merchant/MerchantShipmentTable';
import type { ShipmentStatus } from '@/server/db/schema';

export default async function MerchantDashboard() {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const d = await merchantDashboard(user.merchantId!);
  const recent = await listMerchantShipments(user.merchantId!, { limit: 10 });
  const n = (st: ShipmentStatus[]) => d.byStatus.filter((r) => st.includes(r.status)).reduce((a, r) => a + r.n, 0);
  return (
    <>
      <PageHeader title={`${d.merchant.name} 대시보드`} subtitle="부산 지역 대형물품 배송 현황" actions={<Link className="btn-primary btn-sm" href="/merchant/orders/new">주문 등록</Link>} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="이번 달 주문" value={d.ordersThisMonth} />
        <Stat label="입고 대기" value={n(['INBOUND_PENDING', 'INBOUND_CONFIRMED', 'ARRIVED_AT_HUB', 'INSPECTION_PENDING'])} />
        <Stat label="고객 예약 대기" value={n(['BOOKING_AVAILABLE', 'STORED'])} hint="예약 링크 발송 후 미예약" />
        <Stat label="배송 예정" value={n(['BOOKED', 'ALLOCATED', 'LOADING', 'OUT_FOR_DELIVERY'])} />
        <Stat label="진행 중 클레임" value={d.openClaims} tone={d.openClaims ? 'red' : undefined} />
      </div>
      <section className="mt-4 grid gap-3 md:grid-cols-3">
        <div className="card min-w-0 md:col-span-1">
          <h2 className="mb-2 font-semibold">상태별 건수</h2>
          <ul className="space-y-1 text-sm">
            {d.byStatus.map((r) => (
              <li key={r.status} className="flex justify-between">
                <StatusBadge status={r.status} />
                <span>{r.n}</span>
              </li>
            ))}
          </ul>
          <h2 className="mb-2 mt-4 font-semibold">월별 주문 수</h2>
          <ul className="text-sm">
            {d.monthly.map((m) => (
              <li key={m.month} className="flex justify-between">
                <span>{m.month}</span>
                <span>{m.n}건</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="card min-w-0 md:col-span-2">
          <h2 className="mb-2 font-semibold">최근 배송</h2>
          <MerchantShipmentTable rows={recent} />
        </div>
      </section>
    </>
  );
}
