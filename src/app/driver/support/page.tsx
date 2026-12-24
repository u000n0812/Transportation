import { TicketForm, TicketThread } from '@/components/SupportThread';
import { PageHeader } from '@/components/ui';
import { requirePageUser } from '@/server/auth/page';
import { listTickets } from '@/server/modules/support/support.service';

export default async function SupportPage() {
  const { actor } = await requirePageUser(['ROLE_DRIVER', 'ROLE_INSTALLER']);
  const rows = await listTickets(actor);
  return (
    <>
      <PageHeader title="문의" subtitle="접수하면 답변 기한이 정해지고, 기한을 넘기면 운영 예외로 올라갑니다." />
      <section className="card mb-3">
        <TicketForm categories={['SETTLEMENT', 'SCHEDULE', 'OTHER']} />
      </section>
      <div className="space-y-2">
        {rows.map((t) => (
          <TicketThread key={t.id} ticket={t} overdue={t.overdue} />
        ))}
      </div>
    </>
  );
}
