import Link from 'next/link';
import { searchShipments } from '@/server/modules/shipments/shipment-query';
import { STATUS_LABELS } from '@/server/modules/shipments/state-machine';
import { PageHeader, StatusBadge } from '@/components/ui';

export default async function AdminShipments({ searchParams }: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const sp = await searchParams;
  const status = sp.status && sp.status in STATUS_LABELS ? sp.status : undefined;
  const rows = await searchShipments({ q: sp.q?.slice(0, 50), status });
  return (
    <>
      <PageHeader title="Shipments" subtitle={`${rows.length}건`} />
      <form className="mb-3 flex flex-wrap gap-2">
        <input name="q" defaultValue={sp.q ?? ''} className="input max-w-xs" placeholder="배송번호/주문번호" aria-label="검색" />
        <select name="status" defaultValue={status ?? ''} className="input max-w-xs" aria-label="상태">
          <option value="">전체 상태</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn-secondary">검색</button>
      </form>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>배송번호</th>
              <th>판매사</th>
              <th>주문번호</th>
              <th>상태</th>
              <th>구</th>
              <th>예약</th>
              <th>U/인원</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.id}`}>
                    {r.code}
                  </Link>
                </td>
                <td>{r.merchantName}</td>
                <td>{r.orderNo}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td>{r.district ?? '-'}</td>
                <td className="whitespace-nowrap">{r.bookingDate ? `${r.bookingDate} ${r.bookingWindow}` : '-'}</td>
                <td>
                  {r.units}/{r.workers}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
