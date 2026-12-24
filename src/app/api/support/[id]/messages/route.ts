import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getDb } from '@/server/db/client';
import { AppError } from '@/server/lib/errors';
import { AccessSchema, resolveCustomerAccess } from '@/server/modules/booking/booking.service';
import { addTicketMessage, TicketMessageSchema } from '@/server/modules/support/support.service';

const Body = TicketMessageSchema.extend({ access: AccessSchema.optional() });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ auth: 'optional', body: Body, rateLimit: { key: 'support', limit: 20, windowMs: 60_000 } }, async ({ body, user, actor, params, ip }) => {
  if (!body.access && !user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  const a = body.access ? (await resolveCustomerAccess(getDb(), body.access, user, ip)).actor : actor;
  const t = await addTicketMessage(a, params.id, body);
  return { id: t.id, status: t.status };
});
