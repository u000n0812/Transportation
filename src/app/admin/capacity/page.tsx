import { listSlotsRange } from '@/server/modules/capacity/capacity.service';
import { addDays, seoulDate } from '@/server/lib/clock';
import { Badge, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';
import { InlineNumber } from '@/components/admin/AdminWidgets';
import { SLOT_STATUS_LABELS } from '@/server/modules/capacity/slot-status';

export default async function CapacityPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams;
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : addDays(seoulDate(), 1);
  const slots = await listSlotsRange(date, date);
  const zones = [...new Set(slots.map((s) => s.zone))];
  return (
    <>
      <PageHeader
        title="Capacity (시간대 용량)"
        subtitle={`${date} · 권역 × 시간대 슬롯. 예약+홀드보다 작게 줄일 수 없습니다.`}
        actions={<ActionButton endpoint="/api/admin/slots" body={{ days: 21 }} label="향후 21일 슬롯 생성(누락분)" />}
      />
      <form className="mb-3 flex gap-2">
        <input type="date" name="date" defaultValue={date} className="input max-w-44" aria-label="날짜" />
        <button className="btn-secondary">조회</button>
      </form>
      <div className="grid gap-3 md:grid-cols-3">
        {zones.map((z) => (
          <section key={z} className="card">
            <h2 className="mb-2 font-semibold">{z}</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>시간대</th>
                  <th>예약/홀드</th>
                  <th>용량</th>
                  <th>상태</th>
                </tr>
              </thead>
              <tbody>
                {slots
                  .filter((s) => s.zone === z)
                  .map((s) => (
                    <tr key={s.id}>
                      <td>
                        {s.windowStart}-{s.windowEnd}
                      </td>
                      <td>
                        {s.reservedUnits}/{s.softHoldUnits}
                      </td>
                      <td>
                        <InlineNumber endpoint={`/api/admin/slots/${s.id}`} field="capacityUnits" value={s.capacityUnits} label={`${z} ${s.windowStart} 용량`} />
                      </td>
                      <td className="space-y-1">
                        <Badge tone={s.displayStatus === 'OPEN' ? 'green' : s.displayStatus === 'LOW' ? 'amber' : 'red'}>{SLOT_STATUS_LABELS[s.displayStatus]}</Badge>
                        <div>
                          <ActionButton endpoint={`/api/admin/slots/${s.id}`} method="PATCH" body={{ closed: s.status !== 'CLOSED' }} label={s.status === 'CLOSED' ? '열기' : '마감'} />
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </>
  );
}
