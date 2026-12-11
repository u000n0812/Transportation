import Link from 'next/link';
import { getTodayCards } from '@/server/modules/kpi/kpi.service';
import { exceptionBoard } from '@/server/modules/exceptions/exception.service';
import { PageHeader, Stat, pct, SampleNotice, Badge } from '@/components/ui';
import { seoulDate } from '@/server/lib/clock';
import { EXCEPTION_LABELS } from '@/server/modules/exceptions/exception.service';

export default async function AdminDashboard() {
  const c = await getTodayCards();
  const ex = await exceptionBoard();
  return (
    <>
      <PageHeader title="운영 Dashboard" subtitle={`${seoulDate()} (Asia/Seoul)`} actions={<Link href="/admin/dispatch" className="btn-primary btn-sm">배차 보드</Link>} />
      <SampleNotice>시드 데이터는 SAMPLE 입니다. 실제 운영 지표가 아닙니다.</SampleNotice>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="admin-cards">
        <Stat label="오늘 배송 예약" value={c.todayDeliveries} />
        <Stat label="미배차 (오늘·내일)" value={c.unassigned} tone={c.unassigned ? 'amber' : undefined} />
        <Stat label="지연 위험" value={c.atRisk} tone={c.atRisk ? 'red' : undefined} hint="계획 도착 > 시간대 종료 또는 30분+ 지연" />
        <Stat label="오늘 route" value={c.routesToday} />
        <Stat label="오늘 capacity 사용률" value={pct(c.capacityUtilizationToday)} />
        <Stat label="진행 중 파손 클레임" value={c.damageOpen} tone={c.damageOpen ? 'red' : undefined} />
        <Stat label="최근 7일 배송 실패" value={c.failed7d} tone={c.failed7d ? 'amber' : undefined} />
        <Stat label="미해결 예외" value={c.openExceptions + ex.detected.length} tone={c.openExceptions + ex.detected.length ? 'amber' : undefined} />
      </div>
      <section className="card mt-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">예외 / 조치 필요</h2>
          <Link href="/admin/exceptions" className="text-sm text-brand-700">
            전체 보기
          </Link>
        </div>
        <ul className="space-y-1 text-sm">
          {[...ex.detected.map((d) => ({ key: `${d.type}-${d.note}`, type: d.type, code: d.code, id: d.shipmentId, note: d.note, auto: true })), ...ex.recorded.map((r) => ({ key: r.id, type: r.type, code: r.code, id: r.shipmentId, note: r.note, auto: false }))]
            .slice(0, 12)
            .map((e) => (
              <li key={e.key} className="flex flex-wrap gap-2">
                <Badge tone={e.auto ? 'amber' : 'red'}>{EXCEPTION_LABELS[e.type as keyof typeof EXCEPTION_LABELS] ?? e.type}</Badge>
                {e.id && e.code && (
                  <Link className="font-mono text-brand-700" href={`/admin/shipments/${e.id}`}>
                    {e.code}
                  </Link>
                )}
                <span className="text-slate-600">{e.note}</span>
              </li>
            ))}
        </ul>
      </section>
    </>
  );
}
