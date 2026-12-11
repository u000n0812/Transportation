import Link from 'next/link';
import { Badge, Empty, StatusBadge } from '@/components/ui';
import type { listMerchantShipments } from '@/server/modules/merchants/merchant.service';

type Row = Awaited<ReturnType<typeof listMerchantShipments>>[number];

export function MerchantShipmentTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <Empty>배송 건이 없습니다.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>배송번호</th>
            <th>주문번호</th>
            <th>고객</th>
            <th>상태</th>
            <th>입고예정</th>
            <th>배송 예약</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link className="font-mono text-brand-700" href={`/merchant/shipments/${r.id}`}>
                  {r.code}
                </Link>
              </td>
              <td>{r.merchantOrderNo}</td>
              <td>{r.customerName}</td>
              <td>
                <StatusBadge status={r.status} />
              </td>
              <td className="whitespace-nowrap">
                {r.eta ?? '-'} {r.etaConfidence && <Badge tone={r.etaConfidence === 'LOW' ? 'red' : r.etaConfidence === 'MEDIUM' ? 'amber' : 'green'}>{r.etaConfidence}</Badge>}
              </td>
              <td className="whitespace-nowrap">{r.bookingDate ? `${r.bookingDate} ${r.bookingWindow}` : '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
