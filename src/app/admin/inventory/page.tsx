import { inventorySummary } from '@/server/modules/inbound/inbound.service';
import { PageHeader, Stat, num, pct } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';

export default async function InventoryPage() {
  const { summary: s, units } = await inventorySummary();
  return (
    <>
      <PageHeader title="Inventory (거점 재고)" />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="보관 중 용량단위" value={s.in_stock_units} hint={`거점 용량 ${s.capacity}U (SAMPLE)`} />
        <Stat label="점유율" value={pct(s.capacity ? s.in_stock_units / s.capacity : null)} />
        <Stat label="보관 포장 수" value={s.in_stock_packages} />
        <Stat label="평균 보관일수" value={num(s.avg_storage_days)} />
      </div>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>라벨</th>
              <th>배송번호</th>
              <th>상태</th>
              <th>위치</th>
              <th>입고</th>
            </tr>
          </thead>
          <tbody>
            {units.map((u) => (
              <tr key={u.label}>
                <td className="font-mono">{u.label}</td>
                <td>{u.code}</td>
                <td>{u.status}</td>
                <td>{u.location ?? '-'}</td>
                <td>{formatSeoul(u.receivedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
