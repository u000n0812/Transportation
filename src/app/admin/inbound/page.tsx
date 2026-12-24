import Link from 'next/link';
import { impactedBookings, inboundBoard } from '@/server/modules/inbound/inbound.service';
import { Badge, Empty, PageHeader, StatusBadge } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';

export default async function InboundPage() {
  const rows = await inboundBoard();
  const impacted = await impactedBookings();
  return (
    <>
      <PageHeader title="Inbound (입고 관리)" subtitle="입고 예정·도착·검수 대기 / ETA 변경에 따른 예약 영향" />
      <section className="card mb-4 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>배송번호</th>
              <th>판매사</th>
              <th>상태</th>
              <th>ETA</th>
              <th>예약</th>
              <th>조치</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.delayed ? 'bg-rose-50' : undefined}>
                <td>
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.id}`}>
                    {r.code}
                  </Link>
                </td>
                <td>{r.merchantName}</td>
                <td>
                  <StatusBadge status={r.status} />
                </td>
                <td className="whitespace-nowrap">
                  {r.eta ?? '미정'} {r.confidence && <Badge tone={r.confidence === 'LOW' ? 'red' : 'blue'}>{r.confidence}</Badge>} {r.delayed && <Badge tone="red">지연</Badge>}
                  {r.etaChanges > 0 && <span className="text-xs text-slate-500"> 변경 {r.etaChanges}회</span>}
                </td>
                <td className="whitespace-nowrap">{r.booking ? `${r.booking.deliveryDate} ${r.booking.windowStart}${r.booking.needsReschedule ? ' (재조정 필요)' : ''}` : '-'}</td>
                <td>
                  {['INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(r.status) && <ActionButton endpoint={`/api/admin/shipments/${r.id}`} body={{ action: 'arrive' }} label="도착" />}
                  {r.status === 'INSPECTION_PENDING' && (
                    <a className="btn-primary btn-sm" href={`/admin/shipments/${r.id}`}>
                      검수하기
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card">
        <h2 className="mb-2 font-semibold">ETA 변경으로 재조정이 필요한 예약</h2>
        {impacted.length === 0 ? (
          <Empty>없음</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {impacted.map((r) => (
              <li key={r.b.id}>
                <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.b.shipmentId}`}>
                  {r.code}
                </Link>{' '}
                예약일 {r.b.deliveryDate} {r.b.windowStart} · 현재 ETA {r.eta ?? '미정'} ({r.confidence ?? '-'})
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
