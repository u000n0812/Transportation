import Link from 'next/link';
import { and, asc, between, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { bookings, shipments } from '@/server/db/schema';
import { addDays, seoulDate } from '@/server/lib/clock';
import { Badge, PageHeader, StatusBadge, krw } from '@/components/ui';

export default async function BookingsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const ok = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const from = ok(sp.from) ?? addDays(seoulDate(), -7);
  const to = ok(sp.to) ?? addDays(seoulDate(), 14);
  const rows = await getDb()
    .select({ b: bookings, code: shipments.code, sstatus: shipments.status })
    .from(bookings)
    .innerJoin(shipments, eq(shipments.id, bookings.shipmentId))
    .where(and(between(bookings.deliveryDate, from, to)))
    .orderBy(asc(bookings.deliveryDate), asc(bookings.windowStart));
  return (
    <>
      <PageHeader title="Bookings" subtitle={`${from} ~ ${to} · ${rows.length}건`} />
      <form className="mb-3 flex gap-2">
        <input type="date" name="from" defaultValue={from} className="input max-w-44" aria-label="시작일" />
        <input type="date" name="to" defaultValue={to} className="input max-w-44" aria-label="종료일" />
        <button className="btn-secondary">조회</button>
      </form>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>예약</th>
              <th>배송</th>
              <th>일자/시간대</th>
              <th>권역</th>
              <th>U</th>
              <th>금액</th>
              <th>예약 상태</th>
              <th>표시</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ b, code, sstatus }) => (
              <tr key={b.id}>
                <td className="font-mono">{b.code}</td>
                <td>
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${b.shipmentId}`}>
                    {code}
                  </Link>{' '}
                  <StatusBadge status={sstatus} />
                </td>
                <td className="whitespace-nowrap">
                  {b.deliveryDate} {b.windowStart}-{b.windowEnd}
                </td>
                <td>{b.zone}</td>
                <td>{b.units}</td>
                <td>{krw(b.totalKrw)}</td>
                <td>
                  <Badge tone={b.status === 'CONFIRMED' ? 'violet' : b.status === 'COMPLETED' ? 'green' : b.status === 'PENDING_PAYMENT' ? 'amber' : 'gray'}>{b.status}</Badge>
                </td>
                <td className="space-x-1">
                  {b.provisional && <Badge tone="blue">입고 전</Badge>}
                  {b.needsReschedule && <Badge tone="red">재조정</Badge>}
                  {b.rescheduleCount > 0 && <Badge>변경 {b.rescheduleCount}</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
