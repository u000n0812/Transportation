import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { customers, merchants, orders, shipments } from '@/server/db/schema';
import { PageHeader, StatusBadge } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';
import { maskName } from '@/server/lib/mask';

export default async function AdminOrders() {
  const rows = await getDb()
    .select({ o: orders, merchant: merchants.name, customer: customers.name, sid: shipments.id, scode: shipments.code, sstatus: shipments.status })
    .from(orders)
    .innerJoin(merchants, eq(merchants.id, orders.merchantId))
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .leftJoin(shipments, eq(shipments.orderId, orders.id))
    .orderBy(desc(orders.createdAt))
    .limit(300);
  return (
    <>
      <PageHeader title="Orders" subtitle={`${rows.length}건 (최근 300건)`} />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>주문번호</th>
              <th>판매사</th>
              <th>고객</th>
              <th>경로</th>
              <th>희망일</th>
              <th>배송</th>
              <th>등록</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.o.id}>
                <td>{r.o.merchantOrderNo}</td>
                <td>{r.merchant}</td>
                <td>{maskName(r.customer)}</td>
                <td>{r.o.source}</td>
                <td>{r.o.requestedDate ?? '-'}</td>
                <td>
                  {r.sid && (
                    <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.sid}`}>
                      {r.scode}
                    </Link>
                  )}{' '}
                  {r.sstatus && <StatusBadge status={r.sstatus} />}
                </td>
                <td className="whitespace-nowrap">{formatSeoul(r.o.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
