import { asc } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { vehicles } from '@/server/db/schema';
import { Badge, PageHeader } from '@/components/ui';
import { ActionButton } from '@/components/ActionButton';

export default async function VehiclesPage() {
  const rows = await getDb().select().from(vehicles).orderBy(asc(vehicles.name));
  return (
    <>
      <PageHeader title="Vehicles" subtitle="차량 고장 시 비활성 처리하면 신규 예약 시간대 노출과 자동 배차에서 제외됩니다." />
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>차량</th>
              <th>유형</th>
              <th>최대 용량단위</th>
              <th>최대 중량</th>
              <th>적재 부피</th>
              <th>상태</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id}>
                <td>{v.name}</td>
                <td>{v.vehicleType}</td>
                <td>{v.maxCapacityUnits}U</td>
                <td>{v.maxWeightKg}kg</td>
                <td>{v.maxVolumeM3}m³</td>
                <td>
                  <Badge tone={v.active ? 'green' : 'red'}>{v.active ? '운행 가능' : '운행 불가'}</Badge>{' '}
                  <ActionButton endpoint="/api/admin/fleet" body={{ kind: 'vehicle', id: v.id, active: !v.active }} label={v.active ? '고장/불가 처리' : '복구'} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
