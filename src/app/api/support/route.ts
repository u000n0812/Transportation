import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { AppError } from '@/server/lib/errors';
import { AccessSchema, resolveCustomerAccess } from '@/server/modules/booking/booking.service';
import { createTicket, CreateTicketSchema } from '@/server/modules/support/support.service';

/** 문의 접수: 예약 링크 고객(로그인 불필요) 또는 로그인한 고객·기사·판매사 */
const Body = CreateTicketSchema.extend({ access: AccessSchema.optional() });
export const POST = apiRoute({ auth: 'optional', body: Body, rateLimit: { key: 'support', limit: 10, windowMs: 60_000 } }, async ({ body, user, actor, ip }) => {
  if (body.access) {
    const r = await resolveCustomerAccess(getDb(), body.access, user, ip);
    const t = await createTicket(r.actor, { category: body.category, body: body.body, shipmentId: r.shipment.id });
    return { id: t.id, code: t.code, dueAt: t.dueAt };
  }
  if (!user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  const t = await createTicket(actor, body);
  return { id: t.id, code: t.code, dueAt: t.dueAt };
});
