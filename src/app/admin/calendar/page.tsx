import Link from 'next/link';
import { capacityCalendar } from '@/server/modules/capacity/capacity.service';
import { addDays, dayOfWeek, seoulDate } from '@/server/lib/clock';
import { PageHeader, pct } from '@/components/ui';

export default async function CalendarPage() {
  const today = seoulDate();
  const days = await capacityCalendar(addDays(today, -7), addDays(today, 21));
  return (
    <>
      <PageHeader title="Calendar (일자별 capacity)" subtitle="예약 units / 전체 capacity units (마감 슬롯 제외)" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        {days.map((d) => (
          <Link key={d.date} href={`/admin/capacity?date=${d.date}`} className={`card block ${d.date === today ? 'ring-2 ring-brand-500' : ''}`}>
            <div className="text-xs text-slate-500">
              {d.date} ({'일월화수목금토'[dayOfWeek(d.date)]})
            </div>
            <div className="mt-1 text-lg font-bold">{pct(d.utilization)}</div>
            <div className="mt-1 h-1.5 rounded bg-slate-100">
              <div className={`h-1.5 rounded ${d.utilization > 0.85 ? 'bg-rose-500' : d.utilization > 0.6 ? 'bg-amber-500' : 'bg-brand-500'}`} style={{ width: `${Math.min(100, d.utilization * 100)}%` }} />
            </div>
            <div className="mt-1 text-xs text-slate-500">
              {d.reserved}/{d.capacity}U · 잔여 {d.remaining}
              {d.held ? ` · 홀드 ${d.held}` : ''}
            </div>
          </Link>
        ))}
      </div>
    </>
  );
}
