import Link from 'next/link';
import { DETECTED_LABELS, EXCEPTION_LABELS, exceptionBoard } from '@/server/modules/exceptions/exception.service';
import { Badge, Empty, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';
import { formatSeoul } from '@/server/lib/clock';

export default async function ExceptionsPage() {
  const ex = await exceptionBoard();
  return (
    <>
      <PageHeader title="Exceptions (예외 처리)" subtitle="자동 감지 항목은 원인이 해소되면 사라지고, 기록된 예외는 운영자가 해결 처리합니다." />
      <section className="card mb-4">
        <h2 className="mb-2 font-semibold">자동 감지 ({ex.detected.length})</h2>
        {ex.detected.length === 0 ? (
          <Empty>없음</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {ex.detected.map((d, i) => (
              <li key={i} className="flex flex-wrap gap-2">
                <Badge tone="amber">{DETECTED_LABELS[d.type] ?? d.type}</Badge>
                {d.shipmentId && (
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${d.shipmentId}`}>
                    {d.code}
                  </Link>
                )}
                <span>{d.note}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <h2 className="mb-2 font-semibold">기록된 예외 ({ex.recorded.length})</h2>
        {ex.recorded.length === 0 ? (
          <Empty>없음</Empty>
        ) : (
          <ul className="space-y-2 text-sm">
            {ex.recorded.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Badge tone={r.severity === 'HIGH' ? 'red' : 'amber'}>{EXCEPTION_LABELS[r.type] ?? r.type}</Badge>
                {r.shipmentId && (
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${r.shipmentId}`}>
                    {r.code}
                  </Link>
                )}
                <span className="text-slate-600">{r.note}</span>
                <span className="text-xs text-slate-400">{formatSeoul(r.createdAt)}</span>
                <ActionButton endpoint={`/api/admin/exceptions/${r.id}/resolve`} label="해결" />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
