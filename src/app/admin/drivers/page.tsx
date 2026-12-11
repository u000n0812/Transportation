import { and, asc, gte } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { driverShifts } from '@/server/db/schema';
import { driverStats, listDrivers } from '@/server/modules/driver/driver.service';
import { addDays, seoulDate } from '@/server/lib/clock';
import { Badge, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';

export default async function DriversPage() {
  const today = seoulDate();
  const list = await listDrivers();
  const stats = await driverStats(addDays(today, -30));
  const shifts = await getDb().select().from(driverShifts).where(and(gte(driverShifts.date, today))).orderBy(asc(driverShifts.date));
  return (
    <>
      <PageHeader title="Drivers" subtitle="가용 상태 토글은 결근/휴무 등 운영 예외 처리용입니다. (샘플 기사, 실명 아님)" />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>기사</th>
              <th>연락처</th>
              <th>스킬</th>
              <th>최대 근무</th>
              <th>오늘 근무</th>
              <th>30일 완료/실패</th>
              <th>상태</th>
            </tr>
          </thead>
          <tbody>
            {list.map((d) => {
              const mine = stats.filter((s) => s.driverId === d.id);
              const todayShift = shifts.find((s) => s.driverId === d.id && s.date === today);
              return (
                <tr key={d.id}>
                  <td>{d.name}</td>
                  <td>***-{d.phoneLast4 ?? '----'}</td>
                  <td className="space-x-1">
                    {d.skills.map((s) => (
                      <Badge key={s}>{s}</Badge>
                    ))}
                  </td>
                  <td>{d.maxWorkMinutes}분</td>
                  <td>{todayShift ? `${todayShift.startTime}-${todayShift.endTime}` : '-'}</td>
                  <td>
                    {mine.filter((s) => s.status === 'COMPLETED').length}/{mine.filter((s) => s.status === 'FAILED').length}
                  </td>
                  <td>
                    <Badge tone={d.active ? 'green' : 'red'}>{d.active ? '가용' : '불가'}</Badge>{' '}
                    <ActionButton endpoint="/api/admin/fleet" body={{ kind: 'driver', id: d.id, active: !d.active }} label={d.active ? '불가 처리' : '가용 처리'} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
