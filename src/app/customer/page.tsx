import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { listShipmentsForCustomerUser } from '@/server/modules/booking/booking.service';
import { Empty, PageHeader, StatusBadge } from '@/components/ui';

export default async function CustomerHome() {
  const { user } = await requirePageUser(['ROLE_CUSTOMER']);
  const list = await listShipmentsForCustomerUser(user);
  return (
    <>
      <PageHeader title="내 배송" subtitle="가입 휴대폰 번호와 일치하는 배송 건이 표시됩니다." />
      {list.length === 0 ? (
        <Empty>표시할 배송 건이 없습니다.</Empty>
      ) : (
        <ul className="space-y-2">
          {list.map((s) => (
            <li key={s.id}>
              <Link href={`/customer/shipments/${s.id}`} className="card flex items-center justify-between gap-2 hover:border-brand-500">
                <div>
                  <div className="text-xs text-slate-500">{s.merchantName}</div>
                  <div className="font-semibold">{s.code}</div>
                </div>
                <StatusBadge status={s.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
