import { TicketThread } from '@/components/SupportThread';
import { Empty, PageHeader } from '@/components/ui';
import { requirePageUser } from '@/server/auth/page';
import { listTickets } from '@/server/modules/support/support.service';

/** 고객·기사·판매사 문의함: 답변 대기를 기한 순으로 보여준다 */
export default async function AdminSupportPage() {
  const { actor } = await requirePageUser(['ROLE_ADMIN']);
  const rows = await listTickets(actor);
  return (
    <>
      <PageHeader title="문의" subtitle="답변 대기가 기한 순으로 먼저 나옵니다. 기한을 넘기면 Exceptions 에도 표시됩니다 (기한은 설정 support_sla, 가정값)." />
      {rows.length === 0 && <Empty>문의가 없습니다.</Empty>}
      <div className="space-y-2">
        {rows.map((t) => (
          <TicketThread key={t.id} ticket={t} staff overdue={t.overdue} title={`${t.from}${t.shipmentCode ? ` · ${t.shipmentCode}` : ''}`} />
        ))}
      </div>
    </>
  );
}
