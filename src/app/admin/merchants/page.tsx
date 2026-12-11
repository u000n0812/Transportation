import { sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { merchants } from '@/server/db/schema';
import { PageHeader, krw } from '@/components/ui';

export default async function MerchantsPage() {
  const rows = await getDb()
    .select({
      m: merchants,
      orders: sql<number>`(SELECT count(*)::int FROM orders o WHERE o.merchant_id = "merchants"."id")`,
      delivered: sql<number>`(SELECT count(*)::int FROM shipments s WHERE s.merchant_id = "merchants"."id" AND s.status IN ('DELIVERED','CLAIM_OPEN','CLAIM_RESOLVED'))`,
      claims: sql<number>`(SELECT count(*)::int FROM claims c JOIN shipments s ON s.id = c.shipment_id WHERE s.merchant_id = "merchants"."id")`,
    })
    .from(merchants)
    .orderBy(merchants.name);
  return (
    <>
      <PageHeader title="Merchants" subtitle="계약 조건(보조금/수수료)은 SAMPLE 입니다." />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>판매사</th>
              <th>코드</th>
              <th>주문</th>
              <th>배송완료</th>
              <th>클레임</th>
              <th>고객 배송비 보조</th>
              <th>판매사 수수료</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ m, orders, delivered, claims }) => (
              <tr key={m.id}>
                <td>{m.name}</td>
                <td>{m.code}</td>
                <td>{orders}</td>
                <td>{delivered}</td>
                <td>{claims}</td>
                <td>{krw(m.contract.subsidyKrwPerOrder)}</td>
                <td>{krw(m.contract.merchantFeeKrwPerOrder)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
